// This module also runs over SSH, with the same restricted Git runner as git-read.mjs.
// Only a one-file orphan branch is writable. Never read or replace the project's index.
const TASK_REF = 'refs/heads/board/tasks';
const TASK_FILE = 'tasks.jsonl';
const validOid = oid => typeof oid === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid);
const taskLimit = 2 * 1024 * 1024;
function requireTask(ok, message, status = 409) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

export async function taskGit(git, request) {
  const { path, mode, expected } = request;
  const run = (args, input) => git(path, args, input);
  const line = async (args, input) => (await run(args, input)).trim();
  requireTask(['read', 'create', 'write'].includes(mode), '任务操作无效', 400);
  requireTask(typeof path === 'string' && /^(?:\/[^/]|[a-zA-Z]:[\\/])/.test(path) && !path.includes('\0'), '工程路径无效', 400);
  requireTask(!expected || validOid(expected), '任务版本无效', 400);
  const [location, refs] = await Promise.all([
    run(['rev-parse', '--is-inside-work-tree', '--show-prefix']),
    run(['for-each-ref', '--format=%(refname)%00%(objectname)%00%(symref)', TASK_REF])
  ]);
  requireTask(location.replaceAll('\r', '') === 'true\n\n', '请选择 Git 工作树根目录');
  const entry = refs.split('\n').find(row => row.startsWith(TASK_REF + '\0'));
  const [, head, symbolic] = entry?.split('\0') || [];
  requireTask(!symbolic, '任务分支不能是符号引用');
  const retry = mode === 'write' && head !== expected;
  const conflict = '工程任务已更新，请刷新并核对后再提交';
  if (mode === 'create') {
    requireTask(!entry && !expected, '工程已有任务分支，请直接接入');
  } else {
    requireTask(validOid(head), '未找到本地 board/tasks 分支，请先接入或恢复任务分支');
    if (retry) {
      // The SSH reply can be lost after update-ref. Only accept the exact same removal
      // on a direct child, and never write on top of a newer head.
      requireTask(expected && request.remove?.length && !request.rows?.length &&
        await line(['log', '-1', '--format=%P', head]) === expected, conflict);
    }
    if (mode === 'read' && expected && expected !== head) {
      try { await run(['merge-base', '--is-ancestor', expected, head]); }
      catch { requireTask(false, '任务历史已分叉或工程位置不匹配，请核对本地 board/tasks 分支'); }
    }
  }
  async function readBody(commit) {
    const tree = await run(['ls-tree', '-z', commit]);
    const file = /^100644 blob ([0-9a-f]{40,64})\ttasks\.jsonl\0$/.exec(tree);
    requireTask(file && validOid(file[1]), '任务分支应只含一个普通文件 tasks.jsonl');
    const size = Number(await line(['cat-file', '-s', file[1]]));
    requireTask(size <= taskLimit, '工程任务文件超过 2 MiB');
    const body = await run(['cat-file', 'blob', file[1]]);
    requireTask(Buffer.byteLength(body) === size && !body.includes('\ufffd'), '任务文件须使用 UTF-8');
    return body;
  }
  let body = head ? await readBody(retry ? expected : head) : '';
  if (mode === 'read') return { head, body };
  // Reject edits while an agent has the tasks branch checked out in a worktree.
  const available = async () => {
    const list = await run(['worktree', 'list', '--porcelain', '-z']);
    requireTask(!list.split('\0').includes('branch ' + TASK_REF), '任务分支正在工作树中编辑，请提交并移除该临时工作树后重试');
  };
  await available();
  if (mode === 'create') {
    body = request.body;
    requireTask(typeof body === 'string', '任务文件无效', 400);
  } else {
    const { rows, remove, adding, clear } = request;
    requireTask(Array.isArray(rows) && Array.isArray(remove) && (rows.length || remove.length || clear), '任务操作无效', 400);
    const lines = body.split(/\r?\n/).filter(s => s.trim());
    const entries = new Map(lines.map(s => [JSON.parse(s.trim()).id, s]));
    const ids = [...remove, ...rows.map(row => row.id)];
    requireTask(ids.every(id => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length, '任务编号无效', 400);
    requireTask(entries.size === lines.length && ids.every(id => adding ? !entries.has(id) : entries.has(id)), '工程任务编号冲突，请刷新');
    for (const id of remove) entries.delete(id);
    for (const row of rows) {
      requireTask(typeof row.title === 'string', '任务标题无效', 400);
      entries.set(row.id, JSON.stringify(row));
    }
    requireTask(!clear || !entries.size, '工程中还有未同步的任务，请先刷新');
    if (clear && !body) return { head, body };
    body = entries.size ? [...entries.values()].join('\n') + '\n' : '';
    if (retry) {
      requireTask(await readBody(head) === body, conflict);
      return { head, body };
    }
  }
  requireTask(Buffer.byteLength(body) <= taskLimit, '工程任务文件超过 2 MiB', 413);
  const blob = await line(['hash-object', '-w', '--stdin'], body);
  requireTask(validOid(blob), '创建任务对象失败');
  const tree = await line(['mktree'], `100644 blob ${blob}\t${TASK_FILE}\n`);
  requireTask(validOid(tree), '创建任务目录失败');
  const title = mode === 'create' ? 'board: initialize project tasks' : request.rows.length === 1 ?
    'board: #' + request.rows[0].id + ' ' + request.rows[0].title.replace(/[\r\n]/g, ' ').slice(0, 100) :
    'board: update project tasks';
  // Git bundles do not include local user settings. Leave the user's config untouched.
  const identity = [];
  const author = await line(['-c', 'user.useConfigOnly=true', 'var', 'GIT_AUTHOR_IDENT']).catch(() => '');
  if (!/^.+ <[^<>]+> /.test(author)) identity.push('-c', 'user.name=Engineering Board', '-c', 'user.email=board@localhost');
  const next = await line([...identity, '-c', 'commit.gpgSign=false', 'commit-tree', tree, ...(head ? ['-p', head] : [])], title + '\n');
  requireTask(validOid(next), '提交任务失败');
  await available();
  try {
    await run(['update-ref', '--no-deref', '-m', 'board: save local tasks', TASK_REF, next, head || '0'.repeat(next.length)]);
  } catch { requireTask(false, '无法更新任务分支，请检查权限或刷新后重试'); }
  return { head: next, body };
}

export async function taskBatch(git, requests) {
  const rows = {};
  for (const request of requests) {
    try { rows[request.id] = await taskGit(git, request); }
    catch (error) { rows[request.id] = { error: error.message.slice(0, 400), status: error.status || 400 }; }
  }
  return rows;
}
