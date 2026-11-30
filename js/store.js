/* 数据层：状态 / 视图计算（搜索、列筛选、子表筛选、排序）/ 解析流水线（主线程与 Worker）。
   不直接调用界面：数据变化时只发事件，由 app.js 订阅后重绘。 */

(function (JT) {
  'use strict';

  const { isObj, flattenInto, flattenRow, buildColumns, searchText, sortKey, compareSortKeys, cellText, formatTsvCell,
          filterKey, describeError, errorLocation, normalizeRows, deriveAll, inspectNestedArrays } = JT.core;

  const state = {
    rows: [],        // 规范化后的行（全部为对象）
    flatRows: [],    // 拍平后的行（紧凑模式之外的视图使用）
    columns: [],     // 当前列（紧凑模式为顶层键，其余模式为 a.b.c 路径）
    error: null,
    errorLine: null, // 解析错误所在的行号与偏移（消息里取不到位置时为 null），用于行号栏标记与跳转
    errorPos: null,
    hasData: false,
    sort: { col: null, dir: 0 },   // dir: 1 升 / -1 降 / 0 无
    search: '',
    hiddenCols: new Set(),
    colFilters: Object.create(null), // 列名 -> { contains, off }
    subFilters: Object.create(null), // 序列化的数组路径 -> 列筛选；同一路径的子表共享
    subOpen: new Set(),      // 分组展开模式下手动展开的子表
    nestedTableCount: 0, // 当前数据内的非空数组数；转换时计算，渲染时复用
    mode: 'layered',   // layered=分组展开（行下方独立子表）| flatten=平铺 | badge=紧凑徽标
    autoConvert: true,
  };

  let conversionEpoch = 0;  // 每次输入递增，Worker 返回旧任务时直接丢弃
  function nextEpoch() { return ++conversionEpoch; }

  /* 数据层不碰页面：谁要转换谁把文本传进来（requestConvert / runConvert），结果通过 on() 订阅的事件通知界面。
     change        数据或错误状态已变化，需要整表重绘
     convertStart  即将开始一次转换，数据会变，失效的浮层应先关闭
     parsePending  大文档交给 Worker 解析了，参数是字符数（界面可以先给个"正在解析"的反馈）
     convertError  转换或重绘意外失败，参数是给用户的错误提示 */
  const hooks = { change: new Set(), convertStart: new Set(), parsePending: new Set(), convertError: new Set() };
  function on(event, fn) {
    const listener = { fn };
    hooks[event].add(listener);
    return () => { hooks[event].delete(listener); };
  }
  function emit(event, ...args) { for (const { fn } of [...hooks[event]]) fn(...args); }

  /* ══════════════ 视图计算 ══════════════ */
  function effectiveRows() {
    if (state.mode === 'layered' || state.mode === 'flatten') return state.flatRows;
    return state.rows;
  }

  function effectiveRow(i) { return effectiveRows()[i]; }

  function getVal(i, col) {
    const r = effectiveRow(i);
    if (r === undefined || r === null) return undefined;
    return Object.prototype.hasOwnProperty.call(r, col) ? r[col] : undefined;
  }

  /* 一个筛选条件是否真的生效：文本包含和取消勾选都为空，就等于没有条件 */
  function isActiveFilter(f) { return !!(f && (f.contains || f.off.size)); }

  /* 当前处于激活状态的列筛选，供视图计算与界面状态共用 */
  function activeColFilters() {
    const out = [];
    for (const [col, f] of Object.entries(state.colFilters)) if (isActiveFilter(f)) out.push([col, f]);
    return out;
  }

  /* ── 子表（嵌套数组）按列筛选：作用域为数组字段路径，同一路径所有行的子表共享条件 ── */
  function activeSubFilters() {
    return Object.values(state.subFilters).flatMap(filters => Object.values(filters).filter(isActiveFilter));
  }

  /* 路径由原始字段组成，null 表示数组中直接嵌套的数组项。 */
  function columnPath(col) {
    return state.mode === 'badge' ? [col] : col.split('.');
  }

  function subFilterStore(path) {
    const key = JSON.stringify(path);
    return state.subFilters[key] ??= Object.create(null);
  }

  function getSubFilter(path, col) {
    const filter = state.subFilters[JSON.stringify(path)]?.[col];
    return isActiveFilter(filter) ? filter : null;
  }

  /* 某一层的子表是否有生效的筛选条件 */
  function hasSubFilter(path) {
    const filters = state.subFilters[JSON.stringify(path)];
    return !!filters && Object.values(filters).some(isActiveFilter);
  }

  function columnValuePass(value, f) {
    const key = filterKey(value);
    if (f.off.has(key)) return false;
    return !f.contains || (value !== undefined && key.toLowerCase().includes(f.contains.toLowerCase()));
  }

  function matchingSubIndexes(items, path, excludeCol) {
    const filters = state.subFilters[JSON.stringify(path)];
    const conditions = filters ? Object.entries(filters).filter(([col, f]) => col !== excludeCol && isActiveFilter(f)) : [];
    const indexes = [];
    items.forEach((item, i) => {
      if (conditions.every(([col, f]) => columnValuePass(Object.hasOwn(item, col) ? item[col] : undefined, f))) indexes.push(i);
    });
    return indexes;
  }

  /* 穿过数组时只向下查询通过该层条件的元素。 */
  function arraysAtPath(value, path, from) {
    if (from === path.length) return Array.isArray(value) ? [value] : [];
    const field = path[from];
    if (Array.isArray(value)) {
      const nestedArray = field === null;
      return matchingSubIndexes(subItemsWrapped(value), path.slice(0, from))
        .filter(i => nestedArray ? Array.isArray(value[i]) : isObj(value[i]))
        .flatMap(i => arraysAtPath(value[i], path, nestedArray ? from + 1 : from));
    }
    if (!isObj(value) || field === null) return [];
    if (Object.hasOwn(value, field)) return arraysAtPath(value[field], path, from + 1);
    // 平铺列名可能来自一个本身带点号的键。
    let key = field;
    for (let end = from + 1; end < path.length && path[end] !== null; end++) {
      key += '.' + path[end];
      if (Object.hasOwn(value, key)) return arraysAtPath(value[key], path, end + 1);
    }
    return [];
  }

  /* 子表筛选值列表的数据基：主表条件（搜索 + 列筛选）过滤后的行 → 沿路径取到目标层的数组 →
     应用目标层其他列的条件（不含本列自身） */
  function subFilterBaseItems(subPath, excludeCol) {
    return filteredRowIdxs().flatMap(i => arraysAtPath(state.rows[i], subPath, 0)).flatMap(arr => {
      const items = subItemsWrapped(arr);
      return matchingSubIndexes(items, subPath, excludeCol).map(i => items[i]);
    });
  }

  /* 渲染与筛选用相同的列口径。弹层混合表的非对象项只显示在独立的「(值)」列。 */
  function subItemsWrapped(arr) {
    if (state.mode === 'layered') return arr.map(it => isObj(it) ? flattenRow(it) : { '值': it });
    if (!arr.some(isObj)) return arr.map(it => ({ '值': it }));
    return arr.map(it => isObj(it) ? it : Object.create(null));
  }

  /* 子表标题计数：有筛选时显示「x / y 条」 */
  function subCapText(arr, path) {
    if (!hasSubFilter(path)) return `${arr.length} 条`;
    const n = matchingSubIndexes(subItemsWrapped(arr), path).length;
    return n === arr.length ? `${arr.length} 条` : `${n} / ${arr.length} 条`;
  }

  /* 行索引过滤：搜索 + 列筛选。excludeCol 用于筛选弹层计算「其余条件下的可选值」时排除本列自身 */
  function filteredRowIdxs(excludeCol) {
    const cols = state.columns.filter(c => !state.hiddenCols.has(c));
    const term = state.search.trim().toLowerCase();
    let idxs = effectiveRows().map((_, i) => i);
    if (term) {
      idxs = idxs.filter(i => cols.some(c => searchText(getVal(i, c)).toLowerCase().includes(term)));
    }
    const filters = activeColFilters().filter(([c]) => c !== excludeCol);
    if (filters.length) {
      idxs = idxs.filter(i => filters.every(([col, f]) => columnValuePass(getVal(i, col), f)));
    }
    return idxs;
  }

  /* 当前视图：可见列 + 过滤排序后的行索引（与界面显示一致，导出/复制复用） */
  function currentView() {
    const cols = state.columns.filter(c => !state.hiddenCols.has(c));
    const term = state.search.trim().toLowerCase();
    let idxs = filteredRowIdxs();
    if (state.sort.dir) {
      const col = state.sort.col, dir = state.sort.dir;
      const entries = idxs.map(index => ({ index, key: sortKey(getVal(index, col)) }));
      entries.sort(({ key: a }, { key: b }) => {
        const aN = a === undefined || a === null, bN = b === undefined || b === null;
        if (aN && bN) return 0;
        if (aN) return 1;          // 空值恒排最后，不受升降序影响
        if (bN) return -1;
        return dir * compareSortKeys(a, b);
      });
      idxs = entries.map(entry => entry.index);
    }
    return { cols, idxs, term };
  }

  /* 导出保留嵌套结构，只移除被子表条件排除的数组项。 */
  function filteredExportValue(value, path) {
    if (Array.isArray(value)) {
      const indexes = matchingSubIndexes(subItemsWrapped(value), path);
      return indexes.map(i => filteredExportValue(value[i], Array.isArray(value[i]) ? path.concat(null) : path));
    }
    if (!isObj(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key, filteredExportValue(item, path.concat(state.mode === 'layered' ? key.split('.') : key)),
    ]));
  }

  function exportRows(view, format, joinRow) {
    const filterNested = activeSubFilters().length > 0;
    const paths = filterNested ? view.cols.map(columnPath) : null;
    return view.idxs.map(i => joinRow(view.cols.map((col, c) => {
      const value = getVal(i, col);
      return format(cellText(paths ? filteredExportValue(value, paths[c]) : value));
    })));
  }

  function buildTsv(view) {
    return [view.cols.map(formatTsvCell).join('\t'), ...exportRows(view, formatTsvCell, row => row.join('\t'))].join('\n');
  }

  function buildMarkdown(view) {
    const clean = s => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    const row = cells => '| ' + cells.join(' | ') + ' |';
    return [row(view.cols.map(clean)), row(view.cols.map(() => '---')), ...exportRows(view, clean, row)].join('\n');
  }

  function buildCsv(view) {
    const q = s => {
      const v = String(s);
      return /[",\r\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
    };
    return [view.cols.map(q).join(','), ...exportRows(view, q, row => row.join(','))].join('\r\n');
  }

  /* ══════════════ 解析流水线 ══════════════ */
  const WORKER_PARSE_LIMIT = 250000;   // 超过这个长度就交给 Worker 解析，不占主线程
  let parseWorker = null;
  let pendingParse = null;

  /* Worker 内的入口：解析后把派生数据一次算好再回传。这个函数和 core.js 里标注的那几个纯函数
     一起被转成源码搬进 Worker，所以同样只能引用它们。 */
  function workerOnMessage({ data }) {
    const { epoch, text, mode } = data;
    try {
      self.postMessage({ epoch, ok: true, mode, ...deriveAll(normalizeRows(JSON.parse(text)), mode) });
    } catch (error) {
      self.postMessage({ epoch, ok: false, message: error && error.message ? error.message : String(error) });
    }
  }

  /* 使用 Blob Worker，静态 file:// 页面也可以工作；Worker 内完成 CPU 密集的解析、拍平和列统计。
     Worker 的源码直接取自 core 里的函数，两边不再各写一份。 */
  function createParseWorker() {
    const source = "'use strict';\n" +
      [isObj, flattenInto, flattenRow, normalizeRows, buildColumns, inspectNestedArrays, deriveAll, workerOnMessage]
        .map(fn => fn.toString()).join('\n') + '\nself.onmessage = workerOnMessage;';
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    let released = false;
    const releaseURL = () => {
      if (released) return;
      released = true;
      URL.revokeObjectURL(url);
    };
    let worker;
    try { worker = new Worker(url); }
    catch (error) { releaseURL(); throw error; }
    const parse = {
      worker,
      terminate() {
        releaseURL();
        worker.terminate();
      },
    };
    worker.onmessage = ({ data }) => {
      releaseURL();
      if (parseWorker !== parse || pendingParse?.epoch !== data.epoch) return;
      const { text } = pendingParse;
      pendingParse = null;
      if (data.epoch !== conversionEpoch) return;
      try {
        if (!data.ok) { finishParseError(data.message, text); return; }
        // 切换展示模式恰好发生在 Worker 执行期间时，用当前模式在主线程补一次派生，避免列集合错位。
        applyParsed(data.mode === state.mode ? data : deriveAll(data.rows, state.mode));
        resetSortAndCols();
        emit('change');
      } catch (error) {
        finishConversionFailure(error);
      }
    };
    worker.onerror = () => {
      releaseURL();
      if (parseWorker !== parse) return;
      const job = pendingParse;
      parse.terminate();
      pendingParse = null;
      // Worker 不可用时保留同步转换路径；常见浏览器均支持 Blob Worker。
      parseWorker = null;
      if (job?.epoch !== conversionEpoch) return;
      try { parseSynchronously(job.text); }
      catch (error) { finishConversionFailure(error); }
    };
    return parse;
  }

  function cancelPendingParse(onlyAutomatic = false) {
    if (!pendingParse || (onlyAutomatic && !pendingParse.automatic)) return false;
    parseWorker.terminate();
    parseWorker = null;
    pendingParse = null;
    return true;
  }

  function startWorkerParse(text, epoch, automatic) {
    try {
      parseWorker ??= createParseWorker();
      pendingParse = { text, epoch, automatic };
      parseWorker.worker.postMessage({ text, epoch, mode: state.mode });
      return true;
    } catch (error) {
      cancelPendingParse();
      return false;
    }
  }

  function clearParsedData() {
    state.hasData = false; state.rows = []; state.flatRows = []; state.columns = [];
    state.nestedTableCount = 0;
  }

  /* 把一份派生数据写进状态（rows 已规范化，其余由 core.deriveAll 算出） */
  function applyParsed(d) {
    state.rows = d.rows;
    state.flatRows = d.flatRows;
    state.columns = d.columns;
    state.nestedTableCount = d.nestedTableCount;
    state.error = null;
    state.errorLine = state.errorPos = null;
    state.hasData = true;
  }

  /* 解析失败时不清数据、不重置排序筛选：表格保留上一次有效结果，只把状态标红。
     输入框里正在编辑、中途出现语法错误是常态，表格不该随之消失。text 是解析所用的原文 */
  function finishParseError(message, text) {
    const loc = errorLocation(message, text);
    state.error = 'JSON 解析失败：' + describeError({ message }, text);
    state.errorLine = loc ? loc.line : null;
    state.errorPos = loc ? loc.pos : null;
    emit('change');
  }

  function finishParsed(parsed) {
    applyParsed(deriveAll(normalizeRows(parsed), state.mode));
    resetSortAndCols();
    emit('change');
  }

  /* 渲染异常不再静默：清空表格、状态栏标红并弹提示，避免"粘贴后毫无反应"却无从查起 */
  function finishConversionFailure(error) {
    const msg = '渲染出错：' + (error && error.message ? error.message : error);
    clearParsedData();
    state.error = msg;
    state.errorLine = state.errorPos = null;
    resetSortAndCols();
    emit('change');
    emit('convertError', msg);
  }

  /* 用户主动触发（按钮 / 示例 / 格式化 / 清空 / 拖入 / 开关）：作废进行中的解析，开一个新任务。
     text 是 JSON 原文；空文本表示清空 */
  function requestConvert(text, automatic = false) {
    cancelPendingParse();
    runConvert(nextEpoch(), text, automatic);
  }

  /* 输入防抖定时器的回调：输入在此期间变了（epoch 已过期）就什么都不做。
     这两个入口必须分开：定时器的回调带着"当初那次输入"的编号，不能走用户触发的那条路 */
  function runConvert(epoch, text, automatic = false) {
    if (epoch !== conversionEpoch || (automatic && !state.autoConvert)) return;
    try {
      convertInner(epoch, text, automatic);
    } catch (e) {
      finishConversionFailure(e);
    }
  }

  function convertInner(epoch, text, automatic) {
    emit('convertStart');
    text = text == null ? '' : String(text);
    if (!text.trim()) {
      clearParsedData();
      state.error = null; state.errorLine = state.errorPos = null;
      resetSortAndCols();
      emit('change'); return;
    }
    // 用一个空格容纳可选的 BOM，保持解析位置和编辑器原文一致。
    text = text.replace(/^\uFEFF/, ' ');
    if (text.length >= WORKER_PARSE_LIMIT && typeof Worker !== 'undefined' && startWorkerParse(text, epoch, automatic)) {
      emit('parsePending', text.length);
      return;
    }
    parseSynchronously(text);
  }

  function parseSynchronously(text) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      finishParseError(e.message, text); return;
    }
    finishParsed(parsed);
  }

  function resetFilters() {
    state.colFilters = Object.create(null);
    state.subFilters = Object.create(null);
  }

  /* 换数据或视图时重置排序、列显示、筛选和手动展开的子表。 */
  function resetSortAndCols() {
    state.sort = { col: null, dir: 0 };
    state.hiddenCols.clear();
    resetFilters();
    state.subOpen.clear();
  }

  /* 切换展示模式后列集合随模式变化：用当前模式把派生数据重新算一遍（不重新解析） */
  function recomputeDerived() {
    Object.assign(state, deriveAll(state.rows, state.mode));
  }

  JT.store = {
    state, nextEpoch, on, requestConvert, runConvert, cancelPendingParse, resetSortAndCols, recomputeDerived,
    effectiveRows, getVal, isActiveFilter, activeColFilters, activeSubFilters, getSubFilter, hasSubFilter, resetFilters,
    columnPath, subFilterStore, matchingSubIndexes, subFilterBaseItems, subItemsWrapped, subCapText, filteredRowIdxs, currentView,
    buildTsv, buildMarkdown, buildCsv,
  };

})(window.JT = window.JT || {});
