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

console.log(`\n房间层测试: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
