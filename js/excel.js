/* ExcelJS 按需加载。下面两个纯函数同时用于本地 Worker 和无 Worker 的浏览器。 */
(function (root) {
  'use strict';
  const JT = root.JT ||= {};

  function sheetsFor(job) {
    const { columns, rows, options, outer, name } = job;
    const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const text = v => {
      if (Array.isArray(v)) return v.map(text).join(v.some(isObject) ? '\n' : '、');
      if (isObject(v)) return Object.entries(v).map(([k, item]) => k + '=' + text(item)).join(' · ');
      return v == null ? '' : String(v);
    };
    const cell = v => v && typeof v === 'object' ? text(v) : v ?? null;
    const sheets = [];
    const create = (title, headers = []) => {
      const sheet = { title, headers: [...headers], rows: [], indices: new Map(headers.map((h, i) => [h, i])) };
      sheets.push(sheet);
      return sheet;
    };
    function put(sheet, row, key, value) {
      if (!sheet.indices.has(key)) {
        sheet.indices.set(key, sheet.headers.length);
        sheet.headers.push(key);
      }
      row[sheet.indices.get(key)] = cell(value);
    }
    function fields(value, key, emit) {
      if (isObject(value) && Object.keys(value).length) {
        for (const [k, child] of Object.entries(value)) fields(child, key ? key + '.' + k : k, emit);
      } else emit(key, value);
    }
    const multi = options.strategy === 'multi';
    if (multi) {
      const tables = new Map();
      const main = create(name, ['_row_id']);
      function append(sheet, path, pairs, parent) {
        const id = sheet.rows.length + 1;
        const row = parent === undefined ? [id] : [id, parent];
        sheet.rows.push(row);
        for (const [key, v] of pairs) fields(v, key, (k, item) => {
          const header = /^_+(row_id|parent_id)$/.test(k) ? '_' + k : k;
          if (!Array.isArray(item)) return put(sheet, row, header, item);
          const childPath = path.concat(k), token = JSON.stringify(childPath);
          if (!tables.has(token)) tables.set(token, create(childPath.join('.'), ['_row_id', '_parent_id']));
          const sub = tables.get(token);
          for (const entry of item) append(sub, childPath, isObject(entry) ? Object.entries(entry) : [['值', entry]], id);
        });
      }
      for (const values of rows) append(main, [], columns.map((c, i) => [c, values[i]]));
    } else if (options.strategy === 'flat') {
      const main = create(name);
      for (const values of rows) {
        const parent = [], detail = options.detail;
        let items;
        columns.forEach((key, i) => fields(values[i], key, (k, value) => {
          if (k === detail) items = value;
          else if (options.includeParent) put(main, parent, k, value);
        }));
        const entries = Array.isArray(items) ? items : items == null ? [] : [items];
        if (!entries.length && options.includeEmpty) main.rows.push(parent);
        for (const item of entries) {
          const row = parent.slice();
          fields(item, detail, (key, value) => put(main, row, key, value));
          main.rows.push(row);
        }
      }
      if (!main.headers.length) main.headers.push(options.detail);
    } else {
      const main = create(name, columns);
      for (const values of rows) main.rows.push(values.map(cell));
    }
    if (options.withOuter && outer.length) create('接口信息', ['字段', '值']).rows = outer;
    return sheets;
  }

  async function writeWorkbook(ExcelJS, job, progress, rowLimit = 1048575) {
    const { options } = job, wb = new ExcelJS.Workbook();
    const names = new Set();
    const clean = title => String(title).replace(/[\\/*?:\[\]\x00-\x1f]/g, '_').replace(/^'+|'+$/g, '').trim() || '数据';
    function uniqueName(raw) {
      const base = clean(raw);
      for (let i = 1; ; i++) {
        const suffix = i === 1 ? '' : '_' + i;
        const name = base.slice(0, 31 - suffix.length).replace(/['\ud800-\udbff]$/, '_') + suffix;
        if (!names.has(name.toLowerCase()) && name.toLowerCase() !== 'history') {
          names.add(name.toLowerCase());
          return name;
        }
      }
    }
    const width = v => String(v ?? '').slice(0, 55).replace(/[^\x00-\x7f]/g, 'xx').length + 3;
    const plans = sheetsFor(job);
    const total = plans.reduce((n, plan) => n + plan.rows.length, 0);
    let done = 0;
    for (const { title, headers, rows } of plans) {
      if (!headers.length || headers.length > 16384) throw new Error('Excel 每张表需要 1 到 16,384 列');
      for (let offset = 0; offset < Math.max(rows.length, 1); offset += rowLimit) {
        const sheet = wb.addWorksheet(uniqueName(title));
        const widths = headers.map(h => Math.max(12, width(h)));
        const header = sheet.addRow(headers.map(h => h || '值'));
        header.height = 24;
        header.eachCell(c => {
          c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2458AD' } };
          c.alignment = { vertical: 'middle' };
        });
        if (options.freeze) sheet.views = [{ state: 'frozen', ySplit: 1 }];
        const end = Math.min(rows.length, offset + rowLimit);
        if (options.autoFilter) sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1 + end - offset, column: headers.length } };
        for (let i = offset; i < end; i++) {
          const values = rows[i];
          const r = sheet.addRow(values);
          values.forEach((v, j) => {
            if (typeof v === 'string' && v.length > 32767) {
              throw new Error('字段「' + headers[j] + '」超过 Excel 单元格长度限制，请改用多工作表或 CSV');
            }
            if (typeof v === 'string' && v.includes('\n')) r.getCell(j + 1).alignment = { wrapText: true };
            if (options.autoWidth) widths[j] = Math.min(56, Math.max(widths[j], width(v)));
          });
          if (++done % 1000 === 0) progress(Math.round(done / total * 85));
        }
        if (options.autoWidth) widths.forEach((w, i) => { sheet.getColumn(i + 1).width = Math.min(56, w); });
      }
    }
    progress(90);
    return wb.xlsx.writeBuffer();
  }

  let loading;
  function loadLibrary() {
    if (JT.loadExcelJS) return Promise.resolve();
    if (!loading) loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'assets/vendor/exceljs.min.js';
      script.onload = resolve;
      script.onerror = () => { loading = null; reject(new Error('无法读取本地 ExcelJS 文件')); };
      document.head.appendChild(script);
    });
    return loading;
  }

  async function generate(job, progress, signal) {
    await loadLibrary();
    signal.throwIfAborted();
    if (typeof Worker === 'undefined') {
      if (!root.ExcelJS) JT.loadExcelJS();
      return writeWorkbook(root.ExcelJS, job, progress);
    }
    const source = [
      '(' + JT.loadExcelJS.toString() + ')();',
      sheetsFor.toString(), writeWorkbook.toString(),
      `self.onmessage = async ({data}) => {
        try {
          const result = await writeWorkbook(self.ExcelJS, data, progress => self.postMessage({progress}));
          const buffer = new Uint8Array(result);
          self.postMessage({buffer}, [buffer.buffer]);
        } catch (error) { self.postMessage({error: error.message}); }
      };`
    ];
    const url = URL.createObjectURL(new Blob(source, { type: 'text/javascript' }));
    let worker;
    try {
      worker = new Worker(url);
      return await new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        worker.onmessage = ({ data }) => {
          if (data.error) reject(new Error(data.error));
          else if (data.buffer) resolve(data.buffer);
          else progress(data.progress);
        };
        worker.onerror = e => reject(new Error(e.message || 'Excel 生成失败'));
        worker.postMessage(job);
      });
    } finally {
      worker?.terminate();
      URL.revokeObjectURL(url);
    }
  }
  JT.excel = { generate, sheetsFor, writeWorkbook };
  if (typeof module !== 'undefined') module.exports = JT.excel;
})(typeof window === 'undefined' ? globalThis : window);
