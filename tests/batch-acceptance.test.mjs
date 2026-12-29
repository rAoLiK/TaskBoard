import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner } from '../lib/agents.mjs';
import { Store } from '../lib/store.mjs';
import { linkProject } from '../lib/task-sync.mjs';
import { scratch, testAgent } from './fixture.mjs';

async function fixture(t, rows) {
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
  const runner = createRunner(store, testAgent('acceptance', 400));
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
  const finish = async () => {
    const deadline = Date.now() + 45000;
    for (;;) {
      const runs = Object.values(runner.list());
      if (!runs.length) return store.read();
      assert.ok(runs.filter(r => !r.queued).length <= 1, '同一批验收须逐项执行');
      assert.ok(Date.now() < deadline, '批量验收未结束');
      await delay(50);
    }
  };
  return { store, runner, prepare, finish, file, git };
}

test('同一工程同分支的任务分别验收，上一项待确认不影响下一项通过和工程写回', async t => {
  const { store, runner, prepare, finish, git } = await fixture(t, [{ artifacts:'' }, { role:'ai', owner:'Claude' }]);
  await linkProject(store, 1, { init:true });
  const keys = await prepare();
  const { runs, batchId } = await runner.startBatch({ keys });
  assert.ok(batchId);
  assert.equal(runs[2].queued, true);
  for (const run of [runs[1], runs[2]]) {
    assert.equal(run.mode, 'acceptance');
    assert.equal(run.batchId, batchId);
    assert.equal(run.batchSize, 2);
  }
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t => [t.status, t.owner]), [['review','林禾'], ['done','Claude']]);
  assert.deepEqual(events.filter(e => e.actor === 'AI 验收 · Codex').map(e => [e.taskId, e.kind]),
    [[1,'task.note'], [2,'task.approve']]);
  const rows = git('show','board/tasks:tasks.jsonl').split('\n').map(line => JSON.parse(line));
  assert.deepEqual(rows.map(row => row.status), ['review','done']);
  assert.match(rows[0].note, /缺少可核对的报告/);
  assert.equal(git('status','--porcelain'), '');
  await assert.rejects(async () => runner.startBatch({ keys }));
});

test('重复凭据、混入开发任务或未确认工作树改动时整批不启动', async t => {
  const { runner, prepare, finish, file } = await fixture(t, [{}, { status:'todo', role:'ai', owner:'Codex' }]);
  await writeFile(file, 'different\n');
  const [key, development] = await prepare();
  const override = {agent:'Pi',model:'provider/model',effort:'high'};
  for (const request of [{ keys:[key,key], allowDirty:true }, { keys:[key,development], allowDirty:true }, { keys:[key] },
    {keys:[key],allowDirty:true,reviewOptions:override},
    {keys:[key],allowDirty:true,reviewOptions:{...override,agent:'Codex',model:'--flag'}}]) {
    await assert.rejects(async () => runner.startBatch(request));
    assert.deepEqual(runner.list(), {});
  }
  await assert.rejects(runner.start({ key:development, allowDirty:true, reviewOptions:{...override,agent:'Codex'} }));
  assert.deepEqual(runner.list(), {});
  await runner.startBatch({ keys:[key], allowDirty:true });
  assert.deepEqual((await finish()).tasks.map(t => t.status), ['doing','todo']);
});

test('取消单个排队任务和排队期间任务被更新均不阻塞后续验收', async t => {
  const { runner, prepare, finish, store } = await fixture(t, [{}, {}, {}, {}]);
  const { runs } = await runner.startBatch({ keys:await prepare() });
  runner.stop({ id:2, runId:runs[2].id });
  await store.update({ type:'task.edit', id:3, version:1, data:{ result:'已替换为新的交付内容' } });
  const { tasks } = await finish();
  assert.deepEqual(tasks.map(t => t.status), ['done','review','review','done']);
  assert.equal(tasks[2].result, '已替换为新的交付内容');
  assert.equal(tasks[2].version, 2);
});

test('停止整批时当前任务和所有排队任务均留待人工验收', async t => {
  const { runner, prepare, finish } = await fixture(t, [{}, {}]);
  const { batchId } = await runner.startBatch({ keys:await prepare() });
  runner.stop({ batchId });
  assert.deepEqual((await finish()).tasks.map(t => t.status), ['review','review']);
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
  await runner.startBatch({ keys:[first, other, last] });
  await writeFile(file,'changed\n');
  const { tasks, events } = await finish();
  assert.deepEqual(tasks.map(t=>t.status),['done','done','review']);
  const event = events.findLast(e=>e.taskId===3);
  assert.equal(event.kind,'task.note');
  assert.match(event.note,/工作树.*变化/);
});
