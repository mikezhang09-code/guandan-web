/* 对局反馈与战绩(两个游戏共用)。
   - 「⚑ 这手不对」: 把本局到目前为止的完整记录(发牌、每一步、你出牌时 AI 的建议)和当前局面导出成 JSON 文件,
     发给开发者做测试用例。不上传任何地方。
   - 牌局历史: 每局打完自动存进本机 localStorage(最近 DEALS_MAX 局), 供牌局回看(replay-view.js, 游戏页里的 🎞 和 replay.html)
     查看和下载(JSON 或文字版); 不上传任何地方。
   - 「📊 战绩」: 只在本机 localStorage 里记几个累计数字。 */
(function (root) {
  function stamp() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  function download(prefix, obj) { return saveFile(prefix + '-' + stamp() + '.json', JSON.stringify(obj, null, 1), 'application/json'); }
  function saveFile(name, text, type) {
    const blob = new Blob([text], {type: type + ';charset=utf-8'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    return name;
  }
  function loadStats(key, def) {
    try { const v = JSON.parse(localStorage.getItem(key)); if (v && typeof v === 'object' && !Array.isArray(v)) return Object.assign({}, def, v); } catch (e) {}
    return Object.assign({}, def, {since: new Date().toISOString().slice(0, 10)});
  }
  function saveStats(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) {} }
  function clearStats(key) { try { localStorage.removeItem(key); } catch (e) {} }
  const pct = (a, b) => b ? Math.round(100 * a / b) + '%' : '—';
  function table(rows) {
    return '<table class="cg-stats-table" style="margin:6px auto;border-collapse:collapse;text-align:left">' +
      rows.map(r => `<tr><td style="padding:3px 14px 3px 0;opacity:.75">${r[0]}</td><td style="padding:3px 0"><b>${r[1]}</b></td></tr>`).join('') +
      '</table>';
  }
  /* ---- 牌局历史 ---- */
  const DEALS_KEY = 'deal_history_v1', DEALS_MAX = 100;
  let latest = null;                        // 本页最近存下的一局(存储被禁用时也还能下载)
  function listDeals() {                    // 新的在前
    try { const v = JSON.parse(localStorage.getItem(DEALS_KEY)); return Array.isArray(v) ? v.filter(d => d && d.id) : []; } catch (e) { return []; }
  }
  function writeDeals(list) {
    for (let a = list.slice(0, DEALS_MAX); ; a = a.slice(0, Math.floor(a.length * .7))) {   // 存满了就丢最旧的
      try { localStorage.setItem(DEALS_KEY, JSON.stringify(a)); return a.length > 0 || !list.length; } catch (e) { if (!a.length) return false; }
    }
  }
  /* 同一 id 再存一次(联机重连、改备注)是覆盖; 已写的备注保留 */
  function saveDeal(rec) {
    const r = Object.assign({format: 2, endedAt: new Date().toISOString()}, rec);
    delete r._sug;
    r.id = r.id || r.game + '-' + r.startedAt;
    const list = listDeals(), i = list.findIndex(d => d.id === r.id);
    if (i >= 0) { if (list[i].notes && !r.notes) r.notes = list[i].notes; list[i] = r; } else list.unshift(r);
    latest = r;
    return writeDeals(list);
  }
  const removeDeal = id => writeDeals(listDeals().filter(d => d.id !== id));
  const clearDeals = () => { try { localStorage.removeItem(DEALS_KEY); } catch (e) {} };
  const downloadDeal = rec => download(rec.game + '-deal', rec);
  /* 文字版(Markdown, 由 Replay.markdown 生成), 文件名带上这局开始的时间 */
  function downloadText(rec, text) {
    const t = new Date(rec.startedAt), p = n => String(n).padStart(2, '0');
    const when = isNaN(t) ? stamp() : t.getFullYear() + p(t.getMonth() + 1) + p(t.getDate()) + '-' + p(t.getHours()) + p(t.getMinutes());
    return saveFile(rec.game + '-deal-' + when + '.md', text, 'text/markdown');
  }
  const downloadDeals = list => download('deals-' + list.length, {format: 2, kind: 'deals', exportedAt: new Date().toISOString(), deals: list});
  /* 结算弹窗里的按钮; base 是 replay.html 的相对路径前缀(页面没加载 replay-view.js 时退回新标签页) */
  function dealActions(base) {
    return '<div class="deal-actions"><button type="button" class="ghost" onclick="GameLog.openLatest(\'' + (base || '') + '\')">🎞 回看本局</button>' +
      '<button type="button" class="ghost" onclick="GameLog.downloadLatest(false)">⬇ JSON</button>' +
      '<button type="button" class="ghost" onclick="GameLog.downloadLatest(true)">⬇ 文字版</button></div>';
  }
  const notReady = () => { const ui = root.CardTableUI; if (ui) ui.toast('本局记录还没准备好，稍等一下再点', 'info', 1800); };
  function openLatest(base) {
    if (!latest) { notReady(); return; }
    if (root.ReplayView) root.ReplayView.open({game: latest.game, id: latest.id, remote: root.GameLog.remote || null});
    else root.open(base + 'replay.html#' + encodeURIComponent(latest.id), '_blank');
  }
  function downloadLatest(text) {
    if (!latest) { notReady(); return; }
    if (text && root.Replay) downloadText(latest, root.Replay.markdown(latest));
    else downloadDeal(latest);
  }
  const forgetLatest = () => { latest = null; };
  root.GameLog = {download, loadStats, saveStats, clearStats, pct, table,
    listDeals, saveDeal, removeDeal, clearDeals, downloadDeal, downloadDeals, downloadText, dealActions, openLatest, downloadLatest, forgetLatest};
})(window);
