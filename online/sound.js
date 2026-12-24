/* 联机配音 —— 与单机页共用 sfx.js / voices.js 的音频资源。
   - voices/<seat>/<phrase>.mp3 是百度 TTS 预生成的真人语音(tools/gen_voices.py 生成, 4 个座位 4 种音色),
     与单机版 Sound.speak 完全同一批文件; 播放时按 1.35 倍速, 与牌局节奏一致。
   - 这里刻意不做 speechSynthesis 回退: 浏览器合成音就是那种"机器人配音"。资源缺失时宁可静音。
   - 服务端只推脱敏状态(viewFor), 不推事件流; 本模块用前后两帧 view 差分还原该播哪句,
     再交给 sfx.js(牌声)与 mp3(人声)。diffEvents 是纯函数, 便于离线测试。
   - 座位一律用服务端的绝对 seat(0..3), 这样四个客户端听到同一个角色始终是同一个音色。 */
(function (root) {
  'use strict';

  var SUIT_NAME = {S:'黑桃', H:'红桃', C:'梅花', D:'方块', NT:'无主'};
  var VOICE_RANK = ['二','三','四','五','六','七','八','九','十','j','q','k','a'];
  var PASS_CALLS = ['不要','要不起','过','不出'];
  var passCallIdx = 0;

  /* voices.js 把 VOICE_BASE 写死成 'voices/'; 联机页在 /online/ 下, 需要回到上一层。 */
  if (root.location && root.location.pathname) {
    root.VOICE_BASE = /(^|\/)online\//.test(root.location.pathname) ? '../voices/' : 'voices/';
  }

  var S = {
    ctx: null,
    muted: false,
    _curVoice: null,
    _voiceQueue: [],
    _pending: null,

    init: function () {
      if (!this.ctx) {
        var AudioContextClass = root.AudioContext || root.webkitAudioContext;
        if (AudioContextClass) {
          this.ctx = new AudioContextClass();
          if (root.SFX) root.SFX.attach(this.ctx);
        }
        try { this.muted = localStorage.getItem('game_sound_muted') === 'true'; } catch (e) {}
        this.updateToggleButton();
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
    },
    toggleMute: function () {
      this.init();
      this.muted = !this.muted;
      if (this.muted) this.stop();
      try { localStorage.setItem('game_sound_muted', String(this.muted)); } catch (e) {}
      this.updateToggleButton();
      return this.muted;
    },
    updateToggleButton: function () {
      var btn = document.getElementById('sound-toggle');
      if (btn) {
        btn.textContent = this.muted ? '🔇' : '🔊';
        btn.setAttribute('aria-label', '切换声音，当前' + (this.muted ? '已静音' : '已开启'));
      }
    },
    /* 牌声: 真实扑克牌录音 + 木琴质感提示音, 与单机版同一个 SFX 实例 */
    play: function (type, seat, info) {
      this.init();
      if (this.muted || !this.ctx || !root.SFX) return;
      try { root.SFX.play(type, seat || 0, info || {}); } catch (e) { /* 音频不可用时静默降级 */ }
    },
    /* 人声: 优先播预生成的真人语音; 若个别新词(如"掉主")尚未录 mp3, 仅对该词用浏览器语音补播 */
    speak: function (text, seat) {
      this.init();
      if (this.muted || !root.VOICE_PHRASES) return;
      var parts = (Array.isArray(text) ? text : [text]).filter(Boolean);
      var clips = parts.map(function (t) {
        var url = S._voiceFile(t, seat || 0);
        if (url) return { type: 'mp3', url: url };
        if (t === '掉主' && root.speechSynthesis && root.SpeechSynthesisUtterance) return { type: 'tts', text: t };
        return null;
      }).filter(Boolean);
      if (!clips.length) return;
      /* 正在播报时不打断, 只保留最近一条待播, 免得语音越积越落后于牌面 */
      if (this._curVoice && !this._curVoice.ended) { this._pending = clips; return; }
      this._voiceQueue = clips;
      this._playNextVoice(seat || 0);
    },
    _voiceFile: function (text, seat) {
      var i = root.VOICE_PHRASES.indexOf(text);
      if (i < 0) return null;
      return (root.VOICE_BASE || 'voices/') + (seat % 4) + '/' + i + '.mp3';
    },
    _playNextVoice: function (seat) {
      if (this._voiceQueue && this._voiceQueue.length) {
        var item = this._voiceQueue.shift();
        if (item.type === 'tts') {
          var token = { ended: false, pause: function () { try { if (root.speechSynthesis) root.speechSynthesis.cancel(); } catch (e) {} } };
          this._curVoice = token;
          var done = false;
          var finish = function () {
            if (done) return;
            done = true;
            token.ended = true;
            if (S._curVoice === token) S._playNextVoice(seat || 0);
          };
          try {
            if (!root.speechSynthesis || !root.SpeechSynthesisUtterance) { finish(); return; }
            var u = new root.SpeechSynthesisUtterance(item.text);
            u.lang = 'zh-CN';
            u.rate = 1.15;
            u.onend = finish;
            u.onerror = finish;
            root.speechSynthesis.speak(u);
            setTimeout(finish, 900);
          } catch (e) { finish(); }
          return;
        }
        var url = typeof item === 'string' ? item : item.url;
        var a = new Audio(url);
        a.playbackRate = 1.35;   // 与单机版一致: 预录语音念得慢, 提速跟上牌局
        this._curVoice = a;
        var next = function () { if (S._curVoice === a) S._playNextVoice(seat || 0); };
        a.onended = next;
        a.onerror = next;
        if (a.play) { var p = a.play(); if (p && p.catch) p.catch(function () {}); }
        return;
      }
      this._curVoice = null;
      if (this._pending) { this._voiceQueue = this._pending; this._pending = null; this._playNextVoice(seat || 0); }
    },
    stop: function () {
      if (this._curVoice) { try { this._curVoice.pause(); } catch (e) {} }
      this._curVoice = null;
      this._voiceQueue = [];
      this._pending = null;
    }
  };

  /* ---------- 报牌用语(与单机版 callOutSj / callOut 同口径, 且必须命中 VOICE_PHRASES) ---------- */
  function voiceCard(c) {
    if (!c) return [];
    if (c.joker) return [c.joker === 'B' ? '大王' : '小王'];
    return [SUIT_NAME[c.suit], VOICE_RANK[c.rank - 2]];
  }
  function voiceValue(v, level) {
    if (v === 17) return '大王';
    if (v === 16) return '小王';
    return VOICE_RANK[(v === 15 ? level : v) - 2];
  }
  function callOutSj(t, trick) {
    var combo = t.combo;
    if (!combo) return null;
    /* 只报领出的那一手, 跟牌不报(单机版同规则: 每墩四家都报太吵) */
    if (trick && trick[0] === t) {
      var trumpLead = combo.group === 'T';
      if (combo.type === 'single') {
        var sc = voiceCard(t.cards[0]);
        return trumpLead ? ['掉主'].concat(sc) : sc;
      }
      if (combo.type === 'pair') {
        var base = t.cards[0].joker
          ? ['对' + (t.cards[0].joker === 'B' ? '大王' : '小王')]
          : ['对'].concat(voiceCard(t.cards[0]));
        return trumpLead ? ['掉主'].concat(base) : base;
      }
      if (combo.type === 'tractor') return trumpLead ? ['掉主', '拖拉机'] : ['拖拉机'];
      if (combo.type === 'throw') return trumpLead ? ['掉主', '甩牌'] : ['甩牌'];
    }
    return null;
  }
  function callOutGd(desc, left, level) {
    if (!desc) return null;
    var v = voiceValue(desc.value, level);
    var main = desc.type === 'single' ? v
      : desc.type === 'pair' ? '对' + v
      : desc.type === 'triple' ? '三个' + v
      : desc.type === 'bomb' ? (desc.len + '炸')
      : ({fullhouse:'三带二', straight:'顺子', tube:'三连对', plate:'钢板',
          straightflush:'同花顺', fourjokers:'四王炸'})[desc.type];
    if (!main) return null;
    var out = [main];
    if (left === 1) out.push('剩一张');
    else if (left === 2) out.push('剩两张');
    return out;
  }

  /* ---------- 状态差分 → 事件(纯函数, 不触碰音频) ---------- */
  function sfx(kind, seat, info, out) { out.push({type:'sfx', sfx:kind, seat:seat, info:info}); }
  function say(text, seat, out) { out.push({type:'speak', text:text, seat:seat}); }

  function diffSj(prev, next, out) {
    /* 逐张发牌: 与单机版 dealStep 一致(洗牌一次, 每张按 dealIdx%4 定座位)。
       首帧可能是 phase:'none', 也可能已经是 dealing/0, 都以 "0 → >=1" 作为开局信号。 */
    if (next.phase === 'dealing' && (prev.dealIdx || 0) === 0 && (next.dealIdx || 0) >= 1) sfx('shuffle', 0, {}, out);
    if (next.phase === 'dealing' && (next.dealIdx || 0) > (prev.dealIdx || 0)) {
      sfx('deal', (next.dealIdx - 1) % 4, {}, out);
    }
    /* 亮主 / 反主 */
    var pd = prev.declaration, nd = next.declaration;
    if (nd && (!pd || pd.seat !== nd.seat || pd.suit !== nd.suit || pd.strength !== nd.strength)) {
      var name = SUIT_NAME[nd.suit] || '无主';
      say(pd ? ['反主', name] : ['亮' + name], nd.seat, out);
    }
    /* 埋底收官(AI 庄家在 declare 窗口结束时自动埋, 人类庄家走 bury 阶段) */
    if ((prev.phase === 'declare' || prev.phase === 'bury') && next.phase === 'play') {
      say('埋底', next.declarerSeat, out);
    }
    /* 出牌: trick 数组只增不减, 新增项即本帧发生的出牌 */
    var pt = prev.trick || [], nt = next.trick || [];
    for (var i = pt.length; i < nt.length; i++) {
      var t = nt[i];
      sfx('play', t.seat, {n:t.cards.length}, out);
      var call = callOutSj(t, nt);
      if (call) say(call, t.seat, out);
    }
    /* 收墩: 上一帧有墩、这一帧清空, recentTricks[0] 是刚收的那一墩 */
    if (pt.length && !nt.length && next.recentTricks && next.recentTricks.length) {
      var r = next.recentTricks[0];
      sfx('collect', r.winner, {points:r.points, ours:(r.winner % 2) === (next.seat % 2)}, out);
    }
    /* 结算 */
    if (next.phase === 'over' && prev.phase !== 'over' && next.result) {
      var res = next.result, myTeam = next.seat % 2;
      if (res.gameOver) sfx(res.who === myTeam ? 'victory' : 'defeat', 0, {}, out);
      else sfx(res.who === myTeam   /* who = 本局胜方; declarerTeam 已是下一局的庄, 不能用 */ ? 'win' : 'lose', 0, {}, out);
    }
  }

  function diffGd(prev, next, out) {
    var pl = prev.lastPlay, nl = next.lastPlay;
    var changed = nl && (!pl || nl.player !== pl.player ||
      JSON.stringify(nl.cards) !== JSON.stringify(pl.cards));
    if (changed) {
      var desc = nl.desc || {}, cards = nl.cards || [];
      sfx('play', nl.player, {
        n:cards.length,
        bomb:desc.category === 'bomb' || desc.type === 'bomb',
        big:desc.type === 'fourjokers' || (desc.type === 'bomb' && (desc.len || 0) >= 6)
      }, out);
      var mine = (next.players || []).filter(function (p) { return p.idx === nl.player; })[0];
      var call = callOutGd(desc, mine ? mine.count : 0, next.level);
      if (call) say(call, nl.player, out);
    }
    /* 过牌轮换播报, 与单机版 PASS_CALLS 一致 */
    var pp = prev.passedSeats || [], np = next.passedSeats || [];
    np.forEach(function (s) {
      if (pp.indexOf(s) < 0) {
        sfx('pass', s, {}, out);
        say(PASS_CALLS[(passCallIdx++) % PASS_CALLS.length], s, out);
      }
    });
    /* 进贡 / 抗贡 / 还贡 */
    if (next.tribute && JSON.stringify(next.tribute) !== JSON.stringify(prev.tribute)) {
      sfx('tribute', 0, {}, out);
      var msgs = (next.tribute.msgs || []).join('');
      if (msgs.indexOf('抗贡') >= 0) say('抗贡！', 0, out);
      else if (msgs.indexOf('进贡') >= 0 && (!prev.tribute || prev.phase === 'over')) say('进贡', 0, out);
    }
    /* 只提醒真正要还贡的那个人 */
    var mineNow = next.returnMode && next.returnMode.receiver === next.seat;
    var mineBefore = prev.returnMode && prev.returnMode.receiver === next.seat;
    if (mineNow && !mineBefore) say('请还贡', next.seat, out);
    /* 结算 */
    if (next.phase === 'over' && prev.phase !== 'over' && next.result) {
      var r = next.result, myTeam = next.seat % 2;
      sfx(r.winTeam === myTeam ? (r.matchOver ? 'victory' : 'win') : (r.matchOver ? 'defeat' : 'lose'), 0, {}, out);
    }
  }

  function diffEvents(prev, next, game) {
    var out = [];
    /* 首次拿到视图(含刷新重连)只建立基线, 不补播历史语音 */
    if (!prev || !next || !next.phase || next.phase === 'none') return out;
    if (game === 'shengji') diffSj(prev, next, out);
    else diffGd(prev, next, out);
    return out;
  }

  function onView(prev, next, game) {
    var events = diffEvents(prev, next, game);
    for (var i = 0; i < events.length; i++) {
      var e = events[i];
      if (e.type === 'sfx') S.play(e.sfx, e.seat, e.info);
      else if (e.type === 'speak') S.speak(e.text, e.seat);
    }
    return events;
  }

  root.OnlineSound = {
    init: function () { S.init(); },
    toggleMute: function () { return S.toggleMute(); },
    isMuted: function () { return S.muted; },
    play: function (t, s, i) { S.play(t, s, i); },
    speak: function (t, s) { S.speak(t, s); },
    stop: function () { S.stop(); },
    diffEvents: diffEvents,
    onView: onView,
    callOutSj: callOutSj,
    callOutGd: callOutGd,
    voiceFile: function (t, s) { return S._voiceFile(t, s); },
    _state: S
  };
})(typeof window !== 'undefined' ? window : this);
