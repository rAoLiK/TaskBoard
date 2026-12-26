import { spawn } from 'node:child_process';
import { readFile, unlink, writeFile, mkdir, open } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp, listen, DEFAULT_PORT, HOST } from './server.mjs';
import { ROOT } from './store.mjs';
import core from '../web/model.js';

const file = store => join(store.dir, '.service.json');
const token = () => randomBytes(24).toString('hex');
const urlFor = port => 'http://' + HOST + ':' + port;

async function running(store) {
  try {
    const record = JSON.parse(await readFile(file(store), 'utf8'));
    if (record.dir && record.dir !== store.dir) return null;
    if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535) return null;
    const url = urlFor(record.port);
    const res = await fetch(url + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(1200) });
    const data = await res.json();
    if (res.ok && data.service === 'engineering-board' && data.instance === record.instance) return { ...record, url };
  } catch { /* Missing record or the previous process has exited. */ }
  return null;
}

export async function serve(store, port) {
  const instance = token();
  const admin = token();
  let ending = false;
  const server = createApp(store, { instance, admin, onStop: close });
  async function close() {
    if (ending) return;
    ending = true;
    await new Promise(resolve => server.close(resolve));
    await store.exclusive(async () => {
      try {
        const record = JSON.parse(await readFile(file(store), 'utf8'));
        if (record.instance === instance) await unlink(file(store));
      } catch { /* Another instance may have replaced a stale record. */ }
    });
  }
  const url = await store.exclusive(async () => {
    const existing = await running(store);
    if (existing) return existing.url;
    let address;
    try {
      address = await listen(server, port ?? DEFAULT_PORT);
    } catch (error) {
      if (port != null || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error;
      address = await listen(server, 0);
    }
    try {
      const record = { instance, admin, pid: process.pid, port: server.address().port, dir: resolve(store.dir) };
      await writeFile(file(store), JSON.stringify(record), { mode: 0o600 });
    } catch (error) {
      server.close();
      throw error;
    }
    return address;
  });
  if (server.listening) {
    process.once('SIGINT', close);
    process.once('SIGTERM', close);
  }
  return url;
}

function browse(url) {
  const [bin, args] = process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const proc = spawn(bin, args, { stdio: 'ignore', windowsHide: true, detached: true });
  proc.once('error', () => console.error('请在浏览器打开 ' + url));
  proc.unref();
}

export async function serviceCommand(command, store, port) {
  core.ensure(port == null || (Number.isInteger(port) && port > 0 && port < 65536), '端口应在 1 至 65535 之间');
  if (command === 'serve') {
    console.log(await serve(store, port));
    return;
  }
  let active = await running(store);
  if (command === 'stop') {
    if (!active) { console.log('服务未运行'); return; }
    const res = await fetch(active.url + '/api/stop', { method: 'POST', redirect: 'error',
      headers: { 'X-Board-Admin': active.admin }, signal: AbortSignal.timeout(3000) });
    core.ensure(res.ok, '未能关闭本地服务');
    for (let i = 0; i < 50 && await running(store); i++) await delay(80);
    console.log('已停止看板服务');
    return;
  }
  if (!active) {
    await mkdir(store.dir, { recursive: true, mode: 0o700 });
    const log = await open(join(store.dir, 'server.log'), 'a', 0o600);
    const args = [join(ROOT, 'board.mjs'), 'serve'];
    if (port != null) args.push('--port', String(port));
    const proc = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, BOARD_DATA: store.dir },
      stdio: ['ignore', log.fd, log.fd], detached: true, windowsHide: true });
    proc.unref();
    await log.close();
    for (let i = 0; i < 80 && !active; i++) {
      await delay(100);
      active = await running(store);
      if (proc.exitCode && !active) break;
    }
  }
  core.ensure(active, '启动失败，请检查 ' + join(store.dir, 'server.log'));
  console.log(active.url);
  if (command === 'open') browse(active.url);
}
