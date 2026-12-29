import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { agentArgs, queryModels } from '../lib/agent-worker.mjs';
import { createRunner } from '../lib/agents.mjs';
import { Store } from '../lib/store.mjs';
import { scratch } from './fixture.mjs';

test('Pi 离线查询模型，只返回带提供方的模型 ID 和实际支持的思考等级', async () => {
  const command = [process.execPath, '-e', `
    const args = process.argv;
    if (args[args.indexOf('--mode') + 1] !== 'rpc' || !args.includes('--offline')) process.exit(1);
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const {id,type} = JSON.parse(line);
      if (type !== 'get_available_models') process.exit(2);
      console.log(JSON.stringify({type:'response',id,command:type,success:true,data:{models:[
        {provider:'deepseek',id:'deepseek-flash',baseUrl:'private',reasoning:true,
          thinkingLevelMap:{minimal:null,low:'low',medium:null,high:'high',max:'max'}},
        {provider:'other',id:'deepseek-flash',reasoning:false}
      ]}}));
    });`, '--'];
  const models = await queryModels({agent:'Pi'}, {command});
  assert.deepEqual(models.map(m=>m.id), ['deepseek/deepseek-flash','other/deepseek-flash']);
  assert.doesNotMatch(JSON.stringify(models), /private|baseUrl|thinkingLevelMap/);
  assert.deepEqual(models[0].efforts, ['off','low','high','max']);
  assert.deepEqual(models[1].efforts, ['off']);
});

test('Pi 使用独立工具白名单验收，模型和思考等级按 CLI 参数传入', () => {
  const args = agentArgs({ agent:'Pi', mode:'acceptance', model:'deepseek/deepseek-flash', effort:'high' });
  const value = flag => args[args.indexOf(flag) + 1];
  assert.equal(value('--mode'), 'json');
  assert.equal(value('--model'), 'deepseek/deepseek-flash');
  assert.equal(value('--thinking'), 'high');
  assert.deepEqual(value('--tools').split(',').sort(), ['find','grep','ls','read']);
  for (const flag of ['--no-extensions','--no-mcp','--no-session']) assert.ok(args.includes(flag), flag);
  assert.doesNotMatch(agentArgs({agent:'Pi'}).join(' '), /--model|--thinking|--effort/);
});

// Only this temporary subprocess handles prompts. No installed Pi or credentials are used.
function mockPi(scenario) {
  return [process.execPath, '-e', `
    const fs = require('node:fs');
    const emit = row => console.log(JSON.stringify(row));
    const prompt = fs.readFileSync(0,'utf8');
    if (!prompt.includes('核对报告') || process.argv[process.argv.indexOf('--mode')+1] !== 'json') process.exit(1);
    const scenario = process.argv[1];
    const review = scenario !== 'develop';
    const tool = {toolCallId:'r1',toolName:review ? 'read' : 'write'};
    emit({type:'tool_execution_start',...tool,args:{path:'report.txt'}});
    if (!review) fs.writeFileSync('report.txt','42');
    else if (fs.readFileSync('report.txt','utf8') !== '42') process.exit(2);
    emit({type:'tool_execution_end',...tool,isError:scenario === 'failedRead',result:{content:[{type:'text',text:'private'}]}});
    if (scenario === 'unsafeTool') emit({type:'tool_execution_start',toolName:'bash',toolCallId:'r2'});
    const report = review ? {verdict:'pass',result:'已核对报告'} :
      {status:'review',result:'报告已生成',artifacts:'report.txt'};
    const message = {role:'assistant',stopReason:'stop',content:[
      {type:'thinking',thinking:'private'},{type:'text',text:JSON.stringify(report)}
    ]};
    emit({type:'message_end',message});
    emit({type:'agent_end',messages:[message],willRetry:false});
    if (scenario !== 'unfinished') emit({type:'agent_settled',aborted:scenario === 'aborted'});
  `, '--', scenario];
}

test('Pi 开发后提交验收，读取失败、调用未授权工具或会话未正常结束时不采信通过报告', async t => {
  const { parent, path, git } = await scratch(t);
  await writeFile(join(path,'file.txt'),'base');
  git('add','.');
  git('commit','-qm','initial');
  const store = new Store(join(parent,'data'));
  await store.update({type:'project.add',data:{name:'Pi 工程',path}});
  await store.update({type:'task.add',projectId:1,data:{
    title:'核对报告',role:'ai',owner:'Pi',branches:['main']
  }});
  const run = async scenario => {
    const runner = createRunner(store,{command:mockPi(scenario)});
    t.after(() => runner.close());
    const { tasks, projects } = await store.read();
    const mode = scenario === 'develop' ? undefined : 'acceptance';
    const plan = await runner.prepare({id:1,version:tasks[0].version,projectVersion:projects[0].version,mode,agent:'Pi'});
    assert.equal(plan.agent,'Pi');
    await runner.start({key:plan.key,allowDirty:true});
    const deadline = Date.now()+30000;
    while (runner.list()[1]) {
      assert.ok(Date.now()<deadline,'Pi 测试超时');
      await delay(50);
    }
    return store.read();
  };
  const delivery = await run('develop');
  assert.equal(delivery.tasks[0].status,'review');
  assert.equal(delivery.tasks[0].artifacts,'report.txt');
  for (const scenario of ['failedRead','unsafeTool','unfinished','aborted']) {
    const state = await run(scenario);
    assert.equal(state.tasks[0].status,'review');
    assert.equal(state.events.at(-1).kind,'task.note');
  }
  const accepted = await run('pass');
  assert.equal(accepted.tasks[0].status,'done',accepted.events.at(-1).note);
  assert.equal(accepted.tasks[0].result,'报告已生成');
  assert.equal(accepted.events.at(-1).actor,'AI 验收 · Pi');
  assert.doesNotMatch(JSON.stringify(accepted.events), /private/);
});
