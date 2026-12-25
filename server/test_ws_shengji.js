'use strict';
/* 升级联机端到端测试: 真实 WebSocket 客户端, 验证 create(game=shengji) → 加入 → 准备
   → 叫主 → 埋底 → 出牌 → 脱敏 → 重连 的完整信令闭环。 */
const { createServer } = require('./index.js');

let pass = 0, fail = 0;
function check(name, cond, detail) {
    if (cond) pass++;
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
    states() { return this.msgs.filter(m => m.type === 'state'); }
    errors() { return this.msgs.filter(m => m.type === 'error'); }
    close() { try { this.ws.close(); } catch { /* ignore */ } }
}

(async () => {
    const app = createServer({ heartbeat: false });
    await app.listen(0, '127.0.0.1');
    const url = `ws://127.0.0.1:${app.httpServer.address().port}/ws`;
    console.log('测试服务:', url);

    const cs = [new Client(url), new Client(url), new Client(url), new Client(url)];
    await Promise.all(cs.map(c => c.ready()));
    await sleep(60);
    check('四客户端连上', cs.every(c => c.msgs.some(m => m.type === 'hello')));

    // 1. 建升级房
    cs[0].send({ type: 'create', game: 'shengji', name: '东' });
    await sleep(120);
    const cr = cs[0].last('created');
    check('建房成功', !!cr, JSON.stringify(cs[0].errors()));
    check('房间标记为 shengji', cr && cr.game === 'shengji', cr && cr.game);

    // 2. 其余加入
    for (let i = 1; i < 4; i++) cs[i].send({ type: 'join', code: cr.code, name: '南西北'[i - 1] });
    await sleep(180);
    check('三客户端加入', cs.slice(1).every(c => !!c.last('joined')));
    check('joined 带 game', cs[1].last('joined').game === 'shengji');

    // 3. 全准备 + 开局
    cs.forEach(c => c.send({ type: 'ready', value: true }));
    await sleep(120);
    cs[0].send({ type: 'start' });
    await sleep(500);
    const dealingStates = cs[0].states().filter(s => s.view.phase === 'dealing');
    check('开局后收到 state', cs[0].states().length > 0);
    check('进入逐张发牌阶段', dealingStates.length >= 2, 'frames=' + dealingStates.length);
    check('发牌逐张递增', dealingStates.length >= 2
        && dealingStates[dealingStates.length - 1].view.dealIdx > dealingStates[0].view.dealIdx,
        dealingStates.map(s => s.view.dealIdx).join(','));
    check('手牌随发牌增长', dealingStates.length >= 2
        && dealingStates[dealingStates.length - 1].view.hand.length >= dealingStates[0].view.hand.length);
    check('视图带发牌进度', dealingStates[0].view.dealTotal === 100 && dealingStates[0].view.dealIdx >= 1);
    check('四真人时 AI 不替人亮主', !dealingStates.slice(-1)[0].view.declaration);
    check('发牌阶段底牌未生成', dealingStates.slice(-1)[0].view.kittyCount === 0);
    check('发牌阶段下发亮主选项', Array.isArray(dealingStates.slice(-1)[0].view.declareOptions));

    // 3b. 跳过发牌 → 抢主窗口
    cs[0].send({ type: 'skipDeal' });
    await sleep(250);
    const st0 = cs[0].states().slice(-1)[0];
    check('跳过发牌后进入抢主窗口', st0 && st0.view.phase === 'declare', st0 && st0.view.phase);
    check('每人 25 张', st0 && st0.view.hand.length === 25, st0 && st0.view.hand.length);
    check('别家只有张数', st0 && st0.view.players.every(p => !('hand' in p)));
    check('底牌内容不下发', st0 && st0.view.kitty === null);
    check('抢主倒计时可见', st0 && st0.view.declareLeft >= 7 && st0.view.declareLeft <= 8,
        st0 && st0.view.declareLeft);
    check('带 declareOptions', st0 && Array.isArray(st0.view.declareOptions));

    // 4. 非法叫主被拒
    cs[0].send({ type: 'declare', suit: 'X', strength: 9 });
    await sleep(120);
    check('非法叫主被拒', cs[0].errors().length >= 1, JSON.stringify(cs[0].errors()));

    // 5. 合法叫主(若该座位有选项)
    const opts = st0.view.declareOptions;
    if (opts.length) {
        cs[0].send({ type: 'declare', suit: opts[0].suit, strength: opts[0].strength });
        await sleep(150);
        const st = cs[0].states().slice(-1)[0];
        check('叫主后主花色更新', st && st.view.declaration && st.view.declaration.seat === 0,
            st && JSON.stringify(st.view.declaration));
    } else {
        check('叫主选项为空则跳过合法叫主(数据前提)', true);
    }

    // 6. 提前收官叫主窗口
    // 四席真人时可能没人亮主 -> 按竞赛规则重洗重抓, 回到发牌阶段; 循环处理直到离开叫主
    for (let attempt = 0; attempt < 4; attempt++) {
        // 一个人点「看好了」不能掐掉别人的反主时间; 全员点过才提前收官
        cs[0].send({ type: 'confirmDeclare' });
        await sleep(150);
        const half = cs[0].states().slice(-1)[0];
        if (attempt === 0) check('单人确认不收官, 且下发确认名单', half.view.phase === 'declare' && half.confirmed.join() === '0',
            half.view.phase + ' ' + JSON.stringify(half.confirmed));
        cs.slice(1).forEach(c => c.send({ type: 'confirmDeclare' }));
        await sleep(300);
        const cur = cs[0].states().slice(-1)[0];
        if (!cur || cur.view.phase !== 'dealing') break;
        // 重洗重抓: 补一次跳过发牌, 回到抢主窗口后再收官
        cs[0].send({ type: 'skipDeal' });
        await sleep(300);
    }
    const st1 = cs[0].states().slice(-1)[0];
    check('收官后离开 declare', st1 && st1.view.phase !== 'declare', st1 && st1.view.phase);
    check('收官后主花色已定', st1 && !!st1.view.trumpSuit, st1 && st1.view.trumpSuit);

    // 7. 埋底(若庄家是真人且停在 bury)
    if (st1 && st1.view.phase === 'bury') {
        const seat = st1.view.declarerSeat;
        const owner = cs[seat];
        const sv = owner.states().slice(-1)[0];
        check('庄家视图有 33 张', sv && sv.view.hand.length === 33, sv && sv.view.hand.length);
        const ids = sv.view.hand.slice(0, 8).map(c => c.id);
        owner.send({ type: 'bury', cards: ids });
        await sleep(250);
        const st2 = owner.states().slice(-1)[0];
        check('埋底后进入出牌', st2 && st2.view.phase === 'play', st2 && st2.view.phase);
        check('埋底后庄家 25 张', st2 && st2.view.hand.length === 25, st2 && st2.view.hand.length);
    } else {
        check('庄家由 AI 托管, 收官后已进入出牌', st1 && st1.view.phase === 'play', st1 && st1.view.phase);
    }

    // 8. 真实出牌意图(找当前回合的客户端)
    const curView = cs.map(c => c.states().slice(-1)[0]).find(s => s && s.view.phase === 'play');
    if (curView) {
        const seat = curView.view.currentPlayer;
        const c = cs[seat];
        const sv = c.states().slice(-1)[0];
        check('回合座位与连接一致', sv && sv.view.seat === seat, sv && sv.view.seat);
        const ids = [sv.view.hand[0].id];
        const errBefore = c.errors().length;
        c.send({ type: 'play', cards: ids });
        await sleep(250);
        const after = c.states().slice(-1)[0];
        check('出牌后手牌 -1', after && after.view.hand.length === sv.view.hand.length - 1,
            after && (sv.view.hand.length + '->' + after.view.hand.length));
        check('出牌无新增错误', c.errors().length === errBefore, JSON.stringify(c.errors().slice(errBefore)));
    } else {
        check('拿到出牌阶段视图', false);
    }

    // 8b. 提示走服务端同源 AI: 按提示出牌必须合法
    const latest = cs.map(c => c.states().slice(-1)[0]).find(s => s && s.view.phase === 'play');
    if (latest) {
        const hc = cs[latest.view.currentPlayer];
        hc.send({ type: 'hint' });
        await sleep(200);
        const hm = hc.msgs.slice().reverse().find(m => m.type === 'hint');
        check('提示信令返回牌', hm && Array.isArray(hm.cards) && hm.cards.length > 0, JSON.stringify(hm));
        if (hm && hm.cards.length) {
            const eb = hc.errors().length;
            hc.send({ type: 'play', cards: hm.cards });
            await sleep(200);
            check('按提示出牌无错误', hc.errors().length === eb, JSON.stringify(hc.errors().slice(eb)));
        }
    }

    // 9. 掼蛋专有指令在升级房被拒
    cs[0].send({ type: 'return', cardId: 1 });
    await sleep(100);
    check('升级房拒绝掼蛋指令', cs[0].errors().length >= 2);

    // 10. 重连
    const tok = cs[1].last('joined').token;
    cs[1].close();
    await sleep(120);
    const c1b = new Client(url);
    await c1b.ready();
    c1b.send({ type: 'join', code: cr.code, name: '南', token: tok });
    await sleep(200);
    const re = c1b.last('joined');
    check('凭 token 重连回原座位', re && re.reconnected === true && re.seat === 1, JSON.stringify(re));
    check('重连带回视图', re && re.view && typeof re.view.seat === 'number');

    // 11. 重开整场
    cs[0].send({ type: 'reset' });
    await sleep(250);
    const rstMsg = cs[0].last('reset');
    const rstState = cs[0].states().slice(-1)[0];
    check('收到重开整场广播', !!rstMsg && rstMsg.by === 0, JSON.stringify(rstMsg));
    check('重开整场后回到 2 级并进入发牌/抢主', rstState && rstState.view.teamLevels.join(',') === '2,2'
        && (rstState.view.phase === 'dealing' || rstState.view.phase === 'declare'), JSON.stringify(rstState && rstState.view && { teamLevels: rstState.view.teamLevels, phase: rstState.view.phase }));

    cs.forEach(c => c.close());
    c1b.close();
    await app.close();
    console.log(`\n升级 WebSocket 端到端测试: ${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
