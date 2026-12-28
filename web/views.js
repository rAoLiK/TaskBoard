(function (A) {
  'use strict';
  const { C, $, $$, h, date, today, option, options, optList, project, repo, scoped } = A;
  const marked = on => on ? ' checked' : '';
  const pressed = on => on ? 'true' : 'false';
  const PAGES = { board: '任务看板', git: 'Git 分支', log: '协作记录', projects: '项目管理' };
  const lower = value => String(value).toLocaleLowerCase();
  const includes = (values, q) => !q || lower(values.join(' ')).includes(lower(q.trim()));
  const active = p => A.state.tasks.filter(t => t.projectId === p.id && !t.archived);
  const inBranch = (p, branch) => active(p).filter(t => t.branches.includes(branch));
  const statusLabels = Object.entries(C.STATUS);
  const keyOf = (p, name) => p.id + ':' + name;
  function branchSelect(selected) {
    return scoped().map(p => {
      const names = A.branchNames(p.id);
      if (!names.length) return '';
      return `<optgroup label="${h(p.name)}">${names.map(b => option(keyOf(p,b), b, selected)).join('')}</optgroup>`;
    }).join('');
  }
  A.filtered = () => {
    const f = A.filter;
    const valid = new Map(scoped().map(p => [p.id, p]));
    const hits = new Set(f.q ? A.state.events.filter(e => e.taskId && includes([e.note], f.q)).map(e => e.taskId) : []);
    const rows = A.state.tasks.filter(t => {
      const p = valid.get(t.projectId);
      if (!p || t.archived !== f.archived || (f.status && t.status !== f.status)) return false;
      if (f.role && (f.role.includes(':') ? f.role !== t.role + ':' + t.owner : f.role !== t.role)) return false;
      if (f.priority && f.priority !== t.priority || (f.blocked && !t.blocked)) return false;
      if (f.branch === 'none' ? t.branches.length > 0 : f.branch && !t.branches.some(b => keyOf(p,b) === f.branch)) return false;
      return hits.has(t.id) || includes([C.code(t.id), t.title, t.owner, C.ROLE[t.role], p.name, t.description,
        ...t.branches, ...t.commits, t.result, t.artifacts, t.blocked, ...t.checks.map(c => c.text)], f.q);
    });
    return rows.sort((a, b) => {
      if (A.sort === 'due') return (a.due || '9999').localeCompare(b.due || '9999') || b.id - a.id;
      if (A.sort === 'updated' || (a.status === 'done' && b.status === 'done' && A.mode === 'status')) return b.updated.localeCompare(a.updated) || b.id - a.id;
      if (A.sort === 'id') return b.id - a.id;
      return a.priority.localeCompare(b.priority) || (a.due || '9999').localeCompare(b.due || '9999') || b.id - a.id;
    });
  };

  function projectPicker() {
    const p = project(A.pid);
    const title = p?.name || '全部项目';
    return `<label class="picker">
      <span aria-hidden="true">${h(title)}</span>
      <select id="project-select" aria-label="当前项目">${option(0,'全部项目',A.pid)}
        ${A.activeProjects().map(p => option(p.id, p.name, A.pid)).join('')}
      </select>
    </label>`;
  }
  function heading(action, extra = '') {
    return `<div class="pagehead">
      <div class="heading">${projectPicker()}${extra}</div>
      <div class="actions">${action}</div></div>`;
  }
  function countText(rows) {
    const p = project(A.pid);
    if (!p) return `${scoped().length} 个项目<span class="middot">·</span>${rows.length} 项任务`;
    const git = repo(p.id);
    return `${rows.length} 项任务${git?.kind === 'repo' ? `<span class="middot">·</span><button class="link mono" data-do="goto-git" data-p="${p.id}">${h(git.head || git.oid.slice(0,8))}</button>` : ''}`;
  }
  function board() {
    const f = A.filter;
    const rows = A.filtered();
    const modes = { status: '按状态', branches: '按分支', list: '列表' };
    const owners = [...new Set(A.state.tasks.filter(t => t.owner && (!A.pid || t.projectId === A.pid))
      .map(t => t.role + ':' + t.owner))].sort();
    const controls = `<div class="segments" role="group" aria-label="任务视图">
      ${Object.entries(modes).map(([v, name]) => `<button data-do="mode" data-mode="${v}" aria-pressed="${pressed(A.mode === v)}">${name}</button>`).join('')}
      </div>
      <button class="primary" data-do="add-task"${A.activeProjects().length ? '' : ' disabled'}>新建任务</button>`;
    return `${heading(controls, `<span id="counts" class="subtle">${countText(rows)}</span>`)}
      <div class="filters">
        <input id="task-q" class="search" type="search" placeholder="搜索任务、编号或提交" aria-label="搜索任务" value="${h(f.q)}">
        <select id="branch-filter" data-filter="branch" aria-label="分支筛选" class="branch-filter">
          <option value="">全部分支</option>${option('none','未关联分支',f.branch)}${branchSelect(f.branch)}</select>
        <select id="role-filter" data-filter="role" aria-label="负责人筛选"><option value="">全部负责人</option>
          ${options(C.ROLE, f.role)}
          ${owners.map(key => option(key,C.ROLE[key.split(':')[0]] + ' · ' + key.slice(key.indexOf(':')+1),f.role)).join('')}</select>
        <select id="priority-filter" data-filter="priority" aria-label="优先级筛选"><option value="">全部优先级</option>${optList(C.PRIORITY, f.priority)}</select>
        ${A.mode === 'list' ? `<select id="status-filter" aria-label="状态筛选" data-filter="status"><option value="">全部状态</option>${options(C.STATUS,f.status)}</select>` : ''}
        <label class="check"><input type="checkbox" data-filter="blocked"${marked(f.blocked)}>仅阻塞</label>
        <button data-do="clear" class="link" id="clear"${Object.values(f).some(Boolean) ? '' : ' hidden'}>清除筛选</button>
        <span class="spacer"></span>
        <button class="link archive-filter" aria-pressed="${pressed(f.archived)}" data-do="archive-filter">${f.archived ? '返回当前任务' : '已归档'}</button>
      </div>
      <div id="results">${boardBody(rows)}</div>`;
  }

  const priority = t => `<span class="priority p${t.priority.slice(1)}">${t.priority}</span>`;
  const idTag = t => `<span class="id">${C.code(t.id)}</span>`;
  function due(t) {
    if (!t.due || t.status === 'done') return '';
    const late = t.due < today();
    return `<span class="${late ? 'danger' : 'subtle'}" title="截止 ${t.due}">${late ? '逾期 ' : ''}${t.due.slice(5)}</span>`;
  }
  function progress(t) {
    if (t.status === 'done' && t.commits.length) return `<span class="mono" title="${t.commits.join(' ')}">${t.commits[0].slice(0, 8)}</span>`;
    if (t.checks.length) return `<span>验收 ${t.checks.filter(c => c.done).length}/${t.checks.length}</span>`;
    if (t.commits.length) return `<span class="mono">${t.commits[0].slice(0, 8)}</span>`;
    return '';
  }
  function branchLabel(t) {
    const first = t.branches[0];
    if (!first) return '<span class="subtle">未关联分支</span>';
    return `<span class="branch-name mono" title="${h(t.branches.join(' · '))}">${h(first)}${t.branches.length > 1 ? `<span class="more">+${t.branches.length - 1}</span>` : ''}</span>`;
  }
  function card(t, compact = false) {
    const p = project(t.projectId);
    return `<button class="task-card${compact ? ' compact' : ''}" type="button" data-do="task" data-id="${t.id}"
      draggable="${!t.archived}" aria-label="${h(C.code(t.id) + ' ' + t.title)}">
      <span class="card-head">${idTag(t)}${!A.pid && !compact ? `<span class="card-project">${h(p.name)}</span>` : ''}
        <span class="spacer"></span>${priority(t)}</span>
      <span class="card-title">${h(t.title)}</span>
      ${compact ? '' : branchLabel(t)}
      ${t.blocked ? `<span class="card-blocked">阻塞 · ${h(t.blocked)}</span>` : ''}
      <span class="card-foot"><span>${h(C.owner(t))}</span><span class="spacer"></span>${due(t)}${compact ? '' : progress(t)}</span>
    </button>`;
  }

  function columns(rows) {
    return `<div class="kanban">
      ${statusLabels.map(([value, name]) => {
        const tasks = rows.filter(t => t.status === value);
        return `<section class="lane ${value}" data-drop="${value}" aria-label="${name}">
          <header><h2>${name}</h2><span class="count">${tasks.length}</span>
            ${!A.filter.archived ? `<button class="link lane-add" data-do="add-task" data-status="${value}" aria-label="新建${name}任务">新建</button>` : ''}
          </header>
          <div class="stack">${tasks.map(t => card(t)).join('') || '<span class="empty-lane">暂无任务</span>'}</div>
        </section>`;
      }).join('')}
    </div>`;
  }

  function matrix(rows) {
    const groups = [];
    for (const p of scoped()) {
      const list = rows.filter(t => t.projectId === p.id);
      if (A.filter.branch && !list.length && !A.filter.branch.startsWith(p.id + ':')) continue;
      const refs = repo(p.id)?.branches || [];
      const names = new Set([...list.flatMap(t => t.branches), ...refs.filter(b => !b.remote && (b.active || b.worktree || A.showEmptyRefs)).map(b => b.name)]);
      if (!names.size || list.some(t => !t.branches.length) || A.showEmptyRefs) names.add('');
      for (const name of names) {
        const group = list.filter(t => name ? t.branches.includes(name) : !t.branches.length);
        if (!group.length && !A.showEmptyRefs && !A.branch(p.id,name)?.active) continue;
        if (A.filter.branch && (name ? keyOf(p,name) : 'none') !== A.filter.branch) continue;
        groups.push({ p, name, group });
      }
    }
    return `<div class="matrix-tools"><label class="check"><input type="checkbox" id="show-empty"${marked(A.showEmptyRefs)}>显示空分支</label>
      <span class="subtle">多分支任务在各关联行显示，编号相同。</span></div>
      <div class="scroll"><table class="matrix"><thead><tr><th>项目 / 分支</th>
      ${statusLabels.map(([,text]) => `<th>${text}</th>`).join('')}</tr></thead><tbody>
      ${groups.map(({p,name,group}) => `<tr><th scope="row"><span class="muted">${h(p.name)}</span>
        ${name && A.branch(p.id,name)?.hash ?
          `<button class="link mono split" data-do="compare" data-p="${p.id}" data-branch="${h(name)}">${h(name)}</button>` :
          `<span class="mono split">${h(name || '未关联分支')}</span>`}
        <button class="link small" data-do="add-task" data-p="${p.id}" data-branch="${h(name)}">新建任务</button></th>
        ${statusLabels.map(([status]) => `<td data-drop="${status}" data-p="${p.id}" data-branch="${h(name)}">${group.filter(t => t.status === status).map(t => card(t,true)).join('')}</td>`).join('')}
      </tr>`).join('')}</tbody></table></div>`;
  }
  function table(rows) {
    return `<div class="scroll"><table class="task-table"><thead><tr>
      <th><button data-do="sort" data-by="id" class="link">编号${A.sort === 'id' ? ' ↓' : ''}</button></th>
      <th>项目</th><th>任务</th><th>分支</th>
      <th><button data-do="sort" data-by="priority" class="link">优先级${A.sort === 'priority' ? ' ↑' : ''}</button></th>
      <th>负责人</th><th>状态</th>
      <th><button data-do="sort" data-by="due" class="link">截止${A.sort === 'due' ? ' ↑' : ''}</button></th>
      <th><button data-do="sort" data-by="updated" class="link">更新${A.sort === 'updated' ? ' ↓' : ''}</button></th></tr></thead>
      <tbody>${rows.map(t => `<tr>
      <td><button class="link mono" data-do="task" data-id="${t.id}">${C.code(t.id)}</button></td>
      <td>${h(project(t.projectId).name)}</td>
      <td class="task-name"><button class="link plain" data-do="task" data-id="${t.id}">${h(t.title)}</button>
      ${t.blocked ? `<span class="card-blocked">阻塞 · ${h(t.blocked)}</span>` : ''}</td>
      <td>${branchLabel(t)}</td><td>${priority(t)}</td><td>${h(C.owner(t))}</td>
      <td>${t.archived ? C.STATUS[t.status] : `<select class="table-status" aria-label="${C.code(t.id)} 状态" data-change-status="${t.id}">${options(C.STATUS,t.status)}</select>`}</td>
      <td>${due(t) || '—'}</td><td class="nowrap subtle" title="${date(t.updated,'full')}">${date(t.updated)}</td>
      </tr>`).join('')}</tbody></table></div>`;
  }
  function boardBody(rows) {
    if (!A.activeProjects().length) return `<div class="empty"><p>尚未添加项目</p><button class="primary" data-do="new-project">添加项目</button>
      <button data-do="backup">导入备份</button></div>`;
    if (!rows.length && !(A.mode === 'branches' && !A.filter.archived)) {
      if (Object.values(A.filter).some(Boolean)) return `<div class="empty">${A.filter.archived ? '暂无归档任务' : '没有符合条件的任务'}　<button class="link" data-do="clear">清除筛选</button></div>`;
    }
    return A.mode === 'list' ? table(rows) : A.mode === 'branches' ? matrix(rows) : columns(rows);
  }

  function gitPage() {
    return `${heading(`<button data-do="navigate" data-view="projects">管理项目</button>
      <button class="primary" data-do="add-task"${A.activeProjects().length ? '' : ' disabled'}>新建任务</button>`,
      '<span class="subtle">Git 分支</span>')}
      <div class="filters"><input id="git-q" type="search" class="search" aria-label="搜索分支" placeholder="搜索分支、提交或工作树" value="${h(A.gitQuery)}">
      <label class="check"><input type="checkbox" id="remote-refs"${marked(A.remoteRefs)}>显示全部远端跟踪分支</label>
      <span class="spacer"></span><span class="subtle">${A.offline ? '离线副本' : '按仓库现有引用读取'}</span>
      </div>
      <div id="results">${gitBody()}</div>`;
  }
  function repoStatus(r) {
    if (A.offline) return '离线副本';
    if (!r) return A.syncing ? '读取中…' : '尚未同步';
    if (r.kind !== 'repo') return h(r.message);
    const count = r.worktrees.reduce((sum,w) => sum + (w.dirty || 0), 0);
    return `${r.stale ? `<span class="danger">缓存 ${date(r.synced,'full')}</span>　` : ''}${r.branches.length} 个分支　${r.worktrees.length} 个工作树　${count ? `<span class="dirty">${count} 项变更</span>` : '干净'}`;
  }
  function gitBody() {
    const sections = [];
    for (const p of scoped()) {
      const r = repo(p.id);
      const isRepo = r?.kind === 'repo';
      const rows = r?.branches?.filter(b => (A.remoteRefs || A.gitQuery || !b.remote ||
        b.name === r.base || inBranch(p,b.name).length) && includes([p.name,b.name,b.hash,b.subject,b.worktree,b.tracking],A.gitQuery)) || [];
      if (A.gitQuery && !rows.length) continue;
      const title = `<header class="section-head"><h2>${h(p.name)}</h2>
        <span class="muted small">${h(p.host ? p.host + ' · 代码只读' : '本机')}</span>
        <span class="muted small">${repoStatus(r)}</span>
        <span class="spacer"></span>
        ${isRepo ? `<button class="link" data-do="trees" data-p="${p.id}">工作树</button>
          <button class="link" data-do="new-branch" data-p="${p.id}">${p.host ? '分支命令' : '新建分支'}</button>` : ''}
        <button class="link" data-do="edit-project" data-p="${p.id}">设置</button></header>`;
      if (!isRepo) {
        sections.push(`<section class="group">${title}<div class="pathline mono">${h(p.path || '未绑定目录')}</div></section>`);
        continue;
      }
      sections.push(`<section class="group">${title}
        ${r.error ? `<p class="notice">${h(r.error)}</p>` : ''}
        ${r.missingBase ? `<p class="notice">基线 ${h(p.base)} 不存在，暂用 ${h(r.base)}。</p>` : ''}
        ${!r.head && r.oid ? `<p class="notice">主工作树 HEAD 已分离　${h(r.oid.slice(0,8))}</p>` : ''}
        <div class="scroll"><table class="git-table"><thead><tr>
        <th>分支</th><th>工作区</th><th>最新提交</th><th>提交日期</th><th>任务</th><th>操作</th>
        </tr></thead><tbody>
        ${rows.map(b => {
          const tasks = inBranch(p,b.name);
          const tree = r.worktrees.find(t => !b.remote && t.branch === b.name);
          return `<tr><td class="ref-cell">
            <button type="button" class="link mono split" data-do="branch-tasks" data-p="${p.id}" data-branch="${h(b.name)}">${h(b.name)}</button>
            <div class="ref-info">${[b.active ? '当前' : '', b.name === r.base ? '基线' : '', b.remote ? '远端跟踪' : '',
              b.tracking ? h(b.tracking) : '', b.active && (r.ahead || r.behind) ? '领先 ' + r.ahead + ' / 落后 ' + r.behind : ''].filter(Boolean).join(' · ')}</div></td>
            <td>${tree ? `<button class="link nowrap${tree.dirty ? ' dirty' : ''}" data-do="trees" data-p="${p.id}" data-branch="${h(b.name)}">${tree.warning || tree.prunable ? '不可用' : tree.dirty ? tree.dirty + ' 项变更' : '干净'}</button>` : '—'}</td>
            <td class="commit-cell" title="${h(b.subject)}"><span class="mono">${h(b.hash.slice(0,8))}</span> ${h(b.subject || '尚无提交')}</td>
            <td class="nowrap subtle">${date(b.date,'day')}</td>
            <td><button class="link" data-do="branch-tasks" data-p="${p.id}" data-branch="${h(b.name)}">${tasks.length}</button></td>
            <td class="nowrap"><button class="link" data-do="compare" data-p="${p.id}" data-branch="${h(b.name)}"${!b.hash || r.stale ? ' disabled' : ''}>${b.name === r.base ? '历史' : '比较'}</button>
              <button class="link" data-do="add-task" data-p="${p.id}" data-branch="${h(b.name)}">建任务</button></td></tr>`;
        }).join('')}
        </tbody></table></div></section>`);
    }
    return sections.join('') || '<div class="empty">没有匹配的分支</div>';
  }

  A.events = (events, detail = false) => events.map(e => `<div class="event">
    <time datetime="${h(e.time)}">${date(e.time, 'full')}</time>
    <div><div class="event-meta"><strong>${h(e.actor)}</strong> ${!detail && e.taskId ?
      `<button class="link" data-do="task" data-id="${e.taskId}">${C.code(e.taskId)}　${h(e.title)}</button>` : ''}
      ${!detail && e.projectId ? `<span class="subtle">${h(project(e.projectId)?.name)}</span>` : ''}</div>
      <div class="event-text">${h(e.summary)}</div>${e.note ? `<div class="note">${h(e.note)}</div>` : ''}</div>
  </div>`).join('');
  function logPage() {
    return `${heading(`<button data-do="report">导出任务报告</button>`, '<span class="subtle">协作记录</span>')}
      <div class="filters"><input type="search" id="log-q" class="search" placeholder="搜索任务、操作者或内容" aria-label="搜索记录" value="${h(A.logQuery)}">
      <select id="log-kind" aria-label="记录类型">${options({ '': '全部记录', review: '交接与验收', note: '留言', task: '任务变更', project: '项目与分支' }, A.logKind)}</select>
      </div><div id="results">${logBody()}</div>`;
  }
  function logBody() {
    const events = A.state.events.filter(e => (!A.pid || e.projectId === A.pid) &&
      (!A.logKind || (A.logKind === 'review' && ['task.claim','task.submit','task.return','task.approve'].includes(e.kind))
      || (A.logKind === 'project' && !e.taskId) || (A.logKind === 'note' && e.kind === 'task.note')
      || (A.logKind === 'task' && e.taskId && e.kind !== 'task.note')) &&
      includes([e.actor,e.summary,e.note,e.title,project(e.projectId)?.name,C.code(e.taskId)], A.logQuery)).reverse();
    const limit = A.logLimit || 60;
    if (!events.length) return '<div class="empty">暂无匹配记录</div>';
    return `<div class="log-list">${A.events(events.slice(0,limit))}${events.length > limit ? '<button data-do="more-log">查看更多</button>' : ''}</div>`;
  }

  function projectPage() {
    const rows = A.state.projects.slice().sort((a,b) => Number(a.archived) - Number(b.archived));
    const conns = A.profiles;
    return `<div class="pagehead"><h2 class="title">项目管理</h2>
        <div class="actions"><button class="primary" data-do="new-project">添加项目</button></div></div>
        <div class="scroll"><table class="project-table"><thead><tr>
        <th>项目</th><th>位置</th><th>比较基线</th><th>Git 状态</th><th>未完成 / 全部</th><th>操作</th></tr></thead><tbody>
        ${rows.map(p => {
          const tasks = active(p);
          const r = repo(p.id);
          return `<tr class="${p.archived ? 'archived' : ''}"><td>
          ${p.archived ? h(p.name) : `<button class="link plain" data-do="goto-project" data-p="${p.id}">${h(p.name)}</button>`}</td>
          <td class="repo-path"><div>${h(p.host || '本机')} · ${p.taskHead ?
            `<span class="mono" title="${h(p.taskHead)}">board/tasks · ${h(p.taskHead.slice(0,8))}</span>` : '桌面任务'}</div>
            <span class="muted mono">${h(p.path || '—')}</span>
            ${p.taskHead && A.sources[p.id]?.error ? `<div class="danger small">任务缓存 · ${h(A.sources[p.id].error)}</div>` : ''}</td>
          <td class="mono split">${h(p.base || r?.base || '自动')}</td>
          <td>${p.archived ? '已归档' : repoStatus(r)}${r?.error ? `<div class="danger small">${h(r.error)}</div>` : ''}</td>
          <td>${tasks.filter(t => t.status !== 'done').length} / ${tasks.length}</td>
          <td class="nowrap"><button class="link" data-do="edit-project" data-p="${p.id}">设置</button>
          ${p.path && !A.offline && !p.archived && (!p.taskHead || A.sources[p.id]?.error) ?
            `<button class="link" data-do="link-project" data-p="${p.id}">${p.taskHead ? '重新接入' : '接入任务'}</button>` : ''}
          <button class="link" data-do="archive-project" data-p="${p.id}">${p.archived ? '恢复' : '归档'}</button></td></tr>`;
        }).join('')}</tbody></table></div>
        ${!rows.length ? '<div class="empty">尚未添加项目</div>' : ''}
        ${A.offline ? '<div class="notice">运行“启动看板.cmd”可读取服务器和本机的 Git 信息。</div>' :
          `<section class="group connections"><header class="section-head"><h2>SSH 连接</h2><span class="spacer"></span>
          <button class="link" data-do="connection">添加连接</button></header>
          ${conns.length ? `<div class="scroll"><table><thead><tr><th>名称</th><th>SSH 目标</th><th>备用目标</th><th>服务器</th><th>操作</th></tr></thead>
          <tbody>${conns.map(c => `<tr><td>${h(c.name)}</td><td class="mono">${h(c.target)}</td><td class="mono">${h(c.fallback || '—')}</td><td>${h(c.machine)}</td>
            <td><button class="link" data-do="connection" data-host="${h(c.name)}">设置</button>
            <button class="link" data-do="new-project" data-host="${h(c.name)}">添加项目</button></td></tr>`).join('')}</tbody></table></div>` : ''}</section>`}
    `;
  }

  A.syncLabel = () => {
    const el = $('#sync');
    const remote = A.activeProjects().filter(p => p.host);
    const hosts = [...new Set(remote.map(p => p.host))];
    const stale = remote.filter(p => repo(p.id)?.stale || repo(p.id)?.kind === 'error');
    const errors = A.activeProjects().filter(p => p.taskHead && A.sources[p.id]?.error);
    const first = repo(remote[0]?.id);
    const label = hosts.length > 1 ? hosts.length + ' 台服务器' : hosts[0] || '本机';
    el.className = (!A.online || (stale.length || errors.length) && !A.syncing || A.gitError) ? 'danger' : 'subtle';
    el.textContent = A.offline ? '离线副本' : !A.online ? '服务未连接' :
      A.syncing ? label + '　同步中…' : errors.length ? errors.length + ' 个项目使用任务缓存' : stale.length || A.gitError ? label + '　' +
        (first?.synced ? '缓存 ' + date(first.synced) : '同步失败') : label + (A.connected ? '　' + date(A.connected,'time') : '');
    el.title = A.offline ? '数据仅保存在当前浏览器' : A.gitError || errors.map(p => p.name + ' · ' + A.sources[p.id].error).join('\n')
      || stale.map(p => p.name + ' · ' + (repo(p.id).error || repo(p.id).message)).join('\n')
      || (A.connected ? 'Git 同步于 ' + date(A.connected,'full') : '');
    $('#refresh').disabled = A.syncing;
  };
  A.results = () => {
    const area = $('#results');
    if (!area) return;
    if (A.view === 'board') {
      const rows = A.filtered();
      area.innerHTML = boardBody(rows);
      $('#counts').innerHTML = countText(rows);
      $('#clear').hidden = !Object.values(A.filter).some(Boolean);
    } else if (A.view === 'git') area.innerHTML = gitBody();
    else if (A.view === 'log') area.innerHTML = logBody();
  };
  A.render = () => {
    if (A.pid && !A.activeProjects().some(p => p.id === A.pid)) A.pid = 0;
    for (const el of $$('nav [data-view]')) {
      if (el.dataset.view === A.view) el.setAttribute('aria-current','page');
      else el.removeAttribute('aria-current');
    }
    document.title = (A.view === 'projects' ? '' : (project(A.pid)?.name || '全部项目') + ' · ') + PAGES[A.view];
    const offline = A.offline ? '<div class="notice">离线副本仅保存在此浏览器。使用“启动看板.cmd”连接 Git 和 AI 命令行。</div>' : '';
    $('#main').innerHTML = offline + ({ board, git: gitPage, log: logPage, projects: projectPage })[A.view]();
    A.syncLabel();
  };
  A.refreshView = () => {
    if (A.drag) return;
    const active = document.activeElement;
    if (!$('#main').contains(active)) { A.render(); return; }
    const position = active.selectionStart;
    const id = active.id;
    if (active.tagName === 'SELECT' && active.matches(':focus')) {
      A.results();
      return;
    }
    A.render();
    if (id) {
      const el = document.getElementById(id);
      el?.focus({ preventScroll: true });
      if (el && position != null) el.setSelectionRange(position,position);
    }
  };
})(window.Board);
