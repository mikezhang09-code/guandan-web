'use strict';
/* 端到端集成测试: 真实 HTTP + WebSocket 连接, 验证信令流程与脱敏。
   Node 22 内置 WebSocket 客户端, 无需额外依赖。用事件收集 + sleep 检查, 不用 promise wait。 */
const http = require('http');
const { createServer } = require('./index.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; }
    else { fail++; console.error('✗ ' + name + (detail !== undefined ? ' — ' + detail : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

class Client {
    constructor(url) {
        this.ws = new WebSocket(url);
        this.msgs = [];
        this.ws.onmessage = e => { try { this.msgs.push(JSON.parse(e.data)); } catch { /* ignore */ } };
    }
    ready() { return new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); }
    send(obj) { this.ws.send(JSON.stringify(obj)); }
    last(type) { return this.msgs.slice().reverse().find(m => m.type === type); }
    has(type) { return this.msgs.some(m => m.type === type); }
    errors() { return this.msgs.filter(m => m.type === 'error'); }
    close() { try { this.ws.close(); } catch { /* ignore */ } }
}

function httpGet(port, pathname) {
    return new Promise(res => {
        http.get(`http://127.0.0.1:${port}${pathname}`, r => {
            let b = ''; r.on('data', d => b += d); r.on('end', () => res({ code: r.statusCode, body: b, type: r.headers['content-type'] }));
        }).on('error', e => res({ code: 0, body: String(e) }));
    });
}

(async () => {
    const app = createServer({ heartbeat: false });
    await app.listen(0, '127.0.0.1');
    const port = app.httpServer.address().port;
    const url = `ws://127.0.0.1:${port}/ws`;
    console.log('测试服务:', url);

    // 静态托管
    const idx = await httpGet(port, '/index.html');
    check('静态托管 index.html', idx.code === 200 && /掼蛋|升级|html/i.test(idx.body), 'HTTP ' + idx.code);
    const js = await httpGet(port, '/rules.js');
    check('静态托管 rules.js', js.code === 200 && /javascript/.test(js.type || ''), 'HTTP ' + js.code);
    const missing = await httpGet(port, '/nope.xyz');
    check('未知扩展名 404', missing.code === 404, 'HTTP ' + missing.code);
    const traversal = await httpGet(port, '/%2e%2e/%2e%2e/etc/passwd');
    check('路径穿越被拒', traversal.code === 403 || traversal.code === 404, 'HTTP ' + traversal.code);

    const c1 = new Client(url), c2 = new Client(url), c3 = new Client(url);
    await Promise.all([c1.ready(), c2.ready(), c3.ready()]);
    await sleep(50);
    check('三客户端连上', c1.has('hello') && c2.has('hello') && c3.has('hello'),
        [c1, c2, c3].map(c => c.msgs.map(m => m.type).join('/')).join(' | '));

    // 建房
    c1.send({ type: 'create', name: '东' }); await sleep(80);
    const created = c1.last('created');
    check('建房返回房号', created && /^[A-Z0-9]{4}$/.test(created.code), created && created.code);
    check('房主坐 0', created && created.seat === 0, created && created.seat);
    check('返回 token', created && typeof created.token === 'string' && created.token.length > 10);

    // 加入
    c2.send({ type: 'join', code: created.code, name: '南' }); await sleep(80);
    const j2 = c2.last('joined');
    check('第二人坐 1', j2 && j2.seat === 1, j2 && j2.seat);
    c3.send({ type: 'join', code: created.code, name: '西' }); await sleep(80);
    const j3 = c3.last('joined');
    check('第三人坐 2', j3 && j3.seat === 2, j3 && j3.seat);
    check('加入无错误', c2.errors().length === 0 && c3.errors().length === 0);

    // 准备 + 开局
    c1.send({ type: 'ready', value: true });
    c2.send({ type: 'ready', value: true });
    c3.send({ type: 'ready', value: true });
    await sleep(80);
    const room = app.mgr.get(created.code);
    check('三人已准备', room.seats.filter(s => s && s.ready).length === 3);
    c1.send({ type: 'start' }); await sleep(200);
    check('服务已开局', room.started === true);
    check('开局无错误', c1.errors().length === 0, JSON.stringify(c1.errors()));
    c1.send({ type: 'records' }); await sleep(60);
    check('局中要房间牌局: 有回音, 没有正在打的这局', Array.isArray(c1.last('records') && c1.last('records').records) && c1.last('records').records.length === 0);

    // 脱敏: 每人只收到自己座位的 state
    const states1 = c1.msgs.filter(m => m.type === 'state');
    const states2 = c2.msgs.filter(m => m.type === 'state');
    check('c1 收到 state', states1.length > 0);
    check('c1 只收 seat0', states1.every(m => m.view.seat === 0), states1.map(m => m.view.seat).join(','));
    check('c2 只收 seat1', states2.every(m => m.view.seat === 1), states2.map(m => m.view.seat).join(','));
    const v1 = states1[states1.length - 1].view, v2 = states2[states2.length - 1].view;
    check('手牌无重叠', v1.hand.every(c => !v2.hand.some(x => x.id === c.id)));
    check('他人视图无手牌数组', v1.players.every(p => !('hand' in p)));
    check('c1 手牌 27 张', v1.hand.length === 27, v1.hand.length);

    // 意图校验: 非自己回合出牌被拒(找一个当前不是出牌者的客户端)
    const cur = room.engine.deal.currentPlayer;
    const wrong = [c1, c2, c3][[0, 1, 2].find(s => s !== cur)];
    const wrongSeat = [0, 1, 2].find(s => s !== cur);
    const before = wrong.errors().length;
    wrong.send({ type: 'play', cards: [wrong.last('state').view.hand[0].id] });
    await sleep(80);
    check('非回合出牌被拒', wrong.errors().length > before, 'seat' + wrongSeat + ' errors=' + wrong.errors().length);

    // 未知指令
    const eb = c1.errors().length;
    c1.send({ type: 'bogus' }); await sleep(80);
    check('未知指令报错', c1.errors().length > eb && /未知指令/.test(c1.errors().slice(-1)[0].error));

    // 快速重连: 新连接先接管 token, 旧连接稍后关闭也不能把座位踢下线
    const t3 = j3.token;
    check('重连前座位仍在线', room.seats[2].connected === true);
    const c3b = new Client(url); await c3b.ready();
    c3b.send({ type: 'join', code: created.code, name: '西2', token: t3 }); await sleep(100);
    const rej = c3b.last('joined');
    check('重连回原座位', rej && rej.seat === 2 && rej.reconnected === true, rej && JSON.stringify({ seat: rej.seat, rc: rej.reconnected }));
    check('重连后在线', room.seats[2].connected === true);
    check('重连带当前视图', rej && rej.view && Array.isArray(rej.view.hand) && rej.view.hand.length > 0);
    check('重连发seat2视图', rej && rej.view.seat === 2);
    c3.close(); await sleep(100);
    check('旧连接晚关闭不影响新连接', room.seats[2].connected === true);

    // 同一座位在第二个标签页打开: 旧页必须收到 replaced, 否则两边自动重连互踢
    check('旧连接收到 replaced', c3.has('replaced'));

    // 恶意/异常输入不能打死进程
    for (const bad of ['null', '1', '[]', '"x"', '{"type":"join","code":{}}', '{"type":"create","name":{"a":1}}', '{"type":"join","code":"' + created.code + '","token":{"x":1}}']) {
        const cx = new Client(url); await cx.ready(); cx.ws ? cx.ws.send(bad) : cx.sock.send(bad); await sleep(30); cx.close();
    }
    const nul = await httpGet(port, '/%00.html');
    check('空字节路径 404 且进程存活', nul.code === 404 && (await httpGet(port, '/healthz')).code === 200, 'HTTP ' + nul.code);
    check('点目录不外泄', (await httpGet(port, '/.claude/settings.json')).code === 404);

    // 用错游戏页 / 失效会话
    const c4 = new Client(url); await c4.ready();
    c4.send({ type: 'join', code: created.code, game: 'shengji', name: 'x' }); await sleep(50);
    const wrongGame = c4.errors().slice(-1)[0];
    check('串游戏被拒, 并告知正确的游戏和房号', wrongGame.code === 'WRONG_GAME' && wrongGame.game === 'guandan' && wrongGame.room === created.code, JSON.stringify(wrongGame));
    c4.send({ type: 'join', code: created.code, token: 'stale', name: 'x' }); await sleep(50);
    check('失效 token 明确报 SESSION_EXPIRED', c4.errors().slice(-1)[0].code === 'SESSION_EXPIRED');
    c4.send({ type: 'join', code: 'ZZZZ', name: 'x' }); await sleep(50);
    check('无此房间报 NO_ROOM', c4.errors().slice(-1)[0].code === 'NO_ROOM');

    // 连点两次「创建」: 第一个房间不能留下幽灵玩家
    c4.send({ type: 'create', name: 'x' }); c4.send({ type: 'create', name: 'x' }); await sleep(80);
    const made = c4.msgs.filter(m => m.type === 'created');
    check('重复建房回收旧房', made.length === 2 && app.mgr.get(made[0].code) === null && !!app.mgr.get(made[1].code));

    // 掼蛋提示: 服务端同源 AI, 每条候选都能出
    c4.send({ type: 'start' }); await sleep(50);
    const r4 = app.mgr.get(made[1].code);
    for (let i = 0; i < 60 && r4.waitingSeat() !== 0; i++) await sleep(100);
    c4.send({ type: 'hint' }); await sleep(80);
    const hint = c4.last('hint');
    check('掼蛋提示返回候选', hint && Array.isArray(hint.options) && (hint.options.length > 0 || hint.pass), JSON.stringify(hint));
    if (hint && hint.options.length) {
        const eb4 = c4.errors().length;
        c4.send({ type: 'play', cards: hint.options[hint.options.length - 1] }); await sleep(80);
        check('按提示出牌合法', c4.errors().length === eb4, JSON.stringify(c4.errors().slice(eb4)));
    }
    c4.close();

    // 大厅房间列表: 没入座的连接也能查; 看到的房间能直接加入, 走后消失
    const host = new Client(url), guest = new Client(url);
    await Promise.all([host.ready(), guest.ready()]);
    host.send({ type: 'create', name: '房主' }); await sleep(80);
    const lobbyCode = host.last('created').code;
    guest.send({ type: 'rooms', game: 'guandan' }); guest.send({ type: 'rooms', game: 'shengji' }); await sleep(80);
    const lists = guest.msgs.filter(m => m.type === 'rooms');
    check('未入座可查房间列表', lists.length === 2 && lists[0].rooms.some(r => r.code === lobbyCode && r.free === 3 && r.players[0] === '房主'), JSON.stringify(lists));
    check('别的游戏的列表里没有它', lists[1] && !lists[1].rooms.some(r => r.code === lobbyCode));
    guest.send({ type: 'join', game: 'guandan', code: lobbyCode, name: '客' }); await sleep(80);
    check('从列表加入成功', !!guest.last('joined') && guest.last('joined').seat === 1);
    host.send({ type: 'leave' }); guest.send({ type: 'leave' }); await sleep(80);
    guest.send({ type: 'rooms', game: 'guandan' }); await sleep(80);
    check('人走后房间从列表消失', !guest.last('rooms').rooms.some(r => r.code === lobbyCode));
    host.send({ type: 'create', name: '房主', hidden: true }); await sleep(80);
    const secret = host.last('created');
    guest.send({ type: 'rooms', game: 'guandan' }); await sleep(80);
    check('不公开的房间不进列表', secret.hidden === true && !guest.last('rooms').rooms.some(r => r.code === secret.code));
    guest.send({ type: 'join', game: 'guandan', code: secret.code, name: '客' }); await sleep(80);
    check('不公开的房间凭房号可加入', guest.last('joined').code === secret.code && guest.last('joined').hidden === true);
    host.close(); guest.close();

    // 用例: 开局后中途加入(有多个空位)先返回 pickSeat, 选座后再入座并拿到对应手牌
    const mh = new Client(url), mg = new Client(url), mp = new Client(url);
    await Promise.all([mh.ready(), mg.ready(), mp.ready()]);
    mh.send({ type: 'create', game: 'guandan', name: '房主' }); await sleep(80);
    const midCode = mh.last('created').code;
    mh.send({ type: 'start' }); await sleep(120);
    mg.send({ type: 'join', game: 'guandan', code: midCode, name: '后进' }); await sleep(100);
    const pick = mg.last('pickSeat');
    check('开局后有多个空位先返回 pickSeat 且未入座', !!pick && pick.code === midCode && !mg.last('joined'));
    mg.send({ type: 'join', game: 'guandan', code: midCode, name: '后进', seat: 2 }); await sleep(100);
    const joined2 = mg.last('joined');
    check('指定座位 2 入座成功并拿到视图', !!joined2 && joined2.seat === 2 && joined2.view && joined2.view.seat === 2);
    mp.send({ type: 'join', game: 'guandan', code: midCode, name: '再进', seat: 2 }); await sleep(100);
    const takenErr = mp.msgs.slice().reverse().find(m => m.type === 'error' && m.code === 'SEAT_TAKEN');
    check('已被占用的座位返回 SEAT_TAKEN 与最新座位', !!takenErr && Array.isArray(takenErr.seats) && !!takenErr.seats[2]);
    // 同时检查升级开局后同样返回 pickSeat 并能选座入座
    const sh = new Client(url), sg = new Client(url);
    await Promise.all([sh.ready(), sg.ready()]);
    sh.send({ type: 'create', game: 'shengji', name: '升主' }); await sleep(80);
    const sjCode = sh.last('created').code;
    sh.send({ type: 'start' }); await sleep(120);
    sg.send({ type: 'join', game: 'shengji', code: sjCode, name: '升客' }); await sleep(100);
    const sjPick = sg.last('pickSeat');
    check('升级开局后有多个空位先返回 pickSeat', !!sjPick && sjPick.code === sjCode && !sg.last('joined'));
    sg.send({ type: 'join', game: 'shengji', code: sjCode, name: '升客', seat: 3 }); await sleep(100);
    const sjJoin = sg.last('joined');
    check('升级指定座位 3 入座成功', !!sjJoin && sjJoin.seat === 3 && sjJoin.view && sjJoin.view.seat === 3);

    // 升级中途退出后再加入: 应弹出 pickSeat, 并允许改选其他电脑空位(如 1 号位)
    const sjRoom = app.mgr.get(sjCode);
    sg.send({ type: 'leave' }); await sleep(80);
    check('升级中途退出后原座位交由电脑(空位)', sg.has('left') && sjRoom.seats[3] === null);
    sg.msgs.length = 0;
    sg.send({ type: 'join', game: 'shengji', code: sjCode, name: '升客' }); await sleep(80);
    const sjRePick = sg.last('pickSeat');
    check('升级中途退出重进仍返回 pickSeat', !!sjRePick && sjRePick.code === sjCode && !sg.last('joined') && sjRePick.seats[1] === null && sjRePick.seats[3] === null);
    sg.send({ type: 'join', game: 'shengji', code: sjCode, name: '升客', seat: 1 }); await sleep(80);
    const sjReJoin = sg.last('joined');
    check('升级退出重进可改选 1 号电脑位', !!sjReJoin && sjReJoin.seat === 1 && sjReJoin.view && sjReJoin.view.seat === 1);

    // 掼蛋中途退出后再加入, 且即使仅剩 1 个空位也返回 pickSeat
    const mp2 = new Client(url); await mp2.ready();
    mp.send({ type: 'join', game: 'guandan', code: midCode, name: '三号', seat: 1 }); await sleep(80);
    mp2.send({ type: 'join', game: 'guandan', code: midCode, name: '四号', seat: 3 }); await sleep(80);
    mp.send({ type: 'leave' }); await sleep(80);
    mp.msgs.length = 0;
    mp.send({ type: 'join', game: 'guandan', code: midCode, name: '三号' }); await sleep(80);
    const gdOneFree = mp.last('pickSeat');
    check('掼蛋仅剩 1 个空位重进仍返回 pickSeat', !!gdOneFree && gdOneFree.code === midCode && !mp.last('joined') && gdOneFree.seats.filter(s => !s).length === 1);
    mp.send({ type: 'join', game: 'guandan', code: midCode, name: '三号', seat: 1 }); await sleep(80);
    check('掼蛋单空位选座后成功入座', !!mp.last('joined') && mp.last('joined').seat === 1);
    [mh, mg, mp, mp2, sh, sg].forEach(c => c.close());

    // 清理
    [c1, c2, c3b].forEach(c => c.close());
    await sleep(50);
    await app.close();
    console.log(`\nWebSocket 端到端测试: ${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
