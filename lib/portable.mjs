// A portable working copy, with an explicit allowlist. Never walk the data directory.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as zlib from 'node:zlib';
import { ROOT } from './store.mjs';
import { profiles } from './connections.mjs';

export const SOURCES = [
  '.gitattributes', '.gitignore', 'README.md', 'AGENTS.md', 'package.json', 'package-lock.json',
  '启动看板.cmd', '停止看板.cmd', 'board.mjs', 'index.html',
  'lib/connections.mjs', 'lib/git-read.mjs', 'lib/git.mjs', 'lib/server.mjs', 'lib/service.mjs',
  'lib/store.mjs', 'lib/portable.mjs', 'web/model.js', 'web/handoff.js', 'web/api.js',
  'lib/task-sync.mjs', 'lib/task-git.mjs', 'lib/agents.mjs', 'lib/agent-worker.mjs', 'lib/agent-models.mjs',
  'lib/guide-git.mjs', 'lib/worktree-entries.mjs', 'templates/AGENTS.md', 'templates/TASKS.md',
  'web/views.js', 'web/sessions.js', 'web/history.js', 'web/history.css', 'web/dialogs.js', 'web/app.js', 'web/style.css',
  'tests/fixture.mjs', 'tests/browser.mjs', 'tests/git.test.mjs', 'tests/history.test.mjs', 'tests/model.test.mjs',
  'tests/connections.test.mjs', 'tests/server.test.mjs', 'tests/tasks.test.mjs', 'tests/agents.test.mjs',
  'tests/agent-models.test.mjs', 'tests/acceptance.test.mjs', 'tests/batch-acceptance.test.mjs',
  'tests/review-worker.test.mjs', 'tests/pi.test.mjs', 'tests/guide.test.mjs', 'tests/worktree-entries.test.mjs'
];

function checksum(buffer) {
  if (zlib.crc32) return zlib.crc32(buffer);
  // Node 20 has no zlib.crc32. ZIP needs the IEEE CRC of the uncompressed entry.
  let c = 0xffffffff;
  for (const byte of buffer) {
    c ^= byte;
    for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

// A bounded set of UTF-8 filenames and files under 32 MiB fits classic ZIP.
function zip(files) {
  const local = [], central = [];
  let offset = 0, centralSize = 0;
  const dt = new Date();
  const time = dt.getHours() << 11 | dt.getMinutes() << 5 | dt.getSeconds() >> 1;
  const date = (dt.getFullYear() - 1980) << 9 | (dt.getMonth() + 1) << 5 | dt.getDate();
  for (const [path, content] of files) {
    const name = Buffer.from('工程看板/' + path);
    const compressed = zlib.deflateRawSync(content);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50,0);
    header.writeUInt16LE(20,4);
    header.writeUInt16LE(0x800,6);
    header.writeUInt16LE(8,8);
    header.writeUInt16LE(time,10);
    header.writeUInt16LE(date,12);
    header.writeUInt32LE(checksum(content),14);
    header.writeUInt32LE(compressed.length,18);
    header.writeUInt32LE(content.length,22);
    header.writeUInt16LE(name.length,26);
    local.push(header,name,compressed);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50,0);
    index.writeUInt16LE(20,4);
    header.copy(index,6,4,30);
    index.writeUInt32LE(offset,42);
    central.push(index,name);
    centralSize += index.length + name.length;
    offset += header.length + name.length + compressed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);
  end.writeUInt16LE(files.length,8);
  end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(centralSize,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,...central,end]);
}

export async function makePortable(store, includeConnections = false) {
  const files = await Promise.all(SOURCES.map(async path => {
    const contents = await readFile(join(ROOT,path));
    return [path, path.endsWith('.cmd') ? Buffer.from(contents.toString('utf8').replace(/\r?\n/g, '\r\n')) : contents];
  }));
  const state = await store.read();
  files.push(['data/board.json', Buffer.from(JSON.stringify(state,null,2) + '\n')]);
  if (includeConnections) files.push(['data/connections.json', Buffer.from(JSON.stringify(await profiles(store),null,2) + '\n')]);
  return zip(files);
}
