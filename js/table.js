/* 表格渲染、DOM 复用虚拟滚动、单元格框选与状态统计。 */
(function (JT) {
  'use strict';
  const E = JT.engine, state = E.state, $ = id => (JT.ui ? JT.ui.$(id) : document.getElementById(id));
  const TW_MIN = 120, TW_BUF = 14, TW_KEEP = 5, TRUNC = 46;
  const icon = (id, sz) => `<svg class="icon" width="${sz}" height="${sz}" aria-hidden="true"><use href="#${id}"></use></svg>`;
  const isChips = v => Array.isArray(v) && v.length > 0 && v.length <= 8 && v.every(x => !E.isObj(x) && !Array.isArray(x));
  let grid, wrap, lastShown = 0, inited = false, twSeq = 0, twRaf = 0;
  const twPending = new Map(), twLive = new Map(), selState = { table: null, r1: 0, c1: 0, r2: 0, c2: 0, dragging: false, active: false };

  /* ── 徽标、漏斗与语义单元格 ── */
  const subFunnelHTML = (path, col) => `<button class="th-filter${E.getSubFilter(path, col) ? ' active' : ''}" data-filter-col="${E.esc(col)}" data-sub-path="${E.esc(JSON.stringify(path))}" title="按此列筛选" aria-label="按此列筛选">${icon('i-filter', 12)}</button>`;
  const badgeHTML = (path, v, sub) => {
    const obj = E.isObj(v), n = obj ? Object.keys(v).length : v.length;
    return `<button type="button" class="badge ${obj ? 'is-obj' : 'is-arr'}" data-path="${E.esc(JSON.stringify(path))}" data-sub="${E.esc(JSON.stringify(sub))}" title="点击展开">${obj ? (n ? `{ } ${n} 字段` : '{ } 空对象') : `[•] ${n} 项`}</button>`;
  };
  function layeredCompound(v, key, path) {
    if (!Array.isArray(v)) return '<span class="missing">{ }</span>';
    if (!v.length) return '<span class="subhint">0 条</span>';
    const chips = isChips(v) && !E.hasSubFilter(path), open = state.subOpen.has(key);
    const attrs = `data-sub-key="${E.esc(key)}" data-chips="${chips ? 1 : 0}" aria-expanded="${open}" title="${open ? '收起子表格' : '展开为子表格'}"`;
    return chips ? `<span class="chips tag-list">${v.map(x => `<span class="chip tag">${E.esc(E.cellText(x))}</span>`).join('')}</span><button type="button" class="sub-toggle sub-toggle-icon" ${attrs}>${icon('i-table', 13)}</button>`
      : `<button type="button" class="sub-toggle" ${attrs}><span class="sub-toggle-arrow">${open ? '▾' : '▸'}</span>${E.subCapText(v, path)}</button>`;
  }
  const cellCls = (v, num) => (typeof v === 'number' || (num && v == null) ? 'num-cell' : (typeof v === 'string' ? 'mono' : ''));
  function scalarHTML(v, term) {
    if (v == null) return v === null ? '<span class="null">null</span>' : '<span class="missing">—</span>';
    if (typeof v === 'boolean') return `<span class="bool-${v}">${v}</span>`;
    const s = String(v), h = s ? (term ? E.highlight(s, term) : E.esc(s)) : '<span class="missing">""</span>';
    return s.length > TRUNC ? `<span class="celltext" title="${E.esc(s)}">${h}</span>` : h;
  }
  function cellHTML(v, opts = {}) {
    const dc = ` data-copy="${E.esc(E.cellText(v)).replace(/\r/g, '&#13;')}"`, cls = cellCls(v, opts.num);
    if (E.isObj(v) || Array.isArray(v)) return `<td${dc}>${opts.compound(v)}</td>`;
    return `<td${cls ? ` class="${cls}"` : ''}${dc}${typeof v === 'string' && v && v.length <= TRUNC ? ` title="${E.esc(v)}"` : ''}>${typeof v === 'number' ? v : scalarHTML(v, opts.term)}</td>`;
  }
  const renderCellSub = (v, path, scope) => cellHTML(v, { compound: x => badgeHTML(path, x, scope) });
  function fillCell(td, v, num, term, compoundFn) {
    const comp = E.isObj(v) || Array.isArray(v), s = comp || v === undefined ? '' : String(v);
    td.className = comp ? '' : cellCls(v, num);
    td.dataset.copy = s; td.title = typeof v === 'string' && s && s.length <= TRUNC ? s : '';
    if (!comp && (typeof v === 'number' || (typeof v === 'string' && s && !term && s.length <= TRUNC))) td.textContent = s;
    else td.innerHTML = comp ? compoundFn(v) : scalarHTML(v, term);
  }

  /* ── 列宽估算与缓存 ── */
  const textCh = t => { const s = String(t).slice(0, TRUNC); return s.length + (s.match(/[^\x00-\x7f]/g)?.length || 0); };
  function virtualColumns(cols, count, valueAt, useCache) {
    const max = useCache ? 120 : 400, pre = useCache ? 60 : 200;
    let sample = null;
    return `<colgroup><col style="width:${String(count).length + 4}ch">` + cols.map((col, c) => {
      const meta = useCache ? state.colMeta.get(col) : null;
      if (meta?.widthCh > 0) return `<col style="width:${meta.widthCh}ch">`;
      sample ||= Array.from({ length: Math.min(count, max) }, (_, i) => count <= max || i < pre ? i : pre + Math.floor((i - pre) * (count - pre - 1) / (max - pre - 1)));
      let w = Math.max(8, textCh(E.columnLabel(col)) + 6);
      for (const i of sample) {
        const v = valueAt(i, c);
        w = Math.min(52, Math.max(w, 4 + (E.isObj(v) || Array.isArray(v) ? (state.mode === 'layered' && isChips(v) ? 5 + v.reduce((a, x) => a + textCh(x) + 3, 0) : 15) : (v !== undefined ? textCh(v) : 1))));
        if (w >= 52) break;
      }
      if (meta) meta.widthCh = w;
      return `<col style="width:${w}ch">`;
    }).join('') + '</colgroup>';
  }

  /* ── DOM 复用虚拟滚动 ── */
  const makeRow = n => { const tr = document.createElement('tr'); for (let i = 0; i < n; i++) tr.appendChild(document.createElement('td')); tr.cells[0].className = 'idx'; return tr; };
  const makeGap = n => Object.assign(document.createElement('tr'), { className: 'tw-gap', innerHTML: `<td colspan="${n}"></td>` });
  const syncGap = (tb, g, px, top) => { if (px > 0) { g.style.height = px + 'px'; if (!g.isConnected) tb.insertBefore(g, top ? tb.firstChild : null); } else if (g.isConnected) g.remove(); };
  const measureTop = w => { w.topOff = w.tbody.getBoundingClientRect().top - w.wrap.getBoundingClientRect().top + w.wrap.scrollTop; };
  const twRegister = payload => { const id = 'tw' + (++twSeq); twPending.set(id, payload); return id; };
  const windowedTable = table => { const w = table && twLive.get(table.dataset.tw); return w?.el === table ? w.payload : null; };
  const twSchedule = () => { if (!twRaf) twRaf = requestAnimationFrame(() => { twRaf = 0; twRefresh(); }); };
  const twRefresh = root => { for (const w of twLive.values()) if (w.el.isConnected && (!root || root.contains(w.el))) twPaint(w); };
  const twDeactivate = root => { for (const [id, w] of twLive) if (root.contains(w.el)) twLive.delete(id); };
  function twActivate(root, scroller) {
    for (const el of [...(root.dataset?.tw ? [root] : []), ...root.querySelectorAll('[data-tw]')]) {
      const id = el.dataset.tw, payload = twPending.get(id); if (!payload) continue; twPending.delete(id);
      const H = parseFloat(getComputedStyle(el).getPropertyValue('--row-h')) || 34;
      const w = { el, wrap: scroller, tbody: el.tBodies[0], payload, H, from: -1, to: -1, topOff: 0, trs: [], topGap: makeGap(payload.colSpan), botGap: makeGap(payload.colSpan) };
      measureTop(w); twLive.set(id, w); twPaint(w);
    }
  }
  function twPaint(w) {
    const { count: total, colSpan, fillRow, rowsHTML } = w.payload, H = w.H, rel = w.wrap.scrollTop - w.topOff;
    const visTop = Math.max(0, rel), visBot = Math.min(total * H, rel + w.wrap.clientHeight), v0 = Math.floor(visTop / H), v1 = Math.ceil(visBot / H) + 1;
    if (visBot > visTop && w.from >= 0 && v0 >= w.from + TW_KEEP && v1 <= w.to - TW_KEEP) return;
    const from = visBot > visTop ? Math.max(0, v0 - TW_BUF) : 0, to = visBot > visTop ? Math.min(total, Math.max(v1 + TW_BUF, from + TW_BUF * 2)) : Math.min(total, TW_BUF * 2);
    if (from === w.from && to === w.to) return;
    if (fillRow) {
      const bot = w.botGap.isConnected ? w.botGap : null, ov0 = w.from < 0 ? to : Math.max(w.from, from), ov1 = w.from < 0 ? from : Math.min(w.to, to);
      const pool = ov0 >= ov1 ? w.trs.splice(0) : [...(ov0 > w.from ? w.trs.splice(0, ov0 - w.from) : []), ...(w.to > ov1 ? w.trs.splice(w.trs.length - (w.to - ov1)) : [])];
      let pi = 0;
      for (const [a, b, ref, pre] of (ov0 >= ov1 ? [[from, to, bot, 0]] : [[from, ov0, w.trs[0] || bot, 1], [ov1, to, bot, 0]])) {
        if (a >= b) continue;
        const frag = document.createDocumentFragment(), rows = [];
        for (let r = a; r < b; r++) { const tr = pool[pi++] || makeRow(colSpan); fillRow(tr, r); rows.push(tr); if (ov0 < ov1 || !tr.isConnected) frag.appendChild(tr); }
        if (frag.childNodes.length) w.tbody.insertBefore(frag, ref);
        pre ? w.trs.unshift(...rows) : w.trs.push(...rows);
      }
      while (pi < pool.length) pool[pi++].remove();
      syncGap(w.tbody, w.topGap, from * H, true); syncGap(w.tbody, w.botGap, (total - to) * H, false);
    } else w.tbody.innerHTML = (from > 0 ? `<tr class="tw-gap" style="height:${from * H}px"><td colspan="${colSpan}"></td></tr>` : '') + rowsHTML(from, to) + (to < total ? `<tr class="tw-gap" style="height:${(total - to) * H}px"><td colspan="${colSpan}"></td></tr>` : '');
    w.from = from; w.to = to; if (selState.table === w.el) paintSelection();
  }

  /* ── 分组内联子表 ── */
  const subRowsHTML = (cols, odd, valAt, pathAt, keyAt) => cols.map((col, c) => {
    const v = valAt(c), k = keyAt(c), p = pathAt(c);
    return Array.isArray(v) && v.length && state.subOpen.has(k) ? `<tr class="layer-tr${odd ? ' odd' : ''}"><td class="idx"></td><td colspan="${cols.length}"><section class="subsec"><div class="subcap">${E.esc(col)} · ${E.subCapText(v, p)}</div>${layeredSubTable(v, p, k)}</section></td></tr>` : '';
  }).join('');
  function layeredSubTable(arr, path, key) {
    const all = E.subItemsWrapped(arr), cols = E.buildColumns(all), idxs = E.matchingSubIndexes(all, path);
    const val = (it, c) => (Object.hasOwn(all[it], c) ? all[it][c] : undefined), sk = (i, c) => JSON.stringify([key, i, c]), sp = (i, c) => (Array.isArray(arr[i]) ? path.concat(null) : path.concat(c.split('.')));
    const cls = 'grid sub' + (E.hasPathHeader(cols) ? ' grouped' : ''), head = `<thead>${E.pathHeaderHTML(cols)}<tr class="field-row"><th class="idx">#</th>${cols.map(c => `<th title="${E.esc(c)}">${E.esc(E.columnLabel(c))}${subFunnelHTML(path, c)}</th>`).join('')}</tr></thead>`;
    if (!idxs.length) return `<table class="${cls}">${head}<tbody><tr><td class="idx"></td><td colspan="${cols.length}" class="sub-empty">已按筛选条件排除全部 ${all.length} 项</td></tr></tbody></table>`;
    const rowsHTML = (from, to) => Array.from({ length: to - from }, (_, k) => {
      const i = from + k, it = idxs[i];
      return `<tr data-row="${i}"><td class="idx">${i + 1}</td>${cols.map(c => cellHTML(val(it, c), { compound: x => layeredCompound(x, sk(it, c), sp(it, c)) })).join('')}</tr>${subRowsHTML(cols, i & 1, c => val(it, cols[c]), c => sp(it, cols[c]), c => sk(it, cols[c]))}`;
    }).join('');
    if (idxs.length > TW_MIN && !(state.subOpen.size && [...state.subOpen].some(k => k.startsWith('[' + JSON.stringify(key) + ',')))) {
      const at = (r, c) => val(idxs[r], cols[c]);
      return `<table class="${cls}" data-tw="${twRegister({ count: idxs.length, colSpan: cols.length + 1, rowsHTML, copyCell: (r, c) => E.cellText(at(r, c - 1)) })}">${virtualColumns(cols, idxs.length, at)}${head}<tbody></tbody></table>`;
    }
    return `<table class="${cls}">${head}<tbody>${rowsHTML(0, idxs.length)}</tbody></table>`;
  }

  /* ── 主表渲染、状态栏与页脚 ── */
  function setStatus(text, type, jump = false) {
    const el = $('status'); el.className = 'status' + (type ? ' ' + type : '') + (jump ? ' jump' : '');
    if (jump) { el.title = '点击定位到出错位置'; el.setAttribute('role', 'button'); el.tabIndex = 0; } else { el.removeAttribute('title'); el.removeAttribute('role'); el.removeAttribute('tabindex'); }
    $('statusText').textContent = text;
  }
  const updateStatus = () => state.error ? setStatus(state.hasData ? state.error + '（表格为上一次有效结果）' : state.error, 'error', state.errorPos != null)
    : setStatus(!state.hasData ? '等待输入 JSON…' : `有效 JSON · ${state.rows.length} 条记录 · ${state.columns.length} 列${state.mode === 'layered' && state.nestedTableCount ? ` · ${state.nestedTableCount} 个嵌套子表` : ''}`, state.hasData ? 'ok' : '');
  function renderTable() {
    if (!grid) { grid = $('grid'); wrap = $('tableWrap'); }
    JT.popover?.closeAllPopovers(true); clearSelection(); twDeactivate(grid); twPending.clear(); delete grid.dataset.tw; lastShown = 0;
    const layered = state.mode === 'layered'; grid.classList.toggle('layered', layered);
    if (!state.hasData || !state.rows.length) { grid.innerHTML = ''; $('emptyState').hidden = false; $('emptyTitle').textContent = !state.hasData ? (state.error ? 'JSON 有误，未能生成表格' : '在左侧粘贴 JSON，表格将实时生成') : '数组为空，没有可显示的行'; return; }
    $('emptyState').hidden = true;
    const view = E.currentView(), nRows = view.idxs.length, cols = view.cols, pathRow = E.pathHeaderHTML(cols), numFlags = cols.map(c => E.isNumCol(c, view.idxs)), paths = cols.map(c => E.columnPath(c));
    lastShown = nRows; grid.classList.toggle('grouped', !!pathRow);
    const head = `<thead>${pathRow}<tr class="field-row"><th class="idx">#</th>${cols.map((col, c) => {
      const sorted = state.sort.col === col, cls = [numFlags[c] && 'num-cell', sorted && 'sorted'].filter(Boolean).join(' ');
      return `<th${cls ? ` class="${cls}"` : ''} data-col="${E.esc(col)}" title="${E.esc(col)}" aria-sort="${sorted ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none'}"><button class="th-sort"><span class="th-label">${E.esc(E.columnLabel(col))}</span>${sorted ? `<span class="th-arrow">${state.sort.dir === 1 ? '▲' : '▼'}</span>` : ''}</button><button class="th-filter${E.isActiveFilter(state.colFilters[col]) ? ' active' : ''}" data-filter-col="${E.esc(col)}" title="按此列筛选" aria-label="按此列筛选">${icon('i-filter', 12)}</button></th>`;
    }).join('')}</tr></thead>`;
    const keyOf = (i, c) => JSON.stringify([i, c]), compOf = (r, c) => (layered ? x => layeredCompound(x, keyOf(r, cols[c]), paths[c]) : x => badgeHTML([r, cols[c]], x, paths[c]));
    if (nRows > TW_MIN && !(layered && state.subOpen.size > 0)) {
      const at = (r, c) => E.getVal(view.idxs[r], cols[c]);
      grid.dataset.tw = twRegister({ count: nRows, colSpan: cols.length + 1, copyCell: (r, c) => E.cellText(at(r, c - 1)), fillRow: (tr, r) => {
        const ri = view.idxs[r]; tr.dataset.row = String(r); tr.className = (r & 1) ? 'rec odd' : 'rec'; tr.cells[0].textContent = String(r + 1);
        for (let c = 0; c < cols.length; c++) fillCell(tr.cells[c + 1], E.getVal(ri, cols[c]), numFlags[c], view.term, compOf(ri, c));
      } });
      grid.innerHTML = `${virtualColumns(cols, nRows, at, true)}${head}<tbody></tbody>`;
    } else grid.innerHTML = `${head}<tbody>${Array.from({ length: nRows }, (_, i) => {
      const r = view.idxs[i], odd = i & 1;
      return `<tr class="rec${odd ? ' odd' : ''}" data-row="${i}"><td class="idx">${i + 1}</td>${cols.map((col, c) => cellHTML(E.getVal(r, col), { num: numFlags[c], term: view.term, compound: compOf(r, c) })).join('')}</tr>`
        + (layered && state.subOpen.size ? subRowsHTML(cols, odd, c => E.getVal(r, cols[c]), c => paths[c], c => keyOf(r, cols[c])) : '');
    }).join('')}</tbody>`;
    twActivate(grid, wrap); return view;
  }
  const render = () => { updateStatus(); refresh(); JT.editor?.flushHighlight(); };
  const refresh = () => updateFooters(renderTable());
  const updateEditorFooter = () => { JT.editor?.refreshHighlight(); $('charCount').textContent = `${$('jsonInput').value.length.toLocaleString()} 字符`; };
  function updateFooters(view) {
    updateEditorFooter();
    const n = E.activeColFilters().length + E.activeSubFilters().length, btn = $('btnClearFilter');
    btn.hidden = !n; if (n) btn.textContent = `清除筛选 (${n})`;
    const total = state.hasData ? E.effectiveRows().length : 0, shown = view?.idxs.length ?? lastShown;
    $('tableStats').textContent = !total ? '—' : `${total} 行 × ${state.columns.length} 列${state.search.trim() || n ? ` · 过滤出 ${shown} / ${total} 行` : ''}${n ? ` · ${n} 处筛选中` : ''}${state.sort.dir ? ` · 按「${state.sort.col}」${state.sort.dir === 1 ? '升' : '降'}序` : ''}`;
    return view;
  }

  /* ── 单元格框选、事件与初始化 ── */
  const getCellCopyText = td => { const w = windowedTable(td?.closest('table.grid')); return w ? w.copyCell(Number(td.parentElement.dataset.row), td.cellIndex) : (td?.dataset.copy ?? ''); };
  const selRange = () => ({ table: selState.table, lo: Math.min(selState.r1, selState.r2), hi: Math.max(selState.r1, selState.r2), clo: Math.min(selState.c1, selState.c2), chi: Math.max(selState.c1, selState.c2) });
  const rowIndex = (td, table) => (windowedTable(table) ? Number(td.parentElement.dataset.row) : td.parentElement.rowIndex);
  const clearSelDom = () => document.querySelectorAll('td.cell-sel').forEach(td => td.classList.remove('cell-sel'));
  const clearSelection = () => { selState.active = selState.dragging = false; selState.table = null; clearSelDom(); };
  function paintSelection() {
    clearSelDom(); if (!selState.active || !selState.table) return;
    const { table, lo, hi, clo, chi } = selRange(), w = windowedTable(table);
    for (const tr of table.rows) {
      const row = w ? Number(tr.dataset.row) : tr.rowIndex;
      if (Number.isInteger(row) && row >= lo && row <= hi && !tr.classList.contains('layer-tr') && !tr.classList.contains('tw-gap'))
        for (let c = clo; c <= chi; c++) if (tr.cells[c]?.dataset.copy !== undefined) tr.cells[c].classList.add('cell-sel');
    }
  }
  function selectionTsv() {
    if (!selState.active || !selState.table?.isConnected) return null;
    const { table, lo, hi, clo, chi } = selRange(), w = windowedTable(table), cols = chi - clo + 1;
    return w ? Array.from({ length: hi - lo + 1 }, (_, r) => Array.from({ length: cols }, (_, k) => E.formatTsvCell(w.copyCell(lo + r, clo + k))).join('\t')).join('\n')
      : [...table.rows].filter(tr => tr.rowIndex >= lo && tr.rowIndex <= hi && !tr.classList.contains('layer-tr')).map(tr => Array.from({ length: cols }, (_, k) => E.formatTsvCell(tr.cells[clo + k]?.dataset.copy ?? '')).join('\t')).join('\n');
  }
  function selDown(e) {
    if (e.button !== 0) return;
    const td = e.target.closest?.('td[data-copy]');
    if (!td || td.querySelector('.badge') || e.target.closest?.('.sub-toggle')) return !td && clearSelection();
    const table = td.closest('table.grid'); if (!table) return;
    e.preventDefault(); document.activeElement?.matches?.('textarea,input') && document.activeElement.blur();
    Object.assign(selState, { table, r1: rowIndex(td, table), r2: rowIndex(td, table), c1: td.cellIndex, c2: td.cellIndex, dragging: true, active: true }); paintSelection();
  }
  function onGridClick(e) {
    const toggle = e.target.closest('.sub-toggle[data-sub-key]');
    if (toggle) {
      const key = toggle.dataset.subKey, open = !state.subOpen.delete(key);
      if (open) state.subOpen.add(key);
      refresh(); grid.querySelector(`.sub-toggle[data-sub-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: open });
      if (open) wrap.scrollLeft = 0; return;
    }
    const badge = e.target.closest('.badge[data-path]') || e.target.querySelector?.('.badge[data-path]'), fbtn = e.target.closest('.th-filter[data-filter-col]');
    if (badge) return JT.popover.openBadge(badge, p => E.getVal(p[0], p[1]), p => String(p[1]));
    if (fbtn) return JT.popover.openFilterPopover(fbtn, fbtn.dataset.filterCol, fbtn.hasAttribute('data-sub-path') ? JSON.parse(fbtn.dataset.subPath) : null);
    const th = e.target.closest('thead th[data-col]'); if (!th) return;
    const col = th.dataset.col, restore = th.contains(document.activeElement);
    state.sort = state.sort.col !== col ? { col, dir: 1 } : (state.sort.dir === 1 ? { col, dir: -1 } : { col: null, dir: 0 });
    refresh();
    if (restore) [...grid.tHead.rows[grid.tHead.rows.length - 1].cells].find(c => c.dataset.col === col)?.querySelector('.th-sort')?.focus({ preventScroll: true });
  }
  function init() {
    if (inited) return;
    inited = true; grid = $('grid'); wrap = $('tableWrap');
    grid.addEventListener('click', onGridClick); wrap.addEventListener('scroll', twSchedule, { passive: true });
    window.addEventListener('resize', () => { for (const w of twLive.values()) if (w.el.isConnected) measureTop(w); twSchedule(); });
    document.addEventListener('mousedown', selDown); document.addEventListener('mouseup', () => { selState.dragging = false; });
    document.addEventListener('mousemove', e => { const td = selState.dragging && document.elementFromPoint(e.clientX, e.clientY)?.closest?.('td[data-copy]'); if (td && td.closest('table.grid') === selState.table) { selState.r2 = rowIndex(td, selState.table); selState.c2 = td.cellIndex; paintSelection(); } });
    document.addEventListener('dblclick', e => { const td = !e.target.closest?.('.badge, .sub-toggle') && e.target.closest?.('td[data-copy]'); if (td) JT.ui.copyText(getCellCopyText(td), '已复制单元格内容'); });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') return clearSelection();
      if ((e.key === 'Enter' || e.key === ' ') && e.target.closest?.('.badge[data-path]')) { e.preventDefault(); return e.target.closest('.badge[data-path]').click(); }
      if (!(e.ctrlKey || e.metaKey) || (e.key !== 'c' && e.key !== 'C') || !selState.active || document.activeElement?.matches?.('textarea,input') || String(window.getSelection?.() || '').trim()) return;
      const tsv = selectionTsv(); if (tsv !== null) { e.preventDefault(); JT.ui.copyText(tsv, '已复制选区，可直接粘贴进 Excel'); }
    });
  }

  JT.selection = { init, selState, selDown, clearSelection, paintSelection };
  JT.table = { init, render, refresh, setStatus, updateStatus, updateEditorFooter, updateFooters, cellHTML, renderCellSub, badgeHTML, subFunnelHTML, TW_MIN, virtualColumns, twRegister, twActivate, twDeactivate, twRefresh, twSchedule, windowedTable, getCellCopyText };
})(window.JT = window.JT || {});
