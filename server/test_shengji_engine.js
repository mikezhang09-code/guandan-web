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

/* 规则测试用 instantDeal 跳过 13 秒发牌等待; 发牌节奏本身由 testDealingPhase 单独验证 */
const mk = seed => new ShengjiEngine({shuffle: seededShuffle(seed), instantDeal: true});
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
    // 同一人可以用更高强度的不同花色反自己(不能用同强度或更低强度)
    const other = opt.suit === 'S' ? 'H' : 'S';
    const weak = e.declare(seat, other, opt.strength);
    check('不能用同强度反自己', weak.ok === false);
    const counterSuit = opt.strength < 2 ? other : 'NT';
    const counterStr = opt.strength < 2 ? 2 : 4;
    if (counterSuit === 'NT') {
        e._run(`players[${seat}].hand.push({id:99001,suit:'J',rank:null,joker:'B'},{id:99002,suit:'J',rank:null,joker:'B'});`);
    } else {
        e._run(`players[${seat}].hand.push({id:99001,suit:'${other}',rank:level,joker:null},{id:99002,suit:'${other}',rank:level,joker:null});`);
    }
    const higher = e.declare(seat, counterSuit, counterStr);
    check('自己可以用更高强度换花色反自己', higher.ok === true && e.deal.trumpSuit === counterSuit && e.deal.declaration.seat === seat, JSON.stringify(higher));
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

/* ---------- 3b. 逐张发牌 / 边发边抢主 / 跳过发牌(复刻单机 dealStep 节奏) ---------- */
function testDealingPhase() {
    section('逐张发牌与抢主节奏');
    let steps = 0;
    const e = new ShengjiEngine({shuffle: seededShuffle(9)});   // 真实 130ms 节奏
    e.onDealStep = () => { steps++; };
    e.isHuman = () => true;                                      // 四席真人
    e.startDeal();
    check('开局进入 dealing', e.deal.phase === 'dealing', e.deal.phase);
    check('先发第 1 张', e.deal.dealIdx === 1 && e.viewFor(0).hand.length === 1,
        e.deal.dealIdx + '/' + e.viewFor(0).hand.length);
    check('首张即推送状态', steps === 1, steps);
    check('视图带发牌进度', e.viewFor(0).dealTotal === 100 && e.viewFor(0).dealIdx === 1);
    check('发牌阶段下发亮主选项', Array.isArray(e.viewFor(0).declareOptions));
    check('发牌阶段底牌未生成', e.viewFor(0).kittyCount === 0, e.viewFor(0).kittyCount);

    e._clearDealTimer();                                         // 手动推进, 不等 13 秒
    const idxs = [];
    for (let i = 0; i < 20; i++) { e._dealTick(); idxs.push(e.deal.dealIdx); }
    check('发牌逐张递增', idxs.every((n, i) => i === 0 || n === idxs[i - 1] + 1), idxs.join(','));
    check('每张牌都推送', steps === 21, steps);
    check('手牌随发牌增长', e.viewFor(0).hand.length === Math.floor((e.deal.dealIdx + 3) / 4),
        e.deal.dealIdx + '/' + e.viewFor(0).hand.length);
    check('真人座位不被 AI 替亮主', e.deal.declaration === null, JSON.stringify(e.deal.declaration));

    const r = e.skipDeal();
    check('skipDeal 成功', r.ok === true, JSON.stringify(r));
    check('跳过发牌后进入抢主窗口', e.deal.phase === 'declare', e.deal.phase);
    check('跳过发牌后每人 25 张', e.snapshot().hands.every(h => h.length === 25));
    check('底牌 8 张', e.snapshot().kitty.length === 8);
    check('抢主窗口约 8 秒', e.viewFor(0).declareLeft >= 7 && e.viewFor(0).declareLeft <= 8,
        e.viewFor(0).declareLeft);
    check('抢主阶段下发亮主选项', Array.isArray(e.viewFor(0).declareOptions));
    check('发牌中重复 skipDeal 被拒', e.skipDeal().ok === false);

    let declared = false;
    for (let s = 0; s < 4 && !declared; s++) {
        const o = e.viewFor(s).declareOptions[0];
        if (o) declared = e.declare(s, o.suit, o.strength).ok;
    }
    check('抢主窗口内真人可叫主', declared);
    const c = e.confirmDeclare();
    check('提前收官成功', c.ok === true, JSON.stringify(c));
    check('收官后离开抢主窗口', e.deal.phase !== 'declare' && e.deal.phase !== 'dealing', e.deal.phase);
    e.dispose();
    check('dispose 清掉定时器', !e._timer && !e._dealTimer);

    // AI 抢主只能发生在非真人座位, 且发满 100 张后自动开抢主窗口
    const g = new ShengjiEngine({shuffle: seededShuffle(13)});
    g.isHuman = s => s === 0;
    g.startDeal(); g._clearDealTimer();
    for (let i = 0; i < 101 && g.deal.phase === 'dealing'; i++) g._dealTick();
    check('发满 100 张自动进入抢主窗口', g.deal.phase === 'declare', g.deal.phase);
    check('AI 抢主不占真人座位', !g.deal.declaration || g.deal.declaration.seat !== 0,
        JSON.stringify(g.deal.declaration));
    g.dispose();
}

/* ---------- 4. 无人亮主: 直接打无主牌 ---------- */
function testFirstDealRedeal() {
    section('无人亮主打无主');
    const e = mk(21);
    e.isHuman = () => true;                 // 四席真人 -> AI 不替亮主
    e.startDeal();
    check('开局仍是首局', e.snapshot().redeal === 0 && e._run('firstDeal') === true);
    e._run('declaration=null; trumpSuit=null;'); e._syncDeal();
    const r = e.confirmDeclare();
    check('首局无人亮主时收官成功', r.ok === true, JSON.stringify(r));
    check('首局无人亮主直接进入埋底', e.deal.phase === 'bury', e.deal.phase);
    check('首局无人亮主直接打无主', e.deal.trumpSuit === 'NT', e.deal.trumpSuit);
    check('不触发重洗(redeal=0)', e.snapshot().redeal === 0, e.snapshot().redeal);
    check('视图下发无主 trumpSuit=NT', e.viewFor(0).trumpSuit === 'NT', e.viewFor(0).trumpSuit);
    check('首局无人亮主收官后不再是首局', e._run('firstDeal') === false);
    e.dispose();

    // 后续局无人亮主同样直接打无主
    const h = mk(24);
    h.isHuman = () => true;
    h.startDeal();
    h._run('firstDeal=false; declaration=null; trumpSuit=null;'); h._syncDeal();
    const r2 = h.confirmDeclare();
    check('后续局无人亮主时收官成功', r2.ok === true, JSON.stringify(r2));
    check('后续局无人亮主直接打无主并进入埋底', h.deal.trumpSuit === 'NT' && h.deal.phase === 'bury',
        h.deal.trumpSuit + '/' + h.deal.phase);
    check('后续局不触发重洗(redeal=0)', h.snapshot().redeal === 0, h.snapshot().redeal);
    h.dispose();

    // 有人亮主时仍按亮主定主
    const g = mk(22);
    g.isHuman = () => true;
    g.startDeal();
    let seat = -1, opt = null;
    for (let s = 0; s < 4 && seat < 0; s++) {
        const o = g.viewFor(s).declareOptions[0];
        if (o) { seat = s; opt = o; }
    }
    if (seat < 0) { check('存在可亮主座位(数据前提)', false); g.dispose(); return; }
    check('亮主成功', g.declare(seat, opt.suit, opt.strength).ok === true);
    g.confirmDeclare();
    check('有人亮主时不重洗', g.snapshot().redeal === 0, g.snapshot().redeal);
    check('亮主者坐庄', g.deal.declarerSeat === seat, g.deal.declarerSeat + '/' + seat);
    check('进入埋底', g.deal.phase === 'bury', g.deal.phase);
    g.dispose();
}

/* ---------- 5. 埋底 ---------- */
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
    const vAfter = e.viewFor(seat);
    check('视图下发当前最大座位 trickLeader', vAfter.trickLeader === seat, 'trickLeader=' + vAfter.trickLeader);
    check('视图下发当前墩分值 trickPoints', typeof vAfter.trickPoints === 'number', String(vAfter.trickPoints));
    e._clearTimer();
}

/* ---------- 5b. 提示同源与跟牌合法性(主牌对子场景) ---------- */
function testHint() {
    section('提示与跟牌合法性');
    const setup = (e, hand1) => {
        e._run(`(()=>{
            trumpSuit='S'; level=2; buildSeq(); phase='play';
            const T=(suit,rank,id)=>({suit,rank,id,joker:null});
            players[0].hand=[T('S',10,9001),T('S',10,9002),T('H',3,9003)];
            players[1].hand=${JSON.stringify(hand1)};
            players[2].hand=[T('H',6,9030),T('C',7,9031)];
            players[3].hand=[T('H',8,9040),T('C',9,9041)];
            trick=[]; trickOrder=[0,1,2,3]; turnPos=0; leadSeat=0;
        })()`);
        e._syncDeal();
    };
    const T = (suit, rank, id) => ({suit, rank, id, joker: null});

    // 领出主牌对子, 跟家主牌无对子 -> 提示必须给出可合法跟出的散张
    const e = mk(9); e.isHuman = () => true;
    e.startDeal(); e.confirmDeclare();
    setup(e, [T('S',7,9011),T('S',8,9012),T('S',9,9013),T('H',4,9020),T('C',5,9021)]);
    check('领出主牌对子成功', e.play(0, [9001, 9002]).ok === true);
    e._syncDeal();
    check('轮到 1 号', e.deal.currentPlayer === 1);
    check('1 号主牌无对子', e._run('hasPair(players[1].hand,"T")') === false);
    const h = e.hint(1);
    check('提示给出 2 张', h.length === 2, JSON.stringify(h));
    check('提示牌在手里', h.every(id => e._run('players[1].hand.some(c=>c.id===' + id + ')')));
    check('按提示跟牌合法(无对子可跟散张)', e.play(1, h).ok === true, JSON.stringify(h));
    e.dispose();

    // 手里有主牌对子时, 提示必须给对子, 不能给大小王散张
    const g = mk(9); g.isHuman = () => true;
    g.startDeal(); g.confirmDeclare();
    setup(g, [T('H',2,9011),T('H',2,9012),T('S',7,9013),T('H',4,9020)]);
    g.play(0, [9001, 9002]); g._syncDeal();
    check('同花色级牌算对子', g._run('hasPair(players[1].hand,"T")') === true);
    const h2 = g.hint(1);
    check('提示给的是对子', g._run('hasPair(players[1].hand.filter(c=>'
        + JSON.stringify(h2) + '.includes(c.id)),"T")') === true, JSON.stringify(h2));
    check('按提示跟对子合法', g.play(1, h2).ok === true, JSON.stringify(h2));
    g.dispose();

    // 埋底阶段提示 = 单机 buryPicks
    // (四席真人时无人亮主会重洗重抓, 这里先让某个座位亮主把牌局推进到埋底)
    const b = mk(9); b.isHuman = () => true;
    b.startDeal();
    for (let s = 0; s < 4; s++) {
        const o = b.viewFor(s).declareOptions[0];
        if (o && b.declare(s, o.suit, o.strength).ok) break;
    }
    b.confirmDeclare();
    if (b.deal.phase === 'bury') {
        const hb = b.hint(b.deal.declarerSeat);
        check('埋底提示给 8 张', hb.length === 8, hb.length);
        check('埋底提示牌合法', b.bury(b.deal.declarerSeat, hb).ok === true);
    } else check('埋底阶段(数据前提)', false, b.deal.phase);
    b.dispose();

    // 提示/托管兜底: 穷举多局, 每一手提示都必须真能出(否则玩家按提示出牌会被拒)
    let hintBad = 0, hintChecked = 0;
    for (let seed = 1; seed <= 10; seed++) {
        const e2 = mk(seed);
        const hs = [seed % 4, (seed + 1) % 4];
        e2.isHuman = s => hs.includes(s);
        e2.startDeal();
        let guard = 0;
        while (guard++ < 3000 && e2.deal.phase !== 'over') {
            const d = e2.deal;
            if (d.phase === 'dealing') { e2._finishDealing(); continue; }
            if (d.phase === 'declare') { e2.finishDeclare(); continue; }
            if (d.phase === 'bury') {
                const s = d.declarerSeat;
                if (hs.includes(s)) { const hb2 = e2.hint(s); if (!e2.bury(s, hb2).ok) hintBad++; }
                else e2.autoDrive(e2.isHuman);
                continue;
            }
            const cur = d.currentPlayer;
            if (!hs.includes(cur)) { e2.autoDrive(e2.isHuman); continue; }
            const hh = e2.hint(cur);
            hintChecked++;
            if (!hh.length || !e2.play(cur, hh).ok) hintBad++;
        }
        e2.dispose();
    }
    check('穷举 10 局: 每手提示都可合法打出', hintBad === 0 && hintChecked > 50,
        'bad=' + hintBad + ' checked=' + hintChecked);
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

/* ---------- 9. 甩牌失败: 不罚分, 强制打出被压住的那一手 ---------- */
function testThrowFail() {
    section('甩牌失败');
    const e = mk(5);
    e.startDeal(); e.confirmDeclare(); e.autoDrive(() => false);   // 先跑到 VM 就绪
    e.nextDeal(); e.confirmDeclare();
    e.isHuman = () => true;
    if (e.deal.phase === 'bury') e.bury(e.deal.declarerSeat, e.hint(e.deal.declarerSeat));
    // 摆牌: 领出者甩 ♠A ♠3(非级牌), 下家有 ♠K → ♠3 会被压
    e._run(`(()=>{ level=2; trumpSuit='H'; buildSeq(); const L=trickOrder[0]; let id=1000;
        const c=(suit,rank)=>({id:id++,suit,rank,joker:null});
        players.forEach((p,i)=>{ p.hand = i===L ? [c('S',14),c('S',3),c('D',4)] : [c('S',13),c('D',5),c('D',6)]; }); })()`);
    e._syncDeal();
    const seat = e.deal.currentPlayer, hand = e.viewFor(seat).hand;
    const ids = hand.filter(c => c.suit === 'S').map(c => c.id), three = hand.find(c => c.rank === 3).id;
    const r = e.play(seat, ids), v = e.viewFor(seat);
    check('甩牌失败仍算出牌成功', r.ok === true, JSON.stringify(r));
    check('只打出被压的那一张', v.trick.length === 1 && v.trick[0].cards.length === 1 && v.trick[0].cards[0].id === three, JSON.stringify(v.trick));
    check('牌权交给下家', v.currentPlayer === (seat + 1) % 4, v.currentPlayer);
    check('全桌可见甩牌失败且无罚分', v.throwFail && v.throwFail.seat === seat && v.throwFail.back === 1 && !v.throwFail.penalty, JSON.stringify(v.throwFail));
    e.dispose();
}

/* ---------- 10. 结算字段: endDeal 会把庄家换成下一局的, 结果必须仍按本局的庄闲算 ---------- */
function testResultFields() {
    section('结算字段');
    let upset = 0, held = 0;
    for (let seed = 1; seed <= 16; seed++) {
        const e = mk(seed);
        e.startDeal(); e.confirmDeclare();
        const dealer = e._run('declarerSeat');
        e.autoDrive(() => false);
        const v = e.viewFor(0), r = v.result;
        check('seed' + seed + ' 本局庄家不变', r.dealerSeat === dealer && v.declarerSeat === dealer && r.dealerTeam === dealer % 2);
        check('seed' + seed + ' 得分可复算', r.defPoints === r.basePoints + r.bonus, JSON.stringify(r));
        check('seed' + seed + ' 胜方与得分一致', r.who === (r.defPoints < 80 ? r.dealerTeam : 1 - r.dealerTeam));
        check('seed' + seed + ' 下局庄家正确', r.declarerSeat === (dealer + (r.defPoints < 80 ? 2 : 1)) % 4);
        if (r.who === r.dealerTeam) held++; else upset++;
        e.dispose();
    }
    check('守庄与上台两种结局都覆盖到', upset > 0 && held > 0, held + '/' + upset);
}

testThrowFail();
testResultFields();
testDeal();
testDeclare();
testDeclareWindow();
testDealingPhase();
testFirstDealRedeal();
testBury();
testPlayValidation();
testHint();
testViewPrivacy();
testFullDeal(12);
testMultiDeals();

console.log('\n==== ' + passed + ' 通过 / ' + failed + ' 失败 ====');
process.exit(failed ? 1 : 0);
