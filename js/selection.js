/* 单元格框选与复制（类 Excel）。 */

(function (JT) {
  'use strict';

  const { copyText } = JT.ui;
  const { formatTsvCell } = JT.core;

  const selState = { table: null, r1: 0, c1: 0, r2: 0, c2: 0, dragging: false, active: false };

  function tdAt(x, y) {
    const el = document.elementFromPoint(x, y);
    return el && el.closest ? el.closest('td[data-copy]') : null;
  }

  function selRange() {
    return {
      table: selState.table,
      lo: Math.min(selState.r1, selState.r2), hi: Math.max(selState.r1, selState.r2),
      clo: Math.min(selState.c1, selState.c2), chi: Math.max(selState.c1, selState.c2),
    };
  }

  function eachSelTd(fn) {
    if (!selState.active || !selState.table) return;
    const { table, lo, hi, clo, chi } = selRange();
    const windowed = JT.table.windowedTable(table);
    for (const tr of table.rows) {
      const row = windowed ? Number(tr.dataset.row) : tr.rowIndex;
      if (!Number.isInteger(row) || row < lo || row > hi || tr.classList.contains('layer-tr')) continue;
      for (let c = clo; c <= chi; c++) {
        const td = tr.cells[c];
        if (td && td.dataset.copy !== undefined) fn(td);
      }
    }
  }

  function paintSelection() {
    document.querySelectorAll('td.cell-sel').forEach(td => td.classList.remove('cell-sel'));
    eachSelTd(td => td.classList.add('cell-sel'));
  }

  function selectionTsv() {
    if (!selState.active || !selState.table?.isConnected) return null;
    const lines = [];
    const { table, lo, hi, clo, chi } = selRange();
    const windowed = JT.table.windowedTable(table);
    if (windowed) {
      for (let row = lo; row <= hi; row++) {
        const cells = [];
        for (let c = clo; c <= chi; c++) cells.push(formatTsvCell(windowed.copyCell(row, c)));
        lines.push(cells.join('\t'));
      }
      return lines.join('\n');
    }
    for (const tr of table.rows) {
      if (tr.rowIndex < lo || tr.rowIndex > hi || tr.classList.contains('layer-tr')) continue;
      const cells = [];
      for (let c = clo; c <= chi; c++) cells.push(formatTsvCell(tr.cells[c]?.dataset.copy ?? ''));
      lines.push(cells.join('\t'));
    }
    return lines.join('\n');
  }

  function clearSelection() {
    selState.active = false;
    selState.dragging = false;
    selState.table = null;
    document.querySelectorAll('td.cell-sel').forEach(td => td.classList.remove('cell-sel'));
  }

  function rowIndex(td, table) {
    return JT.table.windowedTable(table) ? Number(td.parentElement.dataset.row) : td.parentElement.rowIndex;
  }

  /* 按在数据单元格上：开始框选。
     挂在 document 上；各个浮层也各自挂一次——浮层会阻止 mousedown 冒泡，否则弹层里的表格选不了 */
  function selDown(e) {
    if (e.button !== 0) return;
    // 徽标格和单元格里的子表开关都是按钮，点击它们是另一件事，不启动框选
    const td = e.target.closest ? e.target.closest('td[data-copy]') : null;
    if (!td || td.querySelector('.badge') || (e.target.closest && e.target.closest('.sub-toggle'))) {
      // 点到非数据单元格（输入框、列头、空白处、徽标格等）→ 清除选区
      if (!td) clearSelection();
      return;
    }
    const table = td.closest('table.grid');
    if (!table) return;
    e.preventDefault();   // 拦截原生文本选择，改为框选高亮
    const ae = document.activeElement;   // 还原 mousedown 默认行为：离开输入框
    if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT')) ae.blur();
    selState.table = table;
    selState.r1 = selState.r2 = rowIndex(td, table);
    selState.c1 = selState.c2 = td.cellIndex;
    selState.dragging = true;
    selState.active = true;
    paintSelection();
  }

  function init() {
    document.addEventListener('mousedown', selDown);

    document.addEventListener('mousemove', e => {
      if (!selState.dragging) return;
      const td = tdAt(e.clientX, e.clientY);
      if (!td || td.closest('table.grid') !== selState.table) return;
      selState.r2 = rowIndex(td, selState.table);
      selState.c2 = td.cellIndex;
      paintSelection();
    });

    document.addEventListener('mouseup', () => {
      selState.dragging = false;
    });

    // 双击单元格 → 复制其内容
    document.addEventListener('dblclick', e => {
      if (e.target.closest?.('.badge, .sub-toggle')) return;
      const td = e.target.closest ? e.target.closest('td[data-copy]') : null;
      if (!td) return;
      copyText(td.dataset.copy, '已复制单元格内容');
    });

    // Ctrl / ⌘ + C 复制当前选区（焦点在输入框或存在原生文本选区时不拦截，走原生复制）
    document.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || (e.key !== 'c' && e.key !== 'C') || !selState.active) return;
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT')) return;
      const native = window.getSelection ? String(window.getSelection()) : '';
      if (native.trim()) return;
      const tsv = selectionTsv();
      if (tsv !== null) {
        e.preventDefault();
        copyText(tsv, '已复制选区，可直接粘贴进 Excel');
      }
    });
  }

  JT.selection = {
    init, selState, selDown, clearSelection, paintSelection,
  };

})(window.JT = window.JT || {});
