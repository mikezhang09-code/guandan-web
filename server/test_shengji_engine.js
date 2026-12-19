'use strict';
/* 升级服务端权威内核测试 —— 用种子洗牌可复现。
   验证: 牌张守恒、叫主合法性、埋底、出牌权威校验、脱敏视图、结算升级、整局/整场推进。
   规则来自 shengji.html 同一份脚本(VM 装载), 因此也是"服务端与单机同源"的规格测试。 */

const {ShengjiEngine, seededShuffle} = require('./shengji-engine.js');

let passed = 0, failed = 0;
function check(name, cond, info) {
    if (cond) passed++;
    else { failed++; console.log('  ✗ ' + name + (info ? ' | ' + info : '')); }
}
function section(title) { console.log('\n== ' + title + ' =='); }

const mk = seed => new ShengjiEngine({shuffle: seededShuffle(seed)});
const totalCards = e => {
    const s = e.snapshot();
    return s.hands.reduce((n, h) => n + h.length, 0) + s.kitty.length
        + s.trick.reduce((n, t) => n + t.cards.length, 0) + s.playedCount;
};

/* ---------- 1. 发牌与守恒 ---------- */
function testDeal() {
    section('发牌与牌张守恒');
    for (const seed of [1, 7, 42]) {
        const e = mk(seed);
        e.startDeal();
        const s = e.snapshot();
        check('seed' + seed + ' 每人 25 张', s.hands.every(h => h.length === 25));
        check('seed' + seed + ' 底牌 8 张', s.kitty.length === 8);
        check('seed' + seed + ' 总牌 108', s.hands.reduce((n, h) => n + h.length, 0) + s.kitty.length === 108);
        check('seed' + seed + ' 叫主阶段', s.phase === 'declare');
        const ids = s.hands.flat().map(c => c.id).concat(s.kitty.map(c => c.id));
        check('seed' + seed + ' 牌 id 唯一', new Set(ids).size === 108);
        e._clearTimer();
    }
    // 权威洗牌: 不同种子应给出不同牌序
    const a = mk(1); a.startDeal(); const da = a.snapshot().hands[0].map(c => c.id).join(',');
    const b = mk(2); b.startDeal(); const db = b.snapshot().hands[0].map(c => c.id).join(',');
    check('不同种子牌序不同', da !== db);
    a._clearTimer(); b._clearTimer();
}

/* ---------- 2. 叫主合法性 ---------- */
function testDeclare() {
    section('叫主/反主');
    const e = mk(3);
    e.startDeal();
    // 构造可控局面: 清掉发牌过程中 AI 的抢主声明, 让亮主窗口回到"无人亮主"
    e._run('declaration=null; trumpSuit=null;');
    e._syncDeal();
    // 找一个有亮主选项的真人座位作为测试目标
    let seat = -1, opt = null;
    for (let s = 0; s < 4; s++) {
        const o = e._run(`declareOptions(${s}).filter(o=>canDeclare(${s},o.suit,o.strength))`);
        if (o.length) { seat = s; opt = o[0]; break; }
    }
    if (seat < 0) { check('存在可亮主座位(数据前提)', false); e._clearTimer(); return; }
    check('非法强度被拒', e.declare(seat, 'NT', 99).ok === false);
    check('不存在的花色被拒', e.declare(seat, 'X', 1).ok === false);
    const r = e.declare(seat, opt.suit, opt.strength);
    check('合法亮主成功', r.ok === true, JSON.stringify(r));
    check('声明已写入', !!e.deal.declaration && e.deal.declaration.seat === seat);
    check('主花色已设置', e.deal.trumpSuit === opt.suit);
    // 同一人不能反自己(换花色)
    const other = opt.suit === 'S' ? 'H' : 'S';
    const again = e.declare(seat, other, 4);
    check('自己不能反自己的主', again.ok === false);
    const over = e.confirmDeclare();
    check('收官成功', over.ok === true);
    check('收官后不是 declare', e.deal.phase !== 'declare');
    check('收官后再次叫主被拒', e.declare(0, 'S', 1).ok === false);
    e._clearTimer();
}

/* ---------- 3. 叫主窗口定时收官 ---------- */
function testDeclareWindow() {
    section('叫主窗口定时收官');
    const e = mk(5);
    e.startDeal();
    check('初始 declareLeft 约 8 秒', e.viewFor(0).declareLeft >= 7 && e.viewFor(0).declareLeft <= 8);
    check('窗口未结束前是 declare', e.deal.phase === 'declare');
    e._clearTimer();
}

/* ---------- 4. 埋底 ---------- */
function testBury() {
    section('埋底');
    const e = mk(11);
    e.startDeal();
    e.confirmDeclare();
    if (e.deal.phase !== 'bury') { e.autoDrive(() => true); }  // 若庄家是 AI, 手动触发到 bury 后停
    if (e.deal.phase === 'bury') {
        const seat = e.deal.declarerSeat;
        const hand = e.snapshot().hands[seat];
        check('非庄家埋底被拒', e.bury((seat + 1) % 4, hand.slice(0, 8).map(c => c.id)).ok === false);
        check('不足 8 张被拒', e.bury(seat, hand.slice(0, 3).map(c => c.id)).ok === false);
        check('非手里牌被拒', e.bury(seat, [99991, 99992, 99993, 99994, 99995, 99996, 99997, 99998]).ok === false);
        const r = e.bury(seat, hand.slice(0, 8).map(c => c.id));
        check('合法埋底成功', r.ok === true, JSON.stringify(r));
        check('埋底后进入出牌', e.deal.phase === 'play');
        check('埋底后庄家 25 张', e.snapshot().hands[seat].length === 25);
        check('埋底后底牌 8 张', e.snapshot().kitty.length === 8);
    } else {
        check('进入埋底阶段(数据前提)', false, 'phase=' + e.deal.phase);
    }
    e._clearTimer();
}

/* ---------- 5. 出牌权威校验 ---------- */
function testPlayValidation() {
    section('出牌权威校验');
    const e = mk(23);
    e.startDeal(); e.confirmDeclare();
    // 庄家埋底由内核推进(等价 AI 托管), 出牌留给测试自己驱动
    if (e.deal.phase === 'bury') { e._run('aiBury();'); e._syncDeal(); }
    if (e.deal.phase !== 'play') { check('进入出牌阶段(数据前提)', false, 'phase=' + e.deal.phase); e._clearTimer(); return; }
    const seat = e.deal.currentPlayer;
    const s = e.snapshot();
    check('非回合座位出牌被拒', e.play((seat + 1) % 4, [s.hands[seat][0].id]).ok === false);
    check('没选牌被拒', e.play(seat, []).ok === false);
    check('牌不在手里被拒', e.play(seat, [999991]).ok === false);
    // 领出: 单张必合法
    const r = e.play(seat, [s.hands[seat][0].id]);
    check('合法领出单张成功', r.ok === true, JSON.stringify(r));
    check('出牌后手牌 -1', e.snapshot().hands[seat].length === s.hands[seat].length - 1);
    check('出牌后 currentPlayer 推进', e.deal.currentPlayer !== seat || e.deal.phase === 'over');
    e._clearTimer();
}

/* ---------- 6. 脱敏视图 ---------- */
function testViewPrivacy() {
    section('脱敏视图');
    const e = mk(31);
    e.startDeal();
    const v = e.viewFor(0);
    check('视图带 seat', v.seat === 0);
    check('只给本人手牌', Array.isArray(v.hand) && v.hand.length === 25);
    check('别家只有张数', v.players.every(p => typeof p.count === 'number' && !('hand' in p)));
    check('declareOptions 只按本人算', Array.isArray(v.declareOptions));
    check('底牌内容不提前泄露', v.kitty === null);
    check('kittyCount 可见', v.kittyCount === 8);
    const other = e.viewFor(1);
    check('不同座位手牌不同', JSON.stringify(other.hand) !== JSON.stringify(v.hand));
    e._clearTimer();
}

/* ---------- 7. 整局与结算 ---------- */
function testFullDeal(n) {
    section('整局推进与结算 (' + n + ' 场)');
    let done = 0;
    for (let seed = 1; seed <= n; seed++) {
        const e = mk(seed);
        e.startDeal();
        e.confirmDeclare();
        e.autoDrive(() => false);   // 全 AI 托管跑完
        const s = e.snapshot();
        const ok = s.phase === 'over' && s.playedCount === 100
            && s.hands.every(h => h.length === 0) && !!s.result;
        if (ok) done++;
        else console.log('  seed' + seed + ' 未完: phase=' + s.phase + ' played=' + s.playedCount
            + ' hands=' + s.hands.map(h => h.length));
        if (ok) {
            check('seed' + seed + ' 结算底牌可见', Array.isArray(s.result.kittyPoints) === false && typeof s.result.kittyPoints === 'number');
            // 下一局
            const nx = e.nextDeal();
            check('seed' + seed + ' 下一局成功', nx.ok === true);
            check('seed' + seed + ' 下一局回到 declare', e.deal.phase === 'declare');
            check('seed' + seed + ' 下一局每人 25 张', e.snapshot().hands.every(h => h.length === 25));
        }
        e._clearTimer();
    }
    check(n + ' 场全部打完', done === n, done + '/' + n);
}

/* ---------- 8. 整场推进(多局连续) ---------- */
function testMultiDeals() {
    section('整场连续多局');
    const e = mk(77);
    e.startDeal();
    let deals = 0;
    for (let i = 0; i < 12; i++) {
        e.confirmDeclare();
        e.autoDrive(() => false);
        const s = e.snapshot();
        if (s.phase !== 'over') { check('第' + (i + 1) + '局打完', false); break; }
        deals++;
        if (s.matchOver) break;
        e.nextDeal();
    }
    check('连续 ' + deals + ' 局无异常', deals >= 5, 'deals=' + deals);
    check('级别在推进或已封顶', e.snapshot().teamLevels.every(l => l >= 2 && l <= 14));
    e._clearTimer();
}

testDeal();
testDeclare();
testDeclareWindow();
testBury();
testPlayValidation();
testViewPrivacy();
testFullDeal(12);
testMultiDeals();

console.log('\n==== ' + passed + ' 通过 / ' + failed + ' 失败 ====');
process.exit(failed ? 1 : 0);
