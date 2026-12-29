import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { access, realpath, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';

const exec = promisify(execFile);
class BoardError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
function ensure(ok, text, status) {
  if (!ok) throw new BoardError(text, status);
}
const flags = [
  '--no-pager', '--no-optional-locks', '--no-replace-objects', '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
  '-c', 'core.quotePath=false', '-c', 'log.showSignature=false',
  '-c', 'i18n.logOutputEncoding=UTF-8', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'
];
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
Object.assign(gitEnv, { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0',
  GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_PAGER: 'cat' });

export async function git(root, args, stdin) {
  try {
    const pending = exec('git', [...flags, '-C', root, ...args], {
      env: gitEnv, timeout: 15000, windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024
    });
    pending.child.stdin?.on('error', () => {});
    pending.child.stdin?.end(stdin);
    const { stdout } = await pending;
    return stdout;
  } catch (error) {
    if (error.code === 'ENOENT') throw new BoardError('未找到 Git，请安装 Git 并检查 PATH', 503);
    if (error.killed) throw new BoardError('读取 Git 超时，请检查仓库', 504);
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new BoardError('Git 输出过大，请缩小改动范围');
    const reason = error.stderr?.trim().split('\n').slice(-2).join(' ').slice(0, 400);
    throw new BoardError(reason || '无法读取此 Git 仓库');
  }
}

export function resolvePath(root, input) {
  ensure(input && typeof input === 'string' && !/^[\\/]{2}|[\x00-\x1f]/.test(input),
    '仅支持本机目录');
  if (process.platform === 'win32') {
    ensure(!/^[a-zA-Z]:(?![\\/])|:.*:/.test(input), '请填写完整的本机路径');
  }
  return resolve(root, input);
}

function statusData(output) {
  const entries = output.split('\0');
  const data = { head: '', oid: '', upstream: '', ahead: 0, behind: 0, dirty: 0,
    staged: 0, unstaged: 0, untracked: 0, conflicts: 0, changes: [] };
  for (let i = 0; i < entries.length; i++) {
    const line = entries[i];
    if (!line) continue;
    if (line.startsWith('# branch.')) {
      const [, key, ...values] = line.split(' ');
      const value = values.join(' ');
      if (key === 'branch.head') data.head = value === '(detached)' ? '' : value;
      if (key === 'branch.oid') data.oid = value === '(initial)' ? '' : value;
      if (key === 'branch.upstream') data.upstream = value;
      if (key === 'branch.ab') {
        data.ahead = Number(values[0]);
        data.behind = Math.abs(Number(values[1]));
      }
      continue;
    }
    const type = line[0];
    if (!['1','2','u','?'].includes(type)) continue;
    const status = type === '?' ? '??' : line.slice(2, 4);
    const offset = { '1': 8, '2': 9, 'u': 10, '?': 1 }[type];
    const path = line.split(' ').slice(offset).join(' ');
    const from = type === '2' ? entries[++i] : '';
    if (type === '?') data.untracked++;
    else if (type === 'u') data.conflicts++;
    else {
      if (status[0] !== '.') data.staged++;
      if (status[1] !== '.') data.unstaged++;
    }
    data.dirty++;
    if (data.changes.length < 150) data.changes.push({ status, path, from });
  }
  return data;
}

function worktrees(output) {
  return output.split('\0\0').filter(Boolean).map(block => {
    const fields = Object.create(null);
    for (const line of block.split('\0')) {
      const space = line.indexOf(' ');
      if (space !== -1) fields[line.slice(0, space)] = line.slice(space + 1);
      else if (line) fields[line] = true;
    }
    return { path: fields.worktree, oid: fields.HEAD || '',
      branch: fields.branch?.replace(/^refs\/heads\//, '') || '',
      locked: !!fields.locked, prunable: !!fields.prunable };
  });
}

function parseRefs(output, status, trees) {
  const rows = output.split('\n').filter(Boolean).map(line => {
    const [full, hash, date, tracking, sym, subject] = line.split('\0');
    const remote = full.startsWith('refs/remotes/');
    const name = full.replace(/^refs\/(heads|remotes)\//, '');
    const active = !remote && status.head === name;
    return { full, name, remote, hash, date, tracking, sym, subject, active,
      worktree: remote ? '' : trees.find(tree => tree.branch === name)?.path || '' };
  }).filter(row => !row.sym && row.full !== 'refs/heads/board/tasks' &&
    !/^refs\/remotes\/[^/]+\/board\/tasks$/.test(row.full));
  const local = new Set(rows.filter(r => !r.remote).map(r => r.name));
  for (const row of rows) {
    if (row.remote && local.has(row.name)) row.name = row.full;
  }
  if (!status.oid && status.head && !local.has(status.head)) {
    rows.unshift({ name: status.head, full: 'refs/heads/' + status.head, remote: false, hash: '',
      active: true, date: '', tracking: '', subject: '', worktree: trees[0]?.path || '' });
  }
  return rows.sort((a, b) => Number(b.active) - Number(a.active) || Number(a.remote) - Number(b.remote)
    || b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

const branchQuery = ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(committerdate:iso-strict)%00%(upstream:short)%00%(symref)%00%(subject)', 'refs/heads/', 'refs/remotes/'];
const treeQuery = ['worktree', 'list', '--porcelain', '-z'];

export async function inspect(project) {
  const row = { id: project.id, kind: 'unbound', root: '', message: '未绑定目录', branches: [], worktrees: [] };
  if (!project.path) return row;
  try {
    const path = resolvePath(process.cwd(), project.path);
    row.root = path;
    const info = await stat(path);
    ensure(info.isDirectory(), '路径不是目录');
    row.root = await realpath(path);
    try { await access(join(row.root, '.git')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return { ...row, kind: 'folder', message: '普通目录' };
    }
    const [s, r, w] = await Promise.all([
      git(row.root, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=normal', '--ignore-submodules=all']),
      git(row.root, branchQuery), git(row.root, treeQuery)
    ]);
    const status = statusData(s);
    const trees = worktrees(w);
    const refs = parseRefs(r, status, trees);
    for (const tree of trees) {
      if (tree.prunable || !tree.path) continue;
      const isPrimary = resolve(tree.path) === resolve(row.root);
      tree.primary = isPrimary;
      try {
        const info = isPrimary ? status : statusData(await git(tree.path, ['status',
          '--porcelain=v2', '--branch', '-z', '--untracked-files=normal', '--ignore-submodules=all']));
        for (const k of ['dirty','staged','unstaged','untracked','conflicts','changes']) tree[k] = info[k];
      } catch (error) {
        tree.warning = error.message.slice(0, 300);
      }
    }
    const base = [project.base, 'main', 'master', status.head, refs[0]?.name].find(name => name && refs.some(b => b.name === name)) || '';
    return { ...row, ...status, kind: 'repo', message: '', worktrees: trees, branches: refs, base,
      missingBase: !!project.base && project.base !== base };
  } catch (error) {
    return { ...row, kind: error.code === 'ENOENT' ? 'missing' : 'error',
      message: error.code === 'ENOENT' ? '目录不存在，请重新绑定' : error.message.slice(0, 400) };
  }
}

export async function inspectAll(projects) {
  const pending = projects.filter(p => !p.archived);
  const result = {};
  async function next() {
    while (pending.length) {
      const project = pending.shift();
      result[project.id] = await inspect(project);
    }
  }
  await Promise.all([next(), next()]);
  return result;
}

function selected(repo, name) {
  ensure(repo.kind === 'repo', repo.message || '未连接 Git');
  const branch = repo.branches.find(b => b.name === name);
  ensure(branch, '分支不存在，请刷新 Git 状态', 409);
  ensure(branch.hash, '仓库尚无提交');
  return branch;
}

async function commitLog(root, rev) {
  const out = await git(root, ['log', '-z', '--max-count=40', '--format=%H%x00%aI%x00%an%x00%s', rev, '--']);
  const parts = out.split('\0');
  const result = [];
  for (let i = 0; i + 3 < parts.length; i += 4) {
    result.push({ hash: parts[i], date: parts[i + 1], author: parts[i + 2], subject: parts[i + 3] });
  }
  return result;
}

function fileStats(output) {
  const rows = output.split('\0').filter(Boolean).map(line => {
    const [plus, minus, ...path] = line.split('\t');
    return { plus, minus, path: path.join('\t') };
  });
  return { files: rows.slice(0, 150), total: rows.length,
    added: rows.reduce((sum, f) => sum + (Number(f.plus) || 0), 0),
    deleted: rows.reduce((sum, f) => sum + (Number(f.minus) || 0), 0) };
}

// Read the graph without running status in every linked worktree. Only the
// development tips selected here may start a walk (never --all or a client rev).
export async function history(project, { branch = '', local = false, offset = 0, snapshot = '', commit = '' } = {}) {
  ensure(Number.isSafeInteger(offset) && offset >= 0 && offset <= 0x7fffffff, '提交位置无效');
  ensure(typeof branch === 'string' && !(local && branch), '分支范围无效');
  const root = resolvePath(process.cwd(), project.path);
  try { await access(join(root, '.git')); }
  catch { throw new BoardError('无法访问此 Git 仓库，请检查项目路径'); }
  const [refs, trees, tags, path] = await Promise.all([
    git(root, branchQuery), git(root, treeQuery),
    git(root, ['for-each-ref', '--format=%(refname:strip=2)%00%(objectname)%00%(*objectname)', 'refs/tags/']),
    realpath(root)
  ]);
  const primary = worktrees(trees).find(w => resolve(w.path) === path);
  const head = primary?.branch || '';
  const branches = parseRefs(refs, { head, oid: primary?.oid }, []).filter(b => b.hash);
  const targets = branch ? [selected({ kind: 'repo', branches }, branch)] : branches.filter(b => !local || !b.remote);
  const tips = new Set(targets.map(b => b.hash));
  const detached = !head && primary?.oid;
  if (!branch && detached) tips.add(detached);
  const labels = new Map();
  function label(hash, kind, name) {
    if (!labels.has(hash)) labels.set(hash, []);
    labels.get(hash).push({ kind, name });
  }
  if (detached) label(detached, 'head', 'HEAD');
  for (const b of branches) label(b.hash, b.active ? 'head' : b.remote ? 'remote' : 'local', b.name);
  for (const line of tags.split('\n')) {
    if (!line) continue;
    const [name, object, peeled] = line.split('\0');
    label(peeled || object, 'tag', name);
  }

  // Never splice two different walks together if a branch moves while paging.
  const key = createHash('sha256').update(JSON.stringify([branch, local, [...tips], [...labels]])).digest('hex');
  ensure(!(offset || commit) || snapshot === key, '分支或标签已变化，请刷新提交历史', 409);
  const pageSize = 80;
  const commits = [];
  if (tips.size) {
    const out = await git(root, ['log', '--topo-order', '--no-notes', '--no-color', '-z',
      '--format=%H%x00%P%x00%cI%x00%an%x00%s%x00%b', '--skip=' + offset,
      '--max-count=' + (commit ? 1 : pageSize + 1), '--stdin', '--'], [...tips].join('\n') + '\n');
    const parts = out.split('\0');
    for (let i = 0; i + 5 < parts.length; i += 6) {
      const hash = parts[i];
      commits.push({ hash, parents: parts[i + 1].split(' ').filter(Boolean), date: parts[i + 2],
        author: parts[i + 3], subject: parts[i + 4], body: parts[i + 5].trim(), refs: labels.get(hash) || [] });
    }
  }
  if (commit) {
    // Verify the exact row before reading file names. Merge stats are relative
    // to the first parent. A root commit is compared with the empty tree.
    const row = commits[0];
    ensure(row?.hash === commit, '提交已变化，请刷新提交历史', 409);
    const diff = row.parents.length ? ['diff', row.parents[0]] : ['diff-tree', '--root', '-r', '--no-commit-id'];
    return fileStats(await git(root, [...diff, '--no-ext-diff', '--no-textconv', '--no-renames',
      '--numstat', '-z', row.hash, '--']));
  }
  return { snapshot: key, more: commits.length > pageSize, commits: commits.slice(0, pageSize),
    branches: offset ? undefined : branches.map(({ name, remote }) => ({ name, remote })) };
}

export async function compare(project, name, baseName) {
  const repo = await inspect(project);
  const target = selected(repo, name);
  const base = selected(repo, baseName || repo.base);
  const result = { target, base, ahead: 0, behind: 0, ...fileStats(''), commits: [] };
  if (base.name === target.name) {
    result.commits = await commitLog(repo.root, target.hash);
    return result;
  }
  const range = base.hash + '...' + target.hash;
  const counts = (await git(repo.root, ['rev-list', '--left-right', '--count', range, '--'])).trim().split(/\s+/);
  [result.behind, result.ahead] = counts.map(Number);
  result.commits = await commitLog(repo.root, base.hash + '..' + target.hash);
  let ancestor;
  try { ancestor = (await git(repo.root, ['merge-base', base.hash, target.hash])).trim(); }
  catch { result.unrelated = true; return result; }
  Object.assign(result, fileStats(await git(repo.root, ['diff', '--no-ext-diff', '--no-textconv',
    '--no-renames', '--numstat', '-z', ancestor, target.hash, '--'])));
  return result;
}
