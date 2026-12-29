import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createRunner } from '../lib/agents.mjs';
import { Store } from '../lib/store.mjs';
import { linkProject } from '../lib/task-sync.mjs';
import { scratch } from './fixture.mjs';

const pass = { verdict: 'pass', result: 'file.txt 中已包含预期的总数 42' };

// Exercise the real protocol without resolving an installed CLI or contacting a model.
function reviewer(t, store, report = pass, wait = 0) {
  const script = `
    const prompt = require('node:fs').readFileSync(0,'utf8');
    const args = process.argv.slice(3);
    if (args[args.indexOf('--sandbox') + 1] !== 'read-only' || args.includes('workspace-write') ||
        !['输出总数','总数应为 42','已生成报告','file.txt'].every(s=>prompt.includes(s))) process.exit(2);
    if (process.argv[1] === 'null') process.exit(1);
    require('node:child_process').execFileSync('git',['show','HEAD:file.txt'],{windowsHide:true});
    console.log(JSON.stringify({type:'item.completed',item:{
      type:'command_execution',command:'git show HEAD:file.txt',exit_code:0,status:'completed'
    }}));
    setTimeout(() => {
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:process.argv[1]}}));
      console.log(JSON.stringify({type:'turn.completed'}));
    }, Number(process.argv[2]));
  `;
  const command = [process.execPath, '-e', script, '--', JSON.stringify(report), String(wait)];
  const runner = createRunner(store, { command });
  t.after(() => runner.close());
  const prepare = async () => {
    const { projects, tasks } = await store.read();
    return runner.prepare({ mode:'acceptance', agent:'Codex', id:1,
      version:tasks[0].version, projectVersion:projects[0].version });
  };
  const finish = async () => {
    const deadline = Date.now() + 30000;
    while (runner.list()[1]) {
      assert.ok(Date.now() < deadline, 'AI 验收未结束');
      await delay(50);
    }
    const { tasks, events } = await store.read();
    return { task: tasks[0], event: events.at(-1) };
  };
  return { runner, prepare, finish };
}

async function fixture(t, changes = {}) {
  const { parent, path, git } = await scratch(t);
  await writeFile(join(path, 'file.txt'), '42\n');
  git('add', '.');
  git('commit', '-qm', 'report');
  const store = new Store(join(parent, 'data'));
  await store.update({ type:'project.add', data:{ name:'统计', path, base:'main' } });
  const data = { title:'输出总数', checks:[{ text:'总数应为 42', done:false }], status:'review',
    role:'human', owner:'林禾', result:'已生成报告', branches:['main'], commits:[git('rev-parse','HEAD')],
    artifacts:'file.txt', ...changes };
  await store.update({ type:'task.add', projectId:1, data });
  return { store, git, data };
}

test('独立只读验收人工任务，结论写回任务分支，保留负责人、验收项及原交付', async t => {
  const { store, git, data } = await fixture(t);
  await linkProject(store, 1, { init:true });
  const { runner, prepare, finish } = reviewer(t,store);
  const plan = await prepare();
  assert.equal(plan.mode,'acceptance');
  assert.equal(plan.create,false);
  const started = await runner.start({ key:plan.key });
  assert.equal(started.runs[1].mode,'acceptance');
  await assert.rejects(runner.start({ key:plan.key }), e=>e.status===409);
  const { task, event } = await finish();
  assert.equal(task.status,'done',event.note);
  assert.equal(event.kind,'task.approve');
  assert.equal(event.actor,'AI 验收 · Codex');
  assert.ok(event.note.includes(pass.result));
  const row = JSON.parse(git('show','board/tasks:tasks.jsonl'));
  assert.equal(row.status,'done');
  for (const key of ['role','owner','result','checks','commits','artifacts']) {
    assert.deepEqual(task[key],data[key]);
    assert.deepEqual(row[key],data[key]);
  }
  assert.equal(git('rev-parse','main'),data.commits[0]);
  assert.equal(git('status','--porcelain'),'');
});

test('证据不足、开发交付报告、空结论或执行失败不通过也不退回，明确缺失才退回', async t => {
  const { store, data } = await fixture(t,{ role:'ai', owner:'Claude', model:'opus' });
  for (const report of [
    { verdict:'uncertain', result:'缺少可核对的数据' },
    { status:'review', result:'开发助手自行报告完成' },
    { verdict:'pass', result:'  ' }, null,
    { verdict:'return', result:'实际输出 41，与验收项要求的 42 不符' }
  ]) {
    const { runner, prepare, finish } = reviewer(t,store,report);
    await runner.start({ key:(await prepare()).key });
    const { task, event } = await finish();
    const returned = report?.verdict === 'return';
    assert.equal(task.status,returned ? 'doing' : 'review',event.note);
    assert.equal(event.kind,returned ? 'task.return' : 'task.note');
    if (returned || report?.verdict === 'uncertain') assert.ok(event.note.includes(report.result));
    assert.equal(task.blocked,'');
    for (const key of ['result','owner','model','checks']) assert.deepEqual(task[key],data[key]);
  }
});

test('拒绝阻塞、过期授权及非待验收任务，运行中外部变更优先于旧验收结果', async t => {
  const { store } = await fixture(t,{ blocked:'缺少样本' });
  const { runner, prepare, finish } = reviewer(t,store,pass,600);
  const edit = async data => store.update({ type:'task.edit', id:1, version:(await store.read()).tasks[0].version, data });
  await assert.rejects(prepare());
  await edit({ blocked:'', status:'doing' });
  await assert.rejects(prepare());
  await edit({ status:'review' });
  const plan = await prepare();
  await edit({ description:'只输出一个数字' });
  await assert.rejects(runner.start({ key:plan.key }),e=>e.status===409);
  await runner.start({ key:(await prepare()).key });
  await edit({ result:'已重新提交，需重新验收' });
  const { task, event } = await finish();
  assert.equal(task.status,'review');
  assert.equal(task.result,'已重新提交，需重新验收');
  assert.equal(event.kind,'task.run.conflict');
});

test('AI 验收与同分支开发互斥，手动停止后仍可人工验收', async t => {
  const { store } = await fixture(t);
  await store.update({ type:'task.add', projectId:1, data:{title:'另一任务',role:'ai',owner:'Codex',branches:['main']} });
  const { runner, prepare, finish } = reviewer(t,store,pass,60000);
  const development = await runner.prepare({id:2,version:1,projectVersion:1});
  const started = await runner.start({key:(await prepare()).key});
  await assert.rejects(runner.start({key:development.key}),e=>e.status===409);
  runner.stop({id:1,runId:started.runs[1].id});
  const { task, event } = await finish();
  assert.equal(task.status,'review');
  assert.match(event.note,/停止/);
  const state = await store.update({type:'task.approve',id:1,version:task.version});
  assert.equal(state.tasks[0].status,'done');
});
