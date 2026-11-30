/* 界面层共用的小件：按 id 取元素 / 提示条 / 复制到剪贴板。 */

(function (JT) {
  'use strict';

  const $ = id => document.getElementById(id);

  let toastTimer = null;

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }

  /* 优先用异步剪贴板 API；不可用或被拒绝时（file:// 下常见）退回到临时的 textarea + execCommand */
  function copyText(text, okMsg) {
    const fail = () => {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      // textarea 的 value 会规范化换行，剪贴板应使用原始文本。
      const writeClipboard = e => {
        if (!e.clipboardData) return;
        e.clipboardData.setData('text/plain', text);
        e.preventDefault();
      };
      document.addEventListener('copy', writeClipboard);
      // execCommand 失败时返回 false，并不会抛异常——必须看返回值，否则失败也提示"已复制"
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.removeEventListener('copy', writeClipboard);
      ta.remove();
      toast(ok ? okMsg : '复制失败，请手动复制');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => toast(okMsg), fail);
    } else fail();
  }

  JT.ui = {
    $, toast, copyText,
  };

})(window.JT = window.JT || {});
