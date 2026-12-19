'use strict';
/* 服务端权威内核测试。对照 guandan.html 的流程规格:
   牌张守恒、非法出牌拒绝、进贡分配、抗贡、结算升级、三打A、整局能打完。
   种子洗牌保证失败可复现。用法: node server/test_engine.js [局数] */

const R = require('../rules.js');
const { GuandanEngine, seededShuffle, team } = require('./engine.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) { pass++; }
    else { fail++; console.log('  ✗ ' + name + (detail ? ' — ' + detail : '')); }
}

/* 简单自动出牌器: 枚举所有合法出法, 领出时挑手数最少的一手, 跟牌时挑能压的最小一手。 */
function autoMove(engine, seat) {
    const d = engine.deal;
    const hand = d.players[seat].hand;
    const lvl = engine.currentLevel;
    const req = d.lastPlay ? d.lastPlay.desc : null;
    const moves = R.genMoves(hand, lvl);
    let best = null;
    for (const cards of moves) {
        const desc = R.choosePlay(R.evaluateSelection(cards, lvl), req);
        if (!desc) continue;
        if (!req) {
            // 领出: 优先把剩下的牌用最少手出完(用剩余张数近似)
            const score = hand.length - cards.length;
            if (!best || score > best.score) best = { cards, score };
        } else {
            // 跟牌: 最小的能压的一手
            const v = desc.category === 'bomb' ? 1000 + desc.strength : desc.value;
            if (!best || v < best.v) best = { cards, v };
        }
    }
    return best ? best.cards.map(c => c.id) : null;
}

/* 把一整局打完(含还贡), 返回本局是否守恒、是否打完。 */
function playOneDeal(engine, seed, opts = {}) {
    const humanSeats = opts.humanSeats || new Set(); // 这些座位用 submitReturn 走还贡意图
    let snap = engine.startDeal();
    const initialTotal = snap.hands.reduce((s, h) => s + h.length, 0);
    check(`seed${seed} 发牌守恒 108`, initialTotal === 108, '实际 ' + initialTotal);
    check(`seed${seed} 人均 27 张`, snap.hands.every(h => h.length === 27), JSON.stringify(snap.hands.map(h => h.length)));

    let guard = 0;
    while (engine.deal.phase !== 'over' && guard++ < 4000) {
        const d = engine.deal;
        if (d.phase === 'return') {
            if (d.returnMode) {
                const seat = d.returnMode.receiver;
                const cand = engine.returnCandidates(seat);
                const res = engine.submitReturn(seat, cand[0].id);
                check(`seed${seed} 还贡意图被接受`, res.ok, res.error);
            }
            continue;
        }
        const seat = d.currentPlayer;
        const ids = autoMove(engine, seat);
        const res = ids ? engine.play(seat, ids) : engine.pass(seat);
        if (!res.ok) {
            check(`seed${seed} 自动出牌合法`, false, 'seat' + seat + ' ' + res.error);
            break;
        }
        // 每步守恒: 手牌 + 已出牌 = 108
        const inHands = engine.deal.players.reduce((s, p) => s + p.hand.length, 0);
        const total = inHands + engine.deal.playedCards.length;
        if (total !== 108) {
            check(`seed${seed} 出牌过程守恒`, false, '步' + guard + ' 总数' + total);
            break;
        }
    }
    check(`seed${seed} 整局能打完`, engine.deal.phase === 'over', 'guard=' + guard + ' phase=' + engine.deal.phase);
    check(`seed${seed} 四家全部出完`, engine.deal.players.every(p => p.finished), JSON.stringify(engine.deal.players.map(p => p.finished)));
    check(`seed${seed} 名次 4 家`, engine.deal.result && engine.deal.result.order.length === 4, JSON.stringify(engine.deal.result && engine.deal.result.order));
    return engine.deal.result;
}

/* ---------- 用例 1: 非法出牌被拒 ---------- */
function testIllegal() {
    console.log('\n[非法出牌校验]');
    const e = new GuandanEngine({ shuffle: seededShuffle(1) });
    e.startDeal();
    const e2 = new GuandanEngine({ shuffle: seededShuffle(1) });
    e2.startDeal();
    const seat = e.deal.currentPlayer;
    const hand = e.deal.players[seat].hand;

    // 牌不在手里
    const fakeId = 99999;
    check('不在手里的牌被拒', e.play(seat, [fakeId]).ok === false);
    // 空出牌
    check('空出牌被拒', e.play(seat, []).ok === false);
    // 不是当前座位
    const otherSeat = (seat + 1) % 4;
    check('非当前座位出牌被拒', e.play(otherSeat, [hand[0].id]).ok === false);
    // 领出时不能 pass
    check('领出不能不出', e.pass(seat).ok === false);
    // 单张领出合法
    check('合法单张被接受', e.play(seat, [hand[0].id]).ok === true);
    // 轮到别人后, 原座位再出被拒
    check('出牌后再次出牌被拒', e.play(seat, [hand[1].id]).ok === false);
}

/* ---------- 用例 2: 跟牌必须压得过 ---------- */
function testFollowRule() {
    console.log('\n[跟牌合法性]');
    const e = new GuandanEngine({ shuffle: seededShuffle(7) });
    e.startDeal();
    const seat = e.deal.currentPlayer;
    // 领出一张最大的牌(大王) → 别人必然压不过
    const hand = e.deal.players[seat].hand;
    const bigJoker = hand.find(c => c.joker === 'B');
    if (bigJoker) {
        const r = e.play(seat, [bigJoker.id]);
        check('大王领出被接受', r.ok, r.error);
        const next = e.deal.currentPlayer;
        // 挑一张普通单张(非王非炸弹)去压大王 —— 必然压不过, 应被拒。
        // 注意炸弹能通杀单张, autoMove 会优先选炸弹, 所以这里不能用它。
        const nh = e.deal.players[next].hand;
        const plain = nh.find(c => !c.joker && !R.isWild(c, e.currentLevel));
        if (plain) {
            const r2 = e.play(next, [plain.id]);
            check('普通单张压不过大王被拒', r2.ok === false, '竞然接受了 ' + R.rankText(plain));
        } else {
            check('跟牌座位有普通单张可测', false, 'seed7 无普通牌');
        }
    } else {
        check('找到大王', false, '首手无大王, seed7');
    }
}

/* ---------- 用例 3: 结算升级映射 ---------- */
function testScoring() {
    console.log('\n[结算升级映射]');
    // 手工摆 finishedOrder, 直接调 _endDeal 验证 gain 映射
    const cases = [
        { name: '头游+队友二游 → 升3', order: [0, 2, 1, 3], winTeam: 0, gain: 3 },
        { name: '头游+队友三游 → 升2', order: [0, 1, 2, 3], winTeam: 0, gain: 2 },
        { name: '头游+队友四游 → 升1', order: [0, 1, 3, 2], winTeam: 0, gain: 1 }
    ];
    for (const tc of cases) {
        const e = new GuandanEngine({ shuffle: seededShuffle(3) });
        e.startDeal();
        e.deal.players.forEach(p => p.finished = true);
        e.deal.finishedOrder = tc.order.map(i => e.deal.players[i]);
        e._endDeal();
        check(tc.name, e.deal.result.gain === tc.gain && e.deal.result.winTeam === tc.winTeam,
            'gain=' + e.deal.result.gain + ' winTeam=' + e.deal.result.winTeam);
        check(tc.name + ' 下局级牌随头游方', e.currentLevel === e.teamLevels[tc.winTeam]);
    }
}

/* ---------- 用例 4: 过A与三打A ---------- */
function testLevelA() {
    console.log('\n[过A / 三打A]');
    // 打A方头游且队友二游 → 过A获胜
    {
        const e = new GuandanEngine({ shuffle: seededShuffle(5) });
        e.teamLevels = [14, 10];
        e.currentLevel = 14;
        e.startDeal();
        e.deal.players.forEach(p => p.finished = true);
        e.deal.finishedOrder = [0, 2, 1, 3].map(i => e.deal.players[i]);
        e._endDeal();
        check('打A双下过A获胜', e.matchOver === true && e.winner === 0, JSON.stringify(e.deal.result.notes));
    }
    // 打A方头游但队友四游 → gain=1, 打A未过, 不降级
    {
        const e = new GuandanEngine({ shuffle: seededShuffle(5) });
        e.teamLevels = [14, 10];
        e.currentLevel = 14;
        e.startDeal();
        e.deal.players.forEach(p => p.finished = true);
        e.deal.finishedOrder = [0, 1, 3, 2].map(i => e.deal.players[i]);
        e._endDeal();
        check('打A未过不结束', e.matchOver === false && e.aFails[0] === 1, JSON.stringify(e.deal.result.notes));
    }
    // 三次打A未过 → 降回2级
    {
        const e = new GuandanEngine({ shuffle: seededShuffle(5) });
        e.teamLevels = [14, 10]; e.aFails = [2, 0]; e.currentLevel = 14;
        e.startDeal();
        e.deal.players.forEach(p => p.finished = true);
        e.deal.finishedOrder = [0, 1, 3, 2].map(i => e.deal.players[i]);
        e._endDeal();
        check('三打A未过降回2级', e.teamLevels[0] === 2 && e.aFails[0] === 0, JSON.stringify(e.deal.result.notes));
    }
}

/* ---------- 用例 5: 进贡分配(单下/双下/抗贡) ---------- */
function testTribute() {
    console.log('\n[进贡分配]');
    const setup = order => {
        const e = new GuandanEngine({ shuffle: seededShuffle(1) });
        e.startDeal();
        e.prevOrder = order;
        e.currentLevel = 2;
        return e;
    };
    // 单下: 末游贡给头游
    {
        const e = setup([0, 1, 2, 3]);
        e._runTribute();
        const t = e.deal.tribute.transfers[0];
        check('单下: 末游贡给头游', t.payer === 3 && t.receiver === 0);
        check('单下: 贡牌非百搭', !R.isWild(t.card, 2));
        check('单下: 一张待还贡', e.deal.pendingReturns.length === 1);
        check('单下: 贡牌者先出', e.deal.tributeLead === 3);
    }
    // 双下: 头二游同队, 三四名各贡一张给头二游
    {
        const e = setup([0, 2, 1, 3]);   // 0,2 一队为头二游
        e._runTribute();
        const ts = e.deal.tribute.transfers;
        check('双下: 两张进贡', ts.length === 2);
        check('双下: 接收方是头二游', ts.map(t => t.receiver).sort().join(',') === '0,2');
        check('双下: 进贡方是三四名', ts.map(t => t.payer).sort().join(',') === '1,3');
    }
    // 抗贡: 进贡方合计两张大王 → 免进贡
    {
        const e = setup([0, 1, 2, 3]);
        const jokers = e.deal.players.flatMap(p => p.hand.filter(c => c.joker === 'B'));
        e.deal.players.forEach(p => p.hand = p.hand.filter(c => c.joker !== 'B'));
        e.deal.players[3].hand.push(jokers[0], jokers[1]);
        e._runTribute();
        check('抗贡: 免进贡', e.deal.tribute.transfers.length === 0);
        check('抗贡: 头游先出', e.deal.tributeLead === 0);
    }
}

/* ---------- 用例 6: 人类还贡意图 ---------- */
function testHumanReturn() {
    console.log('\n[人类还贡意图]');
    const e = new GuandanEngine({ shuffle: seededShuffle(1) });
    e.isHuman = seat => seat === 0;   // 座位0由人类控制
    e.startDeal();
    e.prevOrder = [0, 1, 2, 3];       // 触发进贡, 末游(3)贡给头游(0)
    e.currentLevel = 2;
    e._runTribute();
    // 还贡方是谁? payer=3, receiver=0 → 座位0(人类)要还贡
    const d = e.deal;
    check('人类还贡回合被挂起', d.phase === 'return' && d.returnMode && d.returnMode.receiver === 0,
        JSON.stringify(d.returnMode));
    // 非法还贡(选一张 >10 的牌, 若有的话)
    const cand = e.returnCandidates(0);
    const big = e.deal.players[0].hand.find(c => !c.joker && c.rank > 10);
    if (big) {
        const r = e.submitReturn(0, big.id);
        check('大于10的还贡被拒', r.ok === false, r.error);
    }
    // 合法还贡
    const r2 = e.submitReturn(0, cand[0].id);
    check('合法还贡被接受', r2.ok === true, r2.error);
    check('还贡后进入出牌阶段', e.deal.phase === 'play', 'phase=' + e.deal.phase);
    check('还贡后由贡牌者先出', e.deal.currentPlayer === 3, 'current=' + e.deal.currentPlayer);
}

/* ---------- 用例 7: 视图脱敏 ---------- */
function testViewPrivacy() {
    console.log('\n[视图脱敏]');
    const e = new GuandanEngine({ shuffle: seededShuffle(11) });
    e.startDeal();
    const v0 = e.viewFor(0);
    const v1 = e.viewFor(1);
    check('视图只含本人手牌字段', Array.isArray(v0.hand) && Array.isArray(v1.hand));
    check('他人手牌不出现在视图', !('hands' in v0), 'hands 是内部快照字段');
    check('他人只暴露张数', v0.players.every(p => typeof p.count === 'number' && !('hand' in p)));
}

/* ---------- 用例 8: 多局整场可推进 ---------- */
function testMultiDeals(n) {
    console.log('\n[多局整场推进]');
    let matches = 0, deals = 0;
    for (let seed = 1; seed <= n; seed++) {
        const e = new GuandanEngine({ shuffle: seededShuffle(seed) });
        let d = 0;
        while (!e.matchOver && d < 40) {
            playOneDeal(e, seed);
            deals++;
            d++;
            if (e.matchOver) break;
            try { e.nextDeal(); } catch (err) { check(`seed${seed} nextDeal`, false, err.message); break; }
        }
        check(`seed${seed} 整场能结束(过A)`, e.matchOver === true, '打了 ' + d + ' 局未结束');
        matches++;
    }
    console.log(`  完成 ${matches} 场 / ${deals} 局`);
}

/* ---------- 运行 ---------- */
const n = Math.max(1, Number(process.argv[2] || 5));
testIllegal();
testFollowRule();
testScoring();
testLevelA();
testTribute();
testHumanReturn();
testViewPrivacy();
testMultiDeals(n);

console.log(`\n内核测试: ${pass} 通过, ${fail} 失败`);
process.exit(fail ? 1 : 0);
