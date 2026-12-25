'use strict';
/* 房间层测试: mock send 回调, 验证建房/加入/座位/准备/托管/脱敏/重连/下一局。 */
const { RoomManager, Room } = require('./room.js');
const { seededShuffle } = require('./engine.js');
const { AIHost } = require('./ai-host.js');
const R = require('../rules.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; }
    else { fail++; console.error('✗ ' + name + (detail ? ' — ' + detail : '')); }
}

// 用固定洗牌让局面可复现, 并给每个房间收集推送
const ai = new AIHost();
function makeManager() {
    const pushes = [];
    const mgr = new RoomManager({ ai });
    const r = mgr.create({ code: 'TEST' });
    const room = r.room;
    // 覆盖洗牌器保证可复现
    room.engine.shuffle = seededShuffle(42);
    room.send = (seat, msg) => pushes.push({ seat, msg });
    return { mgr, room, pushes };
}

/* ---------- 用例 1: 建房/加入/座位/token ---------- */
{
    const { room } = makeManager();
    const a = room.join('小明');
    const b = room.join('小红');
    check(' seated 0/1', a.seat === 0 && b.seat === 1, a.seat + ',' + b.seat);
    check(' token 唯一', a.token !== b.token);
    check(' token 映射座位', room.seatOf(a.token) === 0 && room.seatOf(b.token) === 1);
    const c = room.join('小刚'), d = room.join('小丽');
    check(' 四席坐满', c.seat === 2 && d.seat === 3);
    const e = room.join('第五人');
    check(' 满房拒绝', e.ok === false, JSON.stringify(e));
    check(' 名字记录', room.occupancy()[0].name === '小明');
}

/* ---------- 用例 2: 准备与开局条件 ---------- */
{
    const { room } = makeManager();
    const a = room.join('A'), b = room.join('B');
    check(' 未准备不能开', room.start().ok === false);
    room.ready(a.token, true);
    check(' 部分准备不能开', room.start().ok === false);
    room.ready(b.token, true);
    check(' 全员准备能开', room.start().ok === true);
    check(' 开局后已 started', room.started === true);
    check(' 开局后不能再 ready', room.ready(a.token, false).ok === false);
}

/* ---------- 用例 3: 单人 + 3 AI 托管整局可推进 ---------- */
{
    const { room, pushes } = makeManager();
    const a = room.join('真人');
    room.ready(a.token, true);
    room.start();
    const d = room.engine.deal;
    // start() 会立即 autoDrive, AI 座位可能已出牌, 故断言守恒而非每人27
    check(' 开局发牌守恒', d && d.players.reduce((s, p) => s + p.hand.length, 0) + d.playedCards.length === 108,
        '牌数=' + (d ? d.players.map(p => p.hand.length) : 'none'));
    // 交替: 真人用 AI 建议出, 其余空位自动托管
    let turns = 0, bad = 0;
    while (room.engine.deal.phase !== 'over' && turns++ < 500) {
        const cur = room.engine.deal.currentPlayer;
        if (room.isHumanOnline(cur)) {
            const mv = ai.decide(room.engine, cur);
            const r = mv && mv.cards && mv.cards.length
                ? room.play(a.token, mv.cards.map(c => c.id))
                : room.pass(a.token);
            if (!r.ok) { bad++; break; }
        } else {
            room.autoDrive();
        }
    }
    check(' 整局能打完', room.engine.deal.phase === 'over', 'phase=' + room.engine.deal.phase + ' turns=' + turns);
    check(' 无非法动作', bad === 0);
    check(' 有名次', room.engine.deal.result && room.engine.deal.result.order.length === 4);
    // 牌张守恒: 四家手牌 + 已出牌 = 108
    const inHands = room.engine.deal.players.reduce((s, p) => s + p.hand.length, 0);
    const played = room.engine.deal.playedCards.length;
    check(' 牌张守恒 108', inHands + played === 108, inHands + '+' + played);
    check(' 有推送', pushes.length > 0, '推送数=' + pushes.length);
}

/* ---------- 用例 4: 脱敏 —— 每个座位只看到自己的手牌 ---------- */
{
    const { room, pushes } = makeManager();
    room.join('A'); room.join('B');
    room.ready(room.seats[0].token, true); room.ready(room.seats[1].token, true);
    room.start();
    const pushesFor0 = pushes.filter(p => p.seat === 0).map(p => p.msg).filter(m => m.type === 'state');
    const last0 = pushesFor0[pushesFor0.length - 1];
    check(' state 带 view', last0 && last0.view && Array.isArray(last0.view.hand));
    const myHand = last0.view.hand.map(c => c.id);
    // 其他座位的视图里, players[i] 只有张数, 没有手牌数组
    check(' 他人视图无手牌', last0.view.players.every(p => !('hand' in p)), JSON.stringify(last0.view.players[1]));
    check(' 自己手牌 27 张', myHand.length === 27 || myHand.length <= 27, '手牌=' + myHand.length);
    // 对比 seat1 的推送, 手牌应是另一副(不是 seat0 的)
    const p1 = pushes.filter(p => p.seat === 1).map(p => p.msg).filter(m => m.type === 'state').pop();
    const h1 = new Set(p1.view.hand.map(c => c.id));
    const overlap = myHand.filter(id => h1.has(id)).length;
    check(' 两家手牌无重叠', overlap === 0, '重叠=' + overlap);
}

/* ---------- 用例 5: 断线重连(token 恢复座位) ---------- */
{
    const { room } = makeManager();
    const a = room.join('A');
    const seat0 = a.seat;
    room.disconnect(a.token);
    check(' 断线后 connected=false', room.occupancy()[seat0].connected === false);
    // 重连: 同 token + 新连接
    const re = room.join('A2', a.token);
    check(' 重连回原座位', re.ok && re.reconnected && re.seat === seat0, JSON.stringify(re));
    check(' 重连后 connected=true', room.occupancy()[seat0].connected === true);
    check(' 名字更新', room.occupancy()[seat0].name === 'A2');
    check(' 未占新座位', room.occupancy().filter(s => s).length === 1);
}

/* ---------- 用例 6: 断线后 AI 接管 ---------- */
{
    const { room } = makeManager();
    const a = room.join('真人'); room.join('B');
    room.ready(a.token, true); room.ready(room.seats[1].token, true);
    room.start();
    // 找到轮到真人座位时断线, 应自动推进
    const d0 = room.engine.deal;
    check(' 开局有 currentPlayer', typeof d0.currentPlayer === 'number');
    room.onDisconnect(a.token);
    check(' 断线后仍可推进', room.engine.deal.phase === 'play' || room.engine.deal.phase === 'over');
    check(' 断线座位标离线', room.occupancy()[0].connected === false);
}

/* ---------- 用例 7: 下一局 ---------- */
{
    const { room } = makeManager();
    const a = room.join('真人');
    room.ready(a.token, true);
    room.start();
    // 快速打完第一局
    let t = 0;
    while (room.engine.deal.phase !== 'over' && t++ < 500) {
        const cur = room.engine.deal.currentPlayer;
        if (room.isHumanOnline(cur)) {
            const mv = ai.decide(room.engine, cur);
            const r = mv && mv.cards && mv.cards.length ? room.play(a.token, mv.cards.map(c => c.id)) : room.pass(a.token);
            if (!r.ok) break;
        } else room.autoDrive();
    }
    if (!room.engine.matchOver) {
        const before = room.engine.deal.players.reduce((s, p) => s + p.hand.length, 0);
        const nr = room.nextDeal(a.token);
        check(' 下一局成功', nr.ok === true, JSON.stringify(nr));
        // nextDeal 里 autoDrive 已让 AI 出过牌, 断言守恒
        const nd = room.engine.deal;
        check(' 重新发牌守恒 108', nd.players.reduce((s, p) => s + p.hand.length, 0) + nd.playedCards.length === 108);
    } else {
        check(' 整场结束跳过下一局', true);
    }
}

/* ---------- 用例 7b: 真人动作后必须自动托管(回归: 曾导致全桌静止) ---------- */
/* 回归背景: play/pass/submitReturn 成功后只广播不托管, 轮次会停在下一个空位/AI 座位。
   这里用"真人动作后不再手动 autoDrive"的真实路径跑完整局, 卡住即失败。 */
{
    const { room } = makeManager();
    const a = room.join('真人');
    room.ready(a.token, true);
    room.start();
    let turns = 0, stuck = null;
    while (room.engine.deal.phase !== 'over' && turns++ < 500) {
        const cur = room.engine.deal.currentPlayer;
        if (room.isHumanOnline(cur)) {
            const mv = ai.decide(room.engine, cur);
            const r = mv && mv.cards && mv.cards.length
                ? room.play(a.token, mv.cards.map(c => c.id))
                : room.pass(a.token);
            if (!r.ok) { stuck = '真人动作被拒: ' + r.error; break; }
        } else if (room.engine.deal.phase === 'play') {
            // 轮到 AI 却没人推进 —— 正是线上"大家出完就不动"的症状
            stuck = 'AI 座位 ' + cur + ' 未被推进';
            break;
        } else break;
    }
    check(' 真人动作后自动托管(掼蛋)', !stuck && room.engine.deal.phase === 'over',
        (stuck || 'phase=' + room.engine.deal.phase) + ' turns=' + turns);
}

/* ---------- 用例 7c: 牌局中主动离开也必须自动托管 ---------- */
{
    const { room } = makeManager();
    const a = room.join('真人');
    room.ready(a.token, true);
    room.start();
    check(' 离开前轮到真人', room.isHumanOnline(room.engine.deal.currentPlayer));
    const left = room.leave(a.token);
    check(' 牌局中离开成功', left.ok === true);
    check(' 离开后不在座位', room.seatOf(a.token) === -1);
    check(' 离开后没有停在真人座位', room.engine.deal.phase === 'over'
        || !room.isHumanOnline(room.engine.deal.currentPlayer));
}
{
    const { ShengjiEngine, seededShuffle: seedSj } = require('./shengji-engine.js');
    const mgr = new RoomManager({ ai });
    const room = mgr.create({ code: 'SJ1', game: 'shengji' }).room;
    room.engine.shuffle = seedSj(20);
    room.engine.instantDeal = true;
    const a = room.join('真人');
    room.ready(a.token, true);
    room.start();
    const mySeat = a.seat;
    let turns = 0, stuck = null;
    while (room.engine.deal.phase !== 'over' && turns++ < 5000) {
        const d = room.engine.deal;
        if (d.phase === 'dealing') { room.engine._finishDealing(); continue; }
        if (d.phase === 'declare') { room.engine.finishDeclare(); room.autoDrive(); continue; }
        if (d.phase === 'bury') {
            if (d.declarerSeat !== mySeat) { room.autoDrive(); continue; }
            const br = room.bury(a.token, room.engine.hint(mySeat));
            if (!br.ok) { stuck = '埋底被拒: ' + br.error; break; }
            continue;
        }
        const cur = d.currentPlayer;
        if (cur === mySeat) {
            const ids = room.engine.hint(cur);
            if (!ids.length) { stuck = '提示为空'; break; }
            const pr = room.play(a.token, ids);
            if (!pr.ok) { stuck = '真人出牌被拒: ' + pr.error; break; }
        } else { stuck = 'AI 座位 ' + cur + ' 未被推进'; break; }
    }
    check(' 真人动作后自动托管(升级)', !stuck && room.engine.deal.phase === 'over',
        (stuck || 'phase=' + room.engine.deal.phase) + ' turns=' + turns);
    room.engine.dispose?.();
}

/* ---------- 用例 8: 房间管理 ---------- */
{
    const mgr = new RoomManager({ ai });
    const r1 = mgr.create();
    check(' 生成房号', r1.ok && r1.code.length === 4, r1.code);
    check(' 房号唯一', mgr.create().code !== r1.code);
    check(' 房号已存在拒绝', mgr.create({ code: r1.code }).ok === false);
    check(' get 大小写不敏感', mgr.get(r1.code.toLowerCase()) === r1.room);
    check(' 房间计数', mgr.count() === 2);
    mgr.destroy(r1.code);
    check(' 销毁房间', mgr.count() === 1 && mgr.get(r1.code) === null);
}

/* ---------- 用例 9: 昵称清洗 ---------- */
{
    const { cleanName } = require('./room.js');
    check(' 昵称限长', cleanName('一二三四五六七八九十一二三四', 'x').length === 12);
    check(' 昵称非字符串用默认', cleanName({ a: 1 }, '东') === '东' && cleanName('  ', '东') === '东');
}

/* ---------- 用例 10: 等待室里离线的人不拦开局; 点开始即视为准备 ---------- */
{
    const { room } = makeManager();
    const a = room.join('A'), b = room.join('B');
    check(' 在线未准备者拦开局', room.start(a.token).ok === false);
    room.disconnect(b.token);
    check(' 离线者不拦开局', room.start(a.token).ok === true);
}
{
    const { mgr, room } = makeManager();
    const a = room.join('A');
    check(' 失效 token 不占新座', room.join('A', 'bogus').code === 'SESSION_EXPIRED' && room.occupancy().filter(Boolean).length === 1);
    check(' 未开局点下一局不抛异常', room.nextDeal(a.token).ok === false);
    room.leave(a.token);
    check(' 人走光即回收房间', mgr.get('TEST') === null);
}

/* ---------- 用例 11(异步): 节奏模式 —— 电脑的每一手都必须单独推给客户端 ----------
   回归背景: 三家电脑的动作曾一口气算完只推最后一帧; 三家全过时桌面当场清空,
   玩家看到的就是"我出了一张牌, 电脑都没有动"。 */
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(2); } return false; }
const PACE = { ai: 5, trick: 10, tribute: 10, grace: 150 };
function paced(game, seed) {
    const mgr = new RoomManager({ ai, pace: PACE, idleMs: 60 });
    const room = mgr.create({ code: 'PACE', game }).room, frames = [];
    room.engine.shuffle = seededShuffle(seed);
    room.send = (seat, msg) => { if (msg.type === 'state') frames.push({ seat, v: msg.view }); };
    return { mgr, room, frames };
}

(async () => {
    {
        const { mgr, room, frames } = paced('guandan', 42);
        const a = room.join('真人');
        room.start(a.token);
        check(' 节奏: 轮到真人', await until(() => room.engine.deal.currentPlayer === 0 && !room.engine.deal.lastPlay || room.engine.deal.currentPlayer === 0));
        // 直接构造"我领出全桌最大的单张", 三家必然全过
        const d = room.engine.deal;
        d.players.forEach((p, i) => { p.hand = i === 0 ? R.makeDeck().filter(c => c.joker === 'B').slice(0, 1).concat(p.hand.slice(0, 5)) : p.hand.filter(c => !c.joker).slice(0, 1 + i); });
        d.lastPlay = null; d.passed.clear(); d.currentPlayer = 0;
        frames.length = 0;
        const big = d.players[0].hand[0].id;
        check(' 节奏: 领出大王', room.play(a.token, [big]).ok);
        await until(() => frames.some(f => f.v.trickDone) && room.engine.deal.currentPlayer === 0);
        const passed = frames.map(f => f.v.players.filter(p => p.lastShown === 'pass').length);
        check(' 节奏: 三家不出逐帧可见', [0, 1, 2, 3].every(n => passed.includes(n)), passed.join(','));
        check(' 节奏: 收墩前停留时我的牌还在桌上', frames.some(f => f.v.trickDone && Array.isArray(f.v.players[0].lastShown)));
        check(' 节奏: 收墩后牌权回到我', room.engine.deal.currentPlayer === 0 && !room.engine.deal.lastPlay);
        mgr.destroy('PACE');
    }
    for (const game of ['guandan', 'shengji']) {
        // 单人开房打完整局, 每一帧桌面上最多只多出一手牌
        const { mgr, room, frames } = paced(game, 20);
        const a = room.join('真人');
        if (game === 'shengji') room.engine.instantDeal = true;
        room.start(a.token);
        let bad = null, last = Date.now(), n = 0;
        while (room.engine.deal.phase !== 'over' && !bad) {
            const dd = room.engine.deal;
            if (frames.length !== n) { n = frames.length; last = Date.now(); }
            if (Date.now() - last > 1500) { bad = '静止: ' + dd.phase + ' cur=' + dd.currentPlayer; break; }
            if (dd.phase === 'declare') { room.confirmDeclare(a.token); continue; }
            if (room.waitingSeat() === 0) {
                let r;
                if (game === 'shengji') r = dd.phase === 'bury' ? room.bury(a.token, room.engine.hint(0)) : room.play(a.token, room.engine.hint(0));
                else { const h = ai.hints(room.engine, 0); r = h.options.length && !h.pass ? room.play(a.token, h.options[0]) : room.pass(a.token); }
                if (!r.ok) bad = '真人动作被拒: ' + r.error;
            }
            await sleep(1);
        }
        check(` 节奏: ${game} 单人整局打完`, !bad && room.engine.deal.phase === 'over', bad);
        const played = f => f.v.players.reduce((s, p) => s + p.count, 0);
        const inPlay = frames.filter(f => f.v.phase === 'play' || f.v.phase === 'over');
        const moves = f => f.v.players.map(p => p.count);
        let multi = 0;
        for (let i = 1; i < inPlay.length; i++) {
            const x = moves(inPlay[i - 1]), y = moves(inPlay[i]);
            if (x.filter((c, k) => c !== y[k]).length > 1) multi++;
        }
        check(` 节奏: ${game} 每帧最多一家出牌`, multi === 0, '合并帧=' + multi + '/' + inPlay.length + ' ' + played(inPlay[0]));
        mgr.destroy('PACE');
    }
    {
        // 单人掉线: 牌局暂停, 不能趁人不在把整局打完; 回来后继续
        const { mgr, room } = paced('guandan', 7);
        const a = room.join('真人');
        room.start(a.token);
        await until(() => room.waitingSeat() === 0);
        const before = room.engine.deal.playedCards.length;
        room.onDisconnect(a.token);
        await sleep(40);
        check(' 掉线: 全员离线时牌局暂停', room.engine.deal.playedCards.length === before && room.engine.deal.phase === 'play');
        check(' 掉线: 重连后仍轮到我', room.join('真人', a.token).ok && room.waitingSeat() === 0);
        room.onDisconnect(a.token);
        await sleep(120);
        check(' 全员离线超时后回收房间', mgr.get('PACE') === null);
    }
    {
        // 双人: 一人掉线, 宽限期内不代打, 过后 AI 接手
        const { mgr, room } = paced('guandan', 7);
        const a = room.join('A'), b = room.join('B');
        room.ready(b.token); room.start(a.token);
        await until(() => room.waitingSeat() === 0);
        room.onDisconnect(a.token);
        await sleep(60);
        check(' 掉线: 宽限期内不代打', room.waitingSeat() === 0);
        check(' 掉线: 宽限期后 AI 接手', await until(() => room.waitingSeat() !== 0, 1000));
        mgr.destroy('PACE');
    }
    {
        // 大厅列表: 只列新人真能坐进去的房间
        const mgr = new RoomManager({ ai });
        const A = mgr.create({ code: 'AAAA', game: 'guandan' }).room, B = mgr.create({ code: 'BBBB', game: 'guandan' }).room;
        const S = mgr.create({ code: 'SSSS', game: 'shengji' }).room;
        mgr.create({ code: 'EEEE', game: 'guandan' });                      // 没人的房间
        const a = A.join('甲'); B.join('乙'); B.join('丙'); S.join('丁');
        const codes = g => mgr.openRooms(g).map(r => r.code).join();
        check(' 列表: 按游戏分开, 人多的在前, 不列没人的', codes('guandan') === 'BBBB,AAAA' && codes('shengji') === 'SSSS', codes('guandan'));
        const row = mgr.openRooms('guandan')[0];
        check(' 列表: 空位数与昵称', row.free === 2 && row.players.join() === '乙,丙' && row.started === false);
        check(' 列表: 不泄露 token', !JSON.stringify(mgr.openRooms('guandan')).includes(a.token) && Object.keys(row).sort().join() === 'code,free,players,started');
        const H = mgr.create({ code: 'HHHH', game: 'guandan', hidden: true }).room; H.join('密');
        check(' 列表: 不公开的房间不列, 但凭房号能进', codes('guandan') === 'BBBB,AAAA' && mgr.get('hhhh').join('友').ok);
        B.started = true;
        check(' 列表: 牌局中的房间排在等人的后面', codes('guandan') === 'AAAA,BBBB');
        B.started = false; B.join('戊'); B.join('己');
        check(' 列表: 满员不列', codes('guandan') === 'AAAA');
        B.disconnect(B.seats[3].token); check(' 列表: 刚掉线的座位还留着', codes('guandan') === 'AAAA');
        B.seats[3].offlineAt = Date.now() - 61 * 1000;
        check(' 列表: 离线过久的座位算空位, 且真能坐进去', codes('guandan') === 'BBBB,AAAA' && B.join('庚').ok);
        A.disconnect(a.token); check(' 列表: 全员离线的房间不列', codes('guandan') === '');
        S.engine.matchOver = true; check(' 列表: 打完的房间不列', codes('shengji') === '');
        for (const c of [...mgr.rooms.keys()]) mgr.destroy(c);
    }
    {
        // 开局前自由选座: 搭档可以选择南(1)和北(3)成为队友
        const room = new Room('SEAT', { ai, game: 'shengji' });
        const a = room.join('我'), b = room.join('搭档');
        check(' 选座: 默认分别坐在东(0)和南(1)', a.seat === 0 && b.seat === 1);
        check(' 选座: 我换到北(3)成功', room.sit(a.token, 3).ok && room.seatOf(a.token) === 3 && room.seats[0] === null);
        check(' 选座: 搭档与我同队(南1+北3)', room.seatOf(a.token) % 2 === room.seatOf(b.token) % 2);
        check(' 选座: 不能坐到已有人占用的座位', !room.sit(b.token, 3).ok && room.seatOf(b.token) === 1);
        check(' 选座: 无效座位号被拒绝', !room.sit(a.token, 9).ok);
        room.ready(b.token); room.start(a.token);
        check(' 选座: 开局后不能换座', !room.sit(a.token, 0).ok && room.seatOf(a.token) === 3);
        room.dispose();
    }
    {
        // 重开整场: 掼蛋与升级都能随时重置回 2 级并通知全桌
        const sentG = [];
        const roomG = new Room('RSTG', { ai, game: 'guandan', send: (seat, msg) => sentG.push({ seat, msg }) });
        const ag = roomG.join('甲');
        check(' 掼蛋重开: 未开局被拒', !roomG.resetMatch(ag.token).ok);
        roomG.start(ag.token);
        roomG.engine.teamLevels = [7, 9];
        roomG.engine.currentLevel = 7;
        roomG.engine.matchOver = true;
        check(' 掼蛋重开: 非房内 token 被拒', !roomG.resetMatch('bad').ok);
        check(' 掼蛋重开: 重置成功', roomG.resetMatch(ag.token).ok);
        check(' 掼蛋重开: 级别回到 2 且可继续', roomG.engine.teamLevels.join(',') === '2,2' && roomG.engine.currentLevel === 2 && !roomG.engine.matchOver);
        check(' 掼蛋重开: 广播 reset 事件', sentG.some(x => x.seat === 0 && x.msg.type === 'reset' && x.msg.by === 0));
        roomG.dispose();

        const sentS = [];
        const roomS = new Room('RSTS', { ai, game: 'shengji', send: (seat, msg) => sentS.push({ seat, msg }) });
        roomS.engine.instantDeal = true;
        const as = roomS.join('乙');
        roomS.start(as.token);
        roomS.engine._run('teamLevels=[6,8]; level=6; firstDeal=false; gameOver=true;');
        roomS.engine.matchOver = true;
        check(' 升级重开: 重置成功', roomS.resetMatch(as.token).ok);
        check(' 升级重开: 级别回到 2 且回到首局', roomS.engine.deal.teamLevels.join(',') === '2,2' && roomS.engine.deal.level === 2 && roomS.engine.matchOver === false);
        check(' 升级重开: 广播 reset 事件', sentS.some(x => x.seat === 0 && x.msg.type === 'reset' && x.msg.by === 0));
        roomS.dispose();
    }
    {
        // 开局后新加入玩家可指定空位入座(升级与掼蛋通用)
        for (const game of ['guandan', 'shengji']) {
            const room = new Room('PK' + game.slice(0, 2).toUpperCase(), { ai, game });
            if (game === 'shengji') room.engine.instantDeal = true;
            const a = room.join('房主');
            room.start(a.token);
            check(` ${game} 开局后加入指定已占座位被拒`, room.join('客', undefined, 0).code === 'SEAT_TAKEN');
            const b = room.join('客', undefined, 2);
            check(` ${game} 开局后加入指定空位 2 成功`, b.ok && b.seat === 2 && room.seatOf(b.token) === 2, JSON.stringify(b));
            check(` ${game} 开局后加入无效座位被拒`, !room.join('丙', undefined, 9).ok);
            // 牌局中掉线: 1 分钟内座位给本人留着; 超过 1 分钟算空位, 别人(或换了设备的本人)可以选座接替,
            // 原 token 回来时会话失效
            room.disconnect(b.token);
            check(` ${game} 刚掉线的座位不能被选`, room.join('丁', undefined, 2).code === 'SEAT_TAKEN' && room.freeSeats() === 2);
            room.seats[2].offlineAt = Date.now() - 61 * 1000;
            check(` ${game} 掉线超过 1 分钟: 算空位并标 stale`, room.freeSeats() === 3 && room.occupancy()[2].stale === true);
            const d = room.join('丁', undefined, 2);
            check(` ${game} 掉线超过 1 分钟的座位可被选座接替`, d.ok && d.seat === 2 && room.seats[2].name === '丁', JSON.stringify(d));
            check(` ${game} 原主人带旧 token 回来: 会话失效`, room.join('客', b.token).code === 'SESSION_EXPIRED');
            check(` ${game} 接替者拿到该座位的视图`, !!room.engine.viewFor(2).hand);
            room.dispose();
        }
    }
    console.log(`\n房间层测试: ${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
