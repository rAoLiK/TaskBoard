import { relative, isAbsolute, sep } from 'node:path';
import core from '../web/model.js';
import { ROOT } from './store.mjs';
import { git, resolvePath, inspect as inspectRepo, compare as compareRefs, history as readHistory, inspectAll as readRepos } from './git-read.mjs';

const { ensure, ref } = core;
export function localPath(input) {
  try { return resolvePath(ROOT, input); }
  catch (error) { throw new core.BoardError(error.message, error.status); }
}
export function portablePath(fullPath) {
  const sub = relative(ROOT, fullPath);
  if (!isAbsolute(sub) && (sub === '..' || !sub.startsWith('..' + sep + '..' + sep)) && sub !== '..' + sep + '..') {
    return sub.split(sep).join('/') || '.';
  }
  return fullPath;
}

function localProject(project) {
  ensure(!project.host, '服务器仓库为只读连接');
  return { ...project, path: project.path ? localPath(project.path) : '' };
}
export const inspect = project => inspectRepo(localProject(project));
export const inspectAll = projects => readRepos(projects.map(localProject));
export async function history(project, options) {
  try { return await readHistory(localProject(project), options); }
  catch (error) { throw new core.BoardError(error.message, error.status); }
}
export async function compare(project, name, baseName) {
  try {
    return await compareRefs(localProject(project), name, baseName);
  } catch (error) { throw new core.BoardError(error.message, error.status); }
}

// Never check out a branch or touch the working tree. Pin the source to the reviewed SHA.
export async function createBranch(project, spec) {
  ensure(!project.host, '服务器仓库只提供只读查询', 403);
  const name = ref(spec.name);
  ensure(name !== 'board/tasks' && name !== 'board' && !name.startsWith('board/tasks/'), '此名称保留给工程任务分支');
  ensure(!name.startsWith('refs/'), '请输入短分支名');
  const repo = await inspect(project);
  const source = repo.branches.find(b => b.name === spec.source);
  ensure(source?.hash, '起点分支不存在或尚无提交', 409);
  ensure(source.hash === spec.hash, '起点已变化，请刷新后再创建', 409);
  ensure(!repo.branches.some(row => row.name === name), '该分支已存在', 409);
  try {
    await git(repo.root, ['check-ref-format', '--branch', name]);
    await git(repo.root, ['branch', '--no-track', '--', name, source.hash]);
  } catch (error) { throw new core.BoardError(error.message, error.status); }
  return { name, source: source.name, hash: source.hash };
}
