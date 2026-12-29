import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import core from '../web/model.js';
import { ROOT, replaceFile, clearHumanAIAccounts } from './store.mjs';
import { localPath } from './git.mjs';
import { git } from './git-read.mjs';
import { taskBatch } from './task-git.mjs';
import { syncGuides } from './guide-git.mjs';
import { worktreeEntries } from './worktree-entries.mjs';
import { profiles, remote } from './connections.mjs';

const { ensure, BoardError } = core;
const defaults = { ...core.taskFields({ title: '-' }), archived: false, note: '' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const belongs = (state, p) => state.tasks.filter(t => t.projectId === p.id);
const accessPath = store => join(store.dir, 'task-access.json');
const taskProgram = (await Promise.all(['git-read', 'task-git', 'guide-git', 'worktree-entries'].map(
  name => readFile(join(ROOT, 'lib', name + '.mjs'), 'utf8')))).join('\n');

export async function guideTemplate(file = 'TASKS.md') {
  return (await readFile(join(ROOT,'templates',file),'utf8')).replace(/\r\n/g,'\n');
}

export function taskCode(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64');
  return taskProgram + `
import { hostname } from 'node:os';
const input = JSON.parse(Buffer.from('${data}', 'base64').toString('utf8'));
if (!input.machine || input.machine !== hostname()) {
  console.log('BOARD_REPLY=' + JSON.stringify({error:'服务器名称不匹配，请重新验证 SSH 连接',status:403}));
} else {
  const result = await taskBatch(git,input.requests);
  await syncGuides(git,input.requests,result,input.guide,worktreeEntries);
  console.log('BOARD_REPLY=' + JSON.stringify({result}));
}
`;
}

// There are no desktop IDs, timestamps, cached branches or event histories in the repo.
export function compact(task) {
  const row = { id: task.repoId, title: task.title, status: task.status };
  for (const [k, value] of Object.entries(defaults)) {
    if (!Object.hasOwn(row, k) && !same(task[k], value) && task[k] !== undefined) row[k] = task[k];
  }
  return row;
}
export function parseTasks(text) {
  const seen = new Set(), rows = [];
  for (const [i, line] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      ensure(row && typeof row === 'object' && !Array.isArray(row), '每行须为一个任务对象');
      for (const key of Object.keys(row)) ensure(key === 'id' || Object.hasOwn(defaults, key), '未知字段 ' + key.slice(0, 60));
      ensure(typeof row.status === 'string' && typeof row.title === 'string', '需要 title 和 status');
      ensure(row.archived === undefined || typeof row.archived === 'boolean', 'archived 须为布尔值');
      ensure(!row.owner || ['ai','human'].includes(row.role), '填写 owner 时也需指定 role');
      ensure(!seen.has(row.id), '任务编号重复');
      seen.add(row.id);
      rows.push({ ...core.sourceFields({ repoId: row.id, note: row.note }), ...core.taskFields(row), archived: row.archived || false });
    } catch (error) {
      throw new BoardError('tasks.jsonl 第 ' + (i + 1) + ' 行 · ' + (error instanceof SyntaxError ? 'JSON 格式无效' : error.message));
    }
  }
  return rows;
}

// The write allowlist lives only on this computer and is never imported from a backup.
async function access(store) {
  try {
    const rows = JSON.parse(await readFile(accessPath(store), 'utf8'));
    ensure(Array.isArray(rows), '授权表无效');
    return rows;
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new BoardError('无法读取 task-access.json，请检查项目授权');
  }
}
function location(p, connections) {
  ensure(p.path, '请先绑定 Git 工作树');
  const connection = p.host ? connections.find(c => c.name === p.host) : null;
  ensure(!p.host || connection?.machine, '请检查 SSH 连接设置', 409);
  const path = p.host ? p.path : localPath(p.path);
  return { connection, path, key: JSON.stringify([p.host, path, connection]) };
}
function authorized(p, connections, permissions) {
  const site = location(p, connections);
  ensure(permissions.some(item => item.id === p.id && item.key === site.key),
    '当前目录还未授权，请在项目管理中重新接入工程任务', 403);
  return site;
}
async function run(connection, requests) {
  let guide;
  if (requests.some(r => r.mode !== 'write')) {
    guide = {text:await guideTemplate().catch(() => '')};
    if (requests.some(r => r.entries?.length || r.worktrees)) guide.entry = await guideTemplate('AGENTS.md').catch(() => '');
  }
  if (connection) return remote(connection,{ requests, guide },taskCode);
  const result = await taskBatch(git,requests);
  await syncGuides(git,requests,result,guide,worktreeEntries);
  return result;
}
async function single(site, request) {
  const row = (await run(site.connection, [{ ...request, id: 1, path: site.path }]))[1];
  if (row.error) throw new BoardError(row.error, row.status);
  return row;
}

// Build a new view from Git. A malformed file can never partially replace the last valid view.
function merge(state, project, source, humans, linking = false) {
  const rows = parseTasks(source.body);
  clearHumanAIAccounts(rows, humans);
  const old = belongs(state, project);
  const indexed = new Map(old.map(t => [t.repoId, t]));
  const ids = new Set(rows.map(t => t.repoId));
  ensure(old.every(t => ids.has(t.repoId)), '工程任务编号缺失。若看板删除曾中断，请重试相同的删除操作。其他情况请检查任务分支。', 409);
  const changes = rows.filter(r => !indexed.has(r.repoId) || !same(compact(indexed.get(r.repoId)), compact(r)));
  if (!linking && !changes.length && project.taskHead === source.head) return state;
  const now = new Date().toISOString();
  const next = { ...state, tasks: state.tasks.slice(), projects: state.projects.slice(), events: state.events.slice() };
  const p = { ...project, taskHead: source.head };
  if (linking) { p.version++; p.updated = now; }
  next.projects[next.projects.indexOf(project)] = p;
  const actor = 'Git · ' + source.head.slice(0, 8);
  if (linking || !changes.length) {
    core.append(next, actor, 'project.link', p, null, linking ? '接入工程任务' : '同步工程任务版本', '', now);
  }
  for (const row of changes) {
    const before = indexed.get(row.repoId);
    const t = { ...(before || { id: next.nextTask++, projectId: p.id, created: now }), ...row,
      version: (before?.version || 0) + 1, updated: now };
    // Group-only edits do not claim a task or supersede permission to retry.
    const regrouped = core.sessionOnly(before, t);
    if (!regrouped) delete t.runState;
    if (before) next.tasks[next.tasks.indexOf(before)] = t;
    else next.tasks.push(t);
    const summary = !before ? '读取工程任务' : before.archived !== t.archived ?
      (t.archived ? '归档任务' : '恢复任务') : core.changed(before, t) || '更新交接备注';
    const report = before?.progress !== t.progress ? t.progress : '';
    const note = before?.note !== t.note ? t.note : '';
    core.append(next, actor, regrouped ? 'task.session' : 'task.sync', p, t, summary, [report,note].filter(Boolean).join('\n').slice(0,20000), now);
  }
  return core.validate(next);
}

export async function linkProject(store, id, { init = false, version } = {}) {
  return store.exclusive(async () => {
    const humans = await store.humanOwners();
    const current = await store.read(humans);
    const p = core.project(current, id);
    ensure(!p.archived && (version === undefined || version === p.version), '项目已变更，请刷新', 409);
    const site = location(p, await profiles(store));
    const permissions = (await access(store)).filter(item => item.id !== id);
    ensure(!permissions.some(item => item.key === site.key), '该目录已接入其他项目', 409);
    const tasks = belongs(current, p);
    let next = current, source;
    if (init) {
      ensure(!p.taskHead, '项目已接入');
      const latest = new Map(current.events.filter(e => e.projectId === id && e.taskId && e.note)
        .map(e => [e.taskId, e.note]));
      const assigned = tasks.map((t, i) => ({ ...t, repoId: i + 1, note: latest.get(t.id) === t.result ? '' : latest.get(t.id) || '' }));
      const body = assigned.map(t => JSON.stringify(compact(t)) + '\n').join('');
      parseTasks(body);
      next = { ...current, tasks: [...current.tasks.filter(t => t.projectId !== id), ...assigned] };
      source = await single(site, { mode: 'create', body });
    } else {
      ensure(p.taskHead || !tasks.length, '此项目仍有桌面任务，请先备份并用空项目接入已有分支', 409);
      source = await single(site, { mode: 'read', expected: p.taskHead });
    }
    const result = merge(next, p, source, humans, true);
    permissions.push({ id, key: site.key });
    await replaceFile(accessPath(store), JSON.stringify(permissions, null, 2) + '\n');
    return store.persist(current, result, true);
  });
}

// A migration is authorized once for named checkouts on the verified site.
// Archived projects retain this request locally until they are restored.
export async function scheduleEntryUpgrade(store,id,branches) {
  ensure(Array.isArray(branches) && branches.length, '请用 --branch 明确指定已有旧入口的开发分支');
  const entries = [...new Set(branches.map(core.ref))];
  ensure(!entries.includes('board/tasks'), '不能修改任务分支中的入口');
  return store.exclusive(async () => {
    const p = core.project(await store.read(),id);
    ensure(p.taskHead,'请先接入工程任务');
    const permissions = await access(store);
    const site = authorized(p,await profiles(store),permissions);
    const permission = permissions.find(row=>row.id === id && row.key === site.key);
    permission.entries = [...new Set([...(permission.entries || []),...entries])];
    await replaceFile(accessPath(store),JSON.stringify(permissions,null,2)+'\n');
    return p.archived;
  });
}

// Opt in per authorized site. Restoring a backup or changing the project
// location must never silently install a hook on a different repository.
export async function installWorktreeEntries(store,id) {
  return store.exclusive(async () => {
    const p = core.project(await store.read(),id);
    ensure(p.taskHead && !p.archived,'请先接入工程任务并恢复已归档的项目');
    const permissions = await access(store);
    const site = authorized(p,await profiles(store),permissions);
    const row = await single(site,{mode:'read',expected:p.taskHead,worktrees:'install'});
    ensure(row.guide && !row.guideError && row.worktrees,row.guideError || '未能安装工作树入口');
    const permission = permissions.find(item=>item.id === id && item.key === site.key);
    if (!permission.worktrees) {
      permission.worktrees = true;
      await replaceFile(accessPath(store),JSON.stringify(permissions,null,2)+'\n');
    }
    return row.worktrees;
  });
}

export async function checkoutTemplate(store,p) {
  if (!p.taskHead || p.archived) return;
  const permissions = await access(store);
  const site = authorized(p,await profiles(store),permissions);
  if (permissions.some(item=>item.id===p.id && item.key===site.key && item.worktrees===true)) {
    return guideTemplate('AGENTS.md');
  }
}

function priorityWarning(tasks) {
  const ids = tasks.filter(t => !t.archived && /^\s*[\[【]P[0-3][\]】]/i.test(t.title)).map(t => t.repoId);
  if (ids.length) return '工程任务 ' + ids.slice(0,6).join('、') +
    ' 的标题含优先级，请核对后改用独立字段 priority。省略时为 P2。';
}

export async function syncTasks(store, onlyId) {
  const state = await store.read();
  const projects = state.projects.filter(p => p.taskHead && !p.archived && (!onlyId || p.id === onlyId));
  const sources = {};
  if (!projects.length) return { state, sources };
  const [connections, permissions] = await Promise.all([profiles(store), access(store)]);
  const groups = new Map();
  for (const p of projects) {
    try {
      const site = authorized(p, connections, permissions);
      if (!groups.has(p.host)) groups.set(p.host, { connection: site.connection, requests: [] });
      const {entries,worktrees} = permissions.find(item => item.id === p.id && item.key === site.key);
      groups.get(p.host).requests.push({ id: p.id, path: site.path, mode: 'read', expected: p.taskHead, entries,
        worktrees:worktrees === true });
    } catch (error) { sources[p.id] = { error: error.message }; }
  }
  const replies = {};
  await Promise.all([...groups.values()].map(async ({ connection, requests }) => {
    try { Object.assign(replies, await run(connection, requests)); }
    catch (error) { for (const r of requests) replies[r.id] = { error: error.message }; }
  }));
  return store.exclusive(async () => {
    const humans = await store.humanOwners();
    const current = await store.read(humans);
    let next = current;
    const migrated = [];
    for (const old of projects) {
      const row = replies[old.id];
      if (!row) continue;
      const p = next.projects.find(p => p.id === old.id);
      // A newer desktop write, rebind or restore wins over a delayed network response.
      if (!p || p.archived || p.taskHead !== old.taskHead || p.version !== old.version) continue;
      try {
        ensure(!row.error, row.error);
        next = merge(next, p, row, humans);
        const tasks = belongs(next,p);
        const notices = row.worktrees?.flatMap(w=>w.warnings.map(message=>w.branch+' · '+message));
        const warning = [priorityWarning(tasks),...(notices || [])].filter(Boolean).join('；');
        sources[p.id] = { head: row.head, count: tasks.length, guide:row.guide,
          ...(row.guideError && {guideError:row.guideError}), ...(warning && {warning}) };
        const permission = permissions.find(item => item.id === p.id);
        if (row.guide && !row.guideError && permission?.entries) migrated.push(permission);
      } catch (error) { sources[p.id] = { error: error.message }; }
    }
    if (migrated.length) {
      const latest = await access(store);
      for (const row of latest) if (migrated.some(item=>same(item,row))) delete row.entries;
      await replaceFile(accessPath(store),JSON.stringify(latest,null,2)+'\n');
    }
    if (next !== current) await store.persist(current, next);
    return { state: next, sources };
  });
}

// One compare-and-swap per repository, including multi-row changes.
export async function commitTasks(store, p, changed, removed, adding, clear) {
  const site = authorized(p, await profiles(store), await access(store));
  const reply = await single(site, { mode: 'write', expected: p.taskHead, rows: changed.map(compact),
    remove: removed.map(t => t.repoId), adding, clear });
  return reply.head;
}
