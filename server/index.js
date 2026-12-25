'use strict';
/* 掼蛋联机服务 —— HTTP 静态托管 + WebSocket 信令。
   启动: node server/index.js [--port 8080] [--host 0.0.0.0]
   信令: rooms / create / join / ready / start / play / pass / return / declare / confirmDeclare / skipDeal / hint / bury / next / record / records / leave / ping
   安全性: 客户端只发意图; 服务端判定合法; 每条 state 按座位脱敏(只给本人手牌)。 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const { WsServer } = require('./ws.js');
const { RoomManager, DEFAULT_PACE } = require('./room.js');

const ROOT = path.join(__dirname, '..');
const MIME = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
    '.mp3': 'audio/mpeg', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon'
};

function parseArgs(argv) {
    const o = { port: Number(process.env.PORT) || 3000, host: '0.0.0.0' };
    for (let i = 2; i < argv.length; i++) {
        if (argv[i] === '--port') o.port = Number(argv[++i]);
        else if (argv[i] === '--host') o.host = argv[++i];
    }
    return o;
}

/* 静态文件: 只服务白名单扩展名, 拒绝路径穿越。 */
function serveStatic(req, res) {
    let pathname;
    try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); }
    catch { res.writeHead(400).end('bad request'); return; }
    /* 健康检查: 供联机页在 GitHub Pages 等静态托管上跨域探测服务是否已唤醒。
       带 CORS 头, 否则浏览器读不到状态(请求仍会发出, 但拿不到就绪信号)。 */
    if (pathname === '/healthz') {
        res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ ok: true, service: 'guandan-online' }));
        return;
    }
    if (pathname === '/') pathname = '/index.html';
    // 空字节会让 fs.stat 同步抛异常(等于远程打死进程); 点目录(.git 等)一律不给
    if (pathname.includes('\0') || /(^|[\\/])\.[^\\/]/.test(pathname)) { res.writeHead(404).end('not found'); return; }
    const file = path.join(ROOT, pathname);
    if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403).end('forbidden'); return; }
    const ext = path.extname(file).toLowerCase();
    if (!MIME[ext]) { res.writeHead(404).end('not found'); return; }
    fs.stat(file, (err, st) => {
        if (err || !st.isFile()) { res.writeHead(404).end('not found'); return; }
        res.writeHead(200, { 'Content-Type': MIME[ext], 'Cache-Control': 'no-cache' });
        fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
    });
}

function createServer(opt = {}) {
    const mgr = new RoomManager({ pace: opt.pace === undefined ? DEFAULT_PACE : opt.pace, idleMs: opt.idleMs });
    // 连接 -> {token, code, seat}; 房间推送通过 room.send 按座位找到连接
    const connInfo = new WeakMap();
    // 一个 token 同时只能有一个有效连接。浏览器重连时, 旧连接的 close
    // 事件可能晚于新连接到达, 不能让它把已经恢复的座位再次标成离线。
    const currentConn = new Map();

    const httpServer = http.createServer(serveStatic);

    const ws = new WsServer(httpServer, {
        path: opt.wsPath || '/ws',
        onOpen: conn => {
            conn.send(JSON.stringify({ type: 'hello', message: '掼蛋 / 升级联机服务就绪' }));
        },
        onMessage: (conn, text) => {
            let msg;
            try { msg = JSON.parse(text); }
            catch { conn.send(JSON.stringify({ type: 'error', error: '消息格式错误' })); return; }
            if (!msg || typeof msg !== 'object' || Array.isArray(msg)) { conn.send(JSON.stringify({ type: 'error', error: '消息格式错误' })); return; }
            // 任何一条消息出错都不能把进程(和其他房间)带走
            try { handle(conn, msg); }
            catch (err) {
                console.error(`[ws] ${msg.type} failed:`, err && err.stack || err);
                reply(conn, { type: 'error', error: '服务器暂时无法处理这一步, 请重试' });
            }
        },
        onClose: conn => {
            const info = connInfo.get(conn);
            if (info && info.token && currentConn.get(info.token) === conn) {
                currentConn.delete(info.token);
                const room = mgr.get(info.code);
                if (room) room.onDisconnect(info.token);
            }
        }
    });
    if (opt.heartbeat !== false) ws.startHeartbeat();

    function bind(conn, room, seat, token) {
        connInfo.set(conn, { code: room.code, seat, token });
        const previous = currentConn.get(token);
        currentConn.set(token, conn);
        // 收掉旧连接。先告知"已被接管": 若旧连接其实是另一个还开着的标签页, 它收到后停止自动重连,
        // 否则两个标签页会互相踢、无限抢座位。currentConn 守卫会忽略旧连接的断线通知。
        if (previous && previous !== conn) {
            previous.send(JSON.stringify({ type: 'replaced' }));
            previous.close();
        }
        // 房间按座位推送 -> 该座位 token 当前绑定的连接
        room.send = (s, payload) => {
            const holder = room.seats[s], c = holder && currentConn.get(holder.token);
            if (c) c.send(JSON.stringify(payload));
        };
    }

    /* 这条连接要改坐别处(重复建房/换房): 先退掉原座位, 否则原房间会留下一个永远"在线"的幽灵玩家 */
    function detach(conn, keepToken) {
        const info = connInfo.get(conn);
        if (!info || !info.token || info.token === keepToken) return;
        connInfo.delete(conn);
        if (currentConn.get(info.token) !== conn) return;
        currentConn.delete(info.token);
        const old = mgr.get(info.code);
        if (old) old.leave(info.token);
    }

    function reply(conn, obj) { conn.send(JSON.stringify(obj)); }

    function handle(conn, msg) {
        const info = connInfo.get(conn);
        const type = msg.type;

        if (type === 'ping') { reply(conn, { type: 'pong', t: msg.t }); return; }

        if (type === 'rooms') {
            reply(conn, { type: 'rooms', rooms: mgr.openRooms(msg.game === 'shengji' ? 'shengji' : 'guandan') });
            return;
        }

        if (type === 'create') {
            const game = msg.game === 'shengji' ? 'shengji' : 'guandan';
            const r = mgr.create({ game, hidden: msg.hidden === true });
            if (!r.ok) { reply(conn, { type: 'error', error: r.error }); return; }
            detach(conn);
            const j = r.room.join(msg.name || '玩家');
            bind(conn, r.room, j.seat, j.token);
            reply(conn, { type: 'created', code: r.code, game, hidden: r.room.hidden, seat: j.seat, token: j.token, seats: r.room.occupancy() });
            return;
        }

        if (type === 'join') {
            const room = mgr.get(msg.code);
            if (!room) { reply(conn, { type: 'error', code: 'NO_ROOM', error: '房间不存在或已结束' }); return; }
            if (msg.game && msg.game !== room.game) {
                // 带上真正的游戏和房号, 客户端据此自动转到对应的联机页
                reply(conn, { type: 'error', code: 'WRONG_GAME', game: room.game, room: room.code, error: `这是${room.game === 'shengji' ? '升级' : '掼蛋'}房间，请从对应的联机页加入` });
                return;
            }
            const hasToken = typeof msg.token === 'string' && msg.token.length > 0;
            const hasSeat = msg.seat !== undefined && msg.seat !== null && msg.seat !== '';
            // 牌局已开始且有空位(电脑位置)时, 先让新来者或中途退出后重进的玩家挑位置再入座
            if (!hasToken && !hasSeat && room.started && room.freeSeats() >= 1) {
                reply(conn, { type: 'pickSeat', code: room.code, game: room.game, hidden: room.hidden, seats: room.occupancy() });
                return;
            }
            const j = room.join(msg.name || '玩家', hasToken ? msg.token : undefined, hasSeat ? Number(msg.seat) : undefined);
            if (!j.ok) {
                const err = { type: 'error', code: j.code, error: j.error };
                if (j.code === 'SEAT_TAKEN') err.seats = room.occupancy();
                reply(conn, err);
                return;
            }
            detach(conn, j.token);
            bind(conn, room, j.seat, j.token);
            reply(conn, {
                type: 'joined', code: room.code, game: room.game, hidden: room.hidden, seat: j.seat, token: j.token,
                reconnected: !!j.reconnected, seats: room.occupancy(), confirmed: [...room.confirmed],
                view: room.started ? room.engine.viewFor(j.seat) : null
            });
            return;
        }

        if (!info || !info.token) { reply(conn, { type: 'error', error: '请先加入房间' }); return; }
        // 旧连接即使还没收到 close, 也不能继续代表已经重连的座位发动作。
        if (currentConn.get(info.token) !== conn) {
            reply(conn, { type: 'error', error: '连接已更新, 请使用最新页面' });
            return;
        }
        const room = mgr.get(info.code);
        if (!room || room.seatOf(info.token) !== info.seat) {
            reply(conn, { type: 'error', code: 'SESSION_EXPIRED', error: '会话已失效, 请重新加入' }); return;
        }

        let r;
        try {
            switch (type) {
                case 'ready': r = room.ready(info.token, msg.value !== false); break;
                case 'sit':
                    r = room.sit(info.token, Number(msg.seat));
                    if (r.ok) bind(conn, room, r.seat, info.token);
                    break;
                case 'start': r = room.start(info.token); break;
                case 'play': r = room.play(info.token, msg.cards); break;
                case 'pass': r = room.pass(info.token); break;
                case 'return': r = room.submitReturn(info.token, msg.cardId); break;
                case 'declare': r = room.declare(info.token, msg.suit, msg.strength); break;
                case 'confirmDeclare': r = room.confirmDeclare(info.token); break;
                case 'skipDeal': r = room.skipDeal(info.token); break;
                case 'hint': r = room.hint(info.token); break;
                case 'bury': r = room.bury(info.token, msg.cards); break;
                case 'record': r = room.record(info.token); break;
                case 'records': r = room.recordList(info.token); break;
                case 'next': r = room.nextDeal(info.token); break;
                case 'reset': r = room.resetMatch(info.token); break;
                case 'leave': r = room.leave(info.token); break;
                default: reply(conn, { type: 'error', error: '未知指令: ' + type }); return;
            }
        } catch (err) {
            console.error(`[room ${info.code}] ${type} failed:`, err && err.stack || err);
            reply(conn, { type: 'error', error: '服务器暂时无法处理这一步, 请重试' });
            return;
        }
        if (!r || !r.ok) reply(conn, { type: 'error', error: r ? r.error : '操作失败' });
        if (type === 'leave') {
            currentConn.delete(info.token);
            connInfo.delete(conn);
            reply(conn, { type: 'left' });
        }
    }

    return {
        httpServer, ws, mgr,
        listen(port = opt.port, host = opt.host) {
            return new Promise(resolve => httpServer.listen(port, host, () => resolve({ port, host })));
        },
        close() {
            for (const code of [...mgr.rooms.keys()]) mgr.destroy(code);
            ws.stopHeartbeat();
            ws.closeAll(); // 先断 WS(upgrade 后的 socket 不受 httpServer.close 管)
            httpServer.closeAllConnections?.(); // 兜底: 掐掉残留 keep-alive 连接
            return new Promise(resolve => httpServer.close(() => resolve()));
        }
    };
}

if (require.main === module) {
    const opt = parseArgs(process.argv);
    const app = createServer(opt);
    app.listen().then(a => {
        console.log(`掼蛋联机服务: http://${a.host}:${a.port}  (WebSocket: /ws)`);
        console.log(`静态目录: ${ROOT}`);
    });
}

module.exports = { createServer, serveStatic, parseArgs };
