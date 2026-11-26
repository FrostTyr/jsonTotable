/* JSON 编辑器：语法高亮 / 行号 / 折叠 / 大文档只渲染可视窗口。 */

(function (JT) {
  'use strict';

  const { esc, highlightJson } = JT.core;
  const state = JT.store.state;
  const { $ } = JT.ui;

  /* 着色与行号生成的成本随文档增长：
     HL_VIRTUAL_LIMIT 以上只渲染可视窗口（DOM 恒定）。超长文档或超长单行则退回 textarea 原生绘制，
     避免压缩 JSON 虽只有一行仍被整体复制进高亮层。 */
  const HL_VIRTUAL_LIMIT = 100000;
  const HL_PLAIN_LIMIT = 8000000;
  const HL_PLAIN_LINE_LIMIT = 65536;
  let hlTimer = null;
  let hlLast = null;
  let hlErrLine = null;   // 行号栏上次标出的出错行。出错 / 改正时文本往往没变，靠它判断要不要重画
  let hlPending = false;  // 大文档：高亮待渲染，由紧随的转换统一触发
  let vTimer = null;      // 虚拟模式下窗口重绘的节流句柄
  let vLines = null;      // 虚拟模式下的源行数组
  let vColored = true;    // 虚拟模式下是否逐行着色
  let vPlain = false;     // 虚拟模式下交给 textarea 原生绘制，不构建高亮层
  const foldedLines = new Set();

  /* 找出跨行的 {…} / […]，只在 JSON 字符串外识别括号。 */
  function foldRanges(text) {
    const ranges = new Map(), stack = [];
    let inString = false, escaped = false, line = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{' || ch === '[') {
        stack.push({ open: ch, line });
      } else if (ch === '}' || ch === ']') {
        const expected = ch === '}' ? '{' : '[';
        const open = stack.pop();
        if (open && open.open === expected && open.line < line) ranges.set(open.line, { end: line, close: ch });
      }
      if (ch === '\n') line++;
    }
    return ranges;
  }

  function syncGutter(scrollTop) {
    // 纯写入路径：不读任何几何，避免在 DOM 刚改动时触发昂贵的强制布局
    if (!gutterPad) {
      const gs = getComputedStyle($('gutterInner'));
      gutterPad = (parseFloat(gs.paddingTop) || 0) + (parseFloat(gs.paddingBottom) || 0);
    }
    const contentH = gutterRows * editorLineHeight() + gutterPad;
    const max = Math.max(0, contentH - editorClientHeight());
    $('gutterInner').style.transform = `translateY(${-Math.min(scrollTop, max)}px)`;
  }

  /* 高亮层、行号与 textarea 共用同一个滚动位置。
     大文本首次完成虚拟窗口绘制时不会触发原生 scroll 事件；若只在事件中同步，
     高亮层会停留在 0 位置，直到用户手动滚一下才出现内容。 */
  function syncEditorOverlay() {
    const ta = $('jsonInput'), hl = $('hl'), code = $('hlCode');
    hl.scrollTop = ta.scrollTop;
    if (vLines) {
      /* 虚拟窗口只含几十行，内容宽度可能小于 textarea 当前所在的长行。
         直接设置 hl.scrollLeft 会被浏览器按自身 scrollWidth 截断，造成光标和高亮横向错位；
         transform 不依赖高亮窗口宽度，始终精确跟随 textarea。 */
      hl.scrollLeft = 0;
      code.style.transform = `translateX(${-ta.scrollLeft}px)`;
    } else {
      code.style.transform = '';
      hl.scrollLeft = ta.scrollLeft;
    }
    syncGutter(ta.scrollTop);
  }

  /* 大文档走「只渲染可视窗口」：整篇着色会产生数万个 span，让滚动与输入都卡；
     窗口渲染把 DOM 恒定在几百个节点，文档再大也能正常着色与显示行号。
     代价是该模式下不做折叠（几万行文档里折叠的收益也最小）。 */
  /* 行高缓存：getComputedStyle 在有大文档时很贵（实测 0.2ms → 29.6ms），只在首次读取 */
  let editorLineH = 0;
  function editorLineHeight() {
    if (!editorLineH) {
      const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--editor-line-height'));
      editorLineH = v > 0 ? v : 26;
    }
    return editorLineH;
  }

  /* gutter 的几何缓存：每帧读 scrollHeight/clientHeight 会在 DOM 刚改动时强制同步布局，
     改成用「已渲染行数 × 行高」自算，滚动路径就只剩 transform 写入（不触发布局）。 */
  let gutterPad = 0;       // #gutterInner 的上下 padding 之和
  let gutterRows = 1;      // gutter 当前代表的逻辑行数（虚拟模式为总行数）
  let editorBoxH = 0;      // 编辑器可视高度（窗口尺寸变化时失效重取）
  function editorClientHeight() {
    if (!editorBoxH) editorBoxH = $('gutter').clientHeight || 0;
    return editorBoxH;
  }

  function renderHighlightWindow() {
    if (vTimer !== null) { clearTimeout(vTimer); vTimer = null; }
    if (!vLines) return;
    const ta = $('jsonInput');
    const lh = editorLineHeight();
    const total = vLines.length;
    const first = Math.max(0, Math.floor(ta.scrollTop / lh) - 6);
    const count = Math.ceil((ta.clientHeight || 600) / lh) + 12;
    const end = Math.min(total, first + count);

    const codeLines = [], gutterLines = [];
    // 顶部占位：让可视行落在正确的滚动位置，同时维持整体滚动高度
    if (first > 0 && !vPlain) {
      codeLines.push(`<span class="code-line" style="height:${first * lh}px"></span>`);
    }
    if (first > 0) gutterLines.push(`<div class="gutter-line" style="height:${first * lh}px"></div>`);
    for (let i = first; i < end; i++) {
      const line = vLines[i];
      if (!vPlain) codeLines.push(`<span class="code-line">${vColored ? (highlightJson(line) || ' ') : (line ? esc(line) : ' ')}</span>`);
      gutterLines.push(`<div class="gutter-line${errLineClass(i + 1)}"><span class="fold-placeholder"></span><span class="line-num">${i + 1}</span></div>`);
    }
    $('hlCode').innerHTML = codeLines.join('');
    $('gutterInner').innerHTML = gutterLines.join('');
    const editor = $('jsonEditor');
    editor.classList.remove('is-folded');
    editor.classList.toggle('is-plain', vPlain);
    syncEditorOverlay();
  }

  /* 用定时器而非 requestAnimationFrame 节流：标签页不可见时 rAF 会被暂停，
     会让人误以为渲染卡住；定时器在前后台都能按时重绘。 */
  function scheduleHighlightWindow() {
    if (vTimer === null) vTimer = setTimeout(renderHighlightWindow, 16);
  }

  /* 行号栏里标出出错行（解析失败时表格保留上一次有效结果，见 store.finishParseError） */
  function errLineClass(lineNo) {
    return state.error && state.errorLine === lineNo ? ' err' : '';
  }

  /* 点状态提示：把输入光标移到出错位置并滚过去。折叠着的层级先展开，行号才对得上 */
  function jumpToError() {
    if (!state.error || state.errorPos === null) return;
    foldedLines.clear();
    const ta = $('jsonInput');
    refreshHighlight(true);
    ta.focus();
    ta.setSelectionRange(state.errorPos, state.errorPos);
    ta.scrollTop = Math.max(0, (state.errorLine - 1) * editorLineHeight() - ta.clientHeight / 2);
  }

  /* 把待渲染的高亮立刻做掉（在转换渲染的同一轮里执行，避免两次全量重排） */
  function flushHighlight() {
    clearTimeout(hlTimer); hlTimer = null;
    if (!hlPending) return;
    hlPending = false;
    refreshHighlight(true);
  }

  function refreshHighlight(force = false) {
    const ta = $('jsonInput'), code = $('hlCode'), editor = $('jsonEditor');
    const text = ta.value;
    // 常见导出格式会把完整 JSON 压为单行；即使总量尚未到窗口化阈值，也不能整行建立高亮 DOM。
    const isLongSingleLine = text.length > HL_PLAIN_LINE_LIMIT && text.indexOf('\n') === -1;
    const errLine = state.error ? state.errorLine : null;
    if (!force && text === hlLast && errLine === hlErrLine) return;
    // 大文档：不要在粘贴时单独排一轮重排，标记为待渲染，交给紧随其后的转换统一做（少一次全量布局）
    if (!force && (text.length > HL_VIRTUAL_LIMIT || isLongSingleLine)) {
      hlPending = true;
      clearTimeout(hlTimer);
      hlTimer = setTimeout(flushHighlight, 600);   // 兜底：关掉自动转换时也能着色
      return;
    }
    if (text !== hlLast) foldedLines.clear();
    hlLast = text;
    hlErrLine = errLine;

    if (text.length > HL_VIRTUAL_LIMIT || isLongSingleLine) {
      vLines = text ? text.split('\n') : [''];
      vPlain = text.length > HL_PLAIN_LIMIT || vLines.some(line => line.length > HL_PLAIN_LINE_LIMIT);
      vColored = !vPlain;
      gutterRows = vLines.length;
      renderHighlightWindow();
      return;
    }
    vLines = null;   // 回到整篇渲染
    vPlain = false;

    const lines = text ? text.split('\n') : [''];
    const ranges = foldRanges(text);
    for (const start of [...foldedLines]) if (!ranges.has(start)) foldedLines.delete(start);

    const codeLines = [], gutterLines = [];
    for (let line = 0; line < lines.length;) {
      const range = ranges.get(line);
      const folded = !!range && foldedLines.has(line);
      const shown = folded ? lines[line].replace(/[ \t]+$/, '') + ' … ' + range.close : lines[line];
      codeLines.push(`<span class="code-line">${highlightJson(shown) || ' '}</span>`);
      const control = range
        ? `<button class="fold-toggle" data-fold-line="${line}" title="${folded ? '展开此层级' : '收起此层级'}" aria-label="${folded ? '展开' : '收起'}第 ${line + 1} 行">${folded ? '▸' : '▾'}</button>`
        : '<span class="fold-placeholder"></span>';
      gutterLines.push(`<div class="gutter-line${errLineClass(line + 1)}">${control}<span class="line-num">${line + 1}</span></div>`);
      line = folded ? range.end + 1 : line + 1;
    }
    code.innerHTML = codeLines.join('');
    $('gutterInner').innerHTML = gutterLines.join('');
    gutterRows = gutterLines.length;
    editor.classList.remove('is-plain');
    editor.classList.toggle('is-folded', foldedLines.size > 0);
    if (editor.classList.contains('is-folded')) syncGutter($('hl').scrollTop);
    else syncEditorOverlay();
  }

  function init() {
    // 高亮层与输入框滚动同步
    $('jsonInput').addEventListener('scroll', () => {
      syncEditorOverlay();
      if (vLines) scheduleHighlightWindow();   // 虚拟模式：滚动时重绘可视窗口
    });

    // 窗口尺寸变化后编辑器可视高度变化：几何缓存失效，虚拟模式重绘可视窗口
    window.addEventListener('resize', () => {
      editorBoxH = 0;
      if (vLines) scheduleHighlightWindow();
    });

    // JSON gutter：单层收起 / 展开，以及全量操作。
    $('gutter').addEventListener('click', e => {
      const btn = e.target.closest('.fold-toggle[data-fold-line]');
      if (!btn) return;
      const line = +btn.dataset.foldLine;
      if (foldedLines.has(line)) foldedLines.delete(line); else foldedLines.add(line);
      refreshHighlight(true);
    });
    $('btnFoldAll').addEventListener('click', () => {
      for (const line of foldRanges($('jsonInput').value).keys()) foldedLines.add(line);
      refreshHighlight(true);
    });
    $('btnUnfoldAll').addEventListener('click', () => {
      foldedLines.clear();
      refreshHighlight(true);
      $('jsonInput').focus();
    });
    $('hl').addEventListener('scroll', () => {
      if ($('jsonEditor').classList.contains('is-folded')) syncGutter($('hl').scrollTop);
    });
  }

  JT.editor = {
    init, HL_VIRTUAL_LIMIT, refreshHighlight, flushHighlight, jumpToError,
  };

})(window.JT = window.JT || {});
