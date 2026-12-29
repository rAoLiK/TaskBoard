import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { writeFile, readFile, rename, readdir } from 'node:fs/promises';
import { scratch } from './fixture.mjs';
import { ROOT, Store } from '../lib/store.mjs';
import { inspect } from '../lib/git.mjs';
import { commitTasks, compact, linkProject, parseTasks, syncTasks, taskCode } from '../lib/task-sync.mjs';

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
  const assigned = { ...row, role:'ai', owner:'Codex' };
  assert.deepEqual(compact(parseTasks(JSON.stringify(assigned))[0]), assigned);
  const configured = { ...assigned, model:'custom/model', effort:'medium' };
  assert.deepEqual(compact(parseTasks(JSON.stringify(configured))[0]), configured);
  for (const raw of [data + '\n' + data, 'null', '[1]', '{}', '{', JSON.stringify({ ...row, owner: 'A' }),
    JSON.stringify({ ...row, host: 'x' }), JSON.stringify({ ...row, status: 'xxx' })]) {
    assert.throws(() => parseTasks(raw), /tasks\.jsonl 第/);
  }
});

test('工程写回人工账号时只清空 AI 名称，保留交付、归档、人工与其他工具', async t => {
  const { store, git, parent } = await fixture(t);
  await writeFile(join(store.dir, 'human-owners.json'), '["Alex.Chen"]');
  await linkProject(store, 1, { init: true });
  const dir = join(parent, 'source');
  git('worktree','add','--quiet',dir,'board/tasks');
  const task = { id: 1, title, status: 'review', result: '验证完成', role: 'ai', owner: 'ALEX.CHEN' };
  const rows = [task, { ...task, id:2, archived:true }, { ...task, id:3, role:'human' },
    { ...task, id:4, owner:'专用助手' }];
  await writeFile(join(dir,'tasks.jsonl'), rows.map(row=>JSON.stringify(row)).join('\n') + '\n');
  git('-C',dir,'commit','-qm','external task update','--','tasks.jsonl');
  git('worktree','remove',dir);
  const head = git('rev-parse','board/tasks');
  const { state } = await syncTasks(store);
  assert.deepEqual(state.tasks.map(row=>[row.role,row.owner]), [
    ['ai',''], ['ai',''], ['human','ALEX.CHEN'], ['ai','专用助手']
  ]);
  assert.equal(state.tasks[1].archived, true);
  assert.ok(state.tasks.every(row=>row.status === 'review' && row.result === '验证完成'));
  assert.ok(!state.events.some(e => e.summary.includes('AI · ALEX.CHEN')));
  assert.deepEqual((await syncTasks(store)).state, state);
  assert.equal(git('rev-parse','board/tasks'), head);
  const backup = structuredClone(state);
  backup.tasks[0].owner = 'alex.chen';
  const restored = await store.update({type:'restore',revision:state.revision,data:backup});
  assert.equal(restored.tasks[0].owner, '');
  assert.equal(restored.tasks[2].owner, 'ALEX.CHEN');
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

test('批量写入及永久删除每次仅更新一次任务分支，清空后重新接入无旧任务', async t => {
  const { store, git, view, project } = await fixture(t);
  const before = [git('rev-parse','HEAD'), git('status','--porcelain'), git('write-tree')];
  await store.update({type:'task.add',projectId:1,data:{title:'另一条任务'}});
  await store.update({type:'task.add',projectId:1,data:{title:'历史任务'}});
  await store.update({type:'task.archive',id:3,version:1});
  const first = await linkProject(store,1,{init:true});
  const initialHead = first.projects[0].taskHead;
  const items = state => state.tasks.slice(0,2).map(({id,version})=>({id,version}));
  const changed = await store.update({type:'task.batch',items:items(first),op:'edit',data:{priority:'P0',role:'ai',owner:'Codex'}});
  assert.equal(git('rev-list','--count','board/tasks'),'2');
  assert.deepEqual(view().map(t=>t.priority),['P0','P0','P2']);
  const remove = {type:'task.batch',op:'delete',items:items(changed)};
  await assert.rejects(()=>store.update({...remove,items:items(first)}),e=>e.status===409);
  const remaining = await store.update(remove);
  assert.equal(git('rev-list','--count','board/tasks'),'3');
  assert.deepEqual(view().map(t=>t.repoId),[3]);
  assert.ok(remaining.events.every(e=>!e.taskId || e.taskId===3));
  assert.deepEqual((await syncTasks(store)).state,remaining);
  assert.doesNotMatch(git('log','-1','--format=%s','board/tasks'), /另一条任务|验证中文/);
  const archived = await store.update({type:'project.archive',id:1,version:remaining.projects[0].version});
  const cache = join(store.dir,'git-cache.json');
  await writeFile(cache,JSON.stringify({1:{name:project.name},2:{info:'keep'}}));
  const clean = await store.update({type:'project.delete',id:1,version:archived.projects[0].version,revision:archived.revision});
  assert.deepEqual(clean.projects,[]);
  assert.deepEqual(clean.tasks,[]);
  assert.deepEqual(clean.events,[]);
  assert.deepEqual(JSON.parse(await readFile(join(store.dir,'task-access.json'),'utf8')),[]);
  assert.deepEqual(JSON.parse(await readFile(cache,'utf8')),{2:{info:'keep'}});
  assert.equal(git('show',file),'');
  assert.equal(git('rev-list','--count','board/tasks'),'4');
  assert.match(git('show',initialHead+':tasks.jsonl'),/历史任务/);
  for (const name of await readdir(store.backups)) {
    const saved = JSON.parse(await readFile(join(store.backups,name),'utf8'));
    assert.deepEqual([saved.projects,saved.tasks,saved.events],[[],[],[]]);
  }
  await store.update({type:'project.add',data:project});
  const relinked = await linkProject(store,2);
  assert.deepEqual(relinked.tasks,[]);
  assert.deepEqual([git('rev-parse','HEAD'), git('status','--porcelain'), git('write-tree')],before);
});

test('删除时保护被占用的工作树及自动备份，清理失败不提交 Git', async t => {
  const { store, git, parent } = await fixture(t);
  const s = await linkProject(store,1,{init:true});
  const before = git('rev-parse','board/tasks');
  const op = {type:'task.delete',id:1,version:1};
  const dir = join(parent,'work');
  git('worktree','add','--quiet',dir,'board/tasks');
  await assert.rejects(()=>store.update(op),/工作树中编辑/);
  assert.deepEqual(await store.read(),s);
  assert.ok((await readdir(store.backups)).every(name=>name.endsWith('.json')));
  const name = (await readdir(store.backups)).find(f=>f.startsWith('before-import-'));
  assert.equal(JSON.parse(await readFile(join(store.backups,name),'utf8')).tasks.length,1);
  git('worktree','remove',dir);
  await writeFile(join(store.backups,'daily-2000-01-01.json'),'bad');
  await assert.rejects(()=>store.update(op),/自动备份/);
  assert.deepEqual(await store.read(),s);
  assert.equal(git('rev-parse','board/tasks'),before);
});

test('已写入 Git 但没有收到响应时只能重试完全一致的删除，不能覆盖其他修改', async t => {
  const { store, git, view } = await fixture(t);
  await store.update({type:'task.add',projectId:1,data:{title:'保留'}});
  const s = await linkProject(store,1,{init:true});
  const head = await commitTasks(store,s.projects[0],[],[s.tasks[0]],false,false);
  await assert.rejects(()=>store.update({type:'task.delete',id:2,version:1}),e=>e.status===409);
  await assert.rejects(()=>store.update({type:'project.delete',id:1,version:s.projects[0].version,revision:s.revision}),
    e=>e.status===409);
  assert.deepEqual(await store.read(),s);
  const done = await store.update({type:'task.delete',id:1,version:1});
  assert.equal(done.projects[0].taskHead,head);
  assert.equal(git('rev-list','--count','board/tasks'),'2');
  assert.deepEqual(view().map(t=>t.title),['保留']);
  assert.deepEqual((await syncTasks(store)).state,done);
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
  const claimed = cli('take','1','--as','Codex','--version',String(task.version),'--model','gpt-6.2-sol','--effort','high');
  assert.equal(view()[0].owner,'Codex');
  assert.deepEqual([claimed.model,claimed.effort],['gpt-6.2-sol','high']);
  const reported = cli('update','1','--as','Codex','--progress','单测通过，开始回归','--version',String(claimed.version));
  assert.equal(view()[0].progress,'单测通过，开始回归');
  assert.equal(view()[0].note,'交接前说明');
  assert.equal((await store.read()).events.at(-1).note,reported.progress);
  const submitted = cli('submit','1','--result','回归通过','--version',String(reported.version));
  assert.equal(view()[0].status,'review');
  assert.equal(view()[0].progress,'');
  assert.deepEqual([view()[0].model,view()[0].effort],['gpt-6.2-sol','high']);
  cli('approve','1','--text','复核通过','--version',String(submitted.version));
  assert.equal(view()[0].status,'done');
  assert.equal(view()[0].note,'复核通过');
  assert.equal(cli('sync')[1].head,git('rev-parse','board/tasks'));
  assert.equal(git('rev-list','--count','board/tasks'),'5');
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
