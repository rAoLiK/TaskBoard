import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { writeFile, readFile, rename } from 'node:fs/promises';
import { scratch } from './fixture.mjs';
import { ROOT, Store } from '../lib/store.mjs';
import { inspect } from '../lib/git.mjs';
import { compact, linkProject, parseTasks, syncTasks, taskCode } from '../lib/task-sync.mjs';

const file = 'board/tasks:tasks.jsonl';
const title = "验证中文、'、反斜线 \\ 和多分支";
async function fixture(t) {
  const x = await scratch(t);
  const { parent, project, path, git } = x;
  await writeFile(join(path, 'code'), 'one');
  git('add', 'code');
  git('commit','-qm','source');
  await writeFile(join(path, 'code'), 'two');
  git('add', 'code');
  await writeFile(join(path, 'local'), 'keep');
  const store = new Store(join(parent, 'desktop'));
  await store.update({ type: 'project.add', data: project });
  await store.update({ type: 'task.add', projectId: 1, data: { title, branches: ['main'] } });
  return { ...x, store, view: () => parseTasks(git('show',file)) };
}

test('每行一个任务，只保存非默认字段，拒绝无效行和重复编号', () => {
  const row = { id: 1, title, status: 'todo' };
  const data = JSON.stringify(row);
  assert.deepEqual(compact(parseTasks(data)[0]), row);
  for (const raw of [data + '\n' + data, 'null', '[1]', '{}', '{', JSON.stringify({ ...row, owner: 'A' }),
    JSON.stringify({ ...row, host: 'x' }), JSON.stringify({ ...row, status: 'xxx' })]) {
    assert.throws(() => parseTasks(raw), /tasks\.jsonl 第/);
  }
});

test('桌面与工程双向读写，保留代码分支、索引和未跟踪文件，提交只含任务文件', async t => {
  const { store, path, git, view, project } = await fixture(t);
  const before = [git('rev-parse','HEAD'), git('status','--porcelain'), git('write-tree')];
  let s = await linkProject(store, 1, { init: true });
  assert.equal(s.projects[0].taskHead, git('rev-parse','board/tasks'));
  assert.equal(git('ls-tree','--name-only','board/tasks'), 'tasks.jsonl');
  assert.equal(git('rev-list','--count','board/tasks'), '1');
  assert.equal(git('log','-1','--format=%an','board/tasks'),'Board Test');
  assert.equal(view()[0].title, title);
  assert.deepEqual((await inspect(project)).branches.map(b => b.name), ['main']);
  assert.doesNotMatch(git('show',file), /"version"|projectId|events|created|updated|owner|priority|host|path/);
  s = await store.update({ type: 'task.claim', id: 1, version: 1, data: { role: 'ai', owner: 'Codex' } });
  assert.equal(view()[0].owner, 'Codex');
  await store.update({ type: 'task.note', id: 1, note: '已核对\n证据' });
  assert.equal(view()[0].note, '已核对\n证据');
  await store.update({ type: 'task.add', projectId: 1, data: { title: '第二条', branches: ['topic/1'] } });
  assert.equal(view()[1].repoId, 2);
  s = await store.update({ type: 'task.archive', id: 2, version: 1 });
  assert.ok(view()[1].archived);
  assert.deepEqual((await syncTasks(store)).state, s);
  assert.deepEqual([git('rev-parse','HEAD'), git('status','--porcelain'), git('write-tree')], before);
  assert.equal(await readFile(join(path,'local'),'utf8'), 'keep');
  git('switch','-q','-c','topic/1');
  assert.equal((await syncTasks(store)).sources[1].count, 2);
  assert.equal(git('branch','--show-current'), 'topic/1');
});

test('AI 工作树占用、旧版本、无效文件均保护现场，外部修正后自动恢复', async t => {
  const { store, git, parent } = await fixture(t);
  const initial = await linkProject(store, 1, { init: true });
  const dir = join(parent, 'agent');
  const edit = { type: 'task.edit', id: 1, version: 1, data: { title: '覆盖' } };
  git('worktree','add','--quiet',dir,'board/tasks');
  await assert.rejects(() => store.update(edit), /工作树中编辑/);
  const write = async data => {
    await writeFile(join(dir,'tasks.jsonl'), data);
    git('-C', dir, 'commit', '-qm', 'agent: update', '--', 'tasks.jsonl');
  };
  const agent = { id: 1, title, status: 'review', result: '回归完成', commits: ['abcdef0'] };
  await write(JSON.stringify(agent) + '\n');
  await assert.rejects(() => store.update(edit), /已更新/);
  assert.deepEqual(await store.read(), initial);
  const { state } = await syncTasks(store);
  assert.equal(state.tasks[0].version, 2);
  assert.equal(state.tasks[0].status, 'review');
  await write('bad');
  const broken = await syncTasks(store);
  assert.match(broken.sources[1].error, /JSON/);
  assert.deepEqual(broken.state, state);
  await write(JSON.stringify({ ...agent, status:'done' }) + '\n' + JSON.stringify({ id: 11, title: '另一任务', status: 'todo' }) + '\n');
  git('worktree','remove',dir);
  const after = await syncTasks(store);
  assert.equal(after.state.tasks[0].status,'done');
  assert.equal(after.state.tasks[1].repoId,11);
  await assert.rejects(() => store.update(edit), /已被其他窗口/);
  const other = new Store(join(parent, 'other'));
  const restored = await other.update({ type: 'restore', revision: 0, data: after.state });
  assert.match((await syncTasks(other)).sources[1].error, /未授权/);
  await assert.rejects(() => other.update({ ...edit, version: restored.tasks[0].version }), /未授权/);
  await linkProject(other,1);
  assert.equal((await syncTasks(other)).sources[1].count,2);
});

test('SSH 任务代码以数据传输文本，验证机器，已有任务分支不能覆盖', async t => {
  const { store, git, path } = await fixture(t);
  const run = (machine, request) => {
    const script = taskCode({ machine, requests: [{ id: 1, path, ...request }] });
    assert.ok(!script.includes('process.exit(41)'));
    return JSON.parse(execFileSync(process.execPath, ['--input-type=module'],
      { input: script, encoding:'utf8' }).trim().slice('BOARD_REPLY='.length));
  };
  assert.equal(run('not-the-host',{ mode:'create', body:'' }).status, 403);
  const source = run(hostname(), { mode: 'create', body: JSON.stringify({ id: 1, title: "x';process.exit(41);//", status: 'todo' }) + '\n' });
  assert.ok(source.result[1].head, source.result[1].error);
  const before = git('rev-parse','board/tasks');
  await assert.rejects(() => linkProject(store, 1, { init: true }), /已有任务分支/);
  assert.equal(git('rev-parse','board/tasks'), before);
  assert.equal(parseTasks(run(hostname(), { mode:'read' }).result[1].body)[0].title, "x';process.exit(41);//");
});

test('离线时显示缓存且拒绝写入，重连后仍以工程为准', async t => {
  const { store, path, parent } = await fixture(t);
  const before = await linkProject(store,1,{init:true});
  const away = join(parent,'离线');
  await rename(path,away);
  const failed = await syncTasks(store);
  assert.ok(failed.sources[1].error);
  assert.deepEqual(failed.state, before);
  await assert.rejects(() => store.update({ type:'task.edit', id:1, version:1, data:{title:'不应写入'} }));
  assert.deepEqual(await store.read(),before);
  await rename(away,path);
  assert.equal((await syncTasks(store)).sources[1].head,before.projects[0].taskHead);
});

test('独立命令行同步、领取、提交和验收均写入工程，保留接入前最新留言', async t => {
  const { store, git, view } = await fixture(t);
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [join(ROOT,'board.mjs'),...args,'--json'],
    { windowsHide:true, encoding:'utf8', env:{...process.env,BOARD_DATA:store.dir} }));
  await store.update({ type:'task.note', id:1, note:'交接前说明' });
  const project = cli('link','--project','1','--init');
  assert.equal(project.taskHead,git('rev-parse','board/tasks'));
  assert.equal(view()[0].note,'交接前说明');
  const [task] = cli('list','--project','1');
  const claimed = cli('take','1','--as','Codex','--version',String(task.version));
  assert.equal(view()[0].owner,'Codex');
  const submitted = cli('submit','1','--result','回归通过','--version',String(claimed.version));
  assert.equal(view()[0].status,'review');
  cli('approve','1','--text','复核通过','--version',String(submitted.version));
  assert.equal(view()[0].status,'done');
  assert.equal(view()[0].note,'复核通过');
  assert.equal(cli('sync')[1].head,git('rev-parse','board/tasks'));
  assert.equal(git('rev-list','--count','board/tasks'),'4');
});

test('使用本地 Git bundle 在空看板重建项目，多个工程各自的 id 不会串单', async t => {
  const { store, parent, git, path } = await fixture(t);
  await linkProject(store,1,{init:true});
  await store.update({type:'task.note',id:1,note:'实际交接记录'});
  const bundle = join(parent,'工程.bundle'), copy = join(parent,'迁移后');
  git('bundle','create',bundle,'--branches');
  git('clone','-q','-b','main',bundle,copy);
  git('-C',copy,'branch','--no-track','board/tasks','origin/board/tasks');
  git('-C',copy,'config','user.useConfigOnly','true');
  git('-C',copy,'config','user.email','');
  const fresh = new Store(join(parent,'新看板'));
  for (const [i,root] of [copy,path].entries()) {
    await fresh.update({type:'project.add',data:{name:'工程'+i,path:root}});
    await linkProject(fresh,i+1);
  }
  const { state } = await syncTasks(fresh);
  assert.deepEqual(state.tasks.map(t=>[t.id,t.projectId,t.repoId]),[[1,1,1],[2,2,1]]);
  assert.ok(state.tasks.every(t=>t.note==='实际交接记录'));
  await fresh.update({type:'task.edit',id:1,version:1,data:{title:'副本当前任务'}});
  assert.equal(JSON.parse(git('-C',copy,'show',file)).title,'副本当前任务');
  assert.equal(git('-C',copy,'log','-1','--format=%an','board/tasks'),'Engineering Board');
  assert.equal(git('-C',copy,'config','--local','user.email'),'');
  assert.equal(JSON.parse(git('show',file)).title,title);
  assert.equal(git('-C',copy,'branch','--show-current'),'main');
});
