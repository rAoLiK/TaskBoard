import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectAll, compare, history } from './git.mjs';
import { ROOT, replaceFile } from './store.mjs';
import core from '../web/model.js';

const { ensure, BoardError } = core;
const configFile = store => join(store.dir, 'connections.json');
const cacheFile = store => join(store.dir, 'git-cache.json');
const label = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const endpoint = /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9_.-]{0,252}$/;

export function profile(input) {
  const { name, target, fallback = '', machine = '' } = input || {};
  ensure(typeof name === 'string' && label.test(name), '请用英文、数字、点、横线或下划线命名连接');
  for (const host of [target, ...(fallback ? [fallback] : [])]) {
    ensure(typeof host === 'string' && endpoint.test(host), '请填写已有 SSH 别名或 user@host。端口在 SSH 配置中设置。');
  }
  ensure(typeof fallback === 'string' && typeof machine === 'string' && machine.length <= 255, 'SSH 配置无效');
  return { name, target, fallback, machine };
}

export async function profiles(store) {
  try {
    const rows = JSON.parse(await readFile(configFile(store), 'utf8'));
    ensure(Array.isArray(rows) && rows.length <= 50, '最多支持 50 个 SSH 连接');
    return rows.map(profile);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new BoardError('无法读取 connections.json。' + error.message);
  }
}

// Only this fixed reader and a base64-encoded JSON request travel over stdin.
// No board contents, key material, git write routines or user-provided shell commands.
const reader = await readFile(join(ROOT, 'lib', 'git-read.mjs'), 'utf8');
export function probeCode(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64');
  return reader + `
import { hostname, homedir } from 'node:os';
import { readdir } from 'node:fs/promises';
const input = JSON.parse(Buffer.from('${data}', 'base64').toString('utf8'));
async function run() {
  const machine = hostname();
  if (input.machine && input.machine !== machine) throw new Error('服务器名称不匹配，请重新验证 SSH 连接');
  if (input.method === 'probe') return { machine, home: homedir(), node: process.version };
  if (input.method === 'inspect') return inspectAll(input.projects);
  if (input.method === 'compare') return compare(input.project, input.target, input.base);
  if (input.method === 'history') return history(input.project, input.options);
  if (input.method === 'folders') {
    const root = input.path || join(homedir(), 'work');
    const result = [];
    const dirs = await readdir(root, { withFileTypes: true });
    for (const dir of dirs.slice(0, 1000)) {
      if (!dir.isDirectory() || dir.name.startsWith('.')) continue;
      const path = join(root, dir.name);
      try {
        const info = await stat(join(path, '.git'));
        result.push({ name: dir.name, path, linked: info.isFile() });
      } catch {}
    }
    return result;
  }
  throw new Error('不支持该操作');
}
try { console.log('BOARD_REPLY=' + JSON.stringify({ result: await run() })); }
catch (error) { console.log('BOARD_REPLY=' + JSON.stringify({ error: error.message, status: error.status })); }
`;
}

// A long-running SSH worker must also stop if the desktop goes away. Keep its
// stdin open after transferring the fixed module and renew the lease every 5 s.
// The shell sees only this constant entry point, never any request data.
export const streamEntry = `
const lines = require("node:readline").createInterface({ input: process.stdin });
const controller = new AbortController();
globalThis.boardSignal = controller.signal;
const stop = () => controller.abort();
const timer = setTimeout(stop, 25000);
lines.on("close", stop);
lines.on("line", () => timer.refresh());
lines.once("line", async source => {
  try { await import("data:text/javascript;base64," + source); }
  catch { process.exitCode = 1; }
  finally { clearTimeout(timer); lines.close(); process.stdin.destroy(); }
});
`;

export function sshRequest(host, payload, encode, { progress, signal } = {}) {
  ensure(endpoint.test(host), 'SSH 目标无效');
  signal?.throwIfAborted();
  const command = progress ? "node -e '" + streamEntry + "'" : 'node --input-type=module';
  const args = ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'UpdateHostKeys=no', '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes',
    '-o', 'ConnectTimeout=6', '-o', 'ConnectionAttempts=1', '-o', 'RequestTTY=no',
    '-o', 'ServerAliveInterval=8', '-o', 'ServerAliveCountMax=3',
    '-o', 'PermitLocalCommand=no', '-o', 'ForwardX11=no', '--', host, command];
  return new Promise((ok, fail) => {
    const child = spawn('ssh', args, { windowsHide: true, stdio: 'pipe',
      timeout: progress ? 0 : 28000 });
    const output = [];
    let reason = '', size = 0, pending = '';
    child.stdin.on('error', () => {});
    child.on('error', err => fail(new BoardError(err.code === 'ENOENT' ? '未找到 OpenSSH 客户端' : 'SSH 启动失败', 503)));
    if (progress) child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (progress) {
        const rows = (pending + chunk).split('\n');
        pending = rows.pop();
        if (pending.length > 1024 * 1024) child.kill();
        for (const row of rows) {
          if (row.startsWith('BOARD_PROGRESS=')) progress(row.slice('BOARD_PROGRESS='.length));
          if (row.startsWith('BOARD_REPLY=')) output[0] = Buffer.from(row);
        }
        return;
      }
      size += chunk.length;
      if (size > 16 * 1024 * 1024) child.kill();
      else output.push(chunk);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', s => { reason = (reason + s).slice(-2000); });
    child.on('close', code => {
      const row = Buffer.concat(output).toString('utf8').split('\n').findLast(s => s.startsWith('BOARD_REPLY='));
      if (code !== 0 || !row) {
        const detail = /host key|identification has changed/i.test(reason) ? '主机密钥未通过验证'
          : /permission denied/i.test(reason) ? '当前用户未通过免交互认证'
          : /node:|not found|syntaxerror/i.test(reason) ? '请确认服务器的 Node.js 版本为 20 或更高'
          : size > 16 * 1024 * 1024 ? '返回数据过大' : '连接超时或不可达';
        return fail(new BoardError('SSH ' + host + ' · ' + detail, 503));
      }
      try {
        const obj = JSON.parse(row.slice('BOARD_REPLY='.length));
        if (obj.error) return fail(new BoardError(String(obj.error).slice(0, 400), [403,404,409].includes(obj.status) ? obj.status : 400));
        ok(obj.result);
      } catch { fail(new BoardError('无法解析服务器返回的 Git 数据', 502)); }
    });
    const code = encode(payload, host);
    if (!progress) return child.stdin.end(code);
    const heartbeat = setInterval(() => {
      if (child.stdin.writable) child.stdin.write('\n');
    }, 5000);
    let deadline;
    const stop = () => {
      clearInterval(heartbeat);
      child.stdin.end();
      deadline = setTimeout(() => child.kill(), 10000);
    };
    child.once('close', () => {
      clearInterval(heartbeat);
      clearTimeout(deadline);
      signal?.removeEventListener('abort', stop);
    });
    signal?.addEventListener('abort', stop, { once: true });
    child.stdin.write(Buffer.from(code).toString('base64') + '\n');
  });
}

export async function remote(connection, data, encode = probeCode) {
  ensure(connection, '尚未配置该 SSH 连接，请在项目管理中绑定', 409);
  const c = profile(connection);
  const input = { ...data, machine: c.machine };
  try { return await sshRequest(c.target, input, encode); }
  catch (error) {
    if (!c.fallback || error.status !== 503 || /主机密钥/.test(error.message)) throw error;
    return sshRequest(c.fallback, input, encode);
  }
}

export async function configure(store, input, remove = false) {
  const connection = profile(input);
  let info;
  if (!remove) {
    info = await remote({ ...connection, machine: '' }, { method: 'probe' });
    connection.machine = info.machine;
  }
  return store.exclusive(async () => {
    const old = await profiles(store);
    const rows = old.filter(c => c.name !== connection.name);
    ensure(rows.length < 50 || remove, '最多支持 50 个 SSH 连接');
    if (!remove) rows.push(connection);
    await replaceFile(configFile(store), JSON.stringify(rows, null, 2) + '\n');
    return { profiles: rows, info };
  });
}
export async function discover(store, host, path) {
  const c = (await profiles(store)).find(c => c.name === host);
  ensure(!path || (typeof path === 'string' && /^\/[^/]/.test(path) && !path.includes('\0')), '请输入服务器上的绝对路径');
  return remote(c, { method: 'folders', path });
}

const requestProject = p => ({ id: p.id, path: p.path, base: p.base });
const identity = p => JSON.stringify([p.host, p.path, p.base]);
async function cache(store) {
  try { return JSON.parse(await readFile(cacheFile(store), 'utf8')) || {}; }
  catch { return {}; }
}

export async function snapshots(store, projects, { cachedOnly = false } = {}) {
  const active = projects.filter(p => !p.archived);
  const old = await cache(store);
  const saved = {};
  const result = {};
  const groups = new Map();
  for (const p of active) {
    const host = p.host || '';
    if (!groups.has(host)) groups.set(host, []);
    groups.get(host).push(p);
  }
  const conns = await profiles(store);
  await Promise.all([...groups.entries()].map(async ([host, list]) => {
    if (!cachedOnly) {
      try {
        const rows = host ? await remote(conns.find(c => c.name === host), { method: 'inspect', projects: list.map(requestProject) })
          : await inspectAll(list);
        for (const p of list) {
          const info = { ...rows[p.id], host, synced: new Date().toISOString(), stale: false };
          result[p.id] = info;
          saved[p.id] = { key: identity(p), info };
        }
        return;
      } catch (error) {
        for (const p of list) result[p.id] = { id: p.id, host, root: p.path, kind: 'error',
          message: error.message, branches: [], worktrees: [], stale: true };
      }
    }
    for (const p of list) {
      if (old[p.id]?.key !== identity(p)) continue;
      saved[p.id] = old[p.id];
      result[p.id] = { ...old[p.id].info, stale: true, error: result[p.id]?.message || '' };
    }
  }));
  if (!cachedOnly && active.length) {
    await store.exclusive(async () => {
      // An inspection started before a project was deleted must not recreate its cache.
      const current = new Map((await store.read()).projects.map(p => [p.id, p]));
      for (const p of active) {
        const now = current.get(p.id);
        if (!now || now.archived || identity(now) !== identity(p)) delete saved[p.id];
      }
      await replaceFile(cacheFile(store), JSON.stringify(saved));
    }).catch(() => {});
  }
  return result;
}

export async function inspectOne(store, project) {
  if (!project.host) return (await inspectAll([project]))[project.id];
  const connection = (await profiles(store)).find(c => c.name === project.host);
  const rows = await remote(connection, { method: 'inspect', projects: [requestProject(project)] });
  return { ...rows[project.id], host: project.host };
}

export async function commitHistory(store, project, options) {
  if (!project.host) return history(project, options);
  const c = (await profiles(store)).find(c => c.name === project.host);
  return remote(c, { method: 'history', project: requestProject(project), options });
}

export async function comparison(store, project, target, base) {
  // CLI and API callers can omit the baseline. Resolve it against live Git
  // data without sending any project instructions to the SSH reader.
  if (!base && project.overrides?.some(row => row.base)) {
    const repo = await inspectOne(store, project);
    base = core.settingsFor(project, target, repo).base;
  }
  if (!project.host) return compare(project, target, base);
  const c = (await profiles(store)).find(c => c.name === project.host);
  return remote(c, { method: 'compare', project: requestProject(project), target, base });
}
