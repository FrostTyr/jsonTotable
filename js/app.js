/* 应用入口：JT.ui 工具、控件事件绑定、主题、分栏拖拽、文件拖入与初始化。 */
(function (JT) {
  'use strict';

  const $ = id => document.getElementById(id);
  const on = (el, ev, fn) => el && el.addEventListener(ev, fn);
  const ls = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
  let toastTimer = null, convertTimer = null, searchTimer = null, helpFocus = null;

  function toast(msg) {
    const el = $('toast'); el.textContent = msg; el.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
  }
  function copyText(text, okMsg) {
    const fallback = () => {
      const ta = Object.assign(document.createElement('textarea'), { value: text });
      ta.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(ta); ta.select();
      const onCopy = e => { if (e.clipboardData) { e.clipboardData.setData('text/plain', text); e.preventDefault(); } };
      document.addEventListener('copy', onCopy);
      let ok = false; try { ok = document.execCommand('copy'); } catch {}
      document.removeEventListener('copy', onCopy); ta.remove(); toast(ok ? okMsg : '复制失败，请手动复制');
    };
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(() => toast(okMsg), fallback); else fallback();
  }
  JT.ui = { $, toast, copyText };

  const E = JT.engine, state = E.state, input = $('jsonInput'), search = $('searchInput'), help = $('helpModal'), status = $('status');
  const cancelConvert = () => { const p = convertTimer !== null; clearTimeout(convertTimer); convertTimer = null; return p; };
  const applyInput = (text, force) => {
    input.value = text;
    if (force || state.autoConvert) E.requestConvert(text, !force);
    else { if (E.cancelPendingParse()) JT.table.updateStatus(); JT.table.updateEditorFooter(); }
  };
  const SAMPLE = [
    { 名称: '张三', 年龄: 28, 在职: true, 部门: '仓储部', 地址: { 省份: '广东省', 城市: '深圳市', 邮编: '518000' }, 标签: ['FBA', '加急'], 备注: null },
    { 名称: '李四', 年龄: 35, 在职: false, 部门: '运输部', 地址: { 省份: '浙江省', 城市: '杭州市', 邮编: '310000' }, 标签: ['海运'], 备注: '周五前送达' },
    { 名称: '王五', 年龄: 42, 部门: '仓储部', 入职时间: '2021-03-15', 标签: ['FBA', '正常', '优先'] },
    { 名称: '赵六', 部门: '客服部', 地址: { 省份: '上海市', 城市: '上海市' }, 标签: [], 在职: true },
    { 名称: 'EXT01 分拨中心', 库存: { 可用: 1204, 在途: 88, 滞销: { 天数: 45, 数量: 17 } }, 站点: ['US', 'DE', 'JP'], 更新时间: '2026-09-01 08:30', 启用: true },
    { 名称: 'EXT02 分拨中心', 库存: { 可用: 376, 在途: 12 }, 站点: ['UK'], 更新时间: '2026-09-08 16:00', 启用: false },
    { 名称: 'SO-2026 批次', 日期: '2026-09-10', 订单: [{ 单号: 'SO-1001', 币种: 'USD', 明细: [{ SKU: 'A-1001', 数量: 2, 单价: 19.9 }, { SKU: 'B-2002', 数量: 1, 单价: 45 }] }, { 单号: 'SO-1002', 币种: 'USD', 明细: [{ SKU: 'C-3003', 数量: 5, 单价: 8.8 }] }] },
  ];

  JT.selection?.init?.(); JT.editor.init(); JT.table.init(); JT.popover.init();
  E.on('change', JT.table.render);
  E.on('convertStart', () => { cancelConvert(); JT.popover.closeAllPopovers(false); });
  E.on('parsePending', n => JT.table.setStatus('正在解析 ' + n.toLocaleString() + ' 字符…'));
  E.on('convertError', toast);

  const closeHelp = () => { help.hidden = true; helpFocus?.focus(); };
  on($('btnHelp'), 'click', () => { helpFocus = document.activeElement; help.hidden = false; help.querySelector('.modal').focus(); });
  on($('btnHelpClose'), 'click', closeHelp);
  on(help, 'click', e => e.target === help && closeHelp());
  on(document, 'keydown', e => {
    if (e.key === 'Tab' && !help.hidden) {
      const dialog = help.querySelector('.modal'), els = [...dialog.querySelectorAll('button,a[href],input,select,textarea,[tabindex]')].filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length);
      if (!els.includes(document.activeElement) || document.activeElement === (e.shiftKey ? els[0] : els.at(-1))) { e.preventDefault(); (e.shiftKey ? els.at(-1) || dialog : els[0] || dialog).focus(); }
    }
    if (e.key === 'Escape') { JT.selection.clearSelection(); if (!help.hidden) closeHelp(); else JT.popover.closeTopPopover(); }
  });

  on(status, 'click', () => status.classList.contains('jump') && JT.editor.jumpToError());
  on(status, 'keydown', e => { if (status.classList.contains('jump') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); status.click(); } });
  on(input, 'input', () => {
    const epoch = E.nextEpoch(); cancelConvert(); E.cancelPendingParse();
    try { JT.table.updateEditorFooter(); } catch (err) { const m = '界面刷新出错：' + (err?.message || err); JT.table.setStatus(m, 'error'); toast(m); }
    if (!state.autoConvert) return;
    const text = input.value, big = JT.editor.usesHighlightWindow(text);
    if (big) JT.table.setStatus('正在解析 ' + text.length.toLocaleString() + ' 字符…');
    convertTimer = setTimeout(() => E.runConvert(epoch, input.value, true), big ? 500 : 300);
  });
  const syncClear = () => { if ($('btnSearchClear')) $('btnSearchClear').hidden = !search.value; };
  on(search, 'input', e => { state.search = e.target.value; syncClear(); clearTimeout(searchTimer); searchTimer = setTimeout(() => state.hasData && JT.table.refresh(), 120); });
  on($('btnSearchClear'), 'click', () => { clearTimeout(searchTimer); search.value = ''; state.search = ''; syncClear(); if (state.hasData) JT.table.refresh(); search.focus(); });
  const syncSeg = () => $('viewModeSeg').querySelectorAll('label').forEach(l => l.classList.toggle('on', l.dataset.mode === state.mode));
  on($('viewModeSeg'), 'change', e => {
    const r = e.target.closest('input[name="viewMode"]'); if (!r?.checked) return;
    state.mode = r.value; syncSeg(); JT.popover.closeAllPopovers(false);
    if (state.hasData) { E.resetSortAndCols(); E.recomputeDerived(); }
    JT.table.render();
  });
  syncSeg();
  on($('autoConvert'), 'change', e => { state.autoConvert = e.target.checked; $('btnConvert').hidden = state.autoConvert; if (state.autoConvert) E.requestConvert(input.value, true); else if (E.cancelPendingParse(true) | cancelConvert()) JT.table.updateStatus(); });
  on($('btnConvert'), 'click', () => E.requestConvert(input.value));
  const fillSample = () => applyInput(JSON.stringify(SAMPLE, null, 2), true);
  on($('btnSample'), 'click', fillSample); on($('btnSample2'), 'click', fillSample);
  on($('btnFormat'), 'click', () => { const text = input.value.replace(/^\uFEFF/, ' '); if (!text.trim()) return; try { applyInput(JSON.stringify(JSON.parse(text), null, 2), false); } catch (err) { toast('JSON 有误，无法格式化：' + E.describeError(err, text)); } });
  on($('btnClear'), 'click', () => { input.value = ''; search.value = ''; state.search = ''; syncClear(); E.requestConvert(''); input.focus(); });
  on($('btnCols'), 'click', e => JT.popover.toggleMenu(e.currentTarget, 'cols'));
  on($('btnExport'), 'click', e => JT.popover.toggleMenu(e.currentTarget, 'export'));
  on($('btnClearFilter'), 'click', () => { if (E.activeColFilters().length || E.activeSubFilters().length) { E.resetFilters(); JT.popover.closeAllPopovers(false); JT.table.refresh(); } });

  on($('btnExpandPane'), 'click', e => {
    const btn = e.currentTarget, exp = $('main').classList.toggle('table-expanded');
    btn.setAttribute('aria-pressed', String(exp)); btn.title = exp ? '恢复分栏视图' : '全宽查看表格';
    ($('expandIcon') || btn.querySelector('use'))?.setAttribute('href', exp ? '#i-collapse' : '#i-expand');
  });
  const applyTheme = t => { document.documentElement.dataset.theme = t; $('themeIcon').setAttribute('href', t === 'dark' ? '#i-sun' : '#i-moon'); ls('jt-theme', t); };
  on($('btnTheme'), 'click', () => applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));

  const divider = $('divider'), pane = $('paneLeft'), main = $('main'), MIN = 22, MAX = 60, DEF = 36;
  const setPct = p => { pane.style.width = p + '%'; }, saved = parseFloat(ls('jt-split'));
  setPct(saved >= MIN && saved <= MAX ? saved : DEF);
  let dragging = false;
  const setDrag = active => { dragging = active; divider.classList.toggle('active', active); document.body.style.cursor = active ? 'col-resize' : ''; document.body.style.userSelect = active ? 'none' : ''; };
  on(divider, 'pointerdown', e => { if (e.button !== 0) return; e.preventDefault(); try { divider.setPointerCapture(e.pointerId); } catch {} setDrag(true); });
  on(divider, 'pointermove', e => { if (!dragging) return; const r = main.getBoundingClientRect(); setPct(Math.min(MAX, Math.max(MIN, (e.clientX - r.left) / r.width * 100))); });
  const endDrag = () => { if (dragging) { setDrag(false); ls('jt-split', parseFloat(pane.style.width)); } };
  for (const ev of ['pointerup', 'pointercancel']) { on(divider, ev, endDrag); on(document, ev, endDrag); }
  on(divider, 'dblclick', () => { setPct(DEF); ls('jt-split', DEF); });

  for (const zone of [pane, $('tableWrap')]) {
    on(zone, 'dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
    on(zone, 'dragleave', e => { if (!(e.relatedTarget instanceof Node) || !zone.contains(e.relatedTarget)) zone.classList.remove('dragover'); });
    on(zone, 'drop', e => {
      e.preventDefault(); zone.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = () => { applyInput(String(reader.result), false); toast(`已载入 ${file.name}`); };
      reader.onerror = () => toast(`无法读取 ${file.name}`); reader.readAsText(file);
    });
  }
  applyTheme(ls('jt-theme') || 'dark');
  JT.table.updateFooters();
})(window.JT = window.JT || {});
