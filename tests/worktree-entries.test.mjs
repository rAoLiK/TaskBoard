import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { installWorktreeEntries, linkProject, syncTasks } from '../lib/task-sync.mjs';
import { scratch } from './fixture.mjs';

async function fixture(t) {
  const repo = await scratch(t);
  const { parent, path, git, project } = repo;
  await writeFile(join(path,'file.txt'),'base\n');
  git('add','file.txt');
  git('commit','-qm','Initial revision');
  const store = new Store(join(parent,'data'));
  await store.update({type:'project.add',data:project});
  await store.update({type:'task.add',projectId:1,data:{title:'保留任务分支'}});
  const state = await linkProject(store,1,{init:true});
  return {...repo,store,state};
}

async function checkEntries(dir) {
  assert.match(await readFile(join(dir,'AGENTS.md'),'utf8'),/git show refs\/board\/guide:TASKS\.md/);
  assert.match(await readFile(join(dir,'CLAUDE.md'),'utf8'),/@AGENTS\.md/);
}

test('工作树入口覆盖已检出分支和分离 HEAD，新树即时补齐，跳过钩子时由同步补齐', async t=>{
  const { parent,path,git,store } = await fixture(t);
  const existing = join(parent,'已有工作树'), detached = join(parent,'分离 HEAD');
  const custom = join(parent,'自定义约定'), tasks = join(parent,'工程任务');
  const future = join(parent,'手动创建'), deferred = join(parent,'禁用 hook');
  git('worktree','add','-q','-b','existing',existing,'main');
  git('worktree','add','-q','--detach',detached,'main');
  git('worktree','add','-q','-b','custom',custom,'main');
  const originals = {'AGENTS.md':'本项目原有维护规范\n','CLAUDE.md':'原有 Claude 约定\n'};
  for (const [file,text] of Object.entries(originals)) await writeFile(join(custom,file),text);
  git('-C',custom,'add','AGENTS.md','CLAUDE.md');
  git('-C',custom,'commit','-qm','Existing project instructions');
  git('branch','future','main');
  git('branch','deferred','main');
  const heads = () => git('for-each-ref','--format=%(refname) %(objectname)','refs/heads/');
  const before = heads();
  await installWorktreeEntries(store,1);
  for (const dir of [path,existing,detached]) await checkEntries(dir);
  assert.equal(heads(),before);

  git('worktree','add','-q',future,'future');
  await checkEntries(future);
  git('worktree','add','-q',tasks,'board/tasks');
  assert.deepEqual((await readdir(tasks)).sort(),['.git','tasks.jsonl']);
  git('-c','core.hooksPath='+(process.platform==='win32'?'NUL':'/dev/null'),'worktree','add','-q',deferred,'deferred');
  await assert.rejects(readFile(join(deferred,'AGENTS.md')),{code:'ENOENT'});
  const { sources } = await syncTasks(store);
  assert.equal(sources[1].error,undefined);
  assert.equal(sources[1].guideError,undefined);
  await checkEntries(deferred);
  assert.deepEqual((await readdir(tasks)).sort(),['.git','tasks.jsonl']);
  for (const [file,text] of Object.entries(originals)) assert.equal(await readFile(join(custom,file),'utf8'),text);
  for (const dir of [path,existing,detached,custom,tasks,future,deferred]) {
    assert.equal(git('-C',dir,'status','--porcelain'),'',dir);
  }
  assert.equal(heads(),before);
});

test('工作树入口安装拒绝替换已有 post-checkout 钩子', async t=>{
  const { path,git,store } = await fixture(t);
  const hook = join(path,'.git','hooks','post-checkout');
  const original = '#!/bin/sh\n# existing project hook\nexit 0\n';
  await writeFile(hook,original,{mode:0o755});
  await assert.rejects(installWorktreeEntries(store,1),/post-checkout|钩子|hook/i);
  assert.equal(await readFile(hook,'utf8'),original);
  assert.equal(git('status','--porcelain'),'');
});

test('同一工作树从任务分支切回开发分支再返回，不遗留入口或修改分支', async t=>{
  const { parent,git,store } = await fixture(t);
  const tree = join(parent,'切换分支');
  git('branch','development','main');
  git('worktree','add','-q',tree,'board/tasks');
  const heads = () => git('for-each-ref','--format=%(refname) %(objectname)','refs/heads/');
  const before = heads();
  await installWorktreeEntries(store,1);
  assert.deepEqual((await readdir(tree)).sort(),['.git','tasks.jsonl']);
  git('-C',tree,'switch','-q','development');
  await checkEntries(tree);
  assert.equal(git('-C',tree,'status','--porcelain'),'');
  git('-C',tree,'switch','-q','board/tasks');
  assert.deepEqual((await readdir(tree)).sort(),['.git','tasks.jsonl']);
  assert.equal(git('-C',tree,'status','--porcelain'),'');
  assert.equal(heads(),before);
});

test('入口安装及同步保留已跟踪文件的删除和仅在索引中的新增文件', async t=>{
  const { path,parent,git,store } = await fixture(t);
  const other = join(parent,'索引中的文件');
  git('worktree','add','-q','-b','pending',other,'main');
  await writeFile(join(path,'AGENTS.md'),'已跟踪的约定\n');
  git('add','AGENTS.md');
  git('commit','-qm','Tracked instructions');
  git('rm','-q','AGENTS.md');
  await writeFile(join(other,'AGENTS.md'),'暂存但不在工作树中的约定\n');
  git('-C',other,'add','AGENTS.md');
  await unlink(join(other,'AGENTS.md'));
  const snapshot = () => [path,other].map(dir=>[
    git('-C',dir,'status','--porcelain'),git('-C',dir,'ls-files','--stage')
  ]);
  const before = snapshot();
  await installWorktreeEntries(store,1);
  await syncTasks(store);
  assert.deepEqual(snapshot(),before);
  for (const dir of [path,other]) await assert.rejects(readFile(join(dir,'AGENTS.md')),{code:'ENOENT'});
});

test('已有自定义 core.hooksPath 时拒绝安装并保留原配置', async t=>{
  const { path,git,store } = await fixture(t);
  git('config','core.hooksPath','.project-hooks');
  await assert.rejects(installWorktreeEntries(store,1),/hooksPath/);
  assert.equal(git('config','--get','core.hooksPath'),'.project-hooks');
  for (const folder of ['.git/hooks','.project-hooks']) {
    await assert.rejects(readFile(join(path,folder,'post-checkout')),{code:'ENOENT'});
  }
  assert.equal(git('status','--porcelain'),'');
});

test('归档工程拒绝安装工作树入口', async t=>{
  const { path,store,state } = await fixture(t);
  await store.update({type:'project.archive',id:1,version:state.projects[0].version});
  await assert.rejects(installWorktreeEntries(store,1),/归档|恢复/);
  await assert.rejects(readFile(join(path,'.git','hooks','post-checkout')),{code:'ENOENT'});
  await assert.rejects(readFile(join(path,'AGENTS.md')),{code:'ENOENT'});
});
