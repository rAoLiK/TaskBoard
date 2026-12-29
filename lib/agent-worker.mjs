// Runs on the machine that owns the checkout. This module is also sent over SSH
// alongside git-read.mjs, so keep its imports limited to Node built-ins.
import { spawn as spawnAgent } from 'node:child_process';
import { homedir, hostname } from 'node:os';
import { createReadStream } from 'node:fs';
import { mkdir as makeDir, realpath as canonical, access as canExecute, constants, lstat, readlink } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join as pathJoin, relative, sep } from 'node:path';
import { createHash as digest } from 'node:crypto';
import { createInterface as readAgentLines } from 'node:readline';

const piSession = ['--offline', '--no-session', '--no-extensions', '--no-mcp', '--no-approve'];
const piIsolated = [...piSession, '--no-context-files', '--no-skills', '--no-prompt-templates'];
const piReadTools = ['read', 'grep', 'find', 'ls'];
const agents = {
  Codex: ['codex', 'exec', '--sandbox', 'workspace-write', '--json', '--ephemeral'],
  Claude: ['claude', '-p', '--permission-mode', 'acceptEdits', '--output-format', 'stream-json',
    '--verbose', '--no-session-persistence'],
  Antigravity: ['agy', '--mode', 'accept-edits', '--sandbox', '--input-format', 'stream-json',
    '--output-format', 'stream-json'],
  Pi: ['pi', '--mode', 'json', ...piSession, '--tools', 'read,grep,find,ls,bash,edit,write']
};
// An acceptance session must never inherit the developer's edit permissions.
// Antigravity's plan mode does not enforce a read-only checkout.
const reviewers = {
  Codex: ['codex', 'exec', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '--json', '--ephemeral'],
  Claude: ['claude', '-p', '--safe-mode', '--permission-mode', 'dontAsk', '--strict-mcp-config',
    '--tools', 'Read,Glob,Grep', '--output-format', 'stream-json', '--verbose', '--no-session-persistence'],
  Pi: ['pi', '--mode', 'json', ...piIsolated, '--tools', piReadTools.join(',')]
};
function commandFor({ agent, mode }) {
  const review = mode === 'acceptance';
  const tools = review ? reviewers : agents;
  requireRun(Object.hasOwn(tools, agent), review ? '该 AI 工具不支持只读验收' : '不支持该 AI 工具');
  return tools[agent];
}
const windows = process.platform === 'win32';
function requireRun(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 409 });
}
function inside(root, file) {
  const part = relative(root, file);
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part);
}
async function excludedRoots(roots) {
  const excluded = new Set(roots);
  for (const root of [...excluded]) {
    try { excluded.add(await canonical(root)); } catch { /* An offline checkout can be missing. */ }
  }
  return [...excluded];
}
async function program(name, roots) {
  const dirs = [pathJoin(homedir(), '.local', 'bin'), ...(process.env.PATH || '').split(delimiter)];
  // A running Windows service can still have the PATH from before installation.
  if (windows && process.env.LOCALAPPDATA) {
    if (name === 'codex') dirs.push(pathJoin(process.env.LOCALAPPDATA, 'Programs', 'OpenAI', 'Codex', 'bin'));
    if (name === 'agy') dirs.push(pathJoin(process.env.LOCALAPPDATA, 'agy', 'bin'));
  }
  for (const dir of new Set(dirs.filter(isAbsolute))) {
    const file = pathJoin(dir, name + (windows ? '.exe' : ''));
    try {
      await canExecute(file, constants.X_OK);
      const real = await canonical(file);
      if (!(await lstat(real)).isFile()) continue;
      if (!roots.some(root => inside(root, file) || inside(root, real))) return file;
    } catch { /* Continue looking in trusted installation directories. */ }
  }
  requireRun(false, '在执行主机上未找到 ' + name + '，请先安装并登录该命令行工具');
}

// Installation discovery only checks known executables. It never starts a CLI.
export async function installedAgents({ machine, roots = [] } = {}) {
  requireRun(!machine || hostname() === machine, '执行主机不匹配，请重新验证 SSH 连接');
  const excluded = await excludedRoots(roots);
  const names = Object.keys(agents);
  const available = await Promise.all(names.map(name =>
    program(agents[name][0], excluded).then(() => true, () => false)));
  return names.filter((_, index) => available[index]);
}

async function commonDir(git, path) {
  return canonical((await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim());
}
async function checkTree(git, plan, before) {
  const { cwd, common, branch, hash } = plan;
  const [dir, root, ref, head, status] = await Promise.all([
    commonDir(git, cwd), git(cwd, ['rev-parse', '--show-toplevel']), git(cwd, ['symbolic-ref', '-q', 'HEAD']),
    git(cwd, ['rev-parse', 'HEAD']), git(cwd, ['status', '--porcelain=v1', '-z', '--ignore-submodules=all'])
  ]);
  requireRun(dir === common && ref.trim() === 'refs/heads/' + branch && await canonical(root.trim()) === cwd && await canonical(cwd) === cwd,
    '工作树或开发分支已改变，请检查工程');
  if (before) requireRun(head.trim() === hash && fingerprint(status) === plan.changes,
    '分支或工作树已变化，请重新确认');
  else if (head.trim() !== hash) await git(cwd, ['merge-base', '--is-ancestor', hash, 'HEAD']);
  return status;
}
const fingerprint = text => digest('sha256').update(text).digest('hex');

// Porcelain v2 includes staged blob IDs, but not the contents of unstaged
// and untracked files. Hash these locally without sending any file data.
async function acceptanceSnapshot(git, cwd) {
  const status = await git(cwd, ['status', '--porcelain=v2', '-z', '--no-renames',
    '--untracked-files=all', '--ignore-submodules=none']);
  const snapshot = digest('sha256').update(status);
  for (const entry of status.split('\0')) {
    if (!entry) continue;
    const tracked = entry.startsWith('1 ');
    requireRun(tracked || entry.startsWith('? '), '工作树有冲突或无法核对，请人工验收');
    if (tracked && ['.', 'D'].includes(entry[3])) continue;
    const name = tracked ? entry.split(' ').slice(8).join(' ') : entry.slice(2);
    const file = pathJoin(cwd, name);
    requireRun(name && !name.includes('\ufffd') && inside(cwd, file), '无法核对改动文件，请人工验收');
    const info = await lstat(file);
    if (info.isSymbolicLink()) {
      snapshot.update(fingerprint(await readlink(file, { encoding: 'buffer' })));
    } else {
      requireRun(info.isFile(), '工作树包含无法核对的改动，请人工验收');
      const contents = digest('sha256');
      for await (const chunk of createReadStream(file)) contents.update(chunk);
      snapshot.update(contents.digest('hex'));
    }
  }
  return snapshot.digest('hex');
}

export async function planAgent({ git, inspect }, input, options = {}) {
  const { path, branch, key, machine } = input;
  requireRun(!machine || hostname() === machine, '执行主机不匹配，请重新验证 SSH 连接');
  const [tool] = commandFor(input);
  const repo = await inspect({ path, base: input.base });
  requireRun(repo.kind === 'repo', repo.message || '请先绑定 Git 工程');
  const ref = repo.branches.find(b => b.full === 'refs/heads/' + branch && !b.remote);
  requireRun(ref?.hash && branch !== 'board/tasks' && !branch.startsWith('-'),
    '开发分支须为工程中已有提交的本地分支，无法使用远端跟踪分支或任务分支');
  const trees = repo.worktrees.filter(t => t.branch === branch);
  const tree = trees[0];
  if (input.mode === 'acceptance') requireRun(tree, 'AI 验收需要已检出的开发分支，请先核对工作树或改用人工验收');
  requireRun(trees.length <= 1 && (!tree || (!tree.prunable && !tree.warning && !tree.conflicts && !tree.locked)),
    '工作树冲突、已锁定或不可用，请先在工程中检查');
  const common = await commonDir(git, repo.root);
  const root = options.worktreeDir || pathJoin(homedir(), '.local', 'share', 'engineering-board', 'worktrees');
  const cwd = tree ? await canonical(tree.path) : pathJoin(root, key);
  const command = options.command || [await program(tool, await excludedRoots([repo.root, ...repo.worktrees.map(t => t.path)]))];
  const status = tree ? await git(cwd, ['status', '--porcelain=v1', '-z', '--ignore-submodules=all']) : '';
  requireRun(!tree || Boolean(tree.dirty) === Boolean(status), '工作树刚刚发生变化，请重新确认');
  // Return only the configured reference names that still exist, in a stable order.
  const names = new Set(repo.branches.map(b => b.name));
  const bases = (input.bases || []).filter(name => names.has(name)).map(name => ({ name }));
  const plan = { machine: hostname(), root: repo.root, common, branch, hash: ref.hash, cwd, create: !tree,
    treePath: tree?.path || '', repo: { kind: 'repo', base: repo.base, branches: bases },
    dirty: tree?.dirty || 0, changes: fingerprint(status), command };
  if (tree) await checkTree(git, plan, true);
  if (input.mode === 'acceptance') plan.snapshot = await acceptanceSnapshot(git, cwd);
  return plan;
}

// Never forward raw tools, shell commands, thoughts, stderr or source to board events.
export function agentEvent(agent, row, seenTools) {
  const command = '执行命令', edit = '修改文件', read = '检查工程';
  const stage = (name, action) => {
    if (/write|edit|file_change|patch/i.test(name)) return edit;
    if (!/bash|command|shell/i.test(name)) return read;
    if (typeof action === 'string') {
      if (/\b(?:pytest|ctest|cargo test|npm (?:run )?test|make check|go test|node --test)\b/.test(action)) return '运行验证';
      if (/\b(?:rg|cat|grep|git (?:status|log|diff)|Get-Content)\b/.test(action)) return read;
    }
    return command;
  };
  if (agent === 'Codex') {
    if (row.type === 'turn.completed') return { complete: true };
    if (row.type === 'turn.failed') return { failed: true };
    if (row.type === 'item.completed' && row.item?.type === 'agent_message') return { answer: row.item.text };
    if (row.type === 'item.started' && row.item && !['reasoning','agent_message'].includes(row.item.type)) {
      return { stage: stage(row.item.type, row.item.command) };
    }
  } else if (agent === 'Claude') {
    if (row.type === 'result') return { complete: row.subtype === 'success' && !row.is_error, answer: row.result };
    const tool = row.type === 'assistant' && row.message?.content?.find?.(c => c.type === 'tool_use');
    if (tool) return { stage: stage(tool.name, tool.input?.command) };
  } else if (agent === 'Pi') {
    if (row.type === 'tool_execution_start') return { stage: stage(row.toolName, row.args?.command) };
    // A turn may be retried after agent_end. Only the last assistant text
    // followed by a successful session-level settlement is a final report.
    if (row.type === 'agent_start' || (row.type === 'message_start' && row.message?.role === 'assistant') ||
        (row.type === 'agent_end' && row.willRetry)) return { complete:false, answer:'' };
    if (row.type === 'message_end' && row.message?.role === 'assistant') {
      const { content, stopReason } = row.message;
      const answer = stopReason === 'stop' && Array.isArray(content)
        ? content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('') : '';
      return { answer };
    }
    if (row.type === 'agent_settled') return row.aborted === false ? { complete:true } : { failed:true };
  } else if (agent === 'Antigravity') {
    if (row.event === 'result') return { complete: row.result?.status === 'SUCCESS', answer: row.result?.response };
    const step = row.step_update;
    if (row.event === 'step_update' && step?.step_type === 'tool' && ['ACTIVE','DONE'].includes(step.state)) {
      // Short calls may only send DONE. Count each tool once, even on repeated ACTIVE events.
      if (seenTools && Number.isSafeInteger(step.step_index)) {
        const key = (step.conversation_id || '') + ':' + step.step_index;
        if (seenTools.has(key)) return {};
        seenTools.add(key);
      }
      const name = step.tool_name || step.tool_info?.name || '';
      if (/^(?:multi_)?replace_file_content$/.test(name)) return { stage: edit };
      return { stage: stage(name, step.tool_info?.parameters?.CommandLine) };
    }
  }
  return {};
}

function piLevels(model) {
  if (!model.reasoning) return ['off'];
  // Pi uses null to exclude a level. The two highest require an explicit mapping.
  return ['off','minimal','low','medium','high','xhigh','max'].filter(level => {
    const mapped = model.thinkingLevelMap?.[level];
    return mapped !== null && (mapped !== undefined || !['xhigh','max'].includes(level));
  });
}
function stopChild(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  if (windows) {
    const killer = spawnAgent(pathJoin(process.env.SystemRoot, 'System32', 'taskkill.exe'),
      ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.once('error', () => child.kill());
    killer.once('close', code => { if (code) child.kill(); });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }
}

// Query only the tool's model metadata. No thread, user prompt, repository
// configuration, or task data is involved. Keep account information on the host.
export async function queryModels({ agent, machine, roots = [] }, { command, timeout = 17500 } = {}) {
  requireRun(!machine || hostname() === machine, '执行主机不匹配，请重新验证 SSH 连接');
  requireRun(Object.hasOwn(agents, agent), '不支持该 AI 工具');
  const excluded = await excludedRoots(roots);
  const [file, ...prefix] = command || [await program(agents[agent][0], excluded)];
  const args = {
    Codex: ['app-server','--listen','stdio://'],
    Claude: ['-p','--safe-mode','--no-session-persistence','--strict-mcp-config','--tools','',
      '--verbose','--input-format','stream-json','--output-format','stream-json'],
    Antigravity: ['models'],
    Pi: ['--mode', 'rpc', ...piIsolated, '--no-tools']
  }[agent];
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GIT_|BOARD_|NODE_OPTIONS$)/i.test(k)));
  env.PATH = [dirname(file), ...(env.PATH || '').split(delimiter)
    .filter(d => isAbsolute(d) && !excluded.some(root => inside(root,d)))].join(delimiter);
  return new Promise((resolve, reject) => {
    const child = spawnAgent(file, [...prefix, ...args], { cwd: homedir(), env, windowsHide: true,
      detached: !windows, shell: false, stdio: ['pipe','pipe','ignore'] });
    const models = [];
    let bytes = 0, page = 1, complete = false, settled = false;
    const timer = setTimeout(() => fail('读取模型列表超时'), timeout);
    function fail(message = '无法读取 ' + agent + ' 的模型列表') {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      stopChild(child);
      reject(new Error(message));
    }
    const send = request => child.stdin.write(JSON.stringify(request) + '\n');
    function list(cursor) {
      if (page > 32) return fail();
      send({ id: ++page, method:'model/list', params:{ limit:200, includeHidden:false, cursor } });
    }
    child.once('error', () => fail());
    child.stdin.on('error', () => { if (!complete) fail(); });
    child.stdout.on('data', chunk => {
      bytes += chunk.length;
      if (bytes > 4 * 1024 * 1024) fail('模型目录过大');
    });
    const lines = readAgentLines({ input:child.stdout, crlfDelay:Infinity });
    lines.on('line', line => {
      if (settled || complete || !line.trim()) return;
      if (agent === 'Antigravity') {
        const match = /^(\S+)(?:\t| {2,}).+$/u.exec(line.trim());
        if (!match) return fail();
        models.push({ id:match[1], efforts:[] });
        return;
      }
      try {
        const row = JSON.parse(line);
        if (agent === 'Codex') {
          if (row.id !== page) return;
          if (row.error || !row.result) return fail();
          if (page === 1) {
            send({ method:'initialized' });
            return list();
          }
          for (const model of row.result.data) {
            if (!model.hidden) models.push({ id:model.model || model.id, isDefault:model.isDefault === true,
              efforts:(model.supportedReasoningEfforts ?? []).map(e => e.reasoningEffort) });
          }
          if (row.result.nextCursor) return list(row.result.nextCursor);
          child.stdin.end();
        } else if (agent === 'Pi') {
          if (row.type !== 'response' || row.command !== 'get_available_models' || row.id !== 'models') return;
          if (row.success !== true || !Array.isArray(row.data?.models)) return fail();
          for (const model of row.data.models) {
            if (typeof model?.provider !== 'string' || typeof model.id !== 'string' ||
                !/^[a-z0-9][a-z0-9._-]*$/i.test(model.provider) || !/^[a-z0-9][a-z0-9._:/-]*(?:\[1m\])?$/i.test(model.id)) continue;
            const id = model.provider + '/' + model.id;
            if (id.length <= 140) models.push({ id, efforts:piLevels(model) });
          }
        } else {
          if (row.type !== 'control_response' || row.response?.request_id !== 'models') return;
          if (row.response.subtype !== 'success') return fail();
          for (const model of row.response.response.models) {
            models.push({ id:model.value, isDefault:model.value === 'default',
              efforts:model.supportsEffort === false ? [] : model.supportedEffortLevels ?? [] });
          }
        }
        complete = true;
      } catch { fail(); }
    });
    child.once('close', code => {
      if (settled) return;
      if (code !== 0 || !models.length || (!complete && agent !== 'Antigravity')) return fail();
      clearTimeout(timer);
      settled = true;
      resolve(models);
    });
    if (agent === 'Codex') send({ id:1, method:'initialize', params:{ clientInfo:{name:'engineering_board',version:'2.0.0'} } });
    else {
      if (agent === 'Claude') send({ type:'control_request', request_id:'models', request:{subtype:'initialize'} });
      if (agent === 'Pi') send({ type:'get_available_models', id:'models' });
      child.stdin.end();
    }
  });
}

// Use only validated saved values as separate arguments. Absent flags leave the
// tool's own defaults in effect and never change the user's configuration.
export function agentArgs({ agent, model, effort, mode }) {
  const args = commandFor({ agent, mode }).slice(1);
  // Use native Windows isolation when supported. Keep the configured legacy
  // sandbox as fallback and leave the user's CLI configuration untouched.
  if (windows && agent === 'Codex') args.push('-c', 'features.prefer_mxc=true');
  if (model) args.push('--model', model);
  if (effort) {
    if (agent === 'Codex') args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
    else if (agent === 'Pi') args.push('--thinking', effort);
    else args.push('--effort', effort);
  }
  if (agent === 'Codex') args.push('-');
  return args;
}

function invoke({ plan, agent, prompt, model, effort, mode }, emit, signal) {
  signal.throwIfAborted();
  const [file, ...prefix] = plan.command;
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:GIT_|BOARD_|NODE_OPTIONS$|PATH$)/i.test(k)));
  env.PATH = [dirname(file), ...(process.env.PATH || '').split(delimiter)
    .filter(d => isAbsolute(d) && !inside(plan.cwd, d))].join(delimiter);
  return new Promise((resolve, reject) => {
    const child = spawnAgent(file, [...prefix, ...agentArgs({ agent, model, effort, mode })], {
      cwd: plan.cwd, env, shell: false, windowsHide: true, detached: !windows, stdio: 'pipe'
    });
    let buffer = '', oversized = false, complete = false, failed = false, answer = '', reason = '';
    const seenTools = new Set();
    let inspected = false;
    function consume(line) {
      try {
        const row = JSON.parse(line);
        if (mode === 'acceptance') {
          if (agent === 'Codex' && row.type === 'item.completed' && row.item?.type === 'command_execution' &&
              row.item.exit_code === 0 && row.item.status !== 'failed') inspected = true;
          if (agent === 'Claude' && row.type === 'user' && row.message?.content?.some?.(c =>
            c.type === 'tool_result' && c.tool_use_id && !c.is_error)) inspected = true;
          if (agent === 'Pi' && ['tool_execution_start','tool_execution_end'].includes(row.type)) {
            if (!piReadTools.includes(row.toolName)) failed = true;
            else if (row.type === 'tool_execution_end' && row.isError === false) inspected = true;
          }
        }
        const event = agentEvent(agent, row, seenTools);
        if (event.stage) emit(event.stage);
        if (event.complete !== undefined) complete = event.complete;
        if (event.failed) failed = true;
        if (typeof event.answer === 'string') answer = event.answer;
      } catch { /* Ignore banners and non-event lines. */ }
    }
    const stop = () => stopChild(child);
    signal.addEventListener('abort', stop, { once: true });
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk;
      let pos;
      while ((pos = buffer.indexOf('\n')) !== -1) {
        if (!oversized) consume(buffer.slice(0, pos));
        buffer = buffer.slice(pos + 1);
        oversized = false;
      }
      if (buffer.length > 1024 * 1024) { oversized = true; buffer = ''; }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', s => { reason = (reason + s).slice(-4096); });
    child.once('error', () => reject(new Error('无法启动 ' + agent + '，请检查安装和执行权限')));
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (signal.aborted) return reject(signal.reason);
      if (buffer && !oversized) consume(buffer);
      if (code !== 0 || !complete || failed) {
        const detail = /auth|login|log in|unauthorized|401/i.test(reason) ? '请在执行主机上重新登录' :
          /model|effort/i.test(reason) ? '请核对模型 ID、思考等级和账号权限' :
          /quota|rate limit|429/i.test(reason) ? '请检查可用额度' : '请检查登录、权限、网络和 CLI 版本';
        return reject(new Error(agent + ' 执行失败，' + detail));
      }
      resolve({ answer, inspected });
    });
    child.stdin.end(agent === 'Antigravity' ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n' : prompt + '\n');
  });
}

function cleanReportText(text) {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').trim()
    .replace(/(?:sk-[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9_]{20,}|Bearer\s+\S+)/gi, '[已隐藏]');
}

function deliveryReport(data) {
  requireRun(['review','blocked'].includes(data?.status) && typeof data.result === 'string' && data.result.trim(),
    'AI 未返回有效的交付报告，请核对工作树和验证结果');
  const result = cleanReportText(data.result).slice(0, 15500);
  requireRun(result, '交付报告为空');
  return { status: data.status, result, artifacts: typeof data.artifacts === 'string' ? cleanReportText(data.artifacts).slice(0, 8000) : '' };
}

export function readReport(answer, { mode, sessionTaskIds }, inspected) {
  let data;
  try { data = JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '')); } catch {}
  if (mode === 'acceptance') {
    const result = typeof data?.result === 'string' && cleanReportText(data.result);
    requireRun(result && result.length <= 4000 && Object.keys(data).length === 2 &&
      ['pass','return','uncertain'].includes(data.verdict), 'AI 未返回有效的验收结论，请人工核对');
    requireRun(inspected || data.verdict === 'uncertain', '未检测到 AI 成功核对工程的操作，请人工验收');
    return { verdict: data.verdict, result };
  }
  if (sessionTaskIds === undefined) return deliveryReport(data);

  // Match by the project-local IDs sent in the prompt. Never use reply order
  // or return a partial set if one item is missing, duplicated or invalid.
  const invalid = '会话交付报告不完整或任务编号不匹配，请逐项核对';
  requireRun(Array.isArray(sessionTaskIds) && sessionTaskIds.length && Array.isArray(data?.tasks) &&
    data.tasks.length === sessionTaskIds.length && Object.keys(data).length === 1, invalid);
  const reports = new Map();
  for (const row of data.tasks) {
    requireRun(Number.isSafeInteger(row?.id) && row.id > 0 && !reports.has(row.id) &&
      Object.keys(row).every(key => ['id','status','result','artifacts'].includes(key)) &&
      (row.artifacts === undefined || typeof row.artifacts === 'string'), invalid);
    reports.set(row.id, { id: row.id, ...deliveryReport(row) });
  }
  const tasks = sessionTaskIds.map(id => {
    const report = reports.get(id);
    requireRun(reports.delete(id), invalid);
    return report;
  });
  return { tasks };
}

export async function executeAgent(tools, input, emit, signal, options) {
  const { plan } = input;
  const { git } = tools;
  signal.throwIfAborted();
  const fresh = await planAgent(tools, input, options);
  requireRun(JSON.stringify(plan) === JSON.stringify(fresh), '执行环境或工作树已变化，请重新确认');
  signal.throwIfAborted();
  if (plan.create) {
    emit('建立工作树');
    await makeDir(dirname(plan.cwd), { recursive: true, mode: 0o700 });
    await git(plan.root, ['worktree', 'add', '--quiet', '--', plan.cwd, plan.branch]);
    // Board Git calls disable all repository hooks. Install only the authorized
    // fixed entry before starting the first agent in this new checkout.
    if (input.entry) await tools.fillWorktreeEntry(git,plan.root,plan.cwd,input.entry);
  }
  await checkTree(git, plan, true);
  const review = input.mode === 'acceptance';
  emit(review ? '核对任务要求' : '分析任务');
  const { answer, inspected } = await invoke(input, emit, signal);
  emit('核对交付结果');
  const report = readReport(answer, input, inspected);
  if (review) {
    requireRun(await acceptanceSnapshot(git, plan.cwd) === plan.snapshot, '验收期间工作树已变化，请重新验收');
    await checkTree(git, plan, true);
    return report;
  }
  await checkTree(git, plan, false);
  const unresolved = await git(plan.cwd, ['ls-files', '-u']);
  requireRun(!unresolved, '工作树存在未解决的冲突，请人工核对');
  const log = await git(plan.cwd, ['rev-list', '--max-count=100', plan.hash + '..HEAD', '--']);
  return { ...report, commits: log.trim().split('\n').filter(Boolean) };
}
