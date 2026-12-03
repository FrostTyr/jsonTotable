/* 表格：单元格渲染 / 表头 / 分组子表 / 行窗口化 / 状态与页脚统计。 */

(function (JT) {
  'use strict';

  const { esc, isObj, cellText, highlight, columnLabel, buildColumns, pathHeaderHTML, hasPathHeader, resolvePath } = JT.core;
  const state = JT.store.state;
  const { getVal, effectiveRows, activeColFilters, activeSubFilters, getSubFilter, hasSubFilter, isActiveFilter,
               columnPath, matchingSubIndexes, subCapText, subItemsWrapped, currentView } = JT.store;
  const { $ } = JT.ui;
  const { refreshHighlight, flushHighlight } = JT.editor;

  const grid = $('grid');
  let lastShownCount = 0;

  // 主表与各层子表共用的事件委托：子表展开开关 · 徽标展开 · 列头 / 子表列头筛选 · 列头排序
  // （点中徽标所在单元格同样生效）
  function onGridClick(e) {
    const toggle = e.target.closest('.sub-toggle[data-sub-key]');
    if (toggle) { toggleSub(toggle); return; }
    let badge = e.target.closest('.badge[data-path]');
    if (!badge && e.target.querySelector) badge = e.target.querySelector('.badge[data-path]');
    if (badge) {
      const rowSrc = state.mode === 'flatten' ? state.flatRows : state.rows;
      JT.popover.openBadge(badge, path => resolvePath(rowSrc, path), path => String(path[1]));
      return;
    }
    const fbtn = e.target.closest('.th-filter[data-filter-col]');
    if (fbtn) {
      JT.popover.openFilterPopover(fbtn, fbtn.dataset.filterCol, fbtn.hasAttribute('data-sub-path') ? JSON.parse(fbtn.dataset.subPath) : null);
      return;
    }
    const th = e.target.closest('thead th[data-col]');
    if (!th) return;
    const col = th.dataset.col;
    const restoreFocus = th.contains(document.activeElement);
    if (state.sort.col !== col) state.sort = { col, dir: 1 };
    else if (state.sort.dir === 1) state.sort.dir = -1;
    else state.sort = { col: null, dir: 0 };
    refresh();
    if (restoreFocus) {
      const header = [...grid.tHead.rows[grid.tHead.rows.length - 1].cells].find(cell => cell.dataset.col === col);
      header?.querySelector('.th-sort').focus({ preventScroll: true });
    }
  }

  /* 子表表头的漏斗按钮 */
  function subFunnelHTML(path, col) {
    const f = getSubFilter(path, col);
    return `<button class="th-filter${f ? ' active' : ''}" data-filter-col="${esc(col)}" data-sub-path="${esc(JSON.stringify(path))}" title="按此列筛选" aria-label="按此列筛选">${FUNNEL_SVG}</button>`;
  }

  /* 数据变化后的整表重绘：状态、表格、页脚，最后把大文档的编辑器高亮并入本轮，只做一次全量布局 */
  function render() {
    updateStatus();
    refresh();
    flushHighlight();
  }

  function setStatus(text, type, jump = false) {
    const el = $('status');
    el.className = 'status' + (type ? ' ' + type : '') + (jump ? ' jump' : '');
    if (jump) {
      el.title = '点击定位到出错位置';
      el.setAttribute('role', 'button');
      el.tabIndex = 0;
    } else {
      el.removeAttribute('title');
      el.removeAttribute('role');
      el.removeAttribute('tabindex');
    }
    $('statusText').textContent = text;
  }

  function updateStatus() {
    if (state.error) {
      // 解析失败时表格保留上一次有效结果（见 store.finishParseError），这里说明清楚
      const msg = state.hasData ? state.error + '（表格为上一次有效结果）' : state.error;
      setStatus(msg, 'error', state.errorPos !== null);
    } else if (!state.hasData) {
      setStatus('等待输入 JSON…');
    } else {
      let msg = `有效 JSON · ${state.rows.length} 条记录 · ${state.columns.length} 列`;
      if (state.mode === 'layered' && state.nestedTableCount) msg += ` · ${state.nestedTableCount} 个嵌套子表`;
      setStatus(msg, 'ok');
    }
  }

  /* 徽标：平铺 / 紧凑模式下对象与数组的显示，点击（或聚焦后按回车 / 空格）弹出子表格。
     data-path 是取值路径；data-sub 记录该值相对行根的点号路径（筛选作用域） */
  function badgeHTML(path, v, sub) {
    const open = `<span class="badge" role="button" tabindex="0" data-path="${esc(JSON.stringify(path))}" data-sub="${esc(JSON.stringify(sub))}" title="点击展开">`;
    if (isObj(v)) {
      const n = Object.keys(v).length;
      return open + (n ? `{ } ${n} 字段` : '{ } 空对象') + '</span>';
    }
    return open + `[•] ${v.length} 项</span>`;
  }

  /* 所有表格（主表 / 各层子表 / 弹层子表）共用的单元格渲染。
     data-copy 是复制用的原始文本，双击复制与框选都以它为数据源。
     opts.num 数字列（数字与空值右对齐）· opts.term 搜索词（命中高亮）· opts.compound 对象 / 数组的内层 HTML。
     短文本直接写在 td 上（title 也放 td），只有超长需要省略号的才包 span——大表可省下近半 DOM 节点 */
  const CELL_TRUNC_LEN = 46;
  function cellHTML(v, opts) {
    const dc = ` data-copy="${esc(cellText(v)).replace(/\r/g, '&#13;')}"`;
    if (isObj(v) || Array.isArray(v)) return `<td${dc}>${opts.compound(v)}</td>`;
    if (v === undefined) return `<td${opts.num ? ' class="num-cell"' : ''}${dc}><span class="missing">—</span></td>`;
    if (v === null) return `<td${opts.num ? ' class="num-cell"' : ''}${dc}><span class="null">null</span></td>`;
    if (typeof v === 'boolean') return `<td class="${v ? 'bool-true' : 'bool-false'}"${dc}>${v}</td>`;
    if (typeof v === 'number') return `<td class="num-cell"${dc}>${v}</td>`;
    const s = String(v);
    if (s === '') return `<td class="mono"${dc}><span class="missing">""</span></td>`;
    const text = highlight(s, opts.term);
    return s.length > CELL_TRUNC_LEN
      ? `<td class="mono"${dc}><span class="celltext" title="${esc(s)}">${text}</span></td>`
      : `<td class="mono"${dc} title="${esc(s)}">${text}</td>`;
  }

  /* 平铺 / 紧凑模式的主表：对象与数组显示为徽标，点击弹出子表格。
     徽标的路径为 [行索引, 列名]；列名同时是该值的字段路径（筛选作用域） */
  function renderCellMain(v, colName, rowIdx, isNumCol, term) {
    return cellHTML(v, { num: isNumCol, term, compound: x => badgeHTML([rowIdx, colName], x, columnPath(colName)) });
  }

  /* ── 分组展开模式下的数组 ── */
  const CHIP_MAX = 8;   // 不超过这么多项、且都是基础类型的数组，直接在单元格里显示为标签

  /* 短的基础类型数组（字符串 / 数字 / 布尔 / null）：显示为标签，不必占用一整张子表格 */
  const isChipList = v => Array.isArray(v) && v.length > 0 && v.length <= CHIP_MAX && v.every(x => !isObj(x) && !Array.isArray(x));

  /* 点单元格里的开关：展开 / 收起这一张子表 */
  function toggleSub(toggle) {
    const { subKey } = toggle.dataset;
    const opened = !state.subOpen.delete(subKey);
    if (opened) state.subOpen.add(subKey);
    refresh();
    // 重绘后原来的按钮已经不在了：把焦点还给同一个开关，键盘操作不中断；
    // 展开的子表从表格最左侧开始呈现，preventScroll 避免焦点把横向滚动条拉回右侧原列。
    const again = grid.querySelector(`.sub-toggle[data-sub-key="${CSS.escape(subKey)}"]`);
    if (again) again.focus({ preventScroll: opened });
    if (opened) $('tableWrap').scrollLeft = 0;
  }

  /* 数组单元格的内容：条数开关（或标签 + 开关）。 */
  function arrayCellHTML(v, key, path) {
    const chips = isChipList(v) && !hasSubFilter(path);
    const open = state.subOpen.has(key);
    const attrs = `data-sub-key="${esc(key)}" data-chips="${chips ? 1 : 0}" aria-expanded="${open}"`;
    const title = open ? '收起子表格' : '展开为子表格';
    if (!chips) {
      return `<button class="sub-toggle" ${attrs} title="${title}">` +
        `<span class="sub-toggle-arrow">${open ? '▾' : '▸'}</span>${subCapText(v, path)}</button>`;
    }
    return '<span class="chips">' +
      v.map(x => `<span class="chip">${esc(cellText(x))}</span>`).join('') + '</span>' +
      `<button class="sub-toggle sub-toggle-icon" ${attrs} title="${title}"><svg class="icon" width="13" height="13" aria-hidden="true"><use href="#i-table"></use></svg></button>`;
  }

  /* 分组展开模式的主表与子表：对象只剩空对象标记，数组指向行下方的子表。
     num 让数字列里的空值与数字一样右对齐 */
  function renderCellLayered(v, term, num, key, path) {
    return cellHTML(v, {
      num, term,
      compound: x => Array.isArray(x)
        ? (x.length ? arrayCellHTML(x, key, path) : '<span class="subhint">0 条</span>')
        : '<span class="missing">{ }</span>',
    });
  }

  /* ══════════════ 表格行窗口化 ══════════════ */
  /* 行数多的表只渲染可视行 + 缓冲行，用上下占位行撑住滚动高度（与编辑器的可视窗口同一思路）。
     前提：行高统一（单元格 nowrap），且表内没有嵌套子表行——含嵌套的表仍整表渲染。
     大表由此从数万 DOM 节点降到几十行，浏览器排版成本与可见区域成正比。 */
  const TW_MIN = 120;    // 行数超过此值才窗口化
  const TW_BUF = 16;     // 视口上下各多渲染的缓冲行
  const TW_KEEP = 5;     // 缓冲至少要留这么多行才不重绘（避免小幅滚动反复重建）
  let twSeq = 0;
  const twPending = new Map();   // id -> payload（表格插入 DOM 后绑定）
  const twLive = new Map();      // id -> { el, wrap, tbody, payload, H, from, to }
  let twTimer = null;

  /* 大表最多取 400 行，包含开头的连续样本及均匀分布到末行的样本。 */
  function virtualColumns(cols, count, valueAt) {
    const textWidth = text => {
      const shown = String(text).slice(0, CELL_TRUNC_LEN);
      return shown.length + (shown.match(/[^\x00-\x7f]/g)?.length || 0);
    };
    const column = width => `<col style="width:${width}ch">`;
    const index = column(String(count).length + 4);
    const maxSamples = 400, prefixSize = 200;
    const sample = Array.from({ length: Math.min(count, maxSamples) }, (_, i) => {
      if (count <= maxSamples || i < prefixSize) return i;
      return prefixSize + Math.floor((i - prefixSize) * (count - prefixSize - 1) / (maxSamples - prefixSize - 1));
    });
    const fields = cols.map((col, c) => {
      let width = Math.max(8, textWidth(columnLabel(col)) + 6);
      for (const i of sample) {
        if (width >= 52) break;
        const value = valueAt(i, c);
        let size = 1;
        if (isObj(value) || Array.isArray(value)) {
          size = state.mode === 'layered' && isChipList(value)
            ? 5 + value.reduce((total, item) => total + textWidth(item) + 3, 0)
            : 15;
        } else if (value !== undefined) {
          size = textWidth(value);
        }
        width = Math.max(width, size + 4);
      }
      return column(Math.min(width, 52));
    });
    return '<colgroup>' + index + fields.join('') + '</colgroup>';
  }

  /* payload: { count, colSpan, rowsHTML(from, to), copyCell(row, col) } */
  function twRegister(payload) {
    const id = 'tw' + (++twSeq);
    twPending.set(id, payload);
    return id;
  }

  /* 表格插入 DOM 后，绑定 tbody 和所属滚动容器，渲染首个窗口。 */
  function twActivate(root, wrap) {
    const hosts = [...root.querySelectorAll('[data-tw]')];
    if (root.dataset.tw) hosts.unshift(root);
    for (const el of hosts) {
      const id = el.dataset.tw;
      const payload = twPending.get(id);
      if (!payload) continue;
      twPending.delete(id);
      const H = parseFloat(getComputedStyle(el).getPropertyValue('--tw-row-height'));
      const w = { el, wrap, tbody: el.tBodies[0], payload, H, from: -1, to: -1 };
      twLive.set(id, w);
      twPaint(w);
    }
  }

  /* 按可视区计算并渲染窗口 */
  function twPaint(w) {
    const total = w.payload.count;
    const H = w.H;
    const wrapRect = w.wrap.getBoundingClientRect();
    const tbRect = w.tbody.getBoundingClientRect();
    const visTop = Math.max(0, wrapRect.top - tbRect.top);
    const visBot = Math.min(total * H, wrapRect.bottom - tbRect.top);
    let from, to;
    if (visBot <= visTop) {            // 表整体不可见：渲染顶部一小段占位即可
      from = 0; to = Math.min(total, TW_BUF * 2);
    } else {
      const visFrom = Math.floor(visTop / H);
      const visTo = Math.ceil(visBot / H) + 1;
      // 已渲染的窗口仍留有足够余量时不重绘——小幅滚动不触发重建
      if (w.from >= 0 && visFrom >= w.from + TW_KEEP && visTo <= w.to - TW_KEEP) return;
      from = Math.max(0, visFrom - TW_BUF);
      to = Math.min(total, visTo + TW_BUF);
      if (to <= from) to = Math.min(total, from + TW_BUF * 2);
    }
    if (from === w.from && to === w.to) return;
    w.from = from; w.to = to;
    let html = '';
    if (from > 0) html += `<tr class="tw-gap" style="height:${from * H}px"><td colspan="${w.payload.colSpan}"></td></tr>`;
    html += w.payload.rowsHTML(from, to);
    if (to < total) html += `<tr class="tw-gap" style="height:${(total - to) * H}px"><td colspan="${w.payload.colSpan}"></td></tr>`;
    w.tbody.innerHTML = html;
    if (JT.selection.selState.table === w.el) JT.selection.paintSelection();
  }

  function windowedTable(table) {
    const w = twLive.get(table.dataset.tw);
    return w?.el === table ? w.payload : null;
  }

  /* 滚动 / 尺寸变化时按可视区重绘（16ms 节流；定时器在前后台都可靠） */
  function twSchedule() {
    if (twTimer === null) twTimer = setTimeout(() => { twTimer = null; twRefresh(); }, 16);
  }

  function twRefresh(root) {
    for (const w of twLive.values()) {
      if (!w.el.isConnected || (root && !root.contains(w.el))) continue;
      twPaint(w);
    }
  }

  function twDeactivate(root) {
    for (const [id, w] of twLive) if (root.contains(w.el)) twLive.delete(id);
  }

  /* 这些行里有没有"展开着的"子表。有则行高不统一，这张表不能窗口化。
     直接遍历取值，不构造中间数组——大表的取值可能上百万次 */
  function anySubOpen(list, cols, valueOf, keyOf) {
    if (!state.subOpen.size) return false;
    for (const item of list) {
      for (const c of cols) {
        const v = valueOf(item, c);
        if (Array.isArray(v) && v.length && state.subOpen.has(keyOf(item, c))) return true;
      }
    }
    return false;
  }

  /* 某一行里每个展开着的数组字段，各占一个紧跟其后的子表行。
     odd：这一行所属的记录是否是奇数序（子表行跟着记录一起上底色） */
  function subRowsHTML(row, cols, odd, pathOf, keyOf) {
    let html = '';
    for (const c of cols) {
      const v = Object.prototype.hasOwnProperty.call(row, c) ? row[c] : undefined;
      if (!Array.isArray(v) || !v.length || !state.subOpen.has(keyOf(c))) continue;
      const path = pathOf(c);
      html += `<tr class="layer-tr${odd ? ' odd' : ''}"><td class="idx"></td><td colspan="${cols.length}"><section class="subsec">` +
        `<div class="subcap">${esc(c)} · ${subCapText(v, path)}</div>${layeredSubTable(v, path, keyOf(c))}</section></td></tr>`;
    }
    return html;
  }

  /* 分组展开模式的子表：把一个数组渲染成独立的小表格（自有表头，可多层嵌套）。
     path 为该数组相对行根的点号路径，作为列筛选的作用域；key 标识这一张子表（展开状态用） */
  function layeredSubTable(arr, path, key) {
    const all = subItemsWrapped(arr);
    const cols = buildColumns(all);
    const indexes = matchingSubIndexes(all, path);
    const val = (item, c) => Object.hasOwn(all[item], c) ? all[item][c] : undefined;
    // 用原始数组下标标识展开状态，筛选后重排行号也能保留。
    const subKey = (item, c) => JSON.stringify([key, item, c]);
    const subPath = (item, c) => Array.isArray(arr[item]) ? path.concat(null) : path.concat(c.split('.'));
    const colSpan = cols.length + 1;
    const cls = 'grid sub' + (hasPathHeader(cols) ? ' grouped' : '');
    let head = '<thead>' + pathHeaderHTML(cols) + '<tr class="field-row"><th class="idx">#</th>';
    for (const c of cols) head += `<th title="${esc(c)}">${esc(columnLabel(c))}${subFunnelHTML(path, c)}</th>`;
    head += '</tr></thead>';

    if (!indexes.length) {
      return `<table class="${cls}">${head}<tbody><tr><td class="idx"></td><td colspan="${cols.length}" class="sub-empty">已按筛选条件排除全部 ${all.length} 项</td></tr></tbody></table>`;
    }

    /* 渲染第 i 项：数据行 + 其后展开着的嵌套子表行 */
    const rowsHTML = (from, to) => {
      let html = '';
      for (let i = from; i < to; i++) {
        const item = indexes[i];
        html += `<tr data-row="${i}"><td class="idx">${i + 1}</td>`;
        for (const c of cols) html += renderCellLayered(val(item, c), '', false, subKey(item, c), subPath(item, c));
        html += '</tr>';
        html += subRowsHTML(all[item], cols, i % 2 === 1, c => subPath(item, c), c => subKey(item, c));
      }
      return html;
    };

    // 行数多、且没有展开着的嵌套子表（行高统一）时窗口化
    if (indexes.length > TW_MIN && !anySubOpen(indexes, cols, val, subKey)) {
      const valueAt = (row, col) => val(indexes[row], cols[col]);
      const id = twRegister({ count: indexes.length, colSpan, rowsHTML, copyCell: (row, col) => cellText(valueAt(row, col - 1)) });
      const columns = virtualColumns(cols, indexes.length, valueAt);
      return `<table class="${cls}" data-tw="${id}">${columns}${head}<tbody></tbody></table>`;
    }
    return `<table class="${cls}">${head}<tbody>${rowsHTML(0, indexes.length)}</tbody></table>`;
  }

  /* 弹层内子表的单元格。path 用于取值，scope 用于筛选。 */
  function renderCellSub(v, path, scope) {
    return cellHTML(v, { compound: x => badgeHTML(path, x, scope) });
  }

  /* 列头漏斗图标（按列筛选入口） */
  const FUNNEL_SVG = '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M1.2 2.2h13.6L9.4 8.5v4.8l-2.8-1.5V8.5z" fill="currentColor"/></svg>';

  function renderTable() {
    JT.popover.closeAllPopovers(true);   // 数据浮层随重渲染关闭，列菜单（_keep）保持打开
    JT.selection.clearSelection();
    twDeactivate(grid);
    twPending.clear();
    delete grid.dataset.tw;
    lastShownCount = 0;
    grid.classList.toggle('layered', state.mode === 'layered');
    const empty = $('emptyState');
    if (!state.hasData) {
      grid.innerHTML = '';
      $('emptyTitle').textContent = state.error ? 'JSON 有误，未能生成表格' : '在左侧粘贴 JSON，表格将实时生成';
      empty.hidden = false;
      return;
    }
    if (state.rows.length === 0) {
      grid.innerHTML = '';
      $('emptyTitle').textContent = '数组为空，没有可显示的行';
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    const view = currentView();
    lastShownCount = view.idxs.length;

    // 列中至少有一个数字，其余值可以为空。
    const numCols = new Set(view.cols.filter(c => {
      let hasNumber = false;
      for (const i of view.idxs) {
        const value = getVal(i, c);
        if (typeof value === 'number') hasNumber = true;
        else if (value !== undefined && value !== null) return false;
      }
      return hasNumber;
    }));

    // 有嵌套列时才有分组行；字段名那一行的吸顶位置跟着它走（见 .grid.grouped）
    const pathRow = pathHeaderHTML(view.cols);
    grid.classList.toggle('grouped', !!pathRow);
    let html = '<thead>' + pathRow + '<tr class="field-row"><th class="idx">#</th>';
    for (const c of view.cols) {
      const sorted = state.sort.col === c;
      const arrow = sorted ? `<span class="th-arrow">${state.sort.dir === 1 ? '▲' : '▼'}</span>` : '<span class="th-gap"></span>';
      const active = isActiveFilter(state.colFilters[c]) ? ' active' : '';
      const cls = [numCols.has(c) && 'num-cell', sorted && 'sorted'].filter(Boolean).join(' ');
      // 排序入口是真正的按钮：键盘可以聚焦，回车 / 空格触发点击，再冒泡到 th 上的委托处理
      html += `<th${cls ? ` class="${cls}"` : ''} data-col="${esc(c)}" title="${esc(c)}" aria-sort="${sorted ? (state.sort.dir === 1 ? 'ascending' : 'descending') : 'none'}">` +
        `<button class="th-sort"><span class="th-label">${esc(columnLabel(c))}</span>${arrow}</button>` +
        `<button class="th-filter${active}" data-filter-col="${esc(c)}" title="按此列筛选" aria-label="按此列筛选">${FUNNEL_SVG}</button></th>`;
    }
    html += '</tr></thead>';

    /* 主表行：第 i 项 = 数据行 +（分组展开模式下）其后展开着的子表行。
       rec / odd 标出记录序的奇偶：分组展开时斑马纹按记录交替，子表行跟着所属记录 */
    const keyOf = (i, c) => JSON.stringify([i, c]);
    const paths = new Map(view.cols.map(c => [c, columnPath(c)]));
    const mainRowsHTML = (from, to) => {
      let out = '';
      for (let i = from; i < to; i++) {
        const rowIdx = view.idxs[i];
        const odd = i % 2 === 1;
        out += `<tr class="rec${odd ? ' odd' : ''}" data-row="${i}"><td class="idx">${i + 1}</td>`;
        if (state.mode === 'layered') {
          const row = Object.create(null);   // 用没有原型的对象：列名可以是任何字符串，包括 __proto__
          for (const c of view.cols) {
            row[c] = getVal(rowIdx, c);
            out += renderCellLayered(row[c], view.term, numCols.has(c), keyOf(rowIdx, c), paths.get(c));
          }
          out += '</tr>';
          if (state.subOpen.size) out += subRowsHTML(row, view.cols, odd, c => paths.get(c), c => keyOf(rowIdx, c));
        } else {
          for (const c of view.cols) out += renderCellMain(getVal(rowIdx, c), c, rowIdx, numCols.has(c), view.term);
          out += '</tr>';
        }
      }
      return out;
    };

    // 行数多、且没有展开着的子表（行高统一）时，主表按可视窗口渲染
    const subsOpen = state.mode === 'layered' && state.nestedTableCount > 0 &&
      anySubOpen(view.idxs, view.cols, getVal, keyOf);
    if (view.idxs.length > TW_MIN && !subsOpen) {
      const valueAt = (row, col) => getVal(view.idxs[row], view.cols[col]);
      const id = twRegister({ count: view.idxs.length, colSpan: view.cols.length + 1, rowsHTML: mainRowsHTML,
        copyCell: (row, col) => cellText(valueAt(row, col - 1)) });
      grid.dataset.tw = id;
      grid.innerHTML = `${virtualColumns(view.cols, view.idxs.length, valueAt)}${html}<tbody></tbody>`;
      twActivate(grid, $('tableWrap'));
      return view;
    }
    grid.innerHTML = `${html}<tbody>${mainRowsHTML(0, view.idxs.length)}</tbody>`;
    twActivate(grid, $('tableWrap'));
    return view;
  }

  /* 唯一的界面刷新入口：排序 / 筛选 / 搜索 / 列显示变化后调用。
     返回当前视图（没有数据时为 undefined） */
  function refresh() {
    return updateFooters(renderTable());
  }

  function updateEditorFooter() {
    refreshHighlight();
    $('charCount').textContent = `${$('jsonInput').value.length.toLocaleString()} 字符`;
  }

  function updateFooters(view) {
    updateEditorFooter();
    const filterN = activeColFilters().length + activeSubFilters().length;
    const clearBtn = $('btnClearFilter');
    clearBtn.hidden = !filterN;
    if (filterN) clearBtn.textContent = `清除筛选 (${filterN})`;
    if (!state.hasData || state.rows.length === 0) { $('tableStats').textContent = '—'; return view; }
    const total = effectiveRows().length;
    const shown = view?.idxs.length ?? lastShownCount;
    const filtered = (state.search.trim() || filterN) ? ` · 过滤出 ${shown} / ${total} 行` : '';
    const filterInfo = filterN ? ` · ${filterN} 处筛选中` : '';
    const sortInfo = state.sort.dir ? ` · 按「${state.sort.col}」${state.sort.dir === 1 ? '升' : '降'}序` : '';
    $('tableStats').textContent = `${total} 行 × ${state.columns.length} 列${filtered}${filterInfo}${sortInfo}`;
    return view;
  }

  function init() {
    grid.addEventListener('click', onGridClick);
    // 聚焦的徽标按回车 / 空格 = 点击
    document.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const badge = e.target.closest && e.target.closest('.badge[data-path]');
      if (!badge) return;
      e.preventDefault();
      badge.click();
    });
    // 表格滚动 / 窗口尺寸变化：按可视区重绘窗口化的表（只渲染看得见的行）
    $('tableWrap').addEventListener('scroll', () => twSchedule());
    window.addEventListener('resize', twSchedule);
  }

  JT.table = {
    init, render, refresh, setStatus, updateStatus, updateEditorFooter, updateFooters, renderCellSub, subFunnelHTML,
    windowedTable, virtualColumns, TW_MIN, twRegister, twActivate, twDeactivate, twRefresh, twSchedule,
  };

})(window.JT = window.JT || {});
