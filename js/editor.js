/* JSON 编辑器：语法高亮 / 行号 / 折叠 / 大文档只渲染可视窗口。 */

(function (JT) {
  'use strict';

  const { highlightJson } = JT.core;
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
  let vFirst = 0;         // 当前窗口首行（从 0 开始）
  let vPlain = false;     // 虚拟模式下交给 textarea 原生绘制，不构建高亮层
  const foldedLines = new Set();

  function usesHighlightWindow(text) {
    if (text.length > HL_VIRTUAL_LIMIT) return true;
    let start = 0;
    while (text.length - start > HL_PLAIN_LINE_LIMIT) {
      const end = text.indexOf('\n', start);
      if (end === -1 || end - start > HL_PLAIN_LINE_LIMIT) return true;
      start = end + 1;
    }
    return false;
  }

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

  function positionGutter(top) {
    $('gutterInner').style.transform = `translateY(${top}px)`;
  }

  /* 输入框决定两个覆盖层的位置。直接平移可避免横向滚动条或虚拟窗口内容
     改变高亮层的最大滚动距离，导致行号、高亮与光标错开。 */
  function syncEditorOverlay() {
    const ta = $('jsonInput');
    const top = (vFirst ? vFirst * editorLineHeight() : 0) - ta.scrollTop;
    $('hlCode').style.transform = `translate(${-ta.scrollLeft}px, ${top}px)`;
    positionGutter(top);
  }

  function setFolded(isFolded) {
    const editor = $('jsonEditor'), hl = $('hl');
    const wasFolded = editor.classList.contains('is-folded');
    if (isFolded === wasFolded) return;
    if (!isFolded) {
      hl.scrollTop = 0;
      hl.scrollLeft = 0;
    }
    editor.classList.toggle('is-folded', isFolded);
    const unfold = $('btnUnfoldAll');
    unfold.textContent = isFolded ? '展开后编辑' : '展开';
    unfold.classList.toggle('is-highlight', isFolded);
    const banner = $('foldedBanner');
    if (banner) banner.hidden = !isFolded;
    if (isFolded) {
      const ta = $('jsonInput');
      hl.scrollTop = ta.scrollTop;
      hl.scrollLeft = ta.scrollLeft;
    }
  }

  function updateFoldButtons(useWindow) {
    const fold = $('btnFoldAll'), unfold = $('btnUnfoldAll');
    const reason = '大文档模式不支持折叠';
    fold.disabled = unfold.disabled = useWindow;
    fold.title = useWindow ? reason : '收起全部可折叠层级';
    unfold.title = useWindow ? reason : '展开全部层级';
  }

  /* 大文档走「只渲染可视窗口」：整篇着色会产生数万个 span，让滚动与输入都卡；
     窗口渲染把 DOM 恒定在几百个节点，文档再大也能正常着色与显示行号。
     代价是该模式下不做折叠（几万行文档里折叠的收益也最小）。 */
  /* 行高缓存：getComputedStyle 在有大文档时很贵（实测 0.2ms → 29.6ms），只在首次读取 */
  let editorLineH = 0;
  function editorLineHeight() {
    if (!editorLineH) {
      const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--editor-line-height'));
      editorLineH = v > 0 ? v : 21;
    }
    return editorLineH;
  }

  function renderHighlightWindow() {
    if (vTimer !== null) { clearTimeout(vTimer); vTimer = null; }
    if (!vLines) return;
    const ta = $('jsonInput');
    const lh = editorLineHeight();
    const total = vLines.length;
    vFirst = Math.max(0, Math.min(total - 1, Math.floor(ta.scrollTop / lh) - 6));
    const count = Math.ceil((ta.clientHeight || 600) / lh) + 12;
    const end = Math.min(total, vFirst + count);

    const codeLines = [], gutterLines = [];
    for (let i = vFirst; i < end; i++) {
      if (!vPlain) codeLines.push(`<span class="code-line">${highlightJson(vLines[i]) || ' '}</span>`);
      gutterLines.push(`<div class="gutter-line${errLineClass(i + 1)}"><span class="fold-placeholder"></span><span class="line-num">${i + 1}</span></div>`);
    }
    $('hlCode').innerHTML = codeLines.join('');
    $('gutterInner').innerHTML = gutterLines.join('');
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
    if (vLines) renderHighlightWindow();
    else syncEditorOverlay();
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
    const errLine = state.error ? state.errorLine : null;
    if (!force && text === hlLast && errLine === hlErrLine) return;
    const useWindow = usesHighlightWindow(text);
    // 大文档：不要在粘贴时单独排一轮重排，标记为待渲染，交给紧随其后的转换统一做（少一次全量布局）
    if (!force && useWindow) {
      hlPending = true;
      clearTimeout(hlTimer);
      hlTimer = setTimeout(flushHighlight, 600);   // 兜底：关掉自动转换时也能着色
      return;
    }
    clearTimeout(hlTimer); hlTimer = null;
    hlPending = false;
    if (text !== hlLast) foldedLines.clear();
    hlLast = text;
    hlErrLine = errLine;

    const lines = text.split('\n');
    // 以全文最大行号预留宽度，避免滚动和折叠时文字起点变化。
    editor.style.setProperty('--gutter-digits', Math.max(3, String(lines.length).length));
    updateFoldButtons(useWindow);
    if (useWindow) {
      vLines = lines;
      vPlain = text.length > HL_PLAIN_LIMIT || vLines.some(line => line.length > HL_PLAIN_LINE_LIMIT);
      setFolded(false);
      editor.classList.toggle('is-plain', vPlain);
      renderHighlightWindow();
      return;
    }
    vLines = null;   // 回到整篇渲染
    vFirst = 0;
    vPlain = false;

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
    const isFolded = foldedLines.size > 0;
    editor.classList.remove('is-plain');
    if (isFolded) code.style.transform = '';
    setFolded(isFolded);
    if (isFolded) {
      positionGutter(-$('hl').scrollTop);
    } else {
      syncEditorOverlay();
    }
  }

  function unfoldForEditing() {
    foldedLines.clear();
    refreshHighlight(true);
    $('jsonInput').focus();
  }

  function init() {
    // 高亮层与输入框滚动同步
    $('jsonInput').addEventListener('scroll', () => {
      if ($('jsonEditor').classList.contains('is-folded')) return;
      syncEditorOverlay();
      if (vLines) scheduleHighlightWindow();   // 虚拟模式：滚动时重绘可视窗口
    });

    // 窗口尺寸变化后重新计算可视行。
    window.addEventListener('resize', () => {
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
      const text = $('jsonInput').value;
      if (usesHighlightWindow(text)) return;
      for (const line of foldRanges(text).keys()) foldedLines.add(line);
      refreshHighlight(true);
    });
    $('btnUnfoldAll').addEventListener('click', unfoldForEditing);
    $('btnBannerUnfold')?.addEventListener('click', unfoldForEditing);
    $('hl').addEventListener('click', () => {
      if (window.getSelection?.()?.toString()) return;
      if ($('jsonEditor').classList.contains('is-folded')) unfoldForEditing();
    });
    $('hl').addEventListener('scroll', () => {
      if ($('jsonEditor').classList.contains('is-folded')) positionGutter(-$('hl').scrollTop);
    });
  }

  JT.editor = {
    init, HL_VIRTUAL_LIMIT, usesHighlightWindow, refreshHighlight, flushHighlight, jumpToError,
  };

})(window.JT = window.JT || {});
