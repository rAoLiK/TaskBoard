#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import core from './web/model.js';
import text from './web/handoff.js';
import { Store, decode } from './lib/store.mjs';
import { syncTasks, linkProject } from './lib/task-sync.mjs';
import { localPath, portablePath } from './lib/git.mjs';
import { inspectOne, comparison, profiles, configure, discover } from './lib/connections.mjs';
import { serviceCommand } from './lib/service.mjs';
import { makePortable } from './lib/portable.mjs';

const { ensure, project, task, code, owner, STATUS } = core;
const HELP = [
  '工程看板   node board.mjs <命令> [选项]',
  '',
  'open | start | serve | stop          打开 / 后台启动 / 前台运行 / 停止',
  'projects                            列出项目',
  'link --project 名称 [--init]          接入已有任务，--init 新建本地任务分支',
  'sync [--project 名称]                汇总工程任务',
  'project <名称> [--host 连接名] [--path 目录] [--base main]',
  'connections | connect <连接名> --target SSH别名 [--fallback 备用别名]',
  'discover --host 连接名 [--path 服务器目录]',
  'list [--project 名称或编号] [--status todo] [--role ai] [--branch 分支]',
  'show <编号>                          查看任务与协作记录',
  'add --project 名称 --title 标题 [--branch 分支] [--check 验收项]',
  'take <编号> [--as Codex] [--version 版本]',
  'note <编号> --text 内容',
  'update <编号> [--status doing] [--blocked 原因 | --unblock]',
  'submit <编号> --result 交付结果 [--commit 提交号] [--artifacts 路径]',
  'approve <编号> [--text 说明] | return <编号> --text 原因',
  'archive <编号> | unarchive <编号>',
  'branches --project 名称 | compare --project 名称 --branch 分支 [--base main]',
  'export <新文件.json> | restore <备份.json> --yes',
  'pack <迁移包.zip> [--connections]    导出程序与看板数据，可选 SSH 目标',
  '',
  '状态  todo / doing / review / done    角色  ai / human / none',
  '多值  --branch、--check、--commit 可重复。--json 输出结构化结果。',
  '完整选项与并发用法见 README.md。'
].join('\n');

const booleans = ['help','yes','json','archived','unblock','clear-branches','connections','init'];
const repeated = ['branch','check','commit','pass'];
const strings = ['port','path','host','target','fallback','base','guide','as','version','project','role','owner','title',
  'priority','description','due','status','blocked','text','result','artifacts'];
const options = Object.fromEntries([...booleans, ...strings, ...repeated].map(name => [name,
  { type: booleans.includes(name) ? 'boolean' : 'string', multiple: repeated.includes(name) }]));

function projectFor(state, value) {
  ensure(value, '请用 --project 指定项目名称或编号');
  const p = state.projects.find(p => p.name === value) || project(state, Number(value));
  return p;
}

function form(v, old) {
  const data = {};
  for (const key of ['role','owner','title','priority','description','due','status','blocked','result','artifacts']) {
    if (v[key] !== undefined) data[key] = v[key];
  }
  if (v.unblock) data.blocked = '';
  if (v.branch) data.branches = v.branch;
  if (v['clear-branches']) data.branches = [];
  if (v.commit) data.commits = [...(old?.commits || []), ...v.commit];
  if (v.check || v.pass) {
    data.checks = [...(old?.checks || []), ...(v.check || []).map(text => ({ text, done: false }))];
    for (const index of v.pass || []) {
      const n = Number(index);
      ensure(Number.isInteger(n) && data.checks[n - 1], '验收项序号从 1 开始');
      data.checks[n - 1] = { ...data.checks[n - 1], done: true };
    }
  }
  return data;
}

async function main() {
  const { values: v, positionals: [cmd, value, ...extras] } = parseArgs({ options, allowPositionals: true });
  const store = new Store();
  if (!cmd || cmd === 'help' || v.help) { console.log(HELP); return; }
  ensure(!extras.length, '参数过多，含空格的文本请加引号');
  if (['start','open','serve','stop'].includes(cmd)) {
    await serviceCommand(cmd, store, v.port === undefined ? undefined : Number(v.port));
    return;
  }
  const emit = (obj, plain) => console.log(v.json || plain == null ? JSON.stringify(obj, null, 2) : plain);
  let state = await store.read();
  const id = Number(value?.replace(/^#/, ''));
  const byId = p => state.projects.find(row => row.id === p);
  if (cmd === 'link') {
    const p = projectFor(state, v.project);
    state = await linkProject(store, p.id, { init: v.init, version: p.version });
    const row = byId(p.id);
    emit(row, row.name + ' · board/tasks · ' + row.taskHead.slice(0, 10));
    return;
  }
  if (['sync','list','show','pack','export'].includes(cmd)) {
    const only = v.project ? projectFor(state, v.project).id : cmd === 'show' ? task(state, id).projectId : undefined;
    const sync = await syncTasks(store, only);
    state = sync.state;
    const entries = Object.entries(sync.sources);
    for (const [k, source] of entries) {
      if (source.error) console.error(byId(Number(k)).name + ' · 使用缓存 · ' + source.error);
    }
    if (cmd === 'sync') {
      emit(sync.sources, entries.map(([k, s]) => [byId(Number(k)).name, s.head?.slice(0, 10), s.error || s.count + ' 项'].join('\t')).join('\n'));
      if (entries.some(([,s]) => s.error)) process.exitCode = 1;
      return;
    }
  }
  if (cmd === 'projects') {
    emit(state.projects, state.projects.map(p => [p.id, p.name, p.base, p.host, p.path, p.archived ? '已归档' : ''].join('\t')).join('\n'));
    return;
  }
  if (['connections','connect','discover'].includes(cmd)) {
    if (cmd === 'connections') emit(await profiles(store));
    if (cmd === 'connect') emit(await configure(store, { name: value, target: v.target, fallback: v.fallback }));
    if (cmd === 'discover') emit(await discover(store, v.host, v.path));
    return;
  }
  if (cmd === 'list') {
    const p = v.project ? projectFor(state, v.project) : null;
    const rows = state.tasks.filter(t => (v.archived ? t.archived || byId(t.projectId).archived : !t.archived && !byId(t.projectId).archived)
      && (!p || t.projectId === p.id) && (!v.status || t.status === v.status) && (!v.role || t.role === v.role)
      && (!v.owner || t.owner === v.owner) && (!v.branch || v.branch.some(b => t.branches.includes(b))));
    emit(rows, rows.map(t => [code(t.id), 'v' + t.version, byId(t.projectId).name, STATUS[t.status], t.priority,
      owner(t), t.branches.join(','), t.title, t.blocked ? '阻塞' : ''].join('\t')).join('\n'));
    return;
  }
  if (cmd === 'show') {
    const t = task(state, id);
    const p = byId(t.projectId);
    const repo = await inspectOne(store, p).catch(error => ({ kind: 'error', message: error.message }));
    const events = state.events.filter(e => e.taskId === t.id);
    emit({ task: t, project: p, events, repo }, text.details(state, t, { repo }) + '\n任务版本　' + t.version);
    return;
  }
  if (cmd === 'branches' || cmd === 'compare') {
    const p = projectFor(state, v.project);
    if (cmd === 'compare') {
      ensure(v.branch?.length === 1, '请用 --branch 指定一个分支');
      emit(await comparison(store, p, v.branch[0], v.base));
    } else {
      const repo = await inspectOne(store, p);
      emit(repo, repo.kind === 'repo' ? repo.branches.map(b => [b.active ? '*' : '', b.name, b.hash.slice(0, 10), b.worktree].join('\t')).join('\n') : repo.message);
    }
    return;
  }
  if (cmd === 'pack') {
    ensure(value && /\.zip$/i.test(value), '请指定新的 ZIP 文件名');
    await writeFile(resolve(value), await makePortable(store, v.connections), { flag: 'wx', mode: 0o600 });
    emit({ path: resolve(value) }, resolve(value));
    return;
  }
  if (cmd === 'export') {
    ensure(value, '请指定新文件名');
    await writeFile(resolve(value), JSON.stringify(state, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    emit({ path: resolve(value) }, resolve(value));
    return;
  }
  const human = ['approve','return','restore','project'].includes(cmd) || v.role === 'human' && cmd === 'take';
  const actor = (human ? '人工' : 'AI') + (v.as ? ' · ' + v.as : '');
  let action;
  if (cmd === 'restore') {
    ensure(value && v.yes, '恢复将替换当前数据，请指定备份文件并加 --yes');
    action = { type: 'restore', revision: state.revision, data: decode(await readFile(resolve(value), 'utf8')) };
  } else if (cmd === 'project') {
    action = { type: 'project.add', data: { name: value, host: v.host || '',
      path: v.host ? v.path : v.path ? portablePath(localPath(v.path)) : '', base: v.base || '', guide: v.guide || '' } };
  } else if (cmd === 'add') {
    action = { type: 'task.add', projectId: projectFor(state, v.project).id, data: form(v) };
  } else {
    const types = { take: 'claim', update: 'edit', submit: 'submit', note: 'note', approve: 'approve', return: 'return', archive: 'archive', unarchive: 'archive' };
    ensure(Object.hasOwn(types, cmd), '未知命令，请运行 node board.mjs help');
    const t = task(state, id);
    if (cmd === 'archive' || cmd === 'unarchive') ensure(t.archived === (cmd === 'unarchive'), '该任务已是目标状态');
    const data = form(v, t);
    if (cmd === 'take') {
      data.role = v.role || 'ai';
      data.owner = v.owner ?? v.as ?? (human ? '' : 'Codex');
    }
    action = { type: 'task.' + types[cmd], id, version: v.version ? Number(v.version) : t.version, data };
  }
  const next = await store.update({ ...action, actor, note: v.text || '' });
  const event = next.events.at(-1);
  const result = event.taskId ? task(next, event.taskId) : event.projectId ? project(next, event.projectId) : event;
  emit(result, [event.taskId ? code(event.taskId) : '', event.summary, event.title, result.version ? 'v' + result.version : ''].filter(Boolean).join('  '));
}

main().catch(error => {
  const message = error.code === 'EEXIST' ? '文件已存在，请指定新文件名' : error.message;
  console.error(message);
  process.exitCode = error.status === 409 ? 2 : 1;
});
