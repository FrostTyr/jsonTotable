/* 所有主表导出都复用引擎的视图索引、列顺序和子表筛选。 */
(function (JT) {
  'use strict';
  const E = JT.engine, s = E.state, $ = id => document.getElementById(id);
  function stamp() {
    const now = new Date();
    return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[-:T]/g, '');
  }
  let controller, dialog, form, fixed, snapshot;

  function download(blob, filename) {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  function standalone(name, value, outer = []) {
    const rows = E.normalizeRows(value);
    const schema = E.discoverSchema(rows, 'layered');
    return {
      name, outer, columns: schema.columns, count: rows.length,
      at: i => schema.columns.map(c => schema.colMeta.get(c).get(rows[i])),
    };
  }
  function selected() {
    if (fixed) return fixed;
    const index = +$('exportSource').value, source = s.sources[index];
    if (index !== s.sourceIndex) {
      return standalone(source.path.at(-1) || '数据', source.value, JT.dataSource.outer(s.sources[0].value, source.path));
    }
    const all = $('exportRange').value === 'all';
    const view = E.currentView({ all, allColumns: !$('visibleOnly').checked, sorted: $('sorted').checked });
    const project = E.project(view, all);
    return {
      name: source.path.at(-1) || '数据', outer: s.outer, columns: view.cols,
      count: view.idxs.length, at: i => project(view.idxs[i]),
    };
  }
  function details(data) {
    const result = new Map();
    function visit(value, name) {
      if (Array.isArray(value)) {
        if (!result.has(name)) result.set(name, { count: 0, filled: 0, detail: false });
        const stat = result.get(name);
        stat.count += value.length;
        if (value.length) stat.filled++;
        if (!stat.detail && value.some(E.isObj)) stat.detail = true;
      } else if (E.isObj(value)) {
        for (const [key, v] of Object.entries(value)) visit(v, name + '.' + key);
      }
    }
    for (let i = 0; i < data.count; i++) data.at(i).forEach((v, j) => visit(v, data.columns[j]));
    return result;
  }
  function updateEstimate() {
    const strategy = form.elements.strategy.value, flat = strategy === 'flat';
    $('exportDetail').hidden = !flat;
    const { columns, count, fields } = snapshot;
    const detail = fields.get($('detailField').value);
    let n = count;
    if (flat && detail) n = detail.count + ($('includeEmpty').checked ? count - detail.filled : 0);
    $('estimate').textContent = !columns.length ? '请至少选择一列' : !count ? '没有可导出的记录' :
      (strategy === 'multi' ? '主表 ' : '预计 ') + n.toLocaleString() + ' 行' + (strategy === 'current' ? ' × ' + columns.length + ' 列' : '');
    $('saveExcel').disabled = !columns.length || !count || !n || (flat && !detail);
  }
  function refresh() {
    const other = fixed || +$('exportSource').value !== s.sourceIndex;
    for (const id of ['exportRange', 'visibleOnly', 'sorted']) $(id).disabled = !!other;
    if (other) $('exportRange').value = 'all';
    snapshot = selected();
    const fields = snapshot.fields = !other && !s.nestedTableCount ? new Map() : details(snapshot);
    const prev = $('detailField').value;
    $('detailField').replaceChildren(...Array.from(fields, ([k, stat]) => new Option(k + ' · ' + stat.count + ' 项', k)));
    if (fields.has(prev)) $('detailField').value = prev;
    else {
      const preferred = (!other && s.flatField && fields.has(s.flatField.name) && s.flatField.name) ||
        [...fields.entries()].find(([, stat]) => stat.detail)?.[0];
      if (preferred) $('detailField').value = preferred;
    }
    for (const radio of form.elements.strategy) {
      const expanded = radio.value === 'flat' && !other && !!s.expansion;
      radio.disabled = radio.value !== 'current' && (!fields.size || expanded);
      if (radio.value === 'flat') radio.parentElement.querySelector('small').textContent = expanded ? '已在表格中平铺' : '每条明细一行';
      if (radio.checked && radio.disabled) form.elements.strategy.value = 'current';
    }
    $('withOuter').disabled = !snapshot.outer.length;
    if (!snapshot.outer.length) $('withOuter').checked = false;
    if (!$('fileName').value) $('fileName').value = snapshot.name + '_' + stamp();
    updateEstimate();
  }
  function open(data, direct) {
    if (controller) return;
    fixed = data;
    form.reset();
    $('exportSource').replaceChildren(...(fixed ? [new Option(fixed.name, 0)] :
      s.sources.map((source, i) => new Option(source.label, i))));
    $('exportSource').value = fixed ? 0 : s.sourceIndex;
    $('exportSource').disabled = !!fixed || s.sources.length < 2;
    refresh();
    dialog.showModal();
    if (direct && !snapshot.fields.size && !$('saveExcel').disabled) form.requestSubmit();
  }
  function cancel() {
    if (controller) controller.abort();
    dialog.close();
    fixed = snapshot = null;
  }
  async function save(e) {
    e.preventDefault();
    if (controller || $('saveExcel').disabled) return;
    const task = controller = new AbortController();
    const { name, columns, outer, at, count } = snapshot;
    const options = { strategy: form.elements.strategy.value, detail: $('detailField').value };
    for (const k of ['includeParent','includeEmpty','autoWidth','freeze','autoFilter','withOuter']) options[k] = $(k).checked;
    const filename = ($('fileName').value.trim().replace(/[\\/:*?"<>|]/g, '_').replace(/\.xlsx$/i, '') || '数据') + '.xlsx';
    const progress = text => { $('estimate').textContent = text; };
    form.querySelector('.dialog-fields').inert = true;
    $('saveExcel').disabled = true;
    try {
      progress('正在准备数据…');
      const rows = [];
      for (let i = 0; i < count; i++) {
        if (i % 2000 === 0) {
          await new Promise(resolve => setTimeout(resolve, 0));
          task.signal.throwIfAborted();
          progress('整理数据 ' + Math.round(i / count * 100) + '%');
        }
        rows.push(at(i));
      }
      progress('正在生成 Excel…');
      const buffer = await JT.excel.generate({ name, columns, outer, rows, options },
        pct => progress(pct === 90 ? '正在压缩工作簿…' : '写入工作表 ' + pct + '%'), task.signal);
      task.signal.throwIfAborted();
      download(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), filename);
      dialog.close(); snapshot = fixed = null;
      JT.ui.toast('已生成 ' + filename);
    } catch (err) {
      if (!task.signal.aborted) progress(err.message);
    } finally {
      form.querySelector('.dialog-fields').inert = false;
      $('saveExcel').disabled = false;
      controller = null;
    }
  }
  function run(kind) {
    if (kind === 'xlsx' || kind === 'settings') return open(null, kind === 'xlsx');
    const view = E.currentView(), n = view.idxs.length;
    if (!view.cols.length || !n) return JT.ui.toast('当前视图没有可导出数据');
    if (kind === 'tsv') return JT.ui.copyText(E.buildTsv(view), `已复制 TSV（${n} 行）`);
    if (kind === 'md') return JT.ui.copyText(E.buildMarkdown(view), `已复制 Markdown（${n} 行）`);
    if (kind === 'json') {
      const project = E.project(view);
      const rows = Array.from(view.idxs, idx => Object.fromEntries(project(idx).map((v, i) => [view.cols[i], v])));
      return JT.ui.copyText(JSON.stringify(rows, null, 2), `已复制 JSON（${n} 行）`);
    }
    download(new Blob(['\uFEFF' + E.buildCsv(view)], { type: 'text/csv;charset=utf-8' }), 'json-table-' + stamp() + '.csv');
    JT.ui.toast(`已导出 CSV（${n} 行）`);
  }
  function subtable({ name, path, value }) {
    const data = E.filteredExportValue(value, path);
    if (Array.isArray(data) && !data.length) return JT.ui.toast('当前子表没有可导出的记录');
    open(standalone(name, data), true);
  }
  function init() {
    dialog = $('excelDialog'); form = $('excelForm');
    form.addEventListener('submit', save);
    dialog.addEventListener('cancel', e => { e.preventDefault(); cancel(); });
    $('cancelExcel').onclick = $('excelClose').onclick = cancel;
    form.addEventListener('change', e => {
      if (['exportSource', 'exportRange', 'visibleOnly', 'sorted'].includes(e.target.id)) refresh();
      else updateEstimate();
    });
    E.on('convertStart', () => { if (dialog.open) cancel(); });
  }
  JT.exporter = { init, run, subtable };
})(window.JT);
