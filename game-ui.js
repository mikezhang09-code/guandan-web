/* Shared table UI: game rules and AI stay inside their own page. */
(function (root) {
  let logs = [], toastTimer = null, closeOverlay = null;
  function log(text) {
    logs.unshift(text); logs = logs.slice(0, 9);
    const event = document.getElementById('eventLine'); if (event) event.textContent = text;
    const legacy = document.getElementById('log'); if (legacy) legacy.innerHTML = logs.join('<br>');
  }
  function toast(text, kind, ms) {
    const el = document.getElementById('toast'); if (!el) return;
    el.textContent = text; el.className = 'cg-toast show '+(kind||'');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'cg-toast '+(kind||''); }, ms||2000);
  }
  function showOverlay(title, body, cb, btn, cancelLbl, onCancel) {
    document.getElementById('ovTitle').textContent = title;
    document.getElementById('ovBody').innerHTML = body;
    const overlay = document.getElementById('overlay');
    const primary = document.getElementById('ovBtn'); primary.textContent = btn || '继续';
    const cancelButton = document.getElementById('ovCancel');
    const close = () => { overlay.style.display='none'; overlay.onclick=null; document.removeEventListener('keydown', onKey); closeOverlay=null; };
    if (closeOverlay) closeOverlay();          // 叠加弹窗: 先撤掉上一个的键盘监听
    overlay.style.display = 'flex'; closeOverlay = close;
    const cancel = () => { close(); if (onCancel) onCancel(); };
    const onKey = e => { if (e.key==='Escape' && cancelLbl) { e.preventDefault(); cancel(); } };
    primary.onclick = () => { close(); cb(); };
    if (cancelButton) {
      cancelButton.style.display = cancelLbl ? '' : 'none';
      if (cancelLbl) { cancelButton.textContent=cancelLbl; cancelButton.onclick=cancel; }
    }
    if (cancelLbl) { overlay.onclick=e=>{ if(e.target===overlay) cancel(); }; document.addEventListener('keydown', onKey); }
    setTimeout(()=>(cancelLbl&&cancelButton?cancelButton:primary).focus(),0);
  }
  function overlayOpen() { const overlay=document.getElementById('overlay'); return overlay && overlay.style.display==='flex'; }
  /* 不触发任何回调地收起弹窗(联机页: 别人已开下一局时, 收掉本机还停着的结算框) */
  function hideOverlay() { if (closeOverlay) closeOverlay(); }
  root.CardTableUI = {log, toast, showOverlay, hideOverlay, overlayOpen};
})(window);
