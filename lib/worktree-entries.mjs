// Also sent over SSH. Only an explicit installation may add a hook or exclude rules.
// Normal sync and the developer worker never invoke repository-supplied code.
import { join as entryPath } from 'node:path';
import { lstat as entryStat, mkdir as entryMkdir, readFile as entryRead,
  realpath as entryReal, writeFile as entryWrite } from 'node:fs/promises';

const entryFiles = ['AGENTS.md','CLAUDE.md'];
const entryMarker = '<!-- taskboard: local worktree entry -->\n';
const entryRules = '# taskboard: local worktree entries\n/AGENTS.md\n/CLAUDE.md\n';
const guidePointer = 'git show refs/board/guide:TASKS.md';
const entryCheck = (ok,message) => { if (!ok) throw new Error(message); };

function entryContents(template) {
  entryCheck(template?.includes(guidePointer) && template.length <= 16000 && !template.includes('\0'),'规范入口模板无效');
  return [entryMarker + template, entryMarker + '@AGENTS.md\n'];
}

// Git for Windows also provides /bin/sh. Quote the fixed templates as data.
// Never run a script from the checkout, and never write tracked or staged paths.
function checkoutHook(template) {
  const [agents,claude] = entryContents(template).map(text=>"'" + text.replaceAll("'","'\\''") + "'");
  return `#!/bin/sh
# taskboard: local worktree entries v1
[ "$3" = 1 ] || exit 0
git rev-parse --verify --quiet refs/board/guide:TASKS.md >/dev/null || exit 0
ref=$(git symbolic-ref --quiet HEAD)
tasks=false
if [ "$ref" = refs/heads/board/tasks ] || [ "$(git ls-tree --name-only HEAD)" = tasks.jsonl ]; then
  tasks=true
fi
entry() {
  file=$1
  [ ! -L "$file" ] || return 0
  git ls-files --error-unmatch -- "$file" >/dev/null 2>&1 && return 0
  git cat-file -e "HEAD:$file" 2>/dev/null && return 0
  if [ "$tasks" = true ]; then
    # A branch switch can leave an ignored local stub in the task-only tree.
    [ -f "$file" ] || return 0
    expected=$(printf '%s' "$2" | git hash-object --stdin) || return 0
    actual=$(git hash-object --no-filters -- "$file") || return 0
    if [ "$actual" = "$expected" ]; then rm -- "$file"; fi
    return 0
  fi
  [ ! -e "$file" ] || return 0
  git check-ignore -q -- "$file" || return 0
  (set -C; printf '%s' "$2" > "$file") || echo "taskboard: check $file" >&2
}
entry AGENTS.md ${agents}
if [ "$tasks" = true ] || { [ ! -f .claude/CLAUDE.md ] && [ -f AGENTS.md ] && [ ! -L AGENTS.md ]; }; then
  entry CLAUDE.md ${claude}
fi
exit 0
`;
}

async function entryNode(path) {
  try { return await entryStat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function entryText(path) {
  const node = await entryNode(path);
  if (!node) return null;
  entryCheck(node.isFile() && node.size <= 1024*1024,'请核对文件类型或大小：'+path);
  return entryRead(path,'utf8');
}

async function entryCommon(git,root) {
  return entryReal((await git(root,['rev-parse','--path-format=absolute','--git-common-dir'])).trim());
}

async function installHook(git,root,common,template) {
  // git-read disables hooks through one command-line override. Refuse any
  // additional value at system, global, repository or worktree scope.
  const paths = (await git(root,['config','--get-all','core.hooksPath'])).trim();
  entryCheck(paths === (process.platform === 'win32' ? 'NUL' : '/dev/null'),'已有自定义 core.hooksPath，保留原配置');
  for (const dir of ['hooks','info']) {
    const path = entryPath(common,dir);
    if (!await entryNode(path)) await entryMkdir(path);
    entryCheck((await entryStat(path)).isDirectory(),'保留已有 Git 目录或符号链接：'+dir);
  }
  const path = entryPath(common,'hooks','post-checkout');
  const existing = await entryText(path), hook = checkoutHook(template);
  entryCheck(existing === null || existing === hook,'已有其他 post-checkout 钩子，已保留');
  const exclude = entryPath(common,'info','exclude');
  const rules = (await entryText(exclude)) || '';
  if (!rules.replace(/\r\n/g,'\n').includes(entryRules)) {
    await entryWrite(exclude,'\n'+entryRules,{flag:'a'});
  }
  if (existing === null) await entryWrite(path,hook,{flag:'wx',mode:0o755});
  entryCheck(process.platform === 'win32' || ((await entryStat(path)).mode & 0o111),'post-checkout 钩子没有执行权限');
}

// A checked-out branch may already have local rules. A missing tracked file
// can be an intentional deletion. In either case leave the user's files alone.
export async function fillWorktreeEntry(git,root,dir,template,common) {
  common ||= await entryCommon(git,root);
  entryCheck(await entryCommon(git,dir) === common &&
    await entryReal((await git(dir,['rev-parse','--show-toplevel'])).trim()) === await entryReal(dir),
    '工作树归属已变化，请核对 '+dir);
  const contents = entryContents(template);
  const created = [], warnings = [];
  const agents = entryPath(dir,'AGENTS.md');
  for (const [i,name] of entryFiles.entries()) {
    let path = entryPath(dir,name);
    if (i && !await entryNode(path)) {
      const folder = entryPath(dir,'.claude');
      if ((await entryNode(folder))?.isDirectory() && await entryNode(entryPath(folder,name))) {
        path = entryPath(folder,name);
      }
    }
    const previous = await entryText(path);
    if (previous !== null) {
      if (!previous.includes(guidePointer) && !(i && /@(?:\.\.\/|\.\/)?AGENTS\.md\b/.test(previous))) {
        warnings.push(name+' 已有自定义内容，请核对规范入口');
      }
      continue;
    }
    if (i && !(await entryNode(agents))?.isFile()) break;
    if ((await git(dir,['ls-files','--',name])).trim() || (await git(dir,['ls-tree','HEAD','--',name])).trim()) {
      warnings.push(name+' 已跟踪但当前缺失，保留工作树状态');
      continue;
    }
    const branch = (await git(dir,['rev-parse','--symbolic-full-name','HEAD'])).trim();
    if (branch === 'refs/heads/board/tasks' || (await git(dir,['ls-tree','--name-only','HEAD'])).trim() === 'tasks.jsonl') break;
    await git(dir,['check-ignore','-q','--',name]);
    await entryWrite(path,contents[i],{flag:'wx'});
    created.push(name);
  }
  return {created,warnings};
}

export async function worktreeEntries(git,root,template,install) {
  const common = await entryCommon(git,root);
  if (install) await installHook(git,root,common,template);
  const list = await git(root,['worktree','list','--porcelain','-z']);
  const result = [];
  for (const block of list.split('\0\0').filter(Boolean)) {
    const fields = block.split('\0');
    const branch = fields.find(f=>f.startsWith('branch refs/heads/'))?.slice(18) || 'detached';
    const dir = fields[0].slice('worktree '.length);
    if (branch === 'board/tasks' || fields.includes('bare')) continue;
    if (fields.some(f=>/^(locked|prunable)\b/.test(f))) {
      result.push({branch,created:[],warnings:['工作树锁定或不可用']});
      continue;
    }
    try { result.push({branch,...await fillWorktreeEntry(git,root,dir,template,common)}); }
    catch (error) { result.push({branch,created:[],warnings:[error.message]}); }
  }
  return result;
}
