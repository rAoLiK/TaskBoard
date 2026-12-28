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

export async function replaceFile(target, content) {
  const temp = target + '.' + randomUUID() + '.tmp';
  const handle = await open(temp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    for (let i = 0; ; i++) {
      try {
        await rename(temp, target);
        return;
      } catch (err) {
        if (i >= 5 || !['EPERM','EACCES','EBUSY'].includes(err.code)) throw err;
        await delay(50 * (i + 1));
      }
    }
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export class Store {
  constructor(directory = DEFAULT_DATA) {
    this.dir = resolve(directory);
    this.path = join(this.dir, 'board.json');
    this.lock = join(this.dir, '.write.lock');
    this.backups = join(this.dir, 'backups');
  }

  async read() {
    try {
      const file = await readFile(this.path, 'utf8');
      return decode(file);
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

  async update(makeAction) {
    return this.exclusive(async () => {
      const current = await this.read();
      const action = typeof makeAction === 'function' ? await makeAction(current) : makeAction;
      const next = apply(current, action);
      const event = next.events.at(-1);
      const p = event.taskId && core.project(current, event.projectId);
      if (p?.taskHead) {
        // Every mutation, including CLI and branch association, goes through the same gate.
        ensure(Buffer.byteLength(JSON.stringify(next, null, 2) + '\n') <= MAX_BYTES, '数据文件超过 32 MiB', 413);
        const { commitTask } = await import('./task-sync.mjs');
        const taskHead = await commitTask(this, p, core.task(next, event.taskId), action.type === 'task.add');
        next.projects[next.projects.indexOf(p)] = { ...p, taskHead };
      }
      return this.persist(current, next, action.type === 'restore');
    });
  }
}
