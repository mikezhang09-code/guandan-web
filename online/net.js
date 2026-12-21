/* 联机连接层 —— 掼蛋 / 升级两个联机页共用: 会话持久化、WebSocket、断线重连、失联检测。
   页面只提供 onMessage / onStatus / onSessionLost, 不直接碰 socket。 */
(function (root) {
  'use strict';

  /* GitHub Pages 这类纯静态托管上没有 /ws, 必须改连 InstaBox 公网地址; 其余情况(本地、局域网、
     InstaBox)页面就是联机服务自己托管的, 用同源地址。?host=xxx 可强制指定。 */
  var ONLINE_HOST = '8081-agrf4u6h4dkcofu3a2x3lv3nuu.instabox.tech';
  var PING_MS = 20000;         // 心跳间隔
  var REPLY_MS = 8000;         // 发出消息后这么久收不到任何回音, 视为连接已死
  var CONNECT_MS = 15000;      // 建连超时

  function param(name) {
    try { return new URLSearchParams(location.search).get(name) || ''; } catch (e) { return ''; }
  }
  /* 房号可能是从聊天里粘来的, 或用中文输入法打出全角字母数字: 统一成大写半角, 去掉空格标点 */
  function cleanCode(s) {
    s = String(s || '');
    if (s.normalize) s = s.normalize('NFKC');
    return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
  }
  function serverHost() {
    var h = location.host || '';
    if (param('host')) return param('host');
    if (!h || /(^|\.)github\.io$/i.test(h)) return ONLINE_HOST;
    return h;
  }
  function isSecure() { return location.protocol === 'https:' || /(^|\.)(instabox\.tech|run\.app|ai\.studio)$/i.test(serverHost()); }

  /* opt: { game, sessionKey, nameKey, onMessage(m), onStatus(live, text), onSessionLost(reason), toast(text, kind) } */
  function create(opt) {
    var ws = null, backoff = 500, failCount = 0, stopped = false;
    var reconnectTimer = null, pingTimer = null, replyTimer = null, connectTimer = null;
    var session = load();
    /* 点了别人的邀请链接(房号与旧会话不同): 以链接为准, 不要自动跳回旧房间 */
    var invited = cleanCode(param('code'));
    if (session && invited && session.code !== invited) clear();
    /* 从另一个游戏的联机页转过来的(见 toRightGame): 连上后直接加入, 只做一次 */
    var autoJoin = !!invited && param('join') === '1';
    if (autoJoin) {
      try { var here = new URL(location.href); here.searchParams.delete('join'); history.replaceState(null, '', here); } catch (e) {}
    }

    function load() {
      try {
        var s = JSON.parse(localStorage.getItem(opt.sessionKey) || 'null');
        return s && s.code && s.token ? s : null;
      } catch (e) { return null; }
    }
    function save(s) {
      session = s;
      try { localStorage.setItem(opt.sessionKey, JSON.stringify(s)); } catch (e) {}
      /* 地址栏跟着房号走, 刷新时才不会被旧邀请链接带偏 */
      try {
        var u = new URL(location.href); u.searchParams.set('code', s.code);
        history.replaceState(null, '', u);
      } catch (e) {}
    }
    function clear() {
      session = null;
      try { localStorage.removeItem(opt.sessionKey); } catch (e) {}
    }
    function dropCodeParam() {
      try { var u = new URL(location.href); u.searchParams.delete('code'); history.replaceState(null, '', u); } catch (e) {}
    }
    function inviteLink() {
      var u = new URL(location.href); u.search = ''; u.hash = '';
      if (param('host')) u.searchParams.set('host', param('host'));
      u.searchParams.set('code', session ? session.code : '');
      return u.toString();
    }

    function live() { return !!ws && ws.readyState === 1; }
    function status(on, text) { opt.onStatus(on, text); }

    /* 探测 /healthz: 请求本身就会触发 InstaBox 唤醒 */
    function probe() {
      try {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', (isSecure() ? 'https://' : 'http://') + serverHost() + '/healthz?t=' + Date.now(), true);
        xhr.timeout = 8000; xhr.send();
      } catch (e) {}
    }

    function clearTimers() {
      clearInterval(pingTimer); clearTimeout(replyTimer); clearTimeout(connectTimer);
      pingTimer = replyTimer = connectTimer = null;
    }
    /* 手机锁屏 / 服务器休眠后 socket 可能仍显示 OPEN 但早已不通: 发出去的牌石沉大海, 看起来就是"点了没反应"。
       所以每次发消息都等回音, 等不到就主动重连(服务端对每条指令都会有回应)。 */
    function expectReply(ms) {
      if (replyTimer) return;
      replyTimer = setTimeout(function () { replyTimer = null; drop('连接没有响应，正在重连…'); }, ms || REPLY_MS);
    }
    function drop(text) {
      var old = ws; ws = null;             // 先摘掉, 旧 socket 后到的事件一律忽略
      clearTimers();
      if (old) { try { old.close(); } catch (e) {} }
      failCount++;
      /* 第一次失败可能是网络抖动; 反复失败多半是机器已闲置暂停, 探测一次把它叫醒 */
      if (failCount >= 2) { status(false, '联机服务器休眠中，正在唤醒…（第 ' + failCount + ' 次尝试）'); probe(); }
      else status(false, text || '连接断开，正在重连…');
      if (stopped) return;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 8000);
    }
    function connect() {
      var socket;
      clearTimeout(reconnectTimer); reconnectTimer = null;
      stopped = false;
      try { socket = new WebSocket((isSecure() ? 'wss://' : 'ws://') + serverHost() + '/ws'); }
      catch (e) { drop(); return; }
      ws = socket;
      var current = function () { return ws === socket; };
      if (!failCount) status(false, '连接中…');
      connectTimer = setTimeout(function () { if (current()) drop(); }, CONNECT_MS);
      socket.onopen = function () {
        if (!current()) return;
        clearTimeout(connectTimer); connectTimer = null;
        backoff = 500; failCount = 0;
        status(true, '已连接');
        pingTimer = setInterval(ping, PING_MS);
        /* 有会话则自动回到原座位 */
        if (session) raw({ type: 'join', game: opt.game, code: session.code, name: session.name, token: session.token });
        else if (autoJoin) raw({ type: 'join', game: opt.game, code: invited, name: rememberName() });
        autoJoin = false;
      };
      socket.onmessage = function (e) {
        if (!current()) return;
        clearTimeout(replyTimer); replyTimer = null;
        var m; try { m = JSON.parse(e.data); } catch (err) { return; }
        receive(m);
      };
      socket.onclose = function () { if (current()) drop(); };
      socket.onerror = function () {};
    }
    /* 房号是对的, 只是进错了游戏(在升级页输了掼蛋的房号): 带着房号和昵称转到对应的页面并直接加入 */
    function toRightGame(m) {
      var key = opt.nameKey.replace(opt.game, m.game);
      try { if (!localStorage.getItem(key)) localStorage.setItem(key, rememberName()); } catch (e) {}
      var u = new URL(m.game + '.html', location.href);
      if (param('host')) u.searchParams.set('host', param('host'));
      u.searchParams.set('code', m.room); u.searchParams.set('join', '1');
      location.href = u.toString();
    }
    function raw(obj) { ws.send(JSON.stringify(obj)); expectReply(); }
    function ping() { if (live()) raw({ type: 'ping', t: Date.now() }); }

    function receive(m) {
      if (m.type === 'hello' || m.type === 'pong') return;
      if (m.type === 'created' || m.type === 'joined') save({ code: m.code, token: m.token, name: name() });
      if (m.type === 'left') { clear(); dropCodeParam(); }
      if (m.type === 'replaced') {
        /* 同一座位在另一个标签页打开了: 停止自动重连, 否则两边会互相踢 */
        stopped = true;
        var old = ws; ws = null; clearTimers();
        if (old) { try { old.close(); } catch (e) {} }
        status(false, '已在其他页面打开');
      }
      if (m.type === 'error' && m.code === 'WRONG_GAME' && m.room && (m.game === 'guandan' || m.game === 'shengji')) {
        opt.toast('这是' + (m.game === 'shengji' ? '升级' : '掼蛋') + '房间，正在转过去…', 'info', 4000);
        toRightGame(m);
        return;
      }
      if (m.type === 'error' && (m.code === 'NO_ROOM' || m.code === 'SESSION_EXPIRED') && session) {
        /* 房间已回收或服务器重启过: 旧会话作废, 回大厅, 不再反复报错 */
        clear(); dropCodeParam();
        opt.onSessionLost(m.error);
        return;
      }
      opt.onMessage(m);
    }

    function send(obj) {
      if (!live()) { opt.toast('尚未连接，稍候重试', 'warn'); return false; }
      raw(obj);
      return true;
    }
    function leave() {
      if (live()) { raw({ type: 'leave' }); return; }
      /* 断线时也要能离开: 本地作废会话, 服务端按掉线处理 */
      clear(); dropCodeParam(); opt.onMessage({ type: 'left' });
    }

    function name() {
      var el = document.getElementById('inpName');
      return ((el && el.value) || '').trim() || savedName() || '玩家';
    }
    function savedName() { try { return localStorage.getItem(opt.nameKey) || ''; } catch (e) { return ''; } }
    function rememberName() { var n = name(); try { localStorage.setItem(opt.nameKey, n); } catch (e) {} return n; }

    /* 切回前台 / 网络恢复: 马上确认连接还活着, 别等下一次心跳 */
    function wake() {
      if (stopped || document.hidden) return;
      if (live()) { clearTimeout(replyTimer); replyTimer = null; ws.send(JSON.stringify({ type: 'ping', t: Date.now() })); expectReply(3000); }
      else if (reconnectTimer) connect();
    }
    document.addEventListener('visibilitychange', wake);
    root.addEventListener('online', wake);
    root.addEventListener('pageshow', function (e) { if (e.persisted) wake(); });

    return {
      connect: connect, send: send, leave: leave, live: live,
      session: function () { return session; },
      invited: invited, inviteLink: inviteLink,
      savedName: savedName, rememberName: rememberName
    };
  }

  root.OnlineNet = { create: create, serverHost: serverHost, cleanCode: cleanCode };
})(window);
