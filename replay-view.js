/* 牌局回看的牌桌视图(两个游戏、单机 / 联机 / replay.html 共用)。
   列表: 这台设备存下的牌局(gamelog.js), 联机时再加上本房间服务端保留的最近 20 局。
   回看: 四家围成一桌 —— 自己在下、对家在上、左右是对手, 中间是这一墩各家出的牌; 每家的手牌按花色 / 点数分组画成真牌。
   数据全部来自 replay.js 的 Replay.build(纯函数, 有测试); 这里只管画和交互。

   ReplayView.open({game, id, remote})   在当前页面上盖一层(游戏页用)
   ReplayView.mount(el, {game, id})      占满一个容器(replay.html 用)
     game:   'guandan' | 'shengji' | null(全部)
     id:     直接打开这一局
     remote: function(done) —— 联机页提供: 向服务端要本房间的牌局, 拿到后 done(records) */
(function (root) {
  'use strict';
  var R = root.Replay, G = root.GameLog;
  var SPOT = ['bottom', 'right', 'top', 'left'];          // 相对座位 0..3 → 桌上位置
  var REL = ['你', '右家', '对家', '左家'];
  var view = null;                                       // 同时只有一个回看

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]; }); }
  function h(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html !== undefined) e.innerHTML = html; return e; }

  function cardHtml(s, rec, cls) {
    var c = R.parse(s), red = c.joker ? c.joker === 'B' : c.suit === 'H' || c.suit === 'D', k = 'card mini' + (cls ? ' ' + cls : '') + (red ? ' red' : '');
    if (rec.game === 'shengji') { if (R.isTrump(c, rec)) k += ' tr'; if (!c.joker && (c.rank === 5 || c.rank === 10 || c.rank === 13)) k += ' pt'; }
    else if (!c.joker && c.rank === rec.level && c.suit === 'H') k += ' wild';
    var face = c.joker ? '<span class="r">' + (c.joker === 'B' ? '大' : '小') + '</span><span class="s">王</span>'
      : '<span class="r">' + R.rankText(c.rank) + '</span><span class="s">' + {S: '♠', H: '♥', C: '♣', D: '♦'}[c.suit] + '</span>';
    return '<span class="' + k + '" title="' + esc(R.cardText(s)) + '">' + face + '</span>';
  }
  function cardsHtml(list, rec, cls) { return list.map(function (s) { return cardHtml(s, rec, cls); }).join(''); }

  function create(host, opt, overlay) {
    var st = {stored: [], opened: [], remote: [], remoteState: opt.remote ? 'loading' : 'none',
      rec: null, frames: [], at: 0, timer: null, nameOf: null, confirmClear: false, confirmDelId: null};
    var wrap = h('div', 'rv-wrap' + (overlay ? ' rv-overlay' : ''));
    var sheet = h('div', 'rv-sheet'); sheet.setAttribute('role', overlay ? 'dialog' : 'region'); sheet.setAttribute('aria-label', '牌局回看');
    wrap.appendChild(sheet); host.appendChild(wrap);
    var statusTimer = null, noteTimer = null, pendingNote = null;

    function status(text, warn) {
      var el = sheet.querySelector('.rv-status'); if (!el) return;
      el.textContent = text; el.className = 'rv-status' + (warn ? ' warn' : '');
      clearTimeout(statusTimer); statusTimer = setTimeout(function () { el.textContent = ''; }, 3200);
    }
    function wanted(d) { return !opt.game || d.game === opt.game; }
    function loadStored() { st.stored = G.listDeals().filter(function (d) { return wanted(d) && R.normalize(d).length; }); }
    /* 打开的文件在前, 然后是本机的, 最后是本机还没有的房间牌局(同一局以本机的为准, 它可能带备注) */
    function deals() {
      var seen = {}, out = [];
      st.opened.concat(st.stored, st.remote).forEach(function (d) { if (!seen[d.id]) { seen[d.id] = 1; out.push(d); } });
      return out;
    }
    function isOpened(d) { return st.opened.indexOf(d) >= 0; }
    function isStored(d) { return !!d && st.stored.some(function (x) { return x.id === d.id; }); }
    function find(id) { return deals().filter(function (d) { return d.id === id; })[0] || null; }
    function delLabel(d, inDeal) {
      if (st.confirmDelId === d.id) return '确定删除？再点一次';
      return inDeal ? '删除本局' : '删除';
    }

    /* ---------------- 列表 ---------------- */
    function showList() {
      stop(); flushNote(); st.rec = null;
      var list = deals(), scope = opt.game ? (opt.game === 'guandan' ? '掼蛋' : '升级') : '全部游戏';
      var rows = list.map(function (d) {
        var sum = R.summary(d), tags = [sum.when, sum.source];
        if (isOpened(d)) tags.push('打开的文件');
        else if (!isStored(d)) tags.push('本房间');
        if (d.notes && Object.keys(d.notes).length) tags.push('有备注');
        if (d.reportNote) tags.push('反馈');
        return '<li><div class="rv-li-text"><b>' + esc(opt.game ? sum.result : sum.title) + '</b><small>' + esc(tags.filter(Boolean).join(' · ') + (opt.game ? ' · 打 ' + R.rankText(d.level) : '')) + '</small></div>' +
          '<div class="rv-li-actions"><button type="button" data-act="open" data-id="' + esc(d.id) + '">回看</button>' +
          '<button type="button" class="ghost" data-act="json" data-id="' + esc(d.id) + '">JSON</button>' +
          '<button type="button" class="ghost" data-act="md" data-id="' + esc(d.id) + '">文字版</button>' +
          (isStored(d) || isOpened(d) ? '<button type="button" class="ghost" data-act="del" data-id="' + esc(d.id) + '">' + delLabel(d, false) + '</button>' : '') + '</div></li>';
      }).join('');
      var empty = '<p class="rv-empty">' + (st.remoteState === 'loading' ? '正在取本房间的牌局…<br>' : '') +
        '这台设备上还没有打完的' + (opt.game ? scope : '') + '牌局。<br>打完一局会自动存在这里，也可以打开之前下载的文件。</p>';
      sheet.innerHTML =
        '<div class="rv-head"><div><p class="rv-eyebrow">' + esc(opt.remote ? '本机最近的牌局，加上本房间最近 20 局' : '这台设备上最近的牌局') + '</p><h2>' + esc(opt.game ? scope + ' · 牌局回看' : '牌局回看') + '</h2></div>' +
        (overlay ? '<button type="button" class="rv-x ghost" data-act="close" aria-label="关闭">✕</button>' : '') + '</div>' +
        (list.length ? '<ul class="rv-list">' + rows + '</ul>' : empty) +
        (st.remoteState === 'failed' ? '<p class="rv-note-line">本房间的牌局没取到（可能断线了），先显示本机存的。</p>' : '') +
        '<div class="rv-actions">' +
          (st.stored.length ? '<button type="button" class="ghost" data-act="all">⬇ 下载全部</button>' : '') +
          '<label class="rv-file ghost">📂 打开文件<input type="file" accept=".json,application/json"></label>' +
          (st.stored.length ? '<button type="button" class="ghost" data-act="clear">' + (st.confirmClear ? '确定清空？再点一次' : '清空记录') + '</button>' : '') +
          (overlay ? '<button type="button" data-act="close">返回牌桌</button>' : '') +
        '</div><p class="rv-status" aria-live="polite"></p>';
    }

    /* ---------------- 一局 ---------------- */
    function openDeal(d, at) {
      stop(); flushNote();
      st.nameOf = R.nameFor(d);
      try { st.frames = R.build(d, st.nameOf); }
      catch (e) { showList(); status('这局记录打不开：' + e.message, true); return; }
      st.rec = d; st.confirmClear = false; st.confirmDelId = null;
      var sum = R.summary(d), meta = '打 ' + R.rankText(d.level);
      if (d.game === 'shengji') meta += ' · 主 ' + R.trumpText(d.trump) + (d.declarerSeat >= 0 ? ' · ' + st.nameOf(d.declarerSeat) + ' 坐庄' : '');
      if (d.reportNote) meta += ' · 反馈：' + d.reportNote;
      sheet.innerHTML =
        '<div class="rv-head"><div><p class="rv-eyebrow">' + esc(sum.game + ' · ' + sum.when + (sum.source ? ' · ' + sum.source : '')) + '</p><h2>' + esc(sum.result) + '</h2><p class="rv-meta">' + esc(meta) + '</p></div>' +
        (overlay ? '<button type="button" class="rv-x ghost" data-act="close" aria-label="关闭">✕</button>' : '') + '</div>' +
        '<div class="rv-controls">' +
          '<button type="button" class="ghost" data-act="first" aria-label="回到开头">⏮</button>' +
          '<button type="button" class="ghost" data-act="prev" aria-label="上一步">◀</button>' +
          '<div class="rv-step" aria-live="polite"><b></b><span></span></div>' +
          '<button type="button" class="ghost" data-act="next" aria-label="下一步">▶</button>' +
          '<button type="button" class="ghost" data-act="last" aria-label="跳到最后">⏭</button>' +
        '</div>' +
        '<input class="rv-slider" type="range" min="0" max="' + (st.frames.length - 1) + '" value="0" aria-label="进度">' +
        '<div class="rv-table">' +
          SPOT.map(function (p) { return '<div class="rv-seat rv-' + p + '"></div>'; }).join('') +
          '<div class="rv-mid">' + SPOT.map(function (p) { return '<div class="rv-pile rv-' + p + '"></div>'; }).join('') + '<div class="rv-center"></div></div>' +
        '</div>' +
        '<div class="rv-ai"></div>' +
        '<div class="rv-row">' +
          '<button type="button" data-act="play">▶ 自动播放</button>' +
          '<button type="button" class="ghost" data-act="diff"' + (st.frames.some(function (f) { return f.diff; }) ? '' : ' disabled') + '>下一处和电脑不同</button>' +
        '</div>' +
        '<input class="rv-note" maxlength="300" placeholder="这一步的备注，例如：这里不该拆对子（会存进下载的文件）" aria-label="这一步的备注">' +
        '<details class="rv-log"><summary>出牌记录（点一行跳过去）</summary><div class="rv-log-body"></div></details>' +
        '<div class="rv-actions">' +
          '<button type="button" class="ghost" data-act="json" data-id="' + esc(d.id) + '">⬇ JSON</button>' +
          '<button type="button" class="ghost" data-act="md" data-id="' + esc(d.id) + '">⬇ 文字版</button>' +
          (isStored(d) || isOpened(d) ? '<button type="button" class="ghost" data-act="del" data-id="' + esc(d.id) + '">' + delLabel(d, true) + '</button>' : '') +
          '<button type="button" class="ghost" data-act="list">‹ 全部牌局</button>' +
          (overlay ? '<button type="button" data-act="close">返回牌桌</button>' : '') +
        '</div><p class="rv-status" aria-live="polite"></p>';
      renderLog();
      show(at || 0);
    }

    function renderLog() {
      var body = sheet.querySelector('.rv-log-body'), rec = st.rec, nameOf = st.nameOf;
      body.innerHTML = R.rounds(st.frames).map(function (r) {
        var head = '<p class="rv-log-head">第 ' + r.trick + (rec.game === 'guandan' ? ' 轮' : ' 墩') +
          (r.won ? ' · ' + esc(nameOf(r.won.seat)) + ' 赢' + (r.won.points ? '，' + r.won.points + ' 分' : '') : '') + '</p>';
        var notes = r.notes.map(function (n) { return '<button type="button" class="rv-log-line warn" data-frame="' + n.frame + '">' + esc(n.text) + '</button>'; }).join('');
        return head + notes + r.plays.map(function (p) {
          return '<button type="button" class="rv-log-line' + (p.diff ? ' diff' : '') + '" data-frame="' + p.frame + '"><b>' + esc(nameOf(p.seat)) + '</b>' +
            (p.play === 'pass' ? '<i>不出</i>' : cardsHtml(p.play, rec)) + (p.type ? '<i>' + esc(p.type) + '</i>' : '') + '</button>';
        }).join('');
      }).join('');
    }

    function seatHtml(f, s) {
      var rec = st.rec, k = (s - (rec.me || 0) + 4) % 4, tags = [];
      if (k === 2) tags.push('队友');
      if (rec.game === 'shengji' && s === rec.declarerSeat) tags.push('庄家');
      var place = f.out ? f.out.indexOf(s) : -1;
      if (place >= 0) tags.push(['头游', '二游', '三游', '末游'][place]);
      var hand = f.hands[s];
      var cards = hand.length ? R.groups(hand, rec).map(function (g) { return '<span class="rv-grp">' + cardsHtml(g, rec) + '</span>'; }).join('')
        : '<span class="rv-done">' + (place >= 0 ? '出完了' : '没牌了') + '</span>';
      return '<div class="rv-name"><b>' + esc(st.nameOf(s)) + '</b>' + (k ? '<span class="rv-rel">' + REL[k] + '</span>' : '') +
        tags.map(function (t) { return '<span class="rv-tag">' + t + '</span>'; }).join('') +
        '<span class="rv-cnt">' + hand.length + ' 张</span></div><div class="rv-hand">' + cards + '</div>';
    }

    function show(i) {
      if (!st.rec) return;
      var rec = st.rec, frames = st.frames;
      st.at = Math.max(0, Math.min(frames.length - 1, i));
      var f = frames[st.at], me = rec.me || 0;
      sheet.querySelector('.rv-slider').value = st.at;
      var step = sheet.querySelector('.rv-step');
      step.querySelector('b').textContent = f.text;
      step.querySelector('span').textContent = '第 ' + st.at + ' / ' + (frames.length - 1) + ' 步' +
        (f.trick ? ' · 第 ' + f.trick + (rec.game === 'guandan' ? ' 轮' : ' 墩') : '') + (f.points !== null && f.points !== undefined ? ' · 闲家 ' + f.points + ' 分' : '');
      for (var s = 0; s < 4; s++) {
        var spot = SPOT[(s - me + 4) % 4];
        var seat = sheet.querySelector('.rv-seat.rv-' + spot);
        seat.innerHTML = seatHtml(f, s);
        seat.classList.toggle('on', s === f.seat);
        var pile = sheet.querySelector('.rv-pile.rv-' + spot), t = f.table[s];
        pile.classList.toggle('on', s === f.seat);
        pile.classList.toggle('won', !!f.won && f.won.seat === s);
        pile.innerHTML = t === 'pass' ? '<span class="rv-pass">不出</span>' : t ? cardsHtml(t, rec) : '';
      }
      var center = sheet.querySelector('.rv-center');
      center.innerHTML = f.kind === 'start' ? '发牌' : f.kind === 'tribute' ? '进贡' : f.kind === 'bury' ? '埋底' : f.kind === 'end' ? '结束' :
        f.trick ? '第 ' + f.trick + (rec.game === 'guandan' ? ' 轮' : ' 墩') + (f.won ? '<small>' + esc(st.nameOf(f.won.seat)) + ' 赢' + (f.won.points ? ' +' + f.won.points : '') + '</small>' : '') : '';
      var ai = sheet.querySelector('.rv-ai');
      ai.className = 'rv-ai' + (f.diff ? ' diff' : '');
      ai.textContent = f.ai ? (f.diff ? '电脑在这里会出：' + f.ai : '和电脑的选择一样') : '';
      sheet.querySelector('.rv-note').value = (rec.notes && rec.notes[st.at]) || '';
      sheet.querySelector('[data-act="first"]').disabled = sheet.querySelector('[data-act="prev"]').disabled = st.at === 0;
      sheet.querySelector('[data-act="next"]').disabled = sheet.querySelector('[data-act="last"]').disabled = st.at === frames.length - 1;
      var lines = sheet.querySelectorAll('.rv-log-line');
      for (var n = 0; n < lines.length; n++) lines[n].classList.toggle('on', +lines[n].getAttribute('data-frame') === st.at);
    }
    function stop() { clearInterval(st.timer); st.timer = null; var b = sheet.querySelector('[data-act="play"]'); if (b) b.textContent = '▶ 自动播放'; }
    function go(i) { stop(); flushNote(); resetDelConfirm(); show(i); }
    function resetDelConfirm() {
      if (!st.confirmDelId) return;
      var id = st.confirmDelId; st.confirmDelId = null;
      var btns = sheet.querySelectorAll('button[data-act="del"]');
      for (var i = 0; i < btns.length; i++) {
        if (btns[i].getAttribute('data-id') === id) btns[i].textContent = st.rec ? '删除本局' : '删除';
      }
    }
    function syncDealDelBtn() {
      if (!st.rec || (!isStored(st.rec) && !isOpened(st.rec))) return;
      var actions = sheet.querySelector('.rv-actions');
      if (!actions || actions.querySelector('button[data-act="del"]')) return;
      var listBtn = actions.querySelector('button[data-act="list"]');
      var btn = h('button', 'ghost', delLabel(st.rec, true));
      btn.type = 'button'; btn.setAttribute('data-act', 'del'); btn.setAttribute('data-id', st.rec.id);
      actions.insertBefore(btn, listBtn || null);
    }
    function flushNote() {
      if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
      if (!pendingNote) return;
      var p = pendingNote; pendingNote = null;
      var rec = p.rec, v = p.value;
      var notes = Object.assign({}, rec.notes);
      if ((notes[p.at] || '') === v) return;
      if (v) notes[p.at] = v; else delete notes[p.at];
      rec.notes = notes;
      if (isOpened(rec)) return;                              // 打开的文件: 只在下载时带上
      if (!G.saveDeal(rec)) { status('备注没能存到本机，请直接下载本局', true); return; }
      if (!isStored(rec)) { loadStored(); syncDealDelBtn(); } // 房间的牌局加了备注 → 存进本机并显示删除按钮
    }
    function saveNote(v, immediate) {
      var rec = st.rec; if (!rec) return;
      pendingNote = {rec: rec, at: st.at, value: v.trim()};
      if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
      if (immediate) flushNote();
      else noteTimer = setTimeout(flushNote, 300);
    }
    function download(d, md) {
      flushNote();
      try { status('已下载 ' + (md ? G.downloadText(d, R.markdown(d, R.nameFor(d))) : G.downloadDeal(d))); }
      catch (e) { status('下载失败：' + e.message, true); }
    }
    function remove(d, btn) {
      if (st.confirmDelId !== d.id) {
        st.confirmDelId = d.id;
        btn.textContent = '确定删除？再点一次';
        return;
      }
      st.confirmDelId = null;
      if (pendingNote && pendingNote.rec === d) { clearTimeout(noteTimer); noteTimer = null; pendingNote = null; }
      var i = st.opened.indexOf(d);
      if (i >= 0) st.opened.splice(i, 1); else G.removeDeal(d.id);
      loadStored(); showList();
    }

    /* ---------------- 事件 ---------------- */
    sheet.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b || b.disabled) return;
      var act = b.getAttribute('data-act'), d = b.getAttribute('data-id') ? find(b.getAttribute('data-id')) : null;
      if (b.hasAttribute('data-frame')) { go(+b.getAttribute('data-frame')); return; }
      if (act !== 'clear') st.confirmClear = false;
      if (act !== 'del' || (d && st.confirmDelId && st.confirmDelId !== d.id)) resetDelConfirm();
      switch (act) {
        case 'close': close(); break;
        case 'open': if (d) openDeal(d); break;
        case 'list': showList(); break;
        case 'json': if (d) download(d, false); break;
        case 'md': if (d) download(d, true); break;
        case 'del': if (d) remove(d, b); break;
        case 'all': flushNote(); status('已下载 ' + st.stored.length + ' 局：' + G.downloadDeals(st.stored)); break;
        case 'clear':
          if (!st.confirmClear) { st.confirmClear = true; showList(); break; }
          st.confirmClear = false; G.clearDeals(); st.opened = []; loadStored(); showList(); break;
        case 'first': go(0); break;
        case 'prev': go(st.at - 1); break;
        case 'next': go(st.at + 1); break;
        case 'last': go(st.frames.length - 1); break;
        case 'play':
          if (st.timer) { stop(); break; }
          if (st.at === st.frames.length - 1) show(0);
          b.textContent = '⏸ 暂停';
          st.timer = setInterval(function () { if (st.at >= st.frames.length - 1) stop(); else show(st.at + 1); }, 1100);
          break;
        case 'diff': {
          var at = st.at, next = -1;
          st.frames.some(function (f, n) { if (n > at && f.diff) { next = n; return true; } return false; });
          if (next < 0) st.frames.some(function (f, n) { if (f.diff) { next = n; return true; } return false; });   // 到底了从头找
          if (next >= 0) go(next);
          break;
        }
      }
    });
    sheet.addEventListener('input', function (e) {
      if (e.target.classList.contains('rv-slider')) go(+e.target.value);
      else if (e.target.classList.contains('rv-note')) saveNote(e.target.value, false);
    });
    sheet.addEventListener('change', function (e) {
      if (e.target.classList.contains('rv-note')) { saveNote(e.target.value, true); return; }
      if (e.target.type !== 'file') return;
      var file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      file.text().then(function (t) {
        var got = R.normalize(JSON.parse(t)).filter(wanted);
        if (!got.length) throw new Error('empty');
        got.forEach(function (d, i) { d.id = 'file-' + Date.now() + '-' + i; });
        st.opened = got.concat(st.opened);
        if (got.length === 1) openDeal(got[0]); else { showList(); status('已打开 ' + got.length + ' 局'); }
      }).catch(function () { status(opt.game ? '这个文件里没有' + (opt.game === 'guandan' ? '掼蛋' : '升级') + '的牌局记录' : '这个文件不是牌局记录', true); });
    });
    function onKey(e) {
      if (/INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range') { if (e.key === 'Escape') e.target.blur(); return; }
      if (e.key === 'Escape' && overlay) { close(); e.preventDefault(); return; }
      if (!st.rec || e.target.type === 'range') return;
      if (e.key === 'ArrowRight') { go(st.at + 1); e.preventDefault(); }
      else if (e.key === 'ArrowLeft') { go(st.at - 1); e.preventDefault(); }
    }
    document.addEventListener('keydown', onKey);
    function close() {
      stop(); flushNote(); document.removeEventListener('keydown', onKey);
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      if (view === api) view = null;
      if (opt.onClose) opt.onClose();
    }

    var api = {
      close: close,
      select: function (id) { var d = find(id); if (d) openDeal(d); else showList(); },
      reload: function (id) { loadStored(); if (id) api.select(id); else if (!st.rec) showList(); }
    };
    loadStored();
    var first = opt.id ? find(opt.id) : null;
    if (first) openDeal(first); else showList();
    if (opt.remote) {
      var settled = false, timer = setTimeout(function () { finish(null); }, 9000);
      var finish = function (records) {
        if (settled) return; settled = true; clearTimeout(timer);
        st.remote = (records || []).filter(function (d) { return d && d.id && wanted(d) && R.normalize(d).length; });
        st.remoteState = records ? 'done' : 'failed';
        if (!st.rec) { var d = opt.id ? find(opt.id) : null; if (d) openDeal(d); else showList(); }
      };
      try { opt.remote(finish); } catch (e) { finish(null); }
    }
    if (overlay) { var x = sheet.querySelector('[data-act="close"]'); if (x) x.focus(); }
    return api;
  }

  root.ReplayView = {
    open: function (opt) {
      if (view) view.close();
      view = create(document.getElementById('board') || document.body, opt || {}, true);
      return view;
    },
    mount: function (el, opt) { return create(el, opt || {}, false); },
    isOpen: function () { return !!view; }
  };
})(window);
