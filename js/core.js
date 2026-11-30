/* 纯逻辑：转义 / 搜索高亮 / JSON 语法着色 / 规范化与拍平 / 列构建 / 排序与筛选取值 / 错误描述。
   不碰 DOM、不读界面状态，可以被 Worker 和 Node 直接加载。

   isObj / flattenInto / flattenRow / normalizeRows / buildColumns / inspectNestedArrays / deriveAll
   会被原样转成源码搬进解析 Worker（见 store.js）：它们必须写成 function 声明——箭头函数转成源码后没有名字——
   并且只引用这几个函数和全局内置对象。 */

(function (JT) {
  'use strict';

  function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, c =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function highlight(raw, term) {
    const s = String(raw);
    if (!term) return esc(s);
    const t = term.toLowerCase();
    const lower = s.toLowerCase();
    let out = '', i = 0;
    for (;;) {
      const idx = lower.indexOf(t, i);
      if (idx === -1) { out += esc(s.slice(i)); break; }
      out += esc(s.slice(i, idx)) + '<mark>' + esc(s.slice(idx, idx + t.length)) + '</mark>';
      i = idx + t.length;
    }
    return out;
  }

  /* JSON 语法着色：键（后随冒号的字符串）/ 字符串 / 数字 / true / false / null / 符号。
     与 JSON 合法性无关，输入途中也会着色；不匹配的部分原样输出。
     键名与冒号再拆一层 span：Sublime 的 JSON 规则里键名引号（overlay2）与冒号（teal）各有色值。 */
  const HL_RE = /("(?:\\.|[^"\\])*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(true|false|null)\b|([{}\[\],])/g;

  function highlightJson(text) {
    let out = '', last = 0, m;
    HL_RE.lastIndex = 0;
    while ((m = HL_RE.exec(text))) {
      out += esc(text.slice(last, m.index));
      if (m[1] !== undefined) {
        if (m[2] !== undefined) {
          const s = m[1];
          out += `<span class="j-q">"</span><span class="j-key">${esc(s.slice(1, -1))}</span>` +
                 `<span class="j-q">"</span><span class="j-colon">${esc(m[2])}</span>`;
        } else {
          out += `<span class="j-str">${esc(m[1])}</span>`;
        }
      } else if (m[3] !== undefined) {
        out += `<span class="j-${m[3]}">${m[3]}</span>`;
      } else if (m[4] !== undefined) {
        out += `<span class="j-punct">${esc(m[4])}</span>`;
      } else {
        out += `<span class="j-num">${esc(m[0])}</span>`;
      }
      last = HL_RE.lastIndex;
    }
    return out + esc(text.slice(last));
  }

  function flattenInto(v, prefix, out) {
    if (isObj(v)) {
      const keys = Object.keys(v);
      if (keys.length === 0) { out[prefix] = {}; return; }
      for (const k of keys) flattenInto(v[k], prefix ? prefix + '.' + k : k, out);
    } else {
      out[prefix] = v;
    }
  }

  function flattenRow(row) {
    const out = Object.create(null);
    if (isObj(row)) flattenInto(row, '', out);
    else out[''] = row;
    return out;
  }

  /* 数组 → 一行一条记录；单个对象 → 一行；非对象的元素包成「值」列 */
  function normalizeRows(parsed) {
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    return arr.map(item => isObj(item) ? item : { '值': item });
  }

  /* 列 = 各行键的并集，按首次出现的顺序 */
  function buildColumns(rows) {
    const cols = [];
    const seen = new Set();
    for (const row of rows) {
      if (!isObj(row)) continue;
      for (const k of Object.keys(row)) {
        if (!seen.has(k)) { seen.add(k); cols.push(k); }
      }
    }
    return cols;
  }

  /* 数据里非空数组的个数（分组展开模式下每个都会渲染成一张子表） */
  function inspectNestedArrays(rows) {
    let count = 0;
    const stack = rows.slice();
    while (stack.length) {
      const value = stack.pop();
      if (Array.isArray(value)) {
        if (value.length) count++;
        for (let i = 0; i < value.length; i++) stack.push(value[i]);
      } else if (isObj(value)) for (const key of Object.keys(value)) stack.push(value[key]);
    }
    return count;
  }

  /* 由规范化后的行算出全部派生数据。主线程与 Worker 共用，保证两条路径的口径一致。
     badge 模式直接展示原始行，其余模式展示拍平后的行 */
  function deriveAll(rows, mode) {
    const flatRows = rows.map(flattenRow);
    return { rows, flatRows, columns: buildColumns(mode === 'badge' ? rows : flatRows), nestedTableCount: inspectNestedArrays(rows) };
  }

  /* 列名是点号路径：最后一段是字段名，前面是所属层级 */
  function columnLabel(col) {
    const dot = col.lastIndexOf('.');
    return dot === -1 ? (col || '值') : col.slice(dot + 1);
  }

  function columnParent(col) {
    const dot = col.lastIndexOf('.');
    return dot === -1 ? '顶层字段' : col.slice(0, dot);
  }

  /* 表头的分组行：相邻的同层级列合并成一格，层级名在上、字段名在下，避免每列重复完整路径。
     没有嵌套列时返回空串——这一行不渲染，省一行高度；顶层那一组留空，不写"顶层字段" */
  function pathHeaderHTML(cols) {
    const parents = cols.map(columnParent);
    if (parents.every(p => p === '顶层字段')) return '';
    let html = '<tr class="path-row"><th class="idx" aria-label="行号"></th>';
    for (let i = 0; i < cols.length;) {
      const parent = parents[i];
      let end = i + 1;
      while (end < cols.length && parents[end] === parent) end++;
      html += `<th colspan="${end - i}">${parent === '顶层字段' ? '' : esc(parent)}</th>`;
      i = end;
    }
    return html + '</tr>';
  }

  /* 表格里是否有分组行（决定字段名那一行的吸顶位置） */
  function hasPathHeader(cols) { return cols.some(c => columnParent(c) !== '顶层字段'); }

  /* 出错位置：消息里带有 offset 时返回 { pos, line, col }（均为 1 起始的行列），否则 null */
  function errorLocation(message, text) {
    const m = /position\s+(\d+)/i.exec(message);
    let pos;
    if (m) {
      pos = Math.min(+m[1], text.length);
    } else {
      const coordinates = /line\s+(\d+)\s+column\s+(\d+)/i.exec(message);
      if (!coordinates) return null;
      const lines = text.split('\n');
      const line = +coordinates[1], col = +coordinates[2];
      if (line < 1 || line > lines.length || col < 1) return null;
      pos = lines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0);
      pos += Math.min(col - 1, lines[line - 1].length);
    }
    const before = text.slice(0, pos);
    return { pos, line: before.split('\n').length, col: pos - before.lastIndexOf('\n') };
  }

  function describeError(e, text) {
    const msg = e && e.message ? e.message : String(e);
    // 新版 Chromium、Firefox 的消息自带行列号，不再追加
    if (/line\s+\d+\s+column\s+\d+/i.test(msg)) return msg;
    const loc = errorLocation(msg, text);
    return loc ? msg + `（第 ${loc.line} 行第 ${loc.col} 列）` : msg;
  }

  function searchText(v) {
    if (v === undefined || v === null) return '';
    if (isObj(v) || Array.isArray(v)) return JSON.stringify(v);
    return String(v);
  }

  /* 排序比较器只建一次：带选项的 localeCompare 每次调用都会新建 Intl.Collator，大表排序慢二十倍以上 */
  const COLLATOR = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });

  function sortKey(value) {
    return isObj(value) || Array.isArray(value) ? JSON.stringify(value) : value;
  }

  function compareSortKeys(a, b) {
    if (typeof a === 'number' && typeof b === 'number') return a - b;
    return COLLATOR.compare(String(a), String(b));
  }

  function cmpValues(a, b) {
    return compareSortKeys(sortKey(a), sortKey(b));
  }

  function cellText(v) {
    if (v === undefined) return '';
    if (v === null) return 'null';
    if (isObj(v) || Array.isArray(v)) return JSON.stringify(v);
    return String(v);
  }

  function formatTsvCell(text) {
    return /[\t\r\n"]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  /* ── 按列筛选 ── */
  const MISSING_KEY = Symbol('missing');   // 与任何实际 JSON 字符串区分

  function filterKey(v) {
    if (v === undefined) return MISSING_KEY;
    return cellText(v);
  }

  function filterLabel(v) {
    if (v === undefined) return '— 缺失';
    if (v === '') return '""';
    return cellText(v);
  }

  /* 某列的去重值列表（含出现次数）。缺失项排最后，其余按 cmpValues 语义自然排序 */
  function uniqueValues(rows, col) {
    const counts = new Map(), samples = new Map();
    for (const r of rows) {
      const v = Object.prototype.hasOwnProperty.call(r, col) ? r[col] : undefined;
      const key = filterKey(v);
      counts.set(key, (counts.get(key) || 0) + 1);
      if (!samples.has(key)) samples.set(key, v);
    }
    const entries = [];
    for (const [key, count] of counts) {
      const v = samples.get(key);
      entries.push({ key, label: filterLabel(v), isMissing: key === MISSING_KEY, count });
    }
    entries.sort((a, b) => {
      if (a.isMissing !== b.isMissing) return a.isMissing ? 1 : -1;
      return cmpValues(a.label, b.label);
    });
    return entries;
  }

  function resolvePath(root, path) {
    let v = root;
    for (const seg of path) v = v == null ? undefined : v[seg];
    return v;
  }

  JT.core = {
    isObj, esc, highlight, highlightJson, flattenInto, flattenRow, normalizeRows, buildColumns, inspectNestedArrays,
    deriveAll, columnLabel, pathHeaderHTML, hasPathHeader, errorLocation, describeError, searchText, cmpValues, sortKey,
    compareSortKeys, cellText, formatTsvCell,
    filterKey, MISSING_KEY, uniqueValues, resolvePath,
  };

})(window.JT = window.JT || {});
