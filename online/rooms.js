/* 大厅的「有空位的房间」列表 —— 掼蛋 / 升级两个联机页共用。
   停在大厅时每隔几秒问一次服务端; 点一行就用那个房号加入。 */
(function (root) {
  'use strict';
  var POLL_MS = 4000;

  /* opt: { el, game, inLobby(), net(), join(code) } */
  function create(opt) {
    var last = '', timer = null;

    function refresh() {
      var net = opt.net();
      if (document.hidden || !opt.inLobby() || !net || !net.live() || net.session()) return;
      net.send({ type: 'rooms', game: opt.game });
    }
    function line(cls, text) {
      var s = document.createElement('span'); s.className = cls; s.textContent = text; return s;
    }
    function render(rooms) {
      var sig = JSON.stringify(rooms);
      if (sig === last) return;            // 没变化就不重画, 免得手指按下时按钮被换掉
      last = sig;
      opt.el.textContent = '';
      if (!rooms.length) {
        opt.el.appendChild(line('gd-rooms-empty', '暂时没有空位的房间，创建一个等朋友来吧'));
        return;
      }
      rooms.forEach(function (r) {
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'gd-room';
        var info = document.createElement('span'); info.className = 'gd-room-info';
        info.appendChild(line('gd-room-names', r.players.join('、')));   // 昵称来自别的玩家, 只当纯文本
        info.appendChild(line('gd-room-state', r.code + ' · ' + (r.started ? '牌局中，加入后接替电脑' : '等待开局')));
        b.appendChild(info);
        b.appendChild(line('gd-room-free', '空 ' + r.free + ' 位'));
        b.onclick = function () { opt.join(r.code); };
        opt.el.appendChild(b);
      });
    }
    /* 断线时旧列表不可信, 换成提示; 连上后马上取一次 */
    function status(on) {
      if (on) { refresh(); return; }
      last = ''; opt.el.textContent = '';
      opt.el.appendChild(line('gd-rooms-empty', '连接后显示'));
    }
    timer = setInterval(refresh, POLL_MS);
    document.addEventListener('visibilitychange', refresh);
    return { refresh: refresh, render: render, status: status, stop: function () { clearInterval(timer); } };
  }
  root.OnlineRooms = { create: create };
})(window);
