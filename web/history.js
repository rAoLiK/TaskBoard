(function () {
  'use strict';
  const colors = Array.from({ length: 8 }, (_, i) => `var(--graph-${i})`);

  // Each open edge waits for its own parent. Converging lanes stay separate
  // until that actual commit, even if other branches interleave for many rows.
  function layout(commits) {
    let open = [], width = 1, nextColor = 0;
    function fresh() {
      const used = new Set(open.map(e => e.color));
      for (let i = 0; i < colors.length && used.has(nextColor % colors.length); i++) nextColor++;
      return nextColor++ % colors.length;
    }
    const rows = commits.map(({ hash, parents }) => {
      const index = open.findIndex(edge => edge.hash === hash);
      const lane = index < 0 ? open.length : index;
      const color = index < 0 ? fresh() : open[lane].color;
      const edges = [];
      open.forEach((edge, col) => {
        if (edge.hash === hash) edge.to = lane;
        else edges.push({ hash: edge.hash, from: col, color: edge.color });
      });
      // Keep the first parent on the same line. Add merge parents on the right.
      if (parents.length) edges.splice(lane, 0, { hash: parents[0], from: lane, color });
      open = edges;
      for (const hash of parents.slice(1)) edges.push({ hash, from: lane, color: fresh() });
      edges.forEach((edge, col) => { edge.to = col; });
      width = Math.max(width, lane + 1, edges.length);
      return { lane, color, edges };
    });
    return { rows, width };
  }

  if (typeof module === 'object' && module.exports) { module.exports = layout; return; }
  const A = window.Board;
  const { $, $$, h, date, option, selectFace = '' } = A;
  const icons = {
    branch: '<circle cx="6" cy="5" r="2.6"/><circle cx="6" cy="19" r="2.6"/><circle cx="18" cy="6" r="2.6"/><path d="M6 8v8M18 9c0 7-12 3-12 7"/>',
    remote: '<path d="M7 18H6a4.5 4.5 0 0 1-.7-8.94A7 7 0 0 1 19 10a4 4 0 0 1-1 8H7Z"/>',
    tag: '<path d="M3 3h8l10 10-8 8L3 11Z"/><circle cx="8" cy="8" r="1"/>',
    up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>'
  };
  const icon = key => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
  const button = (key, text, cls = 'link', attrs = '') =>
    `<button type="button" class="${cls}" data-history="${key}" ${attrs}>${text}</button>`;

  function scopeOptions(branches, scope) {
    const group = (name, rows) => rows.length ? `<optgroup label="${name}">${rows.map(b => option(b.name, b.name, scope)).join('')}</optgroup>` : '';
    return option('', '全部分支', scope) + option(':local', '仅本地分支', scope) +
      group('本地分支', branches.filter(b => !b.remote)) + group('远端跟踪分支', branches.filter(b => b.remote));
  }

  function badges(pid, refs, compact = false) {
    const labels = { head: '当前检出', local: '本地分支', remote: '远端跟踪分支', tag: '标签' };
    const visible = compact ? refs.slice(0, 2) : refs;
    return visible.map(({ kind, name }) => {
      const symbol = kind === 'head' ? '<b>HEAD</b>' : icon(kind === 'local' ? 'branch' : kind);
      const theme = kind === 'tag' ? '' : A.theme?.(pid, name === 'HEAD' ? '' : name) || '';
      return `<span class="history-ref ${kind}" ${theme} title="${h(labels[kind])} · ${h(name)}">
        ${symbol}${kind === 'head' && name === 'HEAD' ? '' : `<bdi>${h(name)}</bdi>`}</span>`;
    }).join('') + (visible.length < refs.length ? `<span class="history-extra">+${refs.length - visible.length}</span>` : '');
  }

  function graph(commits, more, container) {
    const { rows, width } = layout(commits);
    const step = width > 12 ? 13 : width > 6 ? 17 : 22;
    const pixels = Math.max(70, (width - 1) * step + 40);
    const x = lane => (pixels - (width - 1) * step) / 2 + lane * step;
    const height = 60;
    const paths = [], dots = [];
    rows.forEach(({ lane, color, edges }, i) => {
      const y = (i + .5) * height;
      if (more || i < rows.length - 1) for (const edge of edges) {
        const a = x(edge.from), b = x(edge.to);
        const d = a === b ? `v${height}` : `C${a} ${y + 32} ${b} ${y + 28} ${b} ${y + height}`;
        if (Math.abs(edge.to - edge.from) > 1) paths.push(`<path stroke="var(--surface)" stroke-width="5.5" d="M${a} ${y}${d}"/>`);
        paths.push(`<path stroke="${colors[edge.color]}" d="M${a} ${y}${d}"/>`);
      }
      const merge = commits[i].parents.length > 1;
      dots.push(`<g transform="translate(${x(lane)} ${y})" fill="${colors[color]}">
        ${merge ? `<circle r="6.5" fill="var(--surface)" stroke="${colors[color]}" stroke-width="2.5"/><circle r="2.5"/>` :
          '<circle r="5.5" stroke="var(--surface)" stroke-width="2"/>'}</g>`);
    });
    container.style.setProperty('--graph-width', pixels + 'px');
    return `<svg class="history-graph" aria-hidden="true" width="${pixels}" height="${rows.length * height}">
      <g fill="none" stroke-width="2.5">${paths.join('')}</g>${dots.join('')}</svg>`;
  }

  function row(pid, c, i) {
    const time = date(c.date, 'full');
    const subject = c.subject || '（无提交说明）';
    const short = h(c.hash.slice(0,8));
    return `<button type="button" data-row="${i}" class="history-row" tabindex="-1">
      <span class="history-message">
        ${c.refs.length ? `<span class="history-refs">${badges(pid, c.refs, true)}</span>` : ''}
        <span class="history-subject" title="${h(subject)}">${c.parents.length > 1 ? '<span class="history-sr">合并提交 </span>' : ''}${h(subject)}</span>
        <span class="history-compact"><span class="mono">${short}</span><bdi>${h(c.author)}</bdi><time>${time.slice(0,10)}</time></span>
      </span>
      <bdi class="history-author" title="${h(c.author)}">${h(c.author)}</bdi>
      <time class="history-date" title="${time}">${time.slice(0,10)}<span>${time.slice(10)}</span></time>
      <span class="history-sha mono">${short}</span></button>`;
  }

  function stats({ files, total, added, deleted }) {
    const totals = total === 1 && files.length === 1 ? '' :
      `<span class="mono added">+${added}</span><span class="mono deleted">−${deleted}</span>`;
    return `<div class="history-stats">变更 ${total} 个文件${totals}</div>
      ${files.map(f => `<div class="history-file"><bdi class="mono">${h(f.path)}</bdi>
        ${f.plus === '-' ? '<span class="subtle">二进制</span>' :
          `<span class="mono added">+${h(f.plus)}</span><span class="mono deleted">−${h(f.minus)}</span>`}</div>`).join('')}
      ${total > files.length ? `<div class="subtle">仅显示前 ${files.length} 个文件</div>` : ''}`;
  }

  A.historyPanel = (pid, branch = '', open) => {
    const project = A.project(pid);
    const panel = $('#panel');
    open({ type: 'history-dialog', watch: false,
      title: `<span class="history-project">${h(project.name)}</span>　提交历史`,
      tools: button('refresh', '刷新', 'link', 'aria-label="刷新提交历史"'),
      body: `<div class="history-explorer">
        <div class="history-toolbar">
          <div class="history-scope"><select id="history-branch" aria-label="历史范围">
            ${selectFace}${scopeOptions(A.repo(pid).branches.filter(b => b.hash), branch)}</select></div>
          <div class="history-search"><input type="search" id="history-q" aria-label="搜索已加载的提交" placeholder="搜索已加载的标题、作者、分支或提交号">
            <span class="history-find" hidden><span role="status"></span>
              ${button('prev', icon('up'), '', 'aria-label="上一个匹配" title="上一个匹配 (Shift + Enter)"')}
              ${button('next', icon('down'), '', 'aria-label="下一个匹配" title="下一个匹配 (Enter)"')}</span></div>
          <div class="history-search-more" hidden><span role="status"></span>
            ${button('search-more', '加载更早的提交')}</div>
          <div class="history-key"><span>提交</span><span>合并</span></div>
        </div>
        <div class="history-content">
          <div class="history-list" aria-label="提交分支树"></div>
          <aside class="history-detail" aria-label="提交详情" hidden></aside>
        </div></div>` });
    const root = $('.history-explorer', panel);
    const scope = $('#history-branch', root), search = $('#history-q', root);
    const find = $('.history-find', root), list = $('.history-list', root), detail = $('.history-detail', root);
    const searchMore = $('.history-search-more', root), loadMore = $('button', searchMore);
    const refresh = $('[data-history=refresh]', panel);
    let commits = [], snapshot, more, selected = 0, loading = false, generation = 0;
    let buttons = [], hits = [], pageError;
    const narrow = matchMedia('(max-width: 960px)');
    const alive = id => id === generation && panel.open && root.isConnected;
    const params = () => scope.value === ':local' ? { p: pid, local: 1 } : { p: pid, branch: scope.value };
    const request = values => A.request('history?' + new URLSearchParams({ ...params(), ...values }));

    function showDetail() {
      const c = commits[selected];
      detail.hidden = !c;
      if (!c) return;
      const parents = c.parents.map(hash => {
        const index = commits.findIndex(row => row.hash === hash);
        return button('parent', `<span class="mono">${h(hash.slice(0,8))}</span><span>${index < 0 ?
          '加载更早的提交' : h(commits[index].subject || '（无提交说明）')}</span>`,
          'link history-parent', `data-hash="${h(hash)}" title="${h(hash)} ${h(commits[index]?.subject)}"`);
      });
      detail.innerHTML = `<div class="history-detail-head">
          ${button('back', '返回分支树')}<strong>提交详情</strong>
          <button type="button" class="link" data-do="copy-value" data-value="${h(c.hash)}">复制提交号</button>
        </div>
        <div class="history-detail-scroll">
          <h3>${h(c.subject || '（无提交说明）')}</h3>
          ${c.refs.length ? `<div class="history-refs">${badges(pid, c.refs)}</div>` : ''}
          <dl class="props">
            <dt>作者</dt><dd>${h(c.author)}</dd>
            <dt>提交时间</dt><dd>${date(c.date, 'full')}</dd>
            <dt>提交号</dt><dd class="mono">${h(c.hash.slice(0, c.hash.length / 2))}<wbr>${h(c.hash.slice(c.hash.length / 2))}</dd>
          </dl>
          ${c.body ? `<div class="history-body note">${h(c.body)}</div>` : ''}
          <div class="history-parents"><strong>${parents.length ? '父提交' : '首次提交'}${parents.length > 1 ? '（' + parents.length + '）' : ''}</strong>
            ${parents.join('')}</div>
          <div class="history-files">${c.stats ? stats(c.stats) : button('files', '查看文件变更')}</div>
          ${parents.length > 1 ? '<div class="subtle">变更相对于第一个父提交</div>' : ''}
        </div>`;
      A.paintThemes?.(detail);
    }

    function choose(i, { scroll = false, focus = false, inspect = false } = {}) {
      if (!buttons[i]) return;
      const old = buttons[selected];
      old?.removeAttribute('aria-current');
      if (old) old.tabIndex = -1;
      selected = i;
      const current = buttons[i];
      current.setAttribute('aria-current', 'true');
      current.tabIndex = 0;
      syncFind();
      if (scroll) current.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      if (focus) current.focus({ preventScroll: true });
      showDetail();
      if (inspect && narrow.matches) {
        root.classList.add('inspecting');
        $('[data-history=back]', detail).focus();
      }
    }

    function syncFind() {
      const searching = !!search.value.trim();
      const partial = searching && !hits.length && more;
      searchMore.hidden = !partial;
      find.hidden = !searching || partial;
      if (partial) {
        const stale = pageError?.status === 409;
        $('span', searchMore).textContent = stale ? '提交历史已变化' : pageError ? '加载失败' :
          `已加载的 ${commits.length} 条中无匹配`;
        loadMore.disabled = loading;
        loadMore.textContent = loading ? '正在加载…' : stale ? '刷新提交历史' : pageError ? '重试' : '加载更早的提交';
        loadMore.title = pageError?.message || '';
      }
      if (find.hidden) return;
      const index = hits.indexOf(selected);
      $('span', find).textContent = !hits.length ? '无匹配' : index < 0 ? `共 ${hits.length} 条` :
        (index + 1) + ' / ' + hits.length;
      for (const btn of $$('button', find)) btn.disabled = !hits.length || (hits.length === 1 && index === 0);
    }

    function findCommits(append = false) {
      const term = search.value.trim().toLowerCase();
      const keep = append && hits.length > 0;
      hits = [];
      commits.forEach((c, i) => {
        const match = !!term && [c.subject, c.author, c.hash, ...c.refs.map(ref => ref.name)]
          .some(text => text.toLowerCase().includes(term));
        buttons[i].classList.toggle('match', match);
        if (match) hits.push(i);
      });
      if (hits.length && !keep) choose(hits[0], { scroll: true });
      else if (append) choose(selected);
      else syncFind();
    }

    // Clicks, arrow keys and parent jumps all change the reference point.
    function stepMatch(delta) {
      if (!hits.length) return;
      const next = delta > 0 ? hits.find(i => i > selected) ?? hits[0] :
        hits.findLast(i => i < selected) ?? hits.at(-1);
      choose(next, { scroll: true });
    }

    function render(append) {
      if (!commits.length) {
        list.innerHTML = '<div class="history-state">当前范围内暂无提交</div>';
        return;
      }
      const top = append ? list.scrollTop : 0;
      list.innerHTML = `<div class="history-table">
        <div class="history-columns"><span>分支树</span><span>提交说明 <span class="history-count">${more ? '已加载' : '共'} ${commits.length} 条</span></span>
          <span class="history-author">作者</span><span class="history-date">提交时间</span><span class="history-sha">提交号</span></div>
        <div class="history-rows">${graph(commits, more, list)}${commits.map((c, i) => row(pid, c, i)).join('')}</div></div>
        <div class="history-end">${more ? button('more', '加载更早的提交') : ''}</div>`;
      buttons = $$('.history-row', list);
      A.paintThemes?.(list);
      list.scrollTop = top;
      if (search.value) findCommits(append);
      else choose(append ? selected : 0);
    }

    async function load(append = false, parent = '') {
      if (append && (loading || !more)) return;
      const id = ++generation;
      loading = true;
      pageError = null;
      if (!append) {
        root.classList.remove('inspecting');
        commits = []; buttons = []; hits = [];
        selected = 0;
        detail.hidden = true;
        search.value = ''; search.disabled = true;
        list.innerHTML = '<div class="history-state" role="status">正在读取提交历史…</div>';
      } else $('.history-end', list).textContent = '正在加载…';
      syncFind();
      refresh.disabled = true;
      try {
        const data = await request(append ? { offset: commits.length, snapshot } : {});
        if (!alive(id)) return;
        if (!append) {
          scope.innerHTML = selectFace + scopeOptions(data.branches, scope.value);
          snapshot = data.snapshot;
        }
        more = data.more;
        commits.push(...data.commits);
        search.disabled = !commits.length;
        render(append);
        if (parent) {
          const index = commits.findIndex(c => c.hash === parent);
          if (index >= 0) choose(index, { scroll: true, inspect: true });
          else {
            root.classList.remove('inspecting');
            const end = $('.history-end', list);
            end.innerHTML = `父提交 ${h(parent.slice(0,8))} 尚未加载` +
              (more ? button('more', '继续查找', 'link', `data-hash="${h(parent)}"`) : '');
            end.scrollIntoView({ block: 'nearest' });
          }
        }
      } catch (error) {
        if (!alive(id)) return;
        const target = append ? $('.history-end', list) : list;
        root.classList.remove('inspecting');
        target.innerHTML = `<div class="history-state" role="alert">${h(error.message)}
          ${button(append && error.status !== 409 ? 'more' : 'reload', error.status === 409 ? '刷新提交历史' : '重试')}</div>`;
        if (append) {
          pageError = error;
          if (searchMore.hidden) target.scrollIntoView({ block: 'nearest' });
        }
      } finally {
        if (alive(id)) { loading = false; refresh.disabled = false; syncFind(); }
      }
    }

    async function files() {
      const node = $('.history-files', detail);
      const c = commits[selected];
      node.textContent = '正在读取文件变更…';
      try {
        c.stats = await request({ offset: selected, snapshot, commit: c.hash });
        if (node.isConnected) node.innerHTML = stats(c.stats);
      } catch (error) {
        node.innerHTML = `<span class="danger">${h(error.message)}</span> ${error.status === 409 ?
          button('reload', '刷新提交历史') : button('files', '重试')}`;
      }
    }

    refresh.onclick = () => load();
    scope.onchange = () => load();
    search.oninput = () => findCommits();
    search.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); stepMatch(e.shiftKey ? -1 : 1); }
    };
    list.onkeydown = e => {
      if (!e.target.matches('.history-row') || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const current = Number(e.target.dataset.row);
      const i = e.key === 'Home' ? 0 : e.key === 'End' ? commits.length - 1 : current + (e.key === 'ArrowDown' ? 1 : -1);
      choose(i, { scroll: true, focus: true });
    };
    root.onclick = e => {
      const row = e.target.closest('[data-row]');
      if (row) return choose(Number(row.dataset.row), { inspect: true });
      const el = e.target.closest('[data-history]');
      if (!el) return;
      switch (el.dataset.history) {
        case 'reload': return load();
        case 'more': return load(true, el.dataset.hash);
        case 'search-more':
          search.focus({ preventScroll: true });
          return load(pageError?.status !== 409);
        case 'prev': return stepMatch(-1);
        case 'next': return stepMatch(1);
        case 'files': return files();
        case 'parent': {
          const i = commits.findIndex(c => c.hash === el.dataset.hash);
          if (i < 0) return load(true, el.dataset.hash);
          return choose(i, { scroll: true, inspect: true });
        }
        case 'back':
          root.classList.remove('inspecting');
          buttons[selected]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          buttons[selected]?.focus({ preventScroll: true });
          break;
      }
    };
    load();
  };
})();
