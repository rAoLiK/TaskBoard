(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./model.js'));
  else root.BoardText = factory(root.BoardCore);
})(globalThis, function (core) {
  'use strict';
  const quote = value => "'" + String(value).replaceAll("'", "''") + "'";
  const iso = value => new Date(value).toLocaleString('zh-CN', { hour12: false });
  function details(state, task, options = {}) {
    const p = core.project(state, task.projectId);
    const repo = options.repo;
    const branch = task.branches[0];
    const worktree = repo?.branches?.find(b => b.name === branch)?.worktree;
    const lines = [
      '# ' + core.code(task.id) + '  ' + task.title,
      '', '项目　' + p.name,
      '状态　' + core.STATUS[task.status] + ' / ' + task.priority + ' / ' + core.owner(task)
    ];
    const add = (title, text) => { if (text) lines.push('', '## ' + title, '', text); };
    if (p.path) lines.push('项目目录　' + (repo?.root || p.path));
    if (branch) lines.push('开发分支　' + branch);
    if (task.branches.length > 1) lines.push('其他关联分支　' + task.branches.slice(1).join('、'));
    if (worktree) lines.push('分支工作树　' + worktree);
    if (repo?.kind === 'repo') {
      lines.push('当前检出　' + (repo.head || '分离 HEAD') + '  ' + repo.oid.slice(0, 10)
        + '，工作区有 ' + repo.dirty + ' 项变更');
      if (repo.base) lines.push('比较基线　' + repo.base);
    } else if (p.base) lines.push('比较基线　' + p.base);
    if (task.due) lines.push('截止日期　' + task.due);
    add('阻塞原因', task.blocked);
    add('任务说明', task.description);
    add('验收项', task.checks.map(item => '- [' + (item.done ? 'x' : ' ') + '] ' + item.text).join('\n'));
    add('交付结果', task.result);
    add('相关提交', task.commits.join(' '));
    add('产物与参考路径', task.artifacts);
    const events = state.events.filter(e => e.taskId === task.id);
    add('最近协作记录', events.slice(-8).map(e => '- ' + iso(e.time) + '  ' + e.actor + '  ' + e.summary
      + (e.note && e.note !== task.result ? '\n  ' + e.note.replaceAll('\n', '\n  ') : '')).join('\n'));
    if (options.cli) {
      const prefix = 'node ' + quote(options.cli);
      const commands = [];
      if (options.dataDir && !options.defaultData) {
        commands.push('请将 BOARD_DATA 环境变量设为 ' + options.dataDir + '。');
      }
      commands.push('先核对任务版本、目标分支和已有改动。保留他人工作，遇到阻塞请在看板说明。');
      commands.push('', prefix + ' show ' + task.id);
      if (task.status === 'todo' && !task.blocked) commands.push(prefix + ' take ' + task.id + ' --as Codex --version ' + task.version);
      commands.push(prefix + ' note ' + task.id + ' --text ' + quote('进展或需要确认的问题'));
      if (task.status !== 'done') {
        commands.push(prefix + ' submit ' + task.id + ' --result ' + quote('改动、验证命令、结果及剩余风险'));
      }
      commands.push('', '请将示例文字替换为实际结果。有对应提交时附加 --commit 和提交号，等待人工验收。');
      add('在本机回填', commands.join('\n'));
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
        lines.push('### ' + core.code(t.id) + '  ' + t.title, '',
          [core.project(state, t.projectId).name, t.priority, core.owner(t), t.branches.join('、'), t.due].filter(Boolean).join(' / '), '');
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
  return { details, report, quote };
});
