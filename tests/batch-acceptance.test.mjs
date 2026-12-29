import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner } from '../lib/agents.mjs';
import { Store } from '../lib/store.mjs';
import { linkProject } from '../lib/task-sync.mjs';
import { scratch, testAgent } from './fixture.mjs';

async function fixture(t, rows, { gated = false, agent } = {}) {
  const { parent, path, git } = await scratch(t);
  const file = join(path, 'file.txt');
  await writeFile(file, 'base\n');
  git('add', '.');
  git('commit', '-qm', 'initial');
  const store = new Store(join(parent, 'data'));
  await store.update({ type:'project.add', data:{ name:'批量验收', path } });
  for (const [i, row] of rows.entries()) {
    await store.update({ type:'task.add', projectId:1, data:{
      title:'核对文件内容 ' + (i + 1), status:'review', branches:['main'], role:'human',
      owner:'林禾', result:'已生成文件', artifacts:'file.txt', ...row
    } });
  }
  const runner = createRunner(store, agent ?? (gated ? testAgent('acceptance', 0, parent) : testAgent('acceptance', 400)));
  t.after(() => runner.close());
  const prepare = async () => {
    const { projects, tasks } = await store.read();
    const keys = [];
    for (const { id, version, status, projectId } of tasks) {
      const mode = status === 'review' ? 'acceptance' : undefined;
      const projectVersion = projects.find(p=>p.id === projectId).version;
      const plan = await runner.prepare({ id, version, projectVersion, mode, agent:'Codex' });
      keys.push(plan.key);
    }
    return keys;
  };
  const waitFor = async (ready, message) => {
    const deadline = Date.now() + 45000;
    while (!ready(runner.list())) {
      assert.ok(Date.now() < deadline, message);
      await delay(50);
    }
  };
  // Steps come from the mock CLI after it has actually read the checkout.
  const running = (...ids) => waitFor(runs => ids.every(id => runs[id]?.steps > 0 && !runs[id].finishing),
    '未同时启动验收会话 ' + ids.join(', '));
  const release = (...ids) => Promise.all(ids.map(id => writeFile(join(parent,'release-' + id),'')));
  const finish = async () => {
    await waitFor(runs => !Object.keys(runs).length, '批量验收未结束');
    return store.read();
  };
  return { store, runner, prepare, running, release, finish, file, git };
}

test('同一工程同分支可同时只读验收，待确认和通过的结论分别写回工程', async t => {
  const { store, runner, prepare, running, release, finish, git } = await fixture(t,
    [{ artifacts:'' }, { role:'ai', owner:'Claude' }], { gated:true });
  await linkProject(store, 1, { init:true });
  const keys = await prepare();
  const { runs, batchId } = await runner.startBatch({ keys });
  assert.ok(batchId);
  for (const run of [runs[1], runs[2]]) {
    assert.equal(run.queued, false);
    assert.equal(run.mode, 'acceptance');
    assert.equal(run.batchId, batchId);
    assert.equal(run.batchSize, 2);
  }
  await running(1,2);
  await release(1,2);
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t => [t.status, t.owner]), [['review','林禾'], ['done','Claude']]);
  assert.deepEqual(events.filter(e => e.actor === 'AI 验收 · Codex').map(e => [e.taskId, e.kind]).sort((a,b)=>a[0]-b[0]),
    [[1,'task.note'], [2,'task.approve']]);
  const rows = git('show','board/tasks:tasks.jsonl').split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.status), ['review','done']);
  assert.match(rows[0].note, /缺少可核对的报告/);
  assert.equal(git('status','--porcelain'), '');
  await assert.rejects(async () => runner.startBatch({ keys }));
});

test('默认并行三项，任一完成即补位，单独停止不影响其他会话，批次外仍互斥', async t => {
  const { runner, prepare, running, release, finish, store } = await fixture(t,
    [{}, {}, {}, {}, {}, { status:'todo', role:'ai', owner:'Codex' }], { gated:true });
  const keys = await prepare();
  const { runs } = await runner.startBatch({ keys:keys.slice(0,4) });
  assert.deepEqual(Object.values(runs).map(r=>r.queued), [false,false,false,true]);
  await running(1,2,3);
  assert.equal(runner.list()[4].queued, true);
  await assert.rejects(runner.startBatch({ keys:[keys[4]] }), e=>e.status===409);
  await assert.rejects(runner.start({ key:keys[5] }), e=>e.status===409);
  await release(2);
  await running(1,3,4);
  assert.equal((await store.read()).tasks[1].status, 'done');
  runner.stop({ id:3, runId:runs[3].id });
  await release(1,4);
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t=>t.status), ['done','done','review','done','review','todo']);
  assert.match(events.findLast(e=>e.taskId===3).note, /停止/);
});

test('非法并发数、重复凭据、混入开发任务或未确认工作树改动时整批不启动且保留确认', async t => {
  const { runner, prepare, finish, file } = await fixture(t, [{}, { status:'todo', role:'ai', owner:'Codex' }]);
  await writeFile(file, 'different\n');
  const [key, development] = await prepare();
  const override = {agent:'Pi',model:'provider/model',effort:'high'};
  for (const concurrency of [null, 0, -1, 1.5, 7, '2', true]) {
    await assert.rejects(runner.startBatch({ keys:[key], allowDirty:true, concurrency }));
    assert.deepEqual(runner.list(), {});
  }
  for (const request of [{ keys:[key,key], allowDirty:true }, { keys:[key,development], allowDirty:true }, { keys:[key] },
    {keys:[key],allowDirty:true,reviewOptions:override},
    {keys:[key],allowDirty:true,reviewOptions:{...override,agent:'Codex',model:'--flag'}}]) {
    await assert.rejects(async () => runner.startBatch(request));
    assert.deepEqual(runner.list(), {});
  }
  await assert.rejects(runner.start({ key:development, allowDirty:true, reviewOptions:{...override,agent:'Codex'} }));
  assert.deepEqual(runner.list(), {});
  await runner.startBatch({ keys:[key], allowDirty:true, concurrency:6 });
  assert.deepEqual((await finish()).tasks.map(t => t.status), ['doing','todo']);
});

test('两项并行时跳过已取消或版本冲突的排队任务，继续验收后续任务', async t => {
  const { runner, prepare, running, release, finish, store } = await fixture(t, [{}, {}, {}, {}, {}], { gated:true });
  const { runs } = await runner.startBatch({ keys:await prepare(), concurrency:2 });
  assert.deepEqual(Object.values(runs).map(r=>r.queued), [false,false,true,true,true]);
  await running(1,2);
  runner.stop({ id:3, runId:runs[3].id });
  await store.update({ type:'task.edit', id:4, version:1, data:{ result:'已替换为新的交付内容' } });
  await release(1);
  await running(2,5);
  await release(2,5);
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t => t.status), ['done','done','review','review','done']);
  assert.equal(tasks[2].version, 1);
  assert.equal(tasks[3].result, '已替换为新的交付内容');
  assert.equal(tasks[3].version, 2);
  assert.equal(events.findLast(e=>e.taskId===4).kind,'task.run.conflict');
});

test('停止整批会停止全部并行验收，排队任务保持原状', async t => {
  const { runner, prepare, running, finish } = await fixture(t, [{}, {}, {}], { gated:true });
  const { batchId } = await runner.startBatch({ keys:await prepare(), concurrency:2 });
  await running(1,2);
  assert.equal(runner.list()[3].queued, true);
  runner.stop({ batchId });
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t => t.status), ['review','review','review']);
  for (const id of [1,2]) assert.match(events.findLast(e=>e.taskId===id).note, /停止/);
  assert.equal(tasks[2].version, 1);
});

test('跨工程排队时重新核对各自的工作树，拒绝使用确认后已变化的交付', async t => {
  const { runner, prepare, finish, store } = await fixture(t, [{}, {}]);
  const { path, git } = await scratch(t);
  const file = join(path,'file.txt');
  await writeFile(file,'base\n');
  git('add','.');
  git('commit','-qm','initial');
  await store.update({ type:'project.add', data:{ name:'另一工程', path } });
  await store.update({ type:'task.add', projectId:2, data:{
    title:'核对另一工程', status:'review', branches:['main'], artifacts:'file.txt'
  } });
  const [first, last, other] = await prepare();
  const { runs } = await runner.startBatch({ keys:[first, other, last], concurrency:1 });
  assert.equal(runs[3].queued, true);
  await writeFile(file,'changed\n');
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t=>t.status),['done','done','review']);
  const event = events.findLast(e=>e.taskId===3);
  assert.equal(event.kind,'task.note');
  assert.match(event.note,/工作树.*变化/);
});

test('整组执行从任一成员停止后全部暂停，领取和停止各只写一次任务分支', async t => {
  const row = {status:'todo',session:'一组开发任务',role:'none',owner:'',result:'',artifacts:''};
  const { store, runner, running, finish, git } = await fixture(t,[row,row],{agent:testAgent('review',60000)});
  const initial = await linkProject(store,1,{init:true});
  const items = initial.tasks.map(({id,version})=>({id,version}));
  const { key } = await runner.prepareSession({items,projectVersion:initial.projects[0].version,agent:'Codex'});
  await assert.rejects(runner.start({key}),/整组/);
  const { runs, state } = await runner.startSession({key,model:'custom',effort:'high'});
  assert.ok(runs[1].sessionRunId);
  assert.equal(runs[1].sessionRunId,runs[2].sessionRunId);
  assert.equal(runs[1].sessionSize,2);
  assert.ok(state.tasks.every(task=>task.runState==='running' && task.status==='doing' &&
    task.owner==='Codex' && task.model==='custom' && task.effort==='high'));
  assert.equal(git('rev-list','--count','board/tasks'),'2');
  await running(1,2);
  runner.stop({id:2,runId:runs[2].id});
  const stopped = await finish();
  assert.ok(stopped.tasks.every(task=>task.runState==='paused' && !task.blocked && task.version===3));
  assert.deepEqual(stopped.events.slice(-2).map(e=>[e.taskId,e.kind]),[[1,'task.edit'],[2,'task.edit']]);
  assert.equal(git('rev-list','--count','board/tasks'),'3');
  const rows = git('show','board/tasks:tasks.jsonl').split('\n').map(line=>JSON.parse(line));
  assert.ok(rows.every(task=>task.status==='doing' && !task.result && task.note.includes('停止')));
});

test('整组执行拒绝分支不一致、漏选及确认后被其他会话领取的任务', async t => {
  const row = {status:'todo',session:'同一会话',role:'ai',owner:'Codex',result:'',artifacts:''};
  const { store, runner } = await fixture(t,[row,{...row,branches:['feature']}]);
  const plan = async (count=2) => {
    const { projects, tasks } = await store.read();
    const items = tasks.slice(0,count).map(({id,version})=>({id,version}));
    return runner.prepareSession({items,projectVersion:projects[0].version,agent:'Codex'});
  };
  await assert.rejects(plan(),/开发分支/);
  await assert.rejects(plan(1),e=>e.status===409);
  await store.update({type:'task.edit',id:2,version:1,data:{branches:['main']}});
  const { key } = await plan();
  const before = await store.update({type:'task.claim',id:2,version:2,actor:'Claude',data:{role:'ai',owner:'Claude'}});
  await assert.rejects(runner.startSession({key}),e=>e.status===409);
  await assert.rejects(plan(),e=>e.status===409);
  assert.deepEqual(runner.list(),{});
  assert.deepEqual(await store.read(),before);
});
