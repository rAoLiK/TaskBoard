import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { agentCode, createRunner } from '../lib/agents.mjs';
import { streamEntry } from '../lib/connections.mjs';
import { agentArgs, agentEvent, readReport } from '../lib/agent-worker.mjs';
import { Store } from '../lib/store.mjs';
import { linkProject, installWorktreeEntries } from '../lib/task-sync.mjs';
import { comparison, inspectOne } from '../lib/connections.mjs';
import text from '../web/handoff.js';
import { createApp, listen } from '../lib/server.mjs';
import { scratch, testAgent } from './fixture.mjs';

async function fixture(t, options = testAgent(), fields = {}) {
  const repo = await scratch(t);
  const { parent, path, git } = repo;
  await writeFile(join(path, 'file.txt'), 'original');
  git('add', '.');
  git('commit', '-qm', 'initial');
  git('branch', 'feat/rtl');
  const store = new Store(join(parent, 'data'));
  await store.update({ type: 'project.add', data: { name: '试验', path, base: 'main', guide: '工程验证入口' } });
  const task = { title: '验证工作树', role: 'ai', owner: 'Codex', branches: ['main'],
    checks: [{ text: '人工复核', done: false }], ...fields };
  await store.update({ type: 'task.add', projectId: 1, data: task });
  const agentOptions = { ...options, worktreeDir: join(parent, 'worktrees') };
  const runner = createRunner(store, agentOptions);
  t.after(() => runner.close());
  const current = async () => (await store.read()).tasks[0];
  const prepare = async (id = 1) => {
    const state = await store.read();
    return runner.prepare({ id, version: state.tasks.find(item => item.id === id).version, projectVersion: state.projects[0].version });
  };
  return { ...repo, store, runner, prepare, current, agentOptions, task };
}

async function until(predicate) {
  const start = Date.now();
  while (!await predicate()) {
    if (Date.now() - start > 15000) throw new Error('等待执行状态超时');
    await delay(50);
  }
}

test('会话报告按工程编号逐项清洗，顺序无关，任何缺项、重复或非法结果均拒收整份', () => {
  const first = { id:11, status:'review', result:'  已完成\x00检查  ', artifacts:'a'.repeat(8001) };
  const second = { id:29, status:'blocked', result:'缺少权限 Bearer sample', artifacts:'' };
  const read = data => readReport(JSON.stringify(data), { sessionTaskIds:[11,29] });
  assert.deepEqual(read({tasks:[second,first]}), {tasks:[
    { ...first, result:'已完成检查', artifacts:'a'.repeat(8000) },
    { ...second, result:'缺少权限 [已隐藏]' }
  ]});
  for (const bad of [first, {}, {tasks:[first]}, {tasks:[first,second,second]}, {tasks:[first,null]},
    ...[{id:11},{id:42},{id:'29'},{status:'done'},{result:'\x00'},{result:3},{artifacts:[]},{extra:true}]
      .map(change => ({tasks:[first,{...second,...change}]}))]) {
    assert.throws(() => read(bad), e=>e.status===409);
  }
});

test('同一开发分支的会话只执行一次，逆序回报会分别提交验收和记录阻塞', async t => {
  const script = String.raw`
    const fs = require('node:fs');
    const prompt = fs.readFileSync(0,'utf8');
    const { tasks } = JSON.parse(prompt.split('\n').find(line=>line.startsWith('{"project"')));
    fs.appendFileSync('calls.jsonl', JSON.stringify(tasks.map(t=>t.id)) + '\n');
    const reports = tasks.reverse().map(({id}) => id === 1
      ? {id,status:'review',result:'完成接口验证',artifacts:'check.txt'}
      : {id,status:'blocked',result:'缺少样本',artifacts:''});
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify({tasks:reports})}}));
    console.log(JSON.stringify({type:'turn.completed'}));
  `;
  const { store, path, runner, git, task } = await fixture(t,
    { command:[process.execPath,'-e',script,'--'] }, { session:'联调' });
  // Place desktop task 2 in a different project. Project-local task 2 is desktop task 3.
  await store.update({type:'project.add',data:{name:'另一个工程'}});
  await store.update({type:'task.add',projectId:2,data:{...task,title:'无关任务'}});
  await store.update({type:'task.add',projectId:1,data:{...task,title:'检查样本',branches:['feat/rtl']}});
  const prepare = async () => {
    const state = await store.read();
    return runner.prepareSession({
      items:[1,3].map(id=>({id,version:state.tasks.find(t=>t.id===id).version})),
      projectVersion:state.projects[0].version,agent:'Codex',model:'',effort:''
    });
  };
  await assert.rejects(prepare(),/分支/);
  await store.update({type:'task.edit',id:3,version:1,data:{branches:['main']}});
  await linkProject(store,1,{init:true});
  const before = await store.read();
  const plan = await prepare();
  const { runs } = await runner.startSession({key:plan.key,model:'',effort:''});
  assert.deepEqual(Object.keys(runs),['1','3']);
  await until(() => !Object.keys(runner.list()).length);
  assert.equal((await readFile(join(path,'calls.jsonl'),'utf8')).trim(),'[1,2]');
  const state = await store.read();
  const get = id => state.tasks.find(t=>t.id===id);
  assert.deepEqual([get(1).status,get(1).result,get(1).artifacts],['review','完成接口验证','check.txt']);
  assert.equal(get(3).status,'doing');
  assert.match(get(3).blocked,/缺少样本/);
  assert.deepEqual(get(2),before.tasks.find(t=>t.id===2));
  const rows = git('show','board/tasks:tasks.jsonl').split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(rows.map(row=>[row.id,row.status]),[[1,'review'],[2,'doing']]);
});

test('未指定模型或思考等级时不传相应参数，三个工具的参数各自独立', () => {
  for (const agent of ['Codex','Claude','Antigravity']) {
    const args = agentArgs({ agent });
    assert.equal(args.includes('features.prefer_mxc=true'),process.platform === 'win32' && agent === 'Codex');
    if (agent === 'Codex') assert.equal(args[args.indexOf('--sandbox')+1],'workspace-write');
    assert.doesNotMatch(args.join(' '), /--model|--effort|model_reasoning_effort/);
    const suffix = agent === 'Codex' ? ['-'] : [];
    const prefix = agent === 'Codex' ? args.slice(0,-1) : args;
    const level = agent === 'Codex' ? ['-c','model_reasoning_effort="high"'] : ['--effort','high'];
    assert.deepEqual(agentArgs({ agent, model:'custom' }), [...prefix,'--model','custom',...suffix]);
    assert.deepEqual(agentArgs({ agent, effort:'high' }), [...prefix,...level,...suffix]);
    assert.deepEqual(agentArgs({ agent, model:'custom', effort:'high' }), [...prefix,'--model','custom',...level,...suffix]);
  }
});

test('Antigravity 识别工具阶段，兼容仅有 DONE 的步骤，同一步只计一次且不转发原文', () => {
  const seen = new Set();
  const event = (step_index, state, fields) => agentEvent('Antigravity', {
    event:'step_update', step_update:{conversation_id:'a', step_index, state, step_type:'tool', ...fields}
  }, seen);
  assert.deepEqual(event(0,'ACTIVE',{step_type:'user_input'}),{});
  assert.deepEqual(event(1,'ACTIVE',{step_type:'agent_response',text_delta:'private'}),{});
  assert.deepEqual(event(2,'DONE',{tool_name:'view_file'}),{stage:'检查工程'});
  assert.deepEqual(event(3,'ACTIVE',{tool_name:'write_to_file'}),{stage:'修改文件'});
  assert.deepEqual(event(3,'ACTIVE',{tool_name:'write_to_file'}),{});
  assert.deepEqual(event(3,'DONE',{tool_name:'write_to_file'}),{});
  assert.deepEqual(event(4,'DONE',{tool_info:{name:'multi_replace_file_content'}}),{stage:'修改文件'});
  assert.deepEqual(event(5,'DONE',{tool_info:{name:'run_command',parameters:{CommandLine:'npm test -- private'},
    output:'private'}}),{stage:'运行验证'});
  assert.deepEqual(event(6,'ACTIVE',{step_type:'checkpoint'}),{});
  assert.deepEqual(event(2,'ACTIVE',{conversation_id:'b',tool_name:'run_command'}),{stage:'执行命令'});
  assert.equal(seen.size,5);
});

test('并行任务按实际开发分支和工作树隔离配置，执行确认、交接和 Git 比较一致',async t=>{
  const {store,parent,path,git,runner,prepare,task} = await fixture(t,testAgent('write',1200),{branches:['main','feat/rtl']});
  const rtl = join(parent,'单独 RTL');
  git('worktree','add','-q',rtl,'feat/rtl');
  git('branch','stable');
  await store.update({type:'task.add',projectId:1,data:{...task,title:'对应 RTL 分支',branches:['feat/rtl','main']}});
  await store.update({type:'project.edit',id:1,version:1,data:{verify:'make default',overrides:[
    {scope:'branch',target:'main',guide:'仅限主线'},
    {scope:'branch',target:'feat/rtl',guide:'仅限 RTL',base:'feat/rtl',verify:'make branch'},
    {scope:'worktree',target:rtl,guide:'专属目录',base:'stable',verify:'make rtl'},
    {scope:'worktree',target:join(parent,'other'),guide:'无关目录'}
  ]}});
  await linkProject(store,1,{init:true});
  const state = await store.read(), p = state.projects[0], repo = await inspectOne(store,p);
  const content = text.details(state,state.tasks[1],{repo});
  assert.match(content,/比较基线　stable/);
  assert.match(content,/工程验证入口\n\n仅限 RTL\n\n专属目录/);
  assert.match(content,/make rtl/);
  assert.doesNotMatch(content,/仅限主线|无关目录|make branch/);
  assert.equal((await comparison(store,p,'feat/rtl')).base.name,'stable');
  assert.equal((await comparison(store,p,'feat/rtl','main')).base.name,'main');
  const main = await prepare(1), other = await prepare(2);
  assert.equal(main.settings.scope,'branch');
  assert.equal(other.settings.scope,'worktree');
  assert.equal(other.settings.base,'stable');
  await runner.start({key:main.key});
  await runner.start({key:other.key,settings:{guide:'篡改配置'}});
  await until(() => !Object.keys(runner.list()).length);
  const read = async folder => JSON.parse((await readFile(join(folder,'report.txt'),'utf8')).split('\n').find(line=>line.startsWith('{"project"')));
  const a = await read(path), b = await read(rtl);
  for (const [sent,plan] of [[a,main],[b,other]]) {
    assert.equal(sent.worktree,plan.cwd);
    for (const key of ['guide','base','verify']) assert.equal(sent[key],plan.settings[key]);
  }
  assert.deepEqual([a.guide,a.verify],['工程验证入口\n\n仅限主线','make default']);
  assert.deepEqual([b.guide,b.verify],['工程验证入口\n\n仅限 RTL\n\n专属目录','make rtl']);
  assert.deepEqual((await store.read()).tasks.map(t=>t.status),['review','review']);
  assert.doesNotMatch(git('show','board/tasks:tasks.jsonl'),/专属目录|make rtl|overrides/);
});

test('尚未检出的分支只继承项目和分支设置，确认后修改配置会阻止旧计划启动',async t=>{
  const {store,path,prepare,runner} = await fixture(t,testAgent(),{branches:['feat/rtl']});
  await store.update({type:'project.edit',id:1,version:1,data:{overrides:[
    {scope:'worktree',target:path,guide:'主目录'},
    {scope:'branch',target:'feat/rtl',guide:'自有约定',mode:'replace',base:'removed'}
  ]}});
  const plan = await prepare();
  assert.ok(plan.create);
  assert.deepEqual(plan.settings,{base:'main',missingBase:'removed',guide:'自有约定',verify:'',scope:'branch'});
  await store.update({type:'project.edit',id:1,version:2,data:{overrides:[]}});
  await assert.rejects(runner.start({key:plan.key}),e=>e.status===409);
  assert.equal((await prepare()).settings.scope,'project');
});

test('首次使用未检出的开发分支创建独立工作树，工程任务写回 review，保留主工作区与人工验收项', async t => {
  const { store, path, git, prepare, runner, current } = await fixture(t, testAgent('write', 500),
    { branches: ['feat/rtl','main'], model:'gpt-6.2-sol', effort:'high', description: '测试引号"; echo $PATH | & <>' });
  await linkProject(store, 1, { init: true });
  await installWorktreeEntries(store,1);
  await writeFile(join(path, 'file.txt'), '人工改动');
  const source = () => JSON.parse(git('show','board/tasks:tasks.jsonl'));
  const plan = await prepare();
  assert.equal(plan.create, true);
  assert.notEqual(plan.cwd, path);
  assert.equal(plan.branch, 'feat/rtl');
  assert.equal(plan.dirty, 0);
  assert.equal(source().status, 'todo');
  assert.deepEqual([plan.model,plan.effort],['gpt-6.2-sol','high']);
  const result = await runner.start({ key: plan.key, command: ['INVALID'], cwd: path, model:'other', effort:'low' });
  assert.equal(result.state.tasks[0].status, 'doing');
  assert.equal(source().status, 'doing');
  await until(() => runner.list()[1]?.steps === 1);
  assert.equal(runner.list()[1].stage, '执行命令');
  await until(() => !runner.list()[1]);
  const task = await current();
  assert.equal(task.status, 'review', task.blocked);
  assert.equal(task.checks[0].done, false);
  assert.equal(task.artifacts, 'report.txt');
  assert.equal(source().result, task.result);
  assert.equal(source().status, 'review');
  assert.deepEqual([source().model,source().effort],['gpt-6.2-sol','high']);
  assert.deepEqual(JSON.parse(await readFile(join(plan.cwd,'args.json'),'utf8')).slice(-5),
    ['--model','gpt-6.2-sol','-c','model_reasoning_effort="high"','-']);
  assert.doesNotMatch(JSON.stringify(await store.read()), /private command|private reasoning/);
  const content = await readFile(join(plan.cwd,'report.txt'), 'utf8');
  assert.match(content, /工程验证入口/);
  assert.match(content, /refs\/board\/guide:TASKS\.md/);
  assert.match(content, /"priority":"P2"/);
  assert.match(content, /feat\/rtl/);
  assert.match(content, /人工复核/);
  assert.match(content, /\$PATH/);
  assert.equal(git('-C',plan.cwd,'branch','--show-current'), 'feat/rtl');
  assert.match(await readFile(join(plan.cwd,'AGENTS.md'),'utf8'),/git show refs\/board\/guide:TASKS\.md/);
  assert.match(await readFile(join(plan.cwd,'CLAUDE.md'),'utf8'),/@AGENTS\.md/);
  assert.equal(git('branch','--show-current'), 'main');
  assert.equal(await readFile(join(path,'file.txt'),'utf8'), '人工改动');
  await assert.rejects(prepare(), /未阻塞/);
  await store.update({ type: 'task.return', id: 1, version: task.version, note: '补充复测' });
  const again = await prepare();
  assert.equal(again.cwd, plan.cwd);
  assert.equal(again.create, false);
  assert.ok(again.dirty > 0);
  await assert.rejects(runner.start({ key: again.key }), /已有改动/);
  await runner.start({ key: again.key, allowDirty: true });
  await until(() => !runner.list()[1]);
  assert.match(await readFile(join(plan.cwd,'report.txt'), 'utf8'), /补充复测/);
});

test('任务分支、远端跟踪分支、错误指派、归档及过期确认均无法启动', async t => {
  const { store, runner, prepare, current, git } = await fixture(t);
  git('update-ref','refs/remotes/origin/other',git('rev-parse','main'));
  const edit = async data => store.update({ type:'task.edit', id:1, version:(await current()).version, data });
  for (const branches of [[],['board/tasks'], ['missing'], ['origin/other']]) {
    await edit({ branches });
    await assert.rejects(prepare(), /分支/);
  }
  await edit({ role:'human', branches:['main'] });
  await assert.rejects(prepare(), /分配/);
  await edit({ role:'ai', owner:'custom;echo' });
  await assert.rejects(prepare(), /请选择/);
  await edit({ owner:'', blocked:'待输入' });
  await assert.rejects(prepare(), /未阻塞/);
  await edit({ blocked:'' });
  const plan = await prepare();
  assert.equal(plan.agent, 'Codex');
  await edit({ title:'其他窗口的修改' });
  await assert.rejects(runner.start({ key:plan.key }), /已更新/);
  await store.update({type:'project.archive',id:1,version:1});
  await assert.rejects(prepare(), /未归档/);
  assert.deepEqual(runner.list(), {});
  assert.equal((await current()).status, 'todo');
});

test('执行受阻后改派不会自动开跑，解除阻塞后才可用新工具继续', async t=>{
  const { store, runner, prepare, current } = await fixture(t,testAgent('blocked'),{model:'old-model',effort:'high'});
  await runner.start({key:(await prepare()).key});
  await until(()=>!runner.list()[1]);
  const blocked = await current();
  assert.equal(blocked.runState,'paused');
  assert.equal(blocked.blocked,'需要测试样本');
  await store.update({type:'task.edit',id:1,version:blocked.version,actor:'人工',data:{owner:'Antigravity'}});
  assert.equal((await current()).runState,'paused');
  assert.equal((await current()).model,'');
  await assert.rejects(prepare(),/未阻塞/);
  await store.update({type:'task.edit',id:1,version:(await current()).version,actor:'AI · Codex',data:{blocked:''}});
  const plan = await prepare();
  assert.equal(plan.agent,'Antigravity');
  assert.equal(plan.effort,'');
  assert.deepEqual(runner.list(),{});
  assert.ok((await store.read()).events.some(e=>e.note.includes('需要测试样本')));
});

test('独立会话认领后不能重复启动，旧确认和重新打开服务均不能绕过', async t=>{
  const { store, runner, prepare, current, agentOptions } = await fixture(t);
  const plan = await prepare();
  await store.update({ type:'task.claim', id:1, version:1, data:{owner:'Codex'} });
  await assert.rejects(runner.start({key:plan.key}),e=>e.status===409);
  await assert.rejects(prepare(),/不能重复启动/);
  await store.update({ type:'task.edit', id:1, version:2, data:{progress:'已完成检查'} });
  const other = createRunner(store,agentOptions);
  await assert.rejects(other.prepare({id:1,version:3,projectVersion:1}),e=>e.status===409);
  assert.deepEqual(runner.list(),{});
  await store.update({type:'task.edit',id:1,version:3,data:{status:'todo'}});
  assert.equal((await current()).progress,'');
  assert.ok((await prepare()).key);
});

test('HTTP 确认只能使用一次，执行期间阻止同分支并发和批量删除，可停止而不交付', async t => {
  const { store, task, agentOptions, current } = await fixture(t, testAgent('review', 30000));
  await store.update({ type:'task.add', projectId:1, data:{...task,title:'第二项'} });
  const server = createApp(store, { agentOptions });
  const url = await listen(server, 0);
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const { token } = await (await fetch(url + '/api/state')).json();
  const api = (path, data, auth = token) => fetch(url + '/api/' + path, { method:data ? 'POST' : 'GET',
    headers: { 'X-Board-Token':auth,'Content-Type':'application/json' }, body:JSON.stringify(data) });
  const input = { id:1,version:1,projectVersion:1 };
  assert.equal((await api('run/plan', input, 'bad')).status, 403);
  const { key } = await (await api('run/plan', input)).json();
  const start = await api('run/start', { key });
  assert.equal(start.status, 202);
  const { runs } = await start.json();
  assert.equal((await api('run/start', { key })).status,409);
  assert.equal((await api('run/plan', {...input,id:2})).status,409);
  assert.equal((await api('action', { type:'task.batch', op:'delete', items:[{id:1,version:2}] })).status,409);
  assert.equal((await api('action', { type:'project.archive', id:1,version:1 })).status,409);
  const status = async () => (await (await api('revision')).json()).runs[1];
  await until(async () => (await status())?.steps === 1);
  assert.equal((await api('run/stop', { id:1,runId:'other' })).status,409);
  assert.equal((await api('run/stop', { id:1,runId:runs[1].id })).status,200);
  await until(async () => !(await status()));
  assert.equal((await current()).status,'doing');
  assert.equal((await current()).result,'');
  assert.match((await store.read()).events.at(-1).note,/手动停止/);
  assert.equal((await current()).runState,'paused');
  assert.equal((await api('run/plan',{...input,version:(await current()).version})).status,200);
});

test('CLI 失败、阻塞或缺少正式报告均不提交验收，三个工具的成功报告一致', async t => {
  for (const [mode, owner, expected] of [['error','Codex',/重新登录/],['blocked','Claude',/需要测试样本/],
    ['malformed','Codex',/未返回有效/],['review','Claude',null],['review','Antigravity',null]]) {
    const { runner, prepare, current, store } = await fixture(t,testAgent(mode),{owner});
    await runner.start({key:(await prepare()).key});
    await until(() => !runner.list()[1]);
    const task = await current();
    if (expected) {
      assert.match(task.blocked,expected);
      assert.equal(task.status,'doing');
    } else assert.equal(task.status,'review',task.blocked);
    const state = await store.read();
    if (owner === 'Antigravity') assert.match(state.events.at(-1).note,/已提交验收 · main · 2 步/);
    assert.doesNotMatch(JSON.stringify(state),/private stderr|private tool output/);
  }
  assert.deepEqual(agentEvent('Codex',{type:'turn.failed'}),{failed:true});
  assert.equal(agentEvent('Claude',{type:'result',subtype:'success',is_error:true}).complete,false);
  assert.equal(agentEvent('Antigravity',{event:'result',result:{status:'FAILURE'}}).complete,false);
});

test('执行时任务被外部修改，保留新版本，报告转入本机协作记录',async t=>{
  const { runner, prepare, store, current } = await fixture(t,testAgent('review',800));
  await runner.start({key:(await prepare()).key});
  await store.update({type:'task.edit',id:1,version:2,data:{title:'已更改',result:'人工保存'}});
  await until(()=>!runner.list()[1]);
  const task = await current();
  assert.equal(task.status,'doing');
  assert.equal(task.result,'人工保存');
  const event = (await store.read()).events.at(-1);
  assert.equal(event.kind,'task.run.conflict');
  assert.match(event.note,/npm test/);
});

test('确认时工作树有变化则阻止进程，超时也不会进入验收', async t => {
  const { runner, prepare, current, path, git } = await fixture(t, testAgent('write'));
  const plan = await prepare();
  await writeFile(join(path, 'manual.txt'), '人工改动');
  await runner.start({ key:plan.key });
  await until(() => !runner.list()[1]);
  assert.match((await current()).blocked, /工作树已变化/);
  assert.equal(git('status','--porcelain'), '?? manual.txt');
  const next = await fixture(t, { ...testAgent('review', 60000), timeout: 100 });
  await next.runner.start({ key:(await next.prepare()).key });
  await until(() => !next.runner.list()[1]);
  assert.equal((await next.current()).status, 'doing');
  assert.match((await next.store.read()).events.at(-1).note, /超时/);
});

test('服务器脚本校验主机，输入数据不能变成代码', () => {
  const script = agentCode({agent:'Codex', machine:'invalid/test', path:"'; process.exit(41); //"});
  assert.ok(!script.includes('exit(41)'));
  const out = execFileSync(process.execPath,['--input-type=module'],{input:script,encoding:'utf8'});
  assert.match(out,/执行主机不匹配/);
  const stream = execFileSync(process.execPath,['-e',streamEntry],{
    input: Buffer.from(script).toString('base64') + '\n', encoding:'utf8',timeout:5000
  });
  assert.match(stream,/执行主机不匹配/);
  const stop = `if (!globalThis.boardSignal.aborted) await new Promise(resolve =>
    globalThis.boardSignal.addEventListener("abort", resolve)); console.log("stopped")`;
  assert.equal(execFileSync(process.execPath,['-e',streamEntry],{
    input:Buffer.from(stop).toString('base64') + '\n', encoding:'utf8',timeout:5000
  }).trim(),'stopped');
});
