import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Inject a disposable subprocess at server construction time. Tests never
// resolve an installed AI tool, contact a provider or use its credentials.
export function testAgent(mode = 'review', delay = 0, releaseDir) {
  const script = `
    const fs = require('node:fs');
    const raw = fs.readFileSync(0,'utf8');
    const mode = process.argv[1];
    const emit = row => console.log(JSON.stringify(row));
    const pi = process.argv.includes('--mode') && process.argv.includes('json');
    const input = process.argv.includes('--input-format') ? JSON.parse(raw).message.content : raw;
    if (!input.includes('board/tasks') || input.includes('skip-test')) process.exit(2);
    if (mode === 'error') { console.error('login required (private stderr)'); process.exit(7); }
    let verdict, release;
    if (mode === 'acceptance') {
      const task = JSON.parse(input.split('\\n').find(line=>line.startsWith('{"project"')));
      const dir = ${JSON.stringify(releaseDir)};
      if (dir) release = require('node:path').join(dir,'release-' + task.task);
      const content = fs.readFileSync('file.txt','utf8').trim();
      verdict = task.artifacts !== 'file.txt' ? {verdict:'uncertain',result:'缺少可核对的报告'} :
        content === 'base' ? {verdict:'pass',result:'file.txt 的内容为 base'} :
          {verdict:'return',result:'file.txt 的内容与要求不符'};
      if (pi) {
        emit({type:'tool_execution_start',toolName:'read',toolCallId:'r1'});
        emit({type:'tool_execution_end',toolName:'read',toolCallId:'r1',isError:false});
      } else if (process.argv.includes('--permission-mode')) {
        emit({type:'user',message:{content:[{type:'tool_result',tool_use_id:'read-1',content}]}});
      } else {
        emit({type:'item.completed',item:{type:'command_execution',command:'cat file.txt',exit_code:0,status:'completed'}});
      }
    }
    if (mode === 'write') {
      fs.writeFileSync('report.txt', input);
      fs.writeFileSync('args.json', JSON.stringify(process.argv.slice(3)));
    }
    if (process.argv.includes('--input-format')) {
      const step = (step_index, state, tool_name) => emit({event:'step_update',
        step_update:{step_type:'tool',step_index,state,tool_name,tool_info:{output:'private tool output'}}});
      step(1,'DONE','view_file');
      step(2,'ACTIVE','write_to_file');
      step(2,'DONE','write_to_file');
    } else {
      emit({type:'item.started',item:{type:'command_execution',command:'private command'}});
      emit({type:'item.completed',item:{type:'reasoning',text:'private reasoning'}});
    }
    // Let concurrency tests release individual reviewers in a deterministic order.
    setTimeout(function finish() {
      if (release && !fs.existsSync(release)) return setTimeout(finish,25);
      const report = mode === 'malformed' ? 'finished' : JSON.stringify(verdict || {
        status: mode === 'blocked' ? 'blocked' : 'review',
        result: mode === 'blocked' ? '需要测试样本' : '已修正输出，运行 npm test 通过',
        artifacts: mode === 'write' ? 'report.txt' : ''
      });
      if (pi) {
        emit({type:'message_end',message:{role:'assistant',content:[{type:'text',text:report}],stopReason:'stop'}});
        emit({type:'agent_settled',aborted:false});
      } else if (process.argv.includes('--input-format')) emit({event:'result',result:{status:'SUCCESS',response:report}});
      else if (process.argv.includes('--permission-mode')) emit({type:'result',subtype:'success',result:report});
      else {
        emit({type:'item.completed',item:{type:'agent_message',text:report}});
        emit({type:'turn.completed'});
      }
    }, Number(process.argv[2]));
  `;
  return { command: [process.execPath, '-e', script, '--', mode, String(delay)] };
}

// Add a page of history in one subprocess, keeping the tree unchanged.
export function extendHistory(path, git, count) {
  const tree = git('rev-parse', 'main');
  const input = Array.from({ length: count }, (_, i) =>
    'commit refs/heads/main\ncommitter Board Test <test@localhost> ' + (1800000000 + i) +
    ' +0000\ndata <<END\nRevision ' + (i + 1) + '\nEND\n' + (i ? '' : 'from ' + tree + '\n') + '\n').join('');
  execFileSync('git', ['-C', path, 'fast-import', '--quiet'], { input, windowsHide: true });
}

export async function scratch(t) {
  const parent = await mkdtemp(join(tmpdir(), '看板 git '));
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }));
  const path = join(parent, '工程 项目');
  await mkdir(path);
  const git = (...args) => execFileSync('git', ['-C', path, ...args], { encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Board Test');
  git('config', 'user.email', 'test@localhost');
  git('config', 'core.autocrlf', 'false');
  git('config', 'commit.gpgsign', 'false');
  return { git, parent, path, project: { id: 1, name: '试验', path, base: 'main' } };
}
