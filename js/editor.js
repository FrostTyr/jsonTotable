/* JSON 编辑器：零切分行索引 / 可视窗口虚拟高亮 / 行号栏 / 折叠 / 错误定位。 */
(function (JT) {
  'use strict';

  const HL_VIRTUAL_LIMIT = 10000, HL_VIRTUAL_LINES = 200, HL_PLAIN_LIMIT = 8000000, HL_PLAIN_LINE_LIMIT = 65536, OVERSCAN = 8;

  let ta, hl, code, editor, gutter, gutterInner, fold, unfold, banner;
  let hlTimer = null, hlLast = null, hlErrLine = null, hlPending = false, curIdx = null;
  let virtual = false, vFirst = 0, vEnd = 0, vPlain = false, vRaf = 0, lineH = 0, viewH = 0, lastDigits = 0;
  let linkedSource = null, linkedRange = null, linkedText = '', locateValue = null, pendingLink = false;
  const foldedLines = new Set();

  const getState = () => (JT.engine || JT.store).state;
  const errLineOf = () => (getState().error ? getState().errorLine : null);
  const $ = id => (JT.ui ? JT.ui.$(id) : document.getElementById(id));
  const isFolded = () => editor.classList.contains('is-folded');
  const usesHighlightWindow = text => text.length > HL_VIRTUAL_LIMIT;
  const lineHeight = () => lineH || (lineH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--lh-code')) || 21);
  const scheduleWindow = () => { if (!vRaf) vRaf = requestAnimationFrame(() => renderWindow(false)); };
  const bindDom = () => ta || ([ta, hl, code, editor, gutter, gutterInner, fold, unfold, banner] =
    ['jsonInput', 'hl', 'hlCode', 'jsonEditor', 'gutter', 'gutterInner', 'btnFoldAll', 'btnUnfoldAll', 'foldedBanner'].map($));

  function buildLineIndex(text) {
    let cap = 256, starts = new Int32Array(cap), count = 1, maxLineLen = 0, pos = 0;
    for (let nl; (nl = text.indexOf('\n', pos)) !== -1; pos = nl + 1) {
      if (nl - pos > maxLineLen) maxLineLen = nl - pos;
      if (count === cap) { const next = new Int32Array(cap <<= 1); next.set(starts); starts = next; }
      starts[count++] = nl + 1;
    }
    return { starts: starts.subarray(0, count), count, maxLineLen: Math.max(maxLineLen, text.length - pos) };
  }
  function foldRanges(text) {
    const ranges = new Map(), stack = [];
    let line = 0;
    for (const [tok] of text.matchAll(/"(?:\\.|[^"\\\n])*"|[{}\[\]\n]/g)) {
      if (tok === '\n') line++;
      else if (tok === '{' || tok === '[') stack.push([tok, line]);
      else if (tok[0] !== '"') {
        const top = stack.pop();
        if (top && top[0] === (tok === '}' ? '{' : '[') && top[1] < line) ranges.set(top[1], { end: line, close: tok });
      }
    }
    return ranges;
  }

  function syncOverlay(st, sl) {
    const top = vFirst * lineHeight() - st;
    if (!vPlain || linkedRange) {
      const codeTop = vPlain ? linkedRange.line * lineHeight() - st : top;
      code.style.transform = `translate(${-sl}px, ${codeTop}px)`;
    }
    gutterInner.style.transform = `translateY(${top}px)`;
  }
  function paintPlainLink() {
    code.replaceChildren();
    if (!linkedRange) return;
    // 纯文本下仅用目标行的前缀对齐背景标记，不对超长行做语法着色。
    const { line, from, to } = linkedRange;
    const lineEnd = line + 1 < curIdx.count ? curIdx.starts[line + 1] - 1 : hlLast.length;
    const marker = document.createElement('span');
    marker.className = 'j-source';
    marker.textContent = hlLast.slice(from, Math.min(to, lineEnd));
    code.append(hlLast.slice(curIdx.starts[line], from), marker);
  }
  function setFolded(folded) {
    if (folded === isFolded()) return;
    if (!folded) hl.scrollTop = hl.scrollLeft = 0;
    editor.classList.toggle('is-folded', folded);
    unfold.textContent = folded ? '展开后编辑' : '展开';
    unfold.classList.toggle('is-highlight', folded);
    if (banner) banner.hidden = !folded;
    if (folded) { hl.scrollTop = ta.scrollTop; hl.scrollLeft = ta.scrollLeft; }
  }
  function paintLines(first, end, ranges, errLine) {
    const hlJson = (JT.engine || JT.core).highlightJson, starts = curIdx.starts, total = curIdx.count;
    let codeHtml = '', gutterHtml = '';
    for (let i = first; i < end;) {
      const range = ranges?.get(i), folded = !!range && foldedLines.has(i);
      const linked = linkedRange?.line === i;
      if (!vPlain) {
        const raw = hlLast.slice(starts[i], i + 1 < total ? starts[i + 1] - 1 : hlLast.length);
        let html = hlJson(folded ? raw.replace(/[ \t]+$/, '') + ' … ' + range.close : raw);
        if (linked && !folded) {
          const from = linkedRange.from - starts[i], to = linkedRange.to - starts[i];
          html = hlJson(raw.slice(0, from)) + `<span class="j-source">${hlJson(raw.slice(from, to))}</span>` + hlJson(raw.slice(to));
        }
        codeHtml += `<span class="code-line">${html || ' '}</span>`;
      }
      const ctrl = range
        ? `<button class="fold-toggle" data-fold-line="${i}" title="${folded ? '展开' : '收起'}此层级" aria-label="${folded ? '展开' : '收起'}第 ${i + 1} 行">${folded ? '▸' : '▾'}</button>`
        : '<span class="fold-placeholder"></span>';
      gutterHtml += `<div class="gutter-line${errLine === i + 1 ? ' err' : ''}${linked ? ' source-linked' : ''}">${ctrl}<span class="line-num">${i + 1}</span></div>`;
      i = folded ? range.end + 1 : i + 1;
    }
    if (!vPlain) code.innerHTML = codeHtml;
    gutterInner.innerHTML = gutterHtml;
  }
  function renderWindow(force) {
    if (vRaf) { cancelAnimationFrame(vRaf); vRaf = 0; }
    if (!virtual) return;
    const lh = lineHeight(), total = curIdx.count, single = total === 1;
    const st = single ? 0 : ta.scrollTop, sl = ta.scrollLeft;
    const visCount = single ? 1 : Math.ceil((viewH || (viewH = ta.clientHeight || 600)) / lh);
    const visFirst = single ? 0 : Math.max(0, Math.min(Math.max(0, total - visCount), Math.floor(st / lh)));
    const visLast = Math.min(total, visFirst + visCount);
    if (!force && visFirst >= vFirst && visLast <= vEnd) return;
    vFirst = Math.max(0, Math.min(total - 1, visFirst - OVERSCAN)); vEnd = Math.min(total, visLast + OVERSCAN);
    paintLines(vFirst, vEnd, null, errLineOf());
    syncOverlay(st, sl);
  }

  function jumpToError() {
    const s = getState();
    if (!s.error || s.errorPos === null) return;
    foldedLines.clear(); refreshHighlight(true);
    ta.focus(); ta.setSelectionRange(s.errorPos, s.errorPos);
    ta.scrollTop = Math.max(0, (s.errorLine - 1) * lineHeight() - (viewH || ta.clientHeight || 600) / 2);
    virtual ? renderWindow(true) : syncOverlay(ta.scrollTop, ta.scrollLeft);
  }
  function revealLinkedValue() {
    if (!ta.clientHeight || !linkedRange) return;
    pendingLink = false;
    foldedLines.clear();
    refreshHighlight(true);
    if (!linkedRange) return;
    if (vPlain) ta.setSelectionRange(linkedRange.from, linkedRange.to);
    ta.scrollTop = Math.max(0, linkedRange.line * lineHeight() - ta.clientHeight / 2);
    if (virtual) renderWindow(true);
    else syncOverlay(ta.scrollTop, ta.scrollLeft);

    const selected = code.querySelector('.j-source');
    if (!selected) return;
    const value = selected.getBoundingClientRect(), field = ta.getBoundingClientRect();
    const left = gutter.getBoundingClientRect().right + 10, right = field.left + ta.clientWidth - 12;
    if (value.left < left || value.right > right) {
      ta.scrollLeft += value.left - left - (right - left) / 4;
      syncOverlay(ta.scrollTop, ta.scrollLeft);
    }
  }
  function clearLink() {
    if (!linkedRange) return;
    if (vPlain && ta.selectionStart === linkedRange.from && ta.selectionEnd === linkedRange.to) {
      ta.setSelectionRange(linkedRange.from, linkedRange.from);
    }
    linkedRange = null;
    pendingLink = false;
    if (ta.value === hlLast) refreshHighlight(true);
  }
  function linkValue(row, column, path) {
    const text = getState().sourceText;
    if (!text || ta.value !== text) { clearLink(); return false; }
    const source = getState().sources[getState().sourceIndex];
    if (text !== linkedText || linkedSource !== source || !locateValue) {
      linkedSource = source;
      linkedText = text;
      locateValue = JT.jsonSource.createLocator(text, source.path);
    }
    const range = locateValue(row, path, column);
    if (!range) { clearLink(); return false; }

    if (text !== hlLast) refreshHighlight(true);
    const starts = curIdx.starts;
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= range.from) lo = mid;
      else hi = mid;
    }
    linkedRange = { ...range, line: lo };
    pendingLink = true;
    revealLinkedValue();
    return true;
  }
  function resize() {
    if (JT.ui?.resizing || ta.style.contentVisibility) return;
    const h = ta.clientHeight || 0;
    if (!pendingLink && h === viewH) return;
    viewH = h;
    if (pendingLink) revealLinkedValue();
    else if (virtual) scheduleWindow();
  }
  function flushHighlight() {
    clearTimeout(hlTimer); hlTimer = null;
    if (hlPending) { hlPending = false; refreshHighlight(true); }
  }
  function refreshHighlight(force = false) {
    bindDom();
    const text = ta.value, errLine = errLineOf();
    if (!force && text === hlLast && errLine === hlErrLine) return;
    if (!force && usesHighlightWindow(text)) {
      hlPending = true; clearTimeout(hlTimer); hlTimer = setTimeout(flushHighlight, 600); return;
    }
    clearTimeout(hlTimer); hlTimer = null; hlPending = false;
    if (text !== hlLast) {
      foldedLines.clear();
      linkedRange = null; pendingLink = false;
      if (linkedText !== text) { linkedText = ''; linkedSource = null; locateValue = null; }
      curIdx = buildLineIndex(text);
    }
    hlLast = text; hlErrLine = errLine;
    const idx = curIdx, digits = Math.max(3, String(idx.count).length);
    if (digits !== lastDigits) editor.style.setProperty('--gutter-digits', lastDigits = digits);
    const useWindow = usesHighlightWindow(text) || idx.count > HL_VIRTUAL_LINES;
    fold.disabled = unfold.disabled = useWindow;
    fold.title = useWindow ? '大文档模式不支持折叠' : '收起全部可折叠层级';
    unfold.title = useWindow ? '大文档模式不支持折叠' : '展开全部层级';
    vPlain = useWindow && (text.length > HL_PLAIN_LIMIT || idx.maxLineLen > HL_PLAIN_LINE_LIMIT);
    editor.classList.toggle('is-plain', vPlain);
    if (vPlain) paintPlainLink();
    if (useWindow) { virtual = true; setFolded(false); return renderWindow(true); }
    if (vRaf) { cancelAnimationFrame(vRaf); vRaf = 0; }
    virtual = false; vFirst = vEnd = 0;
    const ranges = foldRanges(text);
    for (const k of foldedLines) if (!ranges.has(k)) foldedLines.delete(k);
    paintLines(0, idx.count, ranges, errLine);
    const folded = foldedLines.size > 0;
    if (folded) code.style.transform = '';
    setFolded(folded);
    folded ? (gutterInner.style.transform = `translateY(${-hl.scrollTop}px)`) : syncOverlay(ta.scrollTop, ta.scrollLeft);
  }

  function init() {
    bindDom();
    viewH = ta.clientHeight || 0;
    const unfoldAll = () => { foldedLines.clear(); refreshHighlight(true); ta.focus(); };
    const on = (el, ev, fn, opt) => el?.addEventListener(ev, fn, opt);
    on(ta, 'scroll', () => { if (!JT.ui?.resizing && !ta.style.contentVisibility && !isFolded()) { syncOverlay(ta.scrollTop, ta.scrollLeft); if (virtual) scheduleWindow(); } }, { passive: true });
    on(window, 'resize', resize);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(resize).observe(editor);
    on(gutter, 'click', e => {
      const btn = e.target.closest('.fold-toggle[data-fold-line]');
      if (!btn) return;
      const l = +btn.dataset.foldLine;
      foldedLines.has(l) ? foldedLines.delete(l) : foldedLines.add(l);
      refreshHighlight(true);
    });
    on(fold, 'click', () => {
      if (virtual || usesHighlightWindow(ta.value)) return;
      foldRanges(ta.value).forEach((_, l) => foldedLines.add(l));
      refreshHighlight(true);
    });
    for (const el of [unfold, $('btnBannerUnfold')]) on(el, 'click', unfoldAll);
    on(hl, 'click', () => { if (!window.getSelection?.()?.toString() && isFolded()) unfoldAll(); });
    on(hl, 'scroll', () => { if (isFolded()) gutterInner.style.transform = `translateY(${-hl.scrollTop}px)`; }, { passive: true });
  }

  JT.editor = { init, HL_VIRTUAL_LIMIT, usesHighlightWindow, buildLineIndex, refreshHighlight, flushHighlight, jumpToError, linkValue, clearLink, resize };
  if (typeof module !== 'undefined' && module.exports) module.exports = JT.editor;
})(typeof window !== 'undefined' ? (window.JT = window.JT || {}) : (globalThis.JT = globalThis.JT || {}));
