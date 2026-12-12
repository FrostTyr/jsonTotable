/* JSON → 表格 v2 核心引擎（纯逻辑，零 DOM 依赖）：
   词法着色 / 零拷贝 Schema / 字典与类型化排序 / SIMD 搜索语料 / 级联筛选 / 子表与导出。 */
(function (root) {
  'use strict';

  const JT = (root.JT = root.JT || {});
  const source = JT.dataSource || require('./data-source.js');
  const flatRows = JT.flatten || require('./flatten.js');
  const NEED_ESC = /[&<>"']/, ESC_RE = /[&<>"']/g;
  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const HL_RE = /("(?:\\.|[^"\\])*")(\s*:)?|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(true|false|null)\b|([{}\[\],])|([&<>"'])/g;
  const COLLATOR = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  const MISSING_KEY = Symbol('missing');

  const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasKeys = o => { for (const k in o) if (Object.hasOwn(o, k)) return true; return false; };
  const esc = s => { const t = String(s); return NEED_ESC.test(t) ? t.replace(ESC_RE, c => ESC_MAP[c]) : t; };
  const cellText = v => (v === undefined ? '' : v === null ? 'null' : isObj(v) || Array.isArray(v) ? JSON.stringify(v) : String(v));
  const searchText = v => (v == null ? '' : isObj(v) || Array.isArray(v) ? JSON.stringify(v) : String(v));
  const formatTsvCell = t => (/[\t\r\n"]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t);
  const resolvePath = (v, path) => { for (const seg of path) v = v == null ? undefined : v[seg]; return v; };
  const columnLabel = col => { const d = col.lastIndexOf('.'); return d === -1 ? (col || '值') : col.slice(d + 1); };
  const columnParent = col => { const d = col.lastIndexOf('.'); return d === -1 ? '' : col.slice(0, d); };
  const hasPathHeader = cols => cols.some(c => c.includes('.'));
  const sortKey = v => (isObj(v) || Array.isArray(v) ? JSON.stringify(v) : v);
  const compareSortKeys = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : COLLATOR.compare(String(a), String(b)));
  const cmpValues = (a, b) => compareSortKeys(sortKey(a), sortKey(b));
  const filterKey = v => (v === undefined ? MISSING_KEY : cellText(v));
  function natKey(s) {
    let out = '';
    for (let i = 0; i < s.length;) {
      const c = s.charCodeAt(i);
      if (c >= 48 && c <= 57) {
        let j = i, k = i;
        while (j < s.length && s.charCodeAt(j) >= 48 && s.charCodeAt(j) <= 57) j++;
        while (k < j - 1 && s.charCodeAt(k) === 48) k++;
        out += '0' + String.fromCharCode(Math.min(65000, j - k)) + s.slice(k, j); i = j;
      } else if (c >= 65 && c <= 90) { out += String.fromCharCode(c + 32); i++; }
      else if ((c >= 97 && c <= 122) || c === 32 || c === 45 || c === 46) out += s[i++];
      else if (c === 95) { out += '!'; i++; } else return null;
    }
    return out;
  }
  const buildColumns = rows => { const s = new Set(); for (const r of rows) if (isObj(r)) for (const k of Object.keys(r)) s.add(k); return [...s]; };
  const normalizeRows = p => { if (!Array.isArray(p)) return [isObj(p) ? p : { '值': p }]; for (let i = 0; i < p.length; i++) if (!isObj(p[i])) return p.map(x => (isObj(x) ? x : { '值': x })); return p; };
  function highlight(raw, term) {
    const s = String(raw); if (!term) return esc(s);
    const t = term.toLowerCase(), low = s.toLowerCase(); let out = '', i = 0, idx;
    while ((idx = low.indexOf(t, i)) !== -1) { out += esc(s.slice(i, idx)) + '<mark>' + esc(s.slice(idx, idx + t.length)) + '</mark>'; i = idx + t.length; }
    return i < s.length ? out + esc(s.slice(i)) : out;
  }
  const highlightJson = text => text.replace(HL_RE, (m, str, col, lit, punc, ch) => str !== undefined
    ? (col !== undefined ? `<span class="j-q">"</span><span class="j-key">${esc(str.slice(1, -1))}</span><span class="j-q">"</span><span class="j-colon">${col}</span>` : `<span class="j-str">&quot;${esc(str.slice(1, -1))}&quot;</span>`)
    : lit !== undefined ? `<span class="j-${lit}">${lit}</span>` : punc !== undefined ? `<span class="j-punct">${punc}</span>` : ch !== undefined ? ESC_MAP[ch] : `<span class="j-num">${m}</span>`);
  function pathHeaderHTML(cols) {
    if (!hasPathHeader(cols)) return '';
    let html = '<tr class="path-row"><th class="idx" aria-label="行号"></th>';
    for (let i = 0, end; i < cols.length; i = end) { const p = columnParent(cols[i]); for (end = i + 1; end < cols.length && columnParent(cols[end]) === p; end++); html += `<th colspan="${end - i}">${p ? esc(p) : ''}</th>`; }
    return html + '</tr>';
  }
  function errorLocation(msg, text) {
    const m = /position\s+(\d+)/i.exec(msg), c = !m && /line\s+(\d+)\s+column\s+(\d+)/i.exec(msg);
    if (!m && (!c || +c[1] < 1 || +c[2] < 1)) return null;
    let line = 1, nl = -1, pos = m ? Math.min(+m[1], text.length) : 0;
    if (m) { for (let i = text.indexOf('\n'); i !== -1 && i < pos; i = text.indexOf('\n', i + 1)) { line++; nl = i; } return { pos, line, col: pos - nl }; }
    for (let k = 1; k < +c[1]; k++) { if ((nl = text.indexOf('\n', pos)) === -1) return null; pos = nl + 1; }
    nl = text.indexOf('\n', pos); return { pos: pos + Math.min(+c[2] - 1, (nl === -1 ? text.length : nl) - pos), line: +c[1], col: +c[2] };
  }
  const describeError = (e, text) => { const msg = e && e.message ? e.message : String(e), loc = /line\s+\d+\s+column\s+\d+/i.test(msg) ? null : errorLocation(msg, text); return loc ? `${msg}（第 ${loc.line} 行第 ${loc.col} 列）` : msg; };
  function flattenRow(row) {
    const out = Object.create(null), walk = (v, pre) => { if (!isObj(v)) out[pre] = v; else { const ks = Object.keys(v); if (!ks.length) out[pre] = {}; else for (const k of ks) walk(v[k], pre ? pre + '.' + k : k); } };
    if (isObj(row)) walk(row, ''); else out[''] = row; return out;
  }
  function countArrays(stack) {
    let count = 0;
    while (stack.length) {
      const v = stack.pop();
      if (Array.isArray(v)) {
        if (v.length) count++;
        for (const item of v) if (item && typeof item === 'object') stack.push(item);
      } else if (isObj(v)) {
        for (const k in v) {
          if (Object.hasOwn(v, k) && v[k] && typeof v[k] === 'object') stack.push(v[k]);
        }
      }
    }
    return count;
  }
  const inspectNestedArrays = rows => countArrays(rows.slice());
  function readPath(r, path, name, flat) {
    if (!flat) return r != null && Object.hasOwn(r, name) ? r[name] : undefined;
    let cur = r;
    for (let i = 0; i < path.length; i++) { if (!isObj(cur) || !Object.hasOwn(cur, path[i])) { if (i === 0 && isObj(r) && Object.hasOwn(r, name)) { cur = r[name]; break; } return undefined; } cur = cur[path[i]]; }
    return isObj(cur) && hasKeys(cur) ? undefined : cur;
  }
  function discoverSchema(rows, mode) {
    const flat = mode !== 'badge', columns = [], colMeta = new Map();
    const nested = [], root = { name: '', path: [], children: new Map() };
    let nestedTableCount = 0;
    const registerColumn = (name, path) => {
      if (colMeta.has(name)) return colMeta.get(name);
      const meta = {
        name, path, label: columnLabel(name), parent: columnParent(name),
        get: r => readPath(r, path, name, flat), isNum: false, _f: 0,
        widthCh: 0, ascOrder: null, descOrder: null, dict: null,
      };
      colMeta.set(name, meta);
      columns.push(name);
      return meta;
    };
    const visit = (obj, parent) => {
      for (const k in obj) {
        if (!Object.hasOwn(obj, k)) continue;
        const v = obj[k];
        // 相同路径只拼接一次。不同记录中的同名字段可以同时有叶子值和子字段。
        let field = parent.children.get(k);
        if (!field) {
          const name = parent.name ? parent.name + '.' + k : k;
          field = { name, path: parent.path.concat(k), meta: null, children: null };
          parent.children.set(k, field);
        }
        if (flat && isObj(v) && hasKeys(v)) {
          field.children ??= new Map();
          visit(v, field);
          continue;
        }
        const m = field.meta ??= registerColumn(field.name, field.path);
        if (typeof v === 'number') m._f |= 1;
        else if (v != null) {
          m._f |= 2;
          // 已拆开的对象由 visit 遍历，只需另外统计未拆开的容器。
          if (typeof v === 'object') {
            nested.push(v);
            m.compound = true;
            if (Array.isArray(v)) {
              m.arrayCount = (m.arrayCount || 0) + v.length;
              if (v.length) m.nonempty = (m.nonempty || 0) + 1;
              if (!m.detail && v.some(isObj)) m.detail = true;
            }
          }
        }
      }
    };
    // 列名、类型和子表数量必须覆盖所有记录，列宽仍由渲染层采样估算。
    for (const row of rows) {
      if (isObj(row)) visit(row, root);
      if (nested.length) nestedTableCount += countArrays(nested);
    }
    for (const m of colMeta.values()) m.isNum = m._f === 1;
    return { rows, columns, colMeta, nestedTableCount, schemaComplete: true };
  }

  function sortEntries(entries) {
    let nks = entries.length > 32 ? new Array(entries.length) : null;
    if (nks) for (let i = 0; i < entries.length; i++) { const nk = entries[i].isMissing ? '' : natKey(entries[i].label); if (nk === null) { nks = null; break; } nks[i] = nk; }
    if (nks) return Array.from({ length: entries.length }, (_, i) => i).sort((a, b) => (entries[a].isMissing !== entries[b].isMissing ? (entries[a].isMissing ? 1 : -1) : nks[a] < nks[b] ? -1 : nks[a] > nks[b] ? 1 : 0)).map(i => entries[i]);
    return entries.sort((a, b) => (a.isMissing !== b.isMissing ? (a.isMissing ? 1 : -1) : cmpValues(a.label, b.label)));
  }
  function buildDict(n, valAt, withIds) {
    const idMap = new Map(), raw = [], valueIds = withIds ? new Int32Array(n) : null;
    let hasTypeCollision = false;
    for (let i = 0; i < n; i++) {
      const v = valAt(i), key = filterKey(v);
      let id = idMap.get(key);
      if (id === undefined) {
        id = raw.length;
        idMap.set(key, id);
        const label = key === MISSING_KEY ? '— 缺失' : key === '' ? '""' : key;
        raw.push({ key, label, isMissing: key === MISSING_KEY, count: 1, orig: id, sample: v });
      } else {
        raw[id].count++;
        if (typeof raw[id].sample !== typeof v) hasTypeCollision = true;
      }
      if (valueIds) valueIds[i] = id;
    }
    const entries = sortEntries(raw), u = entries.length;
    if (!withIds) return entries.map(({ key, label, isMissing, count }) => ({ key, label, isMissing, count }));
    const remap = new Int32Array(u), keys = new Array(u), lowerKeys = new Array(u), samples = new Array(u);
    for (let i = 0; i < u; i++) { const e = entries[i]; remap[e.orig] = i; keys[i] = e.key; samples[i] = e.sample; lowerKeys[i] = e.isMissing ? '' : String(e.key).toLowerCase(); delete e.orig; delete e.sample; }
    for (let i = 0; i < n; i++) valueIds[i] = remap[valueIds[i]];
    return { entries, keys, lowerKeys, samples, valueIds, hasTypeCollision };
  }
  const uniqueValues = (rows, col) => { const g = rows === state.rows ? state.colMeta.get(col)?.get : null; return buildDict(rows.length, i => (g ? g(rows[i]) : (rows[i] != null && Object.hasOwn(rows[i], col) ? rows[i][col] : undefined)), false); };
  const ensureDict = meta => (meta.dict || (meta.dict = buildDict(state.rows.length, i => meta.get(state.rows[i]), true)));
  function ensureSortOrder(meta, dir) {
    if (dir === 1 ? meta.ascOrder : meta.descOrder) return dir === 1 ? meta.ascOrder : meta.descOrder;
    const rows = state.rows, n = rows.length, get = meta.get, order = new Int32Array(n), nulls = [];
    let nn = 0;
    if (meta.isNum) {
      const other = dir === 1 ? meta.descOrder : meta.ascOrder;
      if (other) {
        nn = meta.nn;
        const nums = meta.nums;
        for (let i = 0; i < nn; i++) order[i] = other[nn - 1 - i];
        for (let a = 0, b; a < nn; a = b) { const v = nums[order[a]]; for (b = a + 1; b < nn && nums[order[b]] === v; b++); for (let l = a, r = b - 1; l < r; l++, r--) { const t = order[l]; order[l] = order[r]; order[r] = t; } }
        for (let i = nn; i < n; i++) order[i] = other[i];
        return dir === 1 ? (meta.ascOrder = order) : (meta.descOrder = order);
      }
      const nums = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const v = get(rows[i]);
        if (v == null) nulls.push(i);
        else if (typeof v === 'number') { order[nn++] = i; nums[i] = v; }
        else { meta.isNum = false; nn = 0; nulls.length = 0; break; }
      }
      if (meta.isNum) { meta.nn = nn; meta.nums = nums; order.subarray(0, nn).sort(dir === 1 ? (a, b) => nums[a] - nums[b] : (a, b) => nums[b] - nums[a]); }
    }
    if (!meta.isNum) {
      const d = ensureDict(meta);
      // 筛选按显示文本分组，排序需保留原始类型，如 null 与 "null"。
      // 仅在同一文本对应不同类型时逐行比较，复合值复用字典中的序列化结果。
      if (d.hasTypeCollision) {
        const keys = rows.map((row, i) => {
          const v = get(row);
          return v == null || typeof v === 'number' ? v : d.keys[d.valueIds[i]];
        });
        order.set(allIdxs());
        order.sort((i, j) => {
          const a = keys[i], b = keys[j];
          if (a == null || b == null) return Number(a == null) - Number(b == null);
          return dir * compareSortKeys(a, b);
        });
        return dir === 1 ? (meta.ascOrder = order) : (meta.descOrder = order);
      }
      const valid = [], rank = new Int32Array(d.entries.length).fill(-1);
      for (let id = 0; id < d.entries.length; id++) if (d.samples[id] != null) valid.push(id);
      if (valid.some(id => typeof d.samples[id] === 'number')) {
        const sk = id => (typeof d.samples[id] === 'number' ? d.samples[id] : d.keys[id]);
        valid.sort((a, b) => compareSortKeys(sk(a), sk(b)));
      }
      if (dir === -1) valid.reverse();
      const counts = new Int32Array(valid.length), offs = new Int32Array(valid.length);
      for (let r = 0; r < valid.length; r++) rank[valid[r]] = r;
      for (let i = 0; i < n; i++) { const r = rank[d.valueIds[i]]; if (r === -1) nulls.push(i); else { counts[r]++; nn++; } }
      for (let r = 1; r < valid.length; r++) offs[r] = offs[r - 1] + counts[r - 1];
      for (let i = 0; i < n; i++) { const r = rank[d.valueIds[i]]; if (r !== -1) order[offs[r]++] = i; }
    }
    for (let i = 0; i < nulls.length; i++) order[nn + i] = nulls[i];
    return dir === 1 ? (meta.ascOrder = order) : (meta.descOrder = order);
  }

  const state = {
    rows: [], columns: [], colMeta: new Map(), nestedTableCount: 0, schemaComplete: true,
    error: null, errorLine: null, errorPos: null, hasData: false, sourceText: '', sort: { col: null, dir: 0 },
    search: '', hiddenCols: new Set(), colFilters: Object.create(null), subFilters: Object.create(null),
    sources: [], sourceIndex: 0, ambiguous: false, outer: [], baseRows: [],
    arrayFields: [], flatField: null, expansion: null, keepEmpty: true, keepParent: true,
    subOpen: new Set(), mode: 'layered', autoConvert: true,
  };
  let modeCache = new Map(), searchCache = null, idCache = null, conversionEpoch = 0;
  const hooks = { change: new Set(), convertStart: new Set(), parsePending: new Set(), convertError: new Set() };
  const on = (ev, fn) => { const l = { fn }; hooks[ev].add(l); return () => hooks[ev].delete(l); };
  const emit = (ev, ...a) => { for (const { fn } of [...hooks[ev]]) fn(...a); };
  const nextEpoch = () => ++conversionEpoch, effectiveRows = () => state.rows;
  const isActiveFilter = f => !!(f && (f.contains || f.off.size));
  const activeColFilters = () => Object.entries(state.colFilters).filter(([, f]) => isActiveFilter(f));
  const activeSubFilters = () => Object.values(state.subFilters).flatMap(fs => Object.values(fs).filter(isActiveFilter));
  const columnPath = col => (state.mode === 'badge' ? [col] : (state.colMeta.get(col)?.path || col.split('.')));
  const subFilterStore = path => (state.subFilters[JSON.stringify(path)] ??= Object.create(null));
  const getSubFilter = (path, col) => { const f = state.subFilters[JSON.stringify(path)]?.[col]; return isActiveFilter(f) ? f : null; };
  const hasSubFilter = path => { const fs = state.subFilters[JSON.stringify(path)]; return !!fs && Object.values(fs).some(isActiveFilter); };
  const resetFilters = () => { state.colFilters = Object.create(null); state.subFilters = Object.create(null); };
  const resetSortAndCols = () => { state.sort = { col: null, dir: 0 }; state.hiddenCols.clear(); resetFilters(); state.subOpen.clear(); };
  const getVal = (i, col) => { const m = state.colMeta.get(col); return m ? m.get(state.rows[i]) : (state.rows[i] != null && Object.hasOwn(state.rows[i], col) ? state.rows[i][col] : undefined); };
  const allIdxs = () => { const n = state.rows.length; if (!idCache || idCache.length !== n) { idCache = new Int32Array(n); for (let i = 0; i < n; i++) idCache[i] = i; } return idCache; };
  const isNumCol = (col, idxs) => {
    const m = state.colMeta.get(col);
    if (!m || !m.isNum) return false;
    if (!idxs || idxs.length === state.rows.length) return state.rows.length > 0;
    for (let i = 0; i < idxs.length; i++) if (typeof m.get(state.rows[idxs[i]]) === 'number') return true;
    return false;
  };

  function searchRowIdxs(term, cols) {
    const n = state.rows.length;
    if (state.hiddenCols.size > 0) {
      const gs = cols.map(c => state.colMeta.get(c).get), out = [];
      for (let i = 0; i < n; i++) for (let c = 0; c < gs.length; c++) if (searchText(gs[c](state.rows[i])).toLowerCase().includes(term)) { out.push(i); break; }
      return Int32Array.from(out);
    }
    if (!searchCache || searchCache.mode !== state.mode) {
      const gs = state.columns.map(c => state.colMeta.get(c).get), parts = new Array(n), rowEnds = new Int32Array(n);
      for (let i = 0, off = 0; i < n; i++) {
        let s = ''; for (let c = 0; c < gs.length; c++) { const v = searchText(gs[c](state.rows[i])); if (v) s = s ? s + '\x01' + v : v; }
        parts[i] = s.toLowerCase(); off += parts[i].length + 1; rowEnds[i] = off - 1;
      }
      searchCache = { mode: state.mode, corpus: parts.join('\x02'), rowEnds, lastTerm: '', lastIdxs: null };
    }
    if (searchCache.lastTerm === term && searchCache.lastIdxs) return searchCache.lastIdxs;
    const { corpus, rowEnds } = searchCache, out = [];
    if (searchCache.lastTerm && term.includes(searchCache.lastTerm) && searchCache.lastIdxs) {
      for (const r of searchCache.lastIdxs) {
        const start = r ? rowEnds[r - 1] + 1 : 0;
        // 截止到当前行，避免无匹配时从每个候选行重新扫描到全文末尾。
        if (corpus.slice(start, rowEnds[r]).includes(term)) out.push(r);
      }
    } else for (let pos = 0, lo = 0; (pos = corpus.indexOf(term, pos)) !== -1;) {
      let hi = n - 1; while (lo < hi) { const mid = (lo + hi) >>> 1; if (rowEnds[mid] <= pos) lo = mid + 1; else hi = mid; }
      if (pos + term.length <= rowEnds[lo]) out.push(lo);
      pos = rowEnds[lo++] + 1;
    }
    searchCache.lastTerm = term; return (searchCache.lastIdxs = Int32Array.from(out));
  }
  function filteredRowIdxs(excludeCol) {
    const cols = state.hiddenCols.size ? state.columns.filter(c => !state.hiddenCols.has(c)) : state.columns;
    const term = state.search.trim().toLowerCase(), idxs = term ? searchRowIdxs(term, cols) : null;
    const filters = activeColFilters().filter(([c]) => c !== excludeCol);
    if (!filters.length) return idxs || allIdxs();
    const checks = filters.map(([col, f]) => {
      const d = ensureDict(state.colMeta.get(col)), cl = f.contains ? f.contains.toLowerCase() : '';
      return [Uint8Array.from(d.keys, (k, id) => (!f.off.has(k) && (!cl || (k !== MISSING_KEY && d.lowerKeys[id].includes(cl))) ? 1 : 0)), d.valueIds];
    });
    const out = [], len = idxs ? idxs.length : state.rows.length;
    for (let k = 0; k < len; k++) {
      const i = idxs ? idxs[k] : k; let ok = true;
      for (let p = 0; p < checks.length; p++) if (!checks[p][0][checks[p][1][i]]) { ok = false; break; }
      if (ok) out.push(i);
    }
    return Int32Array.from(out);
  }
  function columnFacets(col, opts = {}) {
    const q = opts.query ? String(opts.query).trim().toLowerCase() : '', limit = opts.limit != null ? opts.limit : Infinity;
    const d = ensureDict(state.colMeta.get(col)), hasOther = !!state.search.trim() || activeColFilters().some(([c]) => c !== col);
    let list = d.entries;
    if (hasOther) {
      const base = filteredRowIdxs(col), hist = new Uint32Array(d.entries.length);
      for (let i = 0; i < base.length; i++) hist[d.valueIds[base[i]]]++;
      list = []; for (let id = 0; id < hist.length; id++) if (hist[id]) list.push({ ...d.entries[id], count: hist[id] });
    }
    const matched = q ? list.filter(u => u.label.toLowerCase().includes(q)) : list;
    return { total: list.length, matched: matched.length, items: matched.length > limit ? matched.slice(0, limit) : matched, allKeys: () => matched.map(u => u.key) };
  }
  function currentView({ all = false, allColumns = false, sorted = true } = {}) {
    const cols = !allColumns && state.hiddenCols.size ? state.columns.filter(c => !state.hiddenCols.has(c)) : state.columns, term = state.search.trim().toLowerCase();
    let idxs = all ? allIdxs() : filteredRowIdxs();
    if (sorted && state.sort.dir && state.colMeta.has(state.sort.col)) {
      const ord = ensureSortOrder(state.colMeta.get(state.sort.col), state.sort.dir), n = state.rows.length;
      if (idxs.length === n) idxs = ord;
      else {
        const mask = new Uint8Array(n), out = new Int32Array(idxs.length);
        for (let i = 0; i < idxs.length; i++) mask[idxs[i]] = 1;
        for (let i = 0, w = 0; i < n; i++) if (mask[ord[i]]) out[w++] = ord[i];
        idxs = out;
      }
    }
    return { cols, idxs, term };
  }

  function subItemsWrapped(arr) {
    return arr.map(item => {
      if (!isObj(item)) return { '值': item };
      return state.mode === 'badge' ? item : flattenRow(item);
    });
  }
  function matchingSubIndexes(items, path, excludeCol) {
    const fs = state.subFilters[JSON.stringify(path)];
    const conds = fs ? Object.entries(fs).filter(([c, f]) => c !== excludeCol && isActiveFilter(f)).map(([c, f]) => [c, f.off, f.contains ? f.contains.toLowerCase() : '']) : [];
    return items.reduce((out, it, i) => (conds.every(([c, off, cl]) => { const v = Object.hasOwn(it, c) ? it[c] : undefined, k = filterKey(v); return !off.has(k) && (!cl || (v !== undefined && String(k).toLowerCase().includes(cl))); }) && out.push(i), out), []);
  }
  function arraysAtPath(v, path, from) {
    if (from === path.length) return Array.isArray(v) ? [v] : [];
    const field = path[from];
    if (Array.isArray(v)) return matchingSubIndexes(subItemsWrapped(v), path.slice(0, from)).filter(i => (field === null ? Array.isArray(v[i]) : isObj(v[i]))).flatMap(i => arraysAtPath(v[i], path, field === null ? from + 1 : from));
    if (!isObj(v) || field === null) return [];
    if (Object.hasOwn(v, field)) return arraysAtPath(v[field], path, from + 1);
    for (let end = from + 1, key = field; end < path.length && path[end] !== null; end++) { key += '.' + path[end]; if (Object.hasOwn(v, key)) return arraysAtPath(v[key], path, end + 1); }
    return [];
  }
  const subFilterBaseItems = (subPath, excludeCol) => { const out = []; for (const r of filteredRowIdxs()) for (const arr of arraysAtPath(state.rows[r], subPath, 0)) { const items = subItemsWrapped(arr); for (const i of matchingSubIndexes(items, subPath, excludeCol)) out.push(items[i]); } return out; };
  const subCapText = (arr, path) => { if (!hasSubFilter(path)) return `${arr.length} 条`; const n = matchingSubIndexes(subItemsWrapped(arr), path).length; return n === arr.length ? `${arr.length} 条` : `${n} / ${arr.length} 条`; };
  function filteredExportValue(v, path) {
    if (Array.isArray(v)) {
      const indices = matchingSubIndexes(subItemsWrapped(v), path);
      return indices.map(i => filteredExportValue(v[i], Array.isArray(v[i]) ? path.concat(null) : path));
    }
    if (!isObj(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([k, value]) =>
      [k, filteredExportValue(value, path.concat(state.mode === 'badge' ? k : k.split('.')))]));
  }
  function project(view, all = false) {
    const paths = !all && activeSubFilters().length ? view.cols.map(columnPath) : null;
    return idx => view.cols.map((col, c) => {
      const v = getVal(idx, col);
      return paths ? filteredExportValue(v, paths[c]) : v;
    });
  }
  function exportRows(view, fmt, join) {
    const values = project(view);
    return Array.from(view.idxs, idx => join(values(idx).map(v => fmt(cellText(v)))));
  }
  const buildTsv = v => [v.cols.map(formatTsvCell).join('\t'), ...exportRows(v, formatTsvCell, r => r.join('\t'))].join('\n');
  const buildMarkdown = v => { const cl = s => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' '), row = cs => '| ' + cs.join(' | ') + ' |'; return [row(v.cols.map(cl)), row(v.cols.map(() => '---')), ...exportRows(v, cl, row)].join('\n'); };
  const buildCsv = v => { const q = s => (/[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s); return [v.cols.map(q).join(','), ...exportRows(v, q, r => r.join(','))].join('\r\n'); };

  const applySchema = s => { Object.assign(state, { rows: s.rows, columns: s.columns, colMeta: s.colMeta, nestedTableCount: s.nestedTableCount, schemaComplete: s.schemaComplete }); searchCache = null; };
  const clearState = (err = null, notify = false) => { Object.assign(state, { hasData: false, sourceText: '', sources: [], sourceIndex: 0, ambiguous: false, outer: [], baseRows: [], arrayFields: [], flatField: null, expansion: null, rows: [], columns: [], colMeta: new Map(), nestedTableCount: 0, error: err, errorLine: null, errorPos: null }); modeCache = new Map(); searchCache = idCache = null; resetSortAndCols(); emit('change'); if (notify && err) emit('convertError', err); };
  function runConvert(epoch, text, automatic = false) {
    if (epoch !== conversionEpoch || (automatic && !state.autoConvert)) return;
    try {
      emit('convertStart');
      const s = text == null ? '' : String(text);
      if (!s.trim()) return clearState();
      const norm = s.replace(/^\uFEFF/, ' ');
      let parsed;
      try { parsed = source.parse(norm); } catch (e) {
        const loc = errorLocation(e.message, norm);
        state.error = 'JSON 解析失败：' + describeError(e, norm); state.errorLine = loc?.line ?? null; state.errorPos = loc?.pos ?? null;
        return emit('change');
      }
      const { sources, selected, ambiguous } = source.discover(parsed);
      state.sources = sources;
      state.ambiguous = ambiguous;
      useSource(selected);
      state.error = state.errorLine = state.errorPos = null; state.hasData = true; state.sourceText = s;
      resetSortAndCols(); emit('change');
    } catch (e) { clearState('渲染出错：' + (e?.message || e), true); }
  }
  const requestConvert = (text, auto = false) => runConvert(nextEpoch(), text, auto);
  function useSource(index) {
    const selected = state.sources[index];
    state.sourceIndex = index;
    state.outer = source.outer(state.sources[0].value, selected.path);
    state.baseRows = normalizeRows(selected.value);
    modeCache = new Map();
    idCache = null;
    const base = discoverSchema(state.baseRows, 'layered');
    modeCache.set('layered', base);
    state.arrayFields = [...base.colMeta.values()].filter(m => m.arrayCount !== undefined);
    const details = state.arrayFields.filter(m => m.detail);
    const options = details.length ? details : state.arrayFields;
    state.flatField = options.length === 1 ? options[0] : null;
    recomputeDerived();
  }
  function switchSource(index) {
    if (!state.sources[index]) return;
    state.ambiguous = false;
    state.search = '';
    resetSortAndCols();
    useSource(index);
    emit('change');
  }
  function recomputeDerived() {
    const field = state.mode === 'flatten' && state.flatField;
    const key = field ? JSON.stringify([field.path, state.keepEmpty, state.keepParent]) : state.mode === 'badge' ? 'badge' : 'layered';
    if (!modeCache.has(key)) {
      const expansion = field ? flatRows.expand(state.baseRows, field, state.keepEmpty, state.keepParent) : null;
      const schema = discoverSchema(expansion ? expansion.rows : state.baseRows, state.mode);
      // 切换明细路径时释放上一份展开结果。
      if (field && modeCache.has('expanded')) modeCache.delete(modeCache.get('expanded'));
      if (field) modeCache.set('expanded', key);
      modeCache.set(key, { ...schema, expansion });
    }
    const schema = modeCache.get(key);
    state.expansion = schema.expansion || null;
    applySchema(schema);
  }
  function sourceCell(index, col) {
    return flatRows.origin(state.expansion, index, columnPath(col));
  }
  // 兼容旧调用方：转换结束时列已完整，无需补扫或触发第二次重绘。
  const ensureFullSchema = () => false;

  const engine = {
    state, on, switchSource, sourceCell, project, filteredExportValue, nextEpoch, requestConvert, runConvert, cancelPendingParse: () => false, recomputeDerived, ensureFullSchema, resetFilters, resetSortAndCols,
    isObj, esc, highlight, highlightJson, cellText, searchText, formatTsvCell, resolvePath, columnLabel, columnParent, pathHeaderHTML, hasPathHeader,
    errorLocation, describeError, normalizeRows, flattenRow, buildColumns, inspectNestedArrays, discoverSchema, deriveAll: discoverSchema,
    cmpValues, sortKey, compareSortKeys, filterKey, MISSING_KEY, uniqueValues, columnFacets, effectiveRows, getVal, isNumCol, isActiveFilter,
    activeColFilters, activeSubFilters, columnPath, subFilterStore, getSubFilter, hasSubFilter, subItemsWrapped, matchingSubIndexes,
    subFilterBaseItems, subCapText, filteredRowIdxs, currentView, buildTsv, buildMarkdown, buildCsv,
  };
  JT.engine = JT.core = JT.store = engine;
  if (typeof module !== 'undefined' && module.exports) module.exports = engine;
})(typeof window !== 'undefined' ? window : globalThis);
