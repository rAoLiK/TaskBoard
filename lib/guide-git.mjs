// Also sent to the verified SSH host. The guide lives outside refs/heads and
// never changes the task branch, the checked-out code or the project index.
import { createHash as guideHash } from 'node:crypto';
import { stat as guideStat } from 'node:fs/promises';
import { join as guideJoin } from 'node:path';

const guideRef = 'refs/board/guide';
const legacyEntry = '5754125d7e28e6c706fb3a80c9a7f9067fc5b2c6';
const revisionPattern = /^<!-- taskboard-guide:(\d+) -->\n/;
const docGit = ['-c','user.name=Engineering Board','-c','user.email=board@localhost','-c','commit.gpgSign=false'];
function checkGuide(ok, message) {
  if (!ok) throw new Error(message);
}
function objectId(type, content, length) {
  return guideHash(length === 64 ? 'sha256' : 'sha1')
    .update(type + ' ' + Buffer.byteLength(content) + '\0').update(content).digest('hex');
}
export async function syncGuide(git, path, text, oidLength) {
  const version = Number(revisionPattern.exec(text)?.[1]);
  checkGuide(Number.isSafeInteger(version) && version > 0 && text.length <= 128000 &&
    text.includes('board/tasks:tasks.jsonl') && text.includes('priority'), '维护规范模板缺失或无效');
  const run = async (args,input) => (await git(path,args,input)).trim();
  const blob = objectId('blob',text,oidLength);
  const tree = objectId('tree',Buffer.concat([Buffer.from('100644 TASKS.md\0'),Buffer.from(blob,'hex')]),oidLength);
  const find = async () => (await git(path,['for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(symref)%00%(tree)%00%(subject)',guideRef]))
    .split('\n').find(row => row.startsWith(guideRef+'\0'))?.split('\0');
  const current = await find();
  const [,head,symbolic,oldTree,subject] = current || [];
  if (current) {
    const managed = /^taskboard: guide v(\d+) ([0-9a-f]{40,64})$/.exec(subject);
    checkGuide(!symbolic && managed && managed[2] === oldTree, '规范引用已有其他内容，已保留，请核对 ' + guideRef);
    checkGuide(Number(managed[1]) <= version, '工程规范版本更新，请先升级本机看板');
    if (tree === oldTree) return {version,head};
  }
  checkGuide(await run(['hash-object','-w','--stdin'],text) === blob, '规范内容校验失败');
  checkGuide(await run(['mktree'],'100644 blob '+blob+'\tTASKS.md\n') === tree, '规范文件校验失败');
  const next = await run([...docGit,'commit-tree',tree,...(head ? ['-p',head] : [])],
    'taskboard: guide v'+version+' '+tree+'\n');
  try {
    await run(['update-ref','--no-deref','-m','board: sync guide',guideRef,next,head || '0'.repeat(oidLength)]);
  } catch {
    const latest = await find();
    checkGuide(latest && !latest[2] && latest[3] === tree, '规范引用已变化，请刷新重试');
    return {version,head:latest[1]};
  }
  return {version,head:next};
}

// One-time migration only for explicitly selected branches using the exact
// original standalone template. Never insert into missing or customized files.
async function migrateEntry(git,root,branch,entry) {
  checkGuide(entry?.includes('git show refs/board/guide:TASKS.md') && entry.length <= 16000, '入口模板缺失或无效');
  const list = await git(root,['worktree','list','--porcelain','-z']);
  const target = 'branch refs/heads/' + branch;
  const block = list.split('\0\0').map(row => row.split('\0')).find(fields => fields.includes(target));
  checkGuide(branch !== 'board/tasks' && block && !block.some(s=>/^(locked|prunable)\b/.test(s)),
    branch+' 未检出或工作树不可用');
  const path = block[0].slice('worktree '.length);
  const run = async (args,input) => (await git(path,args,input)).trim();
  const common = ['rev-parse','--path-format=absolute','--git-common-dir'];
  checkGuide(await run(common) === (await git(root,common)).trim() &&
    await run(['symbolic-ref','HEAD']) === 'refs/heads/'+branch, '工作树或开发分支已变化');
  const line = await run(['ls-tree','HEAD','--','AGENTS.md']);
  const old = /^100644 blob ([0-9a-f]+)\tAGENTS\.md$/.exec(line)?.[1];
  if (old === objectId('blob',entry,old?.length)) return;
  checkGuide(old === legacyEntry, branch+' 的 AGENTS.md 并非原版入口，请保留原文并手工合并');
  const dir = await run(['rev-parse','--absolute-git-dir']);
  for (const name of ['MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','rebase-merge','rebase-apply','sequencer','index.lock']) {
    const busy = await guideStat(guideJoin(dir,name)).catch(e => { if (e.code !== 'ENOENT') throw e; });
    checkGuide(!busy,branch+' 正在进行其他 Git 操作，已暂停入口更新');
  }
  const before = await git(path,['cat-file','blob',old]);
  const lines = value => value.trimEnd().split('\n');
  const removed = lines(before), added = lines(entry);
  const patch = ['--- a/AGENTS.md','+++ b/AGENTS.md',
    '@@ -1,'+removed.length+' +1,'+added.length+' @@',
    ...removed.map(l=>'-'+l),...added.map(l=>'+'+l),''].join('\n');
  const start = await run(['rev-parse','HEAD']);
  checkGuide(block.includes('HEAD '+start) && !await run(['status','--porcelain','--','AGENTS.md']) &&
    await run(['hash-object','--no-filters','--','AGENTS.md']) === old,branch+' 的入口或检出版本已变化，保留现场');
  await run(['apply','--unidiff-zero','--whitespace=nowarn','-'],patch);
  const intact = async () => await run(['hash-object','--no-filters','--','AGENTS.md']) === objectId('blob',entry,old.length)
    && await run(['rev-parse','HEAD']) === start && await run(['symbolic-ref','HEAD']) === 'refs/heads/'+branch;
  try {
    checkGuide(await intact(), '入口提交前工作树已变化');
    await run([...docGit,'commit','--only','-m','docs: read the shared task board guide','--','AGENTS.md']);
  } catch (error) {
    if (await intact()) await run(['apply','--reverse','--unidiff-zero','--whitespace=nowarn','-'],patch);
    throw error;
  }
}

export async function syncGuides(git,requests,rows,guide,manageWorktrees) {
  if (!guide) return;
  for (const request of requests) {
    const row = rows[request.id];
    if (!row?.head || request.mode === 'write') continue;
    try {
      row.guide = await syncGuide(git,request.path,guide.text,row.head.length);
      for (const branch of request.entries || []) {
        await migrateEntry(git,request.path,branch,guide.entry);
      }
      if (request.worktrees) {
        row.worktrees = await manageWorktrees(git,request.path,guide.entry,request.worktrees === 'install');
      }
    } catch (error) {
      // An unavailable guide must not hide valid engineering tasks.
      row.guideError = error.message.slice(0,320);
    }
  }
}
