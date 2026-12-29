import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { agentArgs, planAgent, executeAgent } from '../lib/agent-worker.mjs';
import * as gitTools from '../lib/git-read.mjs';
import { scratch } from './fixture.mjs';

// Only a disposable CLI double runs in the checkout. The command line and
// event parsing still go through the same worker as local and SSH reviews.
async function setup(t) {
  const { git, path } = await scratch(t);
  const file = join(path, '交付 结果.txt');
  writeFileSync(file, 'original');
  git('add', '.');
  git('commit', '-qm', 'initial');
  const input = { path, branch:'main', agent:'Claude', mode:'acceptance' };
  const command = [process.execPath, '-e', `
    const fs = require('node:fs');
    const emit = row => console.log(JSON.stringify(row));
    const prompt = fs.readFileSync(0,'utf8').trim();
    const text = JSON.stringify({ verdict:'pass', result:'核对交付结果成功' });
    if (prompt === 'read') {
      fs.readFileSync('交付 结果.txt');
      emit({type:'assistant',message:{content:[{type:'tool_use',id:'file',name:'Read'}]}});
      emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'file',is_error:false}]}});
    }
    emit({type:'result',subtype:'success',result:text});
  `, '--'];
  const plan = overrides => planAgent(gitTools, { ...input, ...overrides }, {command});
  const run = (plan, prompt = 'read', emit = () => {}) =>
    executeAgent(gitTools, { ...input, plan, prompt }, emit, new AbortController().signal, {command});
  return { path, file, git, plan, run };
}

test('只读验收禁用写工具、拒绝未检出分支，不接受没有检查工程的通过结论', async t => {
  const args = agentArgs({ mode:'acceptance', agent:'Claude' });
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Glob,Grep');
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.ok(args.includes('--strict-mcp-config') && !args.includes('acceptEdits'));
  const { git, plan, run } = await setup(t);
  git('branch','unopened');
  const before = git('worktree','list','--porcelain');
  await assert.rejects(plan({branch:'unopened'}), /已检出/);
  await assert.rejects(plan({agent:'Antigravity'}), /只读/);
  const ready = await plan();
  await assert.rejects(run(ready, 'skip'), /未检测到/);
  assert.deepEqual(await run(ready), {verdict:'pass',result:'核对交付结果成功'});
  assert.equal(git('worktree','list','--porcelain'),before);
  assert.equal(git('status','--porcelain'),'');
});

test('同一未提交文件内容在确认后或验收中变更时，即使 Git 状态相同也拒绝写回', async t => {
  const { path, file, plan, run } = await setup(t);
  writeFileSync(file, 'first');
  const old = await plan();
  writeFileSync(file, 'second');
  await assert.rejects(run(old), /工作树已变化/);
  mkdirSync(join(path, '报告'));
  const other = join(path, '报告', '核对 记录.txt');
  writeFileSync(other, '42');
  const ready = await plan();
  await assert.rejects(run(ready,'read',stage => {
    if (stage === '核对交付结果') writeFileSync(other, '43');
  }), /验收期间工作树已变化/);
});
