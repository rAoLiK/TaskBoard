import { mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import core from '../web/model.js';

const { BoardError, MAX_BYTES, ensure, validate, blank, apply } = core;
export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const DEFAULT_DATA = resolve(process.env.BOARD_DATA || join(ROOT, 'data'));

export function decode(text) {
  try {
    return validate(JSON.parse(text.replace(/^\uFEFF/, '')));
  } catch (error) {
    if (error instanceof BoardError) throw error;
    throw new BoardError('JSON 格式不正确，未修改原数据');
  }
}

async function stageFile(target, content) {
  const temp = target + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  return {
    discard: () => unlink(temp).catch(() => {}),
    async commit() {
      for (let i = 0; ; i++) {
        try { return await rename(temp, target); }
        catch (err) {
          if (i >= 5 || !['EPERM','EACCES','EBUSY'].includes(err.code)) throw err;
          await delay(50 * (i + 1));
        }
      }
    }
  };
}
export async function replaceFile(target, content) {
  const file = await stageFile(target, content);
  try { await file.commit(); }
  finally { await file.discard(); }
}

const automatic = /^(?:daily-\d{4}-\d\d-\d\d|before-import-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.\d{3}Z-\d+)\.json$/;
const encode = value => JSON.stringify(value, null, 2) + '\n';

// External task writers sometimes copy a Git author into an AI assignment.
// On import only remove that name. Keep the assigned role and all other fields.
export function clearHumanAIAccounts(tasks, humans) {
  if (!humans.size) return;
  for (const t of tasks) {
    if (t.role === 'ai' && humans.has(t.owner.toLowerCase())) t.owner = '';
  }
}

export class Store {
  constructor(directory = DEFAULT_DATA) {
    this.dir = resolve(directory);
    this.path = join(this.dir, 'board.json');
    this.lock = join(this.dir, '.write.lock');
    this.backups = join(this.dir, 'backups');
  }

  async humanOwners() {
    try {
      const file = await readFile(join(this.dir, 'human-owners.json'), 'utf8');
      const names = JSON.parse(file.replace(/^\uFEFF/, ''));
      ensure(Array.isArray(names) && names.every(name => typeof name === 'string' && name.trim()), '人工账号列表无效');
      return new Set(names.map(name => name.trim().toLowerCase()));
    } catch (error) {
      if (error.code === 'ENOENT') return new Set();
      throw new BoardError('无法读取 human-owners.json，请检查人工账号列表');
    }
  }

  async read(humans) {
    humans ??= await this.humanOwners();
    try {
      const file = await readFile(this.path, 'utf8');
      const state = decode(file);
      clearHumanAIAccounts(state.tasks, humans);
      return state;
    } catch (error) {
      if (error.code === 'ENOENT') return blank();
      throw new BoardError('无法读取 board.json。请检查 data/backups 中的备份。' + error.message, 500);
    }
  }

  // The HTTP service and independent CLI processes serialize at this boundary.
  async exclusive(work) {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 60000;
    let sharingRetries = 0;
    let handle;
    while (!handle) {
      try {
        handle = await open(this.lock, 'wx', 0o600);
      } catch (error) {
        // Windows can briefly report EPERM while another process closes and unlinks the lock.
        if (error.code === 'EEXIST') await this.recoverAbandonedLock();
        else if (process.platform !== 'win32' || !['EPERM','EACCES','EBUSY'].includes(error.code) ||
          ++sharingRetries > 12) throw error;
        if (Date.now() > deadline) throw new BoardError('有其他写入正在进行，请稍后重试', 503);
        await delay(25 + Math.random() * 45);
      }
    }
    try {
      await handle.writeFile(String(process.pid));
      return await work();
    } finally {
      await handle.close();
      await unlink(this.lock);
    }
  }

  async recoverAbandonedLock() {
    try {
      const info = await stat(this.lock);
      if (Date.now() - info.mtimeMs < 3500) return;
      const pid = Number(await readFile(this.lock, 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); return; }
        catch (error) { if (error.code !== 'ESRCH') return; }
      }
      const check = await stat(this.lock);
      if (check.ino === info.ino && check.mtimeMs === info.mtimeMs) await unlink(this.lock);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }

  async backup(state, restoring) {
    if (!state.revision) return;
    await mkdir(this.backups, { recursive: true, mode: 0o700 });
    const time = new Date().toISOString().replaceAll(':', '-');
    const prefix = restoring ? 'before-import-' : 'daily-';
    const name = prefix + (restoring ? time + '-' + state.revision : time.slice(0, 10)) + '.json';
    const files = await readdir(this.backups);
    if (files.includes(name)) return;
    await writeFile(join(this.backups, name), JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    const old = files.filter(f => /^daily-\d{4}-\d\d-\d\d\.json$/.test(f)).sort();
    if (!restoring) {
      for (const file of old.slice(0, -13)) await unlink(join(this.backups, file));
    }
  }

  async persist(current, next, restoring = false) {
    const data = JSON.stringify(next, null, 2) + '\n';
    ensure(Buffer.byteLength(data) <= MAX_BYTES, '数据文件超过 32 MiB，请先导出备份', 413);
    await this.backup(current, restoring);
    await replaceFile(this.path, data);
    return next;
  }

  async stagePurge(files, projects, removed) {
    // Validate and stage every local rewrite before changing a Git ref.
    const backups = await readdir(this.backups, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    for (const entry of backups) {
      if (!entry.isFile() || !automatic.test(entry.name)) continue;
      const path = join(this.backups, entry.name);
      try {
        const old = decode(await readFile(path, 'utf8'));
        const clean = core.purge(old, projects, removed);
        if (clean !== old) files.push(await stageFile(path, encode(clean)));
      } catch {
        throw new BoardError('无法清理自动备份 ' + entry.name + '，请检查文件后重试', 500);
      }
    }
    if (!projects.length) return;
    const ids = new Set(projects.map(p => p.id));
    for (const name of ['git-cache.json', 'task-access.json']) {
      const path = join(this.dir, name);
      try {
        const value = JSON.parse(await readFile(path, 'utf8'));
        const cache = name === 'git-cache.json';
        ensure(value && typeof value === 'object' && Array.isArray(value) !== cache, '项目配置文件无效');
        if (cache) {
          if (!projects.some(p => Object.hasOwn(value, p.id))) continue;
          for (const id of ids) delete value[id];
          files.push(await stageFile(path, encode(value)));
        } else {
          const keep = value.filter(row => !ids.has(row.id));
          if (keep.length !== value.length) files.push(await stageFile(path, encode(keep)));
        }
      } catch (error) {
        if (error.code !== 'ENOENT') throw new BoardError('无法清理 ' + name + '，请检查文件后重试', 500);
      }
    }
  }

  async update(makeAction) {
    return this.exclusive(async () => {
      const humans = await this.humanOwners();
      const current = await this.read(humans);
      const action = typeof makeAction === 'function' ? await makeAction(current) : makeAction;
      const next = apply(current, action);
      if (next === current) return current;
      const { changed, removed, removedProjects } = core.taskChanges(current, next, action);
      if (action.type === 'restore') clearHumanAIAccounts(next.tasks, humans);
      for (const t of changed) {
        ensure(t.role !== 'ai' || !humans.has(t.owner.toLowerCase()),
          '该负责人是人工账号，请选择「人工」或填写实际 AI 工具名');
      }
      const affected = new Set([...changed, ...removed].map(t => t.projectId));
      for (const p of removedProjects) affected.add(p.id);
      const linked = current.projects.filter(p => p.taskHead && affected.has(p.id));
      ensure(linked.length <= 1, '多个工程任务分支请按项目分批提交');
      const files = [];
      try {
        const deleting = removedProjects.length > 0 || removed.length > 0;
        if (deleting) await this.stagePurge(files, removedProjects, removed);
        // A project removal already has its final snapshot. An individual linked
        // task removal needs the new branch head before we can stage board.json.
        const needsHead = linked.length && !removedProjects.length;
        if (deleting && !needsHead) files.push(await stageFile(this.path, encode(next)));
        if (linked.length) {
          ensure(Buffer.byteLength(encode(next)) <= MAX_BYTES, '数据文件超过 32 MiB', 413);
          const [p] = linked;
          const belongs = t => t.projectId === p.id;
          const { commitTasks } = await import('./task-sync.mjs');
          const taskHead = await commitTasks(this, p, changed.filter(belongs), removed.filter(belongs),
            action.type === 'task.add', removedProjects.length > 0);
          if (needsHead) next.projects[next.projects.indexOf(p)] = { ...p, taskHead };
        }
        if (!deleting) return await this.persist(current, next, action.type === 'restore');
        if (needsHead) files.push(await stageFile(this.path, encode(next)));
        for (const file of files) await file.commit();
        return next;
      } finally {
        await Promise.all(files.map(file => file.discard()));
      }
    });
  }
}
