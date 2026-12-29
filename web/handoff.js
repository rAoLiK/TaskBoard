(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./model.js'));
  else root.BoardText = factory(root.BoardCore);
})(globalThis, function (core) {
  'use strict';
  const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
  const iso = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
  function details(state, task, options = {}) {
    const p = core.project(state, task.projectId);
    const repo = options.repo;
    const branch = task.branches[0];
    const ref = repo?.branches?.find(b => b.name === branch);
    const worktree = ref?.worktree;
    const tree = repo?.worktrees?.find(w => w.branch === branch && branch);
    const settings = core.settingsFor(p, branch, repo);
    const lines = [
      '# 任务 ' + core.taskCode(task) + '  ' + task.title,
      '', '项目　' + p.name,
      '阶段　' + core.STATUS[task.status] + ' / ' + task.priority + ' / ' + core.owner(task)
    ];
    const add = (title, text) => { if (text) lines.push('', '## ' + title, '', text); };
    if (task.session) lines.push('会话　' + task.session);
    if (task.model) lines.push('模型　' + task.model);
    if (task.effort) lines.push('思考等级　' + task.effort);
    if (p.host) lines.push('SSH 连接　' + p.host + (options.target ? '（' + options.target + '）' : ''));
    if (p.path) lines.push('项目目录　' + (repo?.root || p.path));
    if (p.taskHead) lines.push('工程任务　board/tasks:tasks.jsonl　id=' + task.repoId + '　上次读取 ' + p.taskHead.slice(0, 10));
    if (repo?.stale) lines.push('Git 信息来自缓存，请先核对服务器现状。');
    if (branch) lines.push('开发分支　' + branch + (ref?.hash ? ' @ ' + ref.hash.slice(0,12) : ''));
    if (task.branches.length > 1) lines.push('其他关联分支　' + task.branches.slice(1).join('、'));
    if (worktree) lines.push('目标工作树　' + worktree + (tree ? '，' + tree.oid.slice(0, 10) + '，' + (tree.dirty ?? '未知') + ' 项变更' : ''));
    if (repo?.kind === 'repo') {
      if (branch && !ref) lines.push('该引用尚未在仓库中找到，请确认分支名和起点。');
      else if (branch && !worktree) lines.push('目标尚无独立工作树，请先确认工作目录。');
      lines.push('主工作树　' + (repo.head || '分离 HEAD') + '  ' + repo.oid.slice(0, 10)
        + '，工作区有 ' + repo.dirty + ' 项变更');
    }
    if (settings.missingBase) lines.push('配置的基线 ' + settings.missingBase + ' 不存在，已回退。');
    if (settings.base) lines.push('比较基线　' + settings.base);
    if (task.due) lines.push('截止日期　' + task.due);
    add('阻塞原因', task.blocked);
    add('执行进度', task.progress);
    add('项目协作约定', settings.guide);
    add('验证命令', settings.verify);
    add('任务说明', task.description);
    add('验收项', task.checks.map(item => '- [' + (item.done ? 'x' : ' ') + '] ' + item.text).join('\n'));
    add('交付结果', task.result);
    add('相关提交', task.commits.join(' '));
    add('产物与参考路径', task.artifacts);
    const events = state.events.filter(e => e.taskId === task.id);
    add('最近协作记录', events.slice(-8).map(e => '- ' + iso(e.time) + '  ' + e.actor + '  ' + e.summary
      + (e.note && e.note !== task.result ? '\n  ' + e.note.replaceAll('\n', '\n  ') : '')).join('\n'));
    if (options.inProject && p.taskHead) {
      add('工程内交接', [
        '先读 git show refs/board/guide:TASKS.md 查看当前维护规范。若读取失败，请在看板刷新工程，不要猜测字段。',
        '先执行 git show board/tasks:tasks.jsonl，核对工程任务 id=' + task.repoId + '、目标分支及工作树。以工程最新记录为准。',
        '优先级单独填写 "priority":"' + task.priority + '"，标题不要加 [P0] 等前缀。保留工程 id、开发分支顺序和已有模型设置。',
        '按 AGENTS.md 更新该行。开始时记录 doing 和 role=ai，owner 填实际 AI 工具名，无法确认时留空。遇阻填写 blocked，交付时填写 review、result 和实际 commits。',
        '独立会话在认领、关键改动、验证开始和结果变化时分别提交 progress，填写真实进度，保留 note。交付时移除 progress。不要接管其他会话已认领的任务。',
        '保留他人改动，只在本地提交任务，等待人工验收。禁止推送。'
      ].join('\n'));
    }
    if (options.cli && !options.remoteReply && !options.inProject) {
      const shellQuote = /^[A-Za-z]:[\\/]/.test(options.cli) ?
        value => "'" + String(value).replaceAll("'", "''") + "'" : quote;
      const agent = task.role === 'ai' && task.owner ? ' --as ' + shellQuote(task.owner) : '';
      const prefix = 'node ' + shellQuote(options.cli);
      const commands = [];
      if (options.dataDir && !options.defaultData) {
        commands.push('请将 BOARD_DATA 环境变量设为 ' + options.dataDir + '。');
      }
      commands.push('先读取 ' + options.cli.replace(/board\.mjs$/,'AGENTS.md') + ' 中的最新看板约定。');
      if (task.repoId) commands.push('以下桌面命令使用全局编号，请保留命令中的编号。');
      commands.push('核对任务版本、目标分支和已有改动。保留他人工作，遇到阻塞请在看板说明。');
      if (core.executionState(task,state.events) === 'returned') {
        commands.push('本任务已退回。仅在用户指定你接手后，先用 update --progress 回报当前步骤，不要再次 take。');
      }
      commands.push('', prefix + ' show ' + task.id);
      if (task.status === 'todo' && !task.blocked) commands.push(prefix + ' take ' + task.id + agent + ' --version ' + task.version);
      if (['todo','doing'].includes(task.status)) {
        commands.push('仅限自己已认领的 AI 任务。在关键改动、验证开始和结果变化时分别回报，使用刚读取的最新版本。');
        const version = task.version + (task.status === 'todo' && !task.blocked ? 1 : 0);
        commands.push(prefix + ' update ' + task.id + agent + ' --progress ' + shellQuote('已完成的改动、实际验证结果和当前步骤') + ' --version ' + version);
      }
      commands.push(prefix + ' note ' + task.id + agent + ' --text ' + shellQuote('需要确认的问题'));
      if (task.status !== 'done') {
        commands.push(prefix + ' submit ' + task.id + agent + ' --result ' + shellQuote('改动、验证命令、结果及剩余风险'));
      }
      commands.push('', '请将示例文字替换为实际结果。有对应提交时附加 --commit 和提交号，等待人工验收。');
      add('在本机回填', commands.join('\n'));
    }
    if (options.remoteReply && !task.archived && task.status !== 'done') {
      add('交付格式', [
        '先核对目标分支及工作树，保留已有改动。请按实际情况填入下列 JSON，交回看板确认。',
        '请保留模板里的 task、project 和 version。task 为桌面全局编号。',
        'passed 为已有证据的验收项序号，从 1 开始。commits 只填实际提交号。遇到阻塞时填写 blocked。',
        '', JSON.stringify(replyTemplate(task), null, 2)
      ].join('\n'));
    }
    return lines.join('\n') + '\n';
  }
  function report(state, tasks, title) {
    const lines = ['# ' + title, '', '导出时间　' + iso(new Date()), ''];
    for (const [status, label] of Object.entries(core.STATUS)) {
      const rows = tasks.filter(t => t.status === status);
      if (!rows.length) continue;
      lines.push('## ' + label + '（' + rows.length + '）', '');
      for (const t of rows) {
        lines.push('### ' + core.taskCode(t) + '  ' + t.title, '',
          [core.project(state, t.projectId).name, t.priority, core.owner(t), t.branches.join('、'), t.due].filter(Boolean).join(' / '), '');
        if (t.session) lines.push('会话　' + t.session, '');
        if (t.blocked) lines.push('阻塞　' + t.blocked, '');
        if (t.description) lines.push(t.description, '');
        if (t.checks.length) lines.push(...t.checks.map(c => '- [' + (c.done ? 'x' : ' ') + '] ' + c.text), '');
        if (t.result) lines.push('交付　' + t.result, '');
        if (t.commits.length) lines.push('提交　' + t.commits.join('  '), '');
        if (t.artifacts) lines.push(t.artifacts, '');
      }
    }
    return lines.join('\n');
  }
  function replyTemplate(t) {
    return { task: t.id, project: t.projectId, version: t.version, result: '', commits: [], artifacts: '', passed: [], blocked: '' };
  }
  function parseReply(task, raw) {
    let data;
    try { data = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')); }
    catch { throw new core.BoardError('请粘贴完整的 JSON 对象'); }
    core.ensure(data && data.task === task.id && data.project === task.projectId, '回填的任务或项目编号不匹配');
    core.ensure(data.version === task.version, '任务版本已变化，请先核对最新记录与回填内容', 409);
    core.ensure(typeof data.result === 'string' && data.result.trim(), '缺少交付结果');
    const passed = data.passed || [];
    core.ensure(Array.isArray(passed) && passed.every(n => Number.isInteger(n) && n > 0 && n <= task.checks.length), '验收项编号无效');
    core.ensure(Array.isArray(data.commits || []) && (data.commits || []).every(s => typeof s === 'string' && /^[a-fA-F0-9]{4,64}$/.test(s)), '提交号无效');
    core.ensure(typeof (data.artifacts ?? '') === 'string' && typeof (data.blocked ?? '') === 'string', '产物或阻塞原因格式无效');
    return { result: data.result, artifacts: data.artifacts || task.artifacts,
      commits: [...new Set([...task.commits,...(data.commits || [])])],
      checks: task.checks.map((c,i) => ({ ...c, done: c.done || passed.includes(i + 1) })),
      blocked: data.blocked || '', status: data.blocked ? 'doing' : 'review' };
  }
  function branchCommand(path, hash, name, dir = '') {
    core.ensure(/^[a-f0-9]{40,64}$/.test(hash), '请核对起点提交');
    core.ensure(/^\/[^/]/.test(path) && !/[\n\r\0]/.test(path), '请使用绝对路径');
    core.ensure(!dir || (/^\/[^/]/.test(dir) && !/[\n\r\0]/.test(dir)), '工作树请使用绝对路径');
    const ref = quote(core.ref(name));
    const action = dir ? ' worktree add -b ' + ref + ' -- ' + quote(dir) : ' branch --no-track -- ' + ref;
    return 'git -C ' + quote(path) + action + ' ' + quote(hash);
  }
  return { details, report, quote, replyTemplate, parseReply, branchCommand };
});
