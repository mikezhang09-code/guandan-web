/* 对局反馈与战绩(两个游戏共用)。
   - 「⚑ 这手不对」: 把本局到目前为止的完整记录(发牌、每一步、你出牌时 AI 的建议)和当前局面导出成 JSON 文件,
     发给开发者做测试用例。记录只在内存里, 每局重新开始, 不上传任何地方。
   - 「📊 战绩」: 只在本机 localStorage 里记几个累计数字。 */
(function (root) {
  function stamp() {
    const d = new Date(), p = n => String(n).padStart(2, '0');
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }
  function download(prefix, obj) {
    const name = prefix + '-' + stamp() + '.json';
    const blob = new Blob([JSON.stringify(obj, null, 1)], {type: 'application/json'});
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
  root.GameLog = {download, loadStats, saveStats, clearStats, pct, table};
})(window);
