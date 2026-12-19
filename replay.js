/* 牌局回看的数据层: 把一局的记录展开成一帧一帧的牌面。纯函数, 浏览器和 Node 测试共用。
   记录来自 gamelog.js 的牌局历史(单机 GLOG / SLOG, 联机由服务端在局末下发), 牌一律是 'S10' / 'JB' 这样的短串。 */
(function (root) {
  'use strict';
  const SUITS = ['S', 'H', 'C', 'D'], SYM = {S: '♠', H: '♥', C: '♣', D: '♦'};
  const RANK = {11: 'J', 12: 'Q', 13: 'K', 14: 'A'};
  const rankText = r => RANK[r] || String(r);
  const isStr = s => typeof s === 'string' && /^(J[SB]|[SHCD]([2-9]|1[0-4]))$/.test(s);

  function parse(s) { return s[0] === 'J' ? {joker: s[1]} : {suit: s[0], rank: +s.slice(1)}; }
  function cardText(s) { const c = parse(s); return c.joker ? (c.joker === 'B' ? '大王' : '小王') : SYM[c.suit] + rankText(c.rank); }
  const cardsText = a => a.map(cardText).join(' ');
  const trumpText = t => t === 'NT' ? '无主' : ({S: '黑桃', H: '红桃', C: '梅花', D: '方块'})[t] || '—';

  function isTrump(c, rec) { return !!c.joker || c.rank === rec.level || c.suit === rec.trump; }
  function sortKey(s, rec) {
    const c = parse(s), suit = c.joker ? 0 : 3 - SUITS.indexOf(c.suit);
    if (c.joker) return 9000 + (c.joker === 'B' ? 10 : 0);
    if (rec.game === 'shengji') {
      if (c.rank === rec.level) return 8000 + (c.suit === rec.trump ? 100 : 0) + suit;
      return (isTrump(c, rec) ? 7000 : suit * 1000) + c.rank;
    }
    return (c.rank === rec.level ? 15 : c.rank) * 10 + suit;
  }
  const sorted = (hand, rec) => hand.slice().sort((a, b) => sortKey(b, rec) - sortKey(a, rec));
  function take(hand, cards) {            // 从手牌里拿走这些牌; 记录损坏时返回 null
    const h = hand.slice();
    for (const c of cards) { const i = h.indexOf(c); if (i < 0) return null; h.splice(i, 1); }
    return h;
  }

  /* 支持三种输入: 单局记录、「全部下载」的合集、⚑ 按钮导出的反馈文件。返回记录数组, 不认识的返回 [] */
  function normalize(obj) {
    if (!obj || typeof obj !== 'object') return [];
    if (Array.isArray(obj)) return obj.flatMap(normalize);
    if (Array.isArray(obj.deals)) return obj.deals.flatMap(normalize);
    if (obj.log && typeof obj.log === 'object') return normalize({...obj.log, reportNote: obj.note, source: '反馈'});
    if ((obj.game !== 'guandan' && obj.game !== 'shengji') || !Array.isArray(obj.moves)) return [];
    const okHands = h => Array.isArray(h) && h.length === 4 && h.every(x => Array.isArray(x) && x.every(isStr));
    if (obj.game === 'guandan' ? !okHands(obj.dealt) : !(Array.isArray(obj.deck) && obj.deck.length === 108 && obj.deck.every(isStr))) return [];
    const okList = a => a === undefined || (Array.isArray(a) && a.every(isStr));
    if (!obj.moves.every(m => m && [0, 1, 2, 3].includes(m.seat) && okList(m.play) && okList(m.cards) && okList(m.throwFailed) && okList(m.forced))) return [];
    if (!okList(obj.buried) || (obj.handsAtPlay && !okHands(obj.handsAtPlay))) return [];
    return [obj];
  }

  /* 电脑的建议与实际出法是否不同。掼蛋只比点数(同点不同花色的对子是同一手), 升级花色有意义, 全比 */
  function differs(move, game) {
    const ai = move.ai;
    if (!move.human && ai === undefined) return false;
    if (ai === undefined || ai === null) return false;
    if (game === 'guandan') {
      if (ai === 'pass' || move.pass) return (ai === 'pass') !== !!move.pass;
      const key = a => a.map(s => s[0] === 'J' ? s : s.slice(1)).sort().join();
      return ai.type !== move.type || key(ai.play) !== key(move.play);
    }
    return ai.slice().sort().join() !== (move.cards || []).slice().sort().join();
  }
  function aiText(ai, game) {
    if (!ai) return '';
    if (ai === 'pass') return '不出';
    return game === 'guandan' ? ai.type + '（' + cardsText(ai.play) + '）' : cardsText(ai);
  }

  /* 帧: {kind, hands[4], table[4](本墩各家: 牌数组 / 'pass' / null), seat, move(动作下标), trick, text, points, human, ai, diff} */
  function build(rec, nameOf) {
    nameOf = nameOf || (s => (rec.names && rec.names[s]) || '座位' + (s + 1));
    return rec.game === 'shengji' ? buildShengji(rec, nameOf) : buildGuandan(rec, nameOf);
  }
  function maker(rec) {
    const frames = [];
    const push = (st, extra) => frames.push({
      hands: st.hands.map(h => sorted(h, rec)), table: st.table.slice(), trick: st.trick, points: st.points,
      seat: -1, move: -1, human: false, ai: '', diff: false, ...extra});
    return {frames, push};
  }
  const broken = i => { throw new Error('记录不完整：第 ' + (i + 1) + ' 手的牌不在手里'); };

  function buildGuandan(rec, nameOf) {
    const {frames, push} = maker(rec);
    const st = {hands: rec.dealt.map(h => h.slice()), table: [null, null, null, null], trick: 0, points: null};
    push(st, {kind: 'start', text: '发牌，打 ' + rankText(rec.level)});
    if (rec.tribute && rec.tribute.length) {
      const lines = rec.tribute.map(t => typeof t === 'string' ? t
        : t.type === 'resist' ? '抗贡！进贡方有两张大王'
        : nameOf(t.from) + (t.type === 'pay' ? ' 进贡 ' : ' 还贡 ') + cardText(t.card) + ' 给 ' + nameOf(t.to));
      if (rec.handsAtPlay) st.hands = rec.handsAtPlay.map(h => h.slice());
      push(st, {kind: 'tribute', text: lines.join('；')});
    } else if (rec.handsAtPlay) st.hands = rec.handsAtPlay.map(h => h.slice());

    let last = -1; const passed = new Set();
    rec.moves.forEach((m, i) => {
      // 其余有牌的人都不出了 → 上一轮结束, 这一手是新一轮领出
      const over = last < 0 || st.hands.every((h, s) => !h.length || s === last || passed.has(s));
      if (over) { st.table = [null, null, null, null]; st.trick++; passed.clear(); last = -1; }
      if (m.pass) { passed.add(m.seat); st.table[m.seat] = 'pass'; }
      else {
        const left = take(st.hands[m.seat], m.play); if (!left) broken(i);
        st.hands[m.seat] = left; st.table[m.seat] = m.play; last = m.seat; passed.clear();
      }
      push(st, {kind: 'move', seat: m.seat, move: i, lead: over, human: !!m.human, ai: aiText(m.ai, 'guandan'), diff: differs(m, 'guandan'),
        text: nameOf(m.seat) + (m.pass ? ' 不出' : (over ? ' 领出 ' : ' 出 ') + m.type) + (!m.pass && !st.hands[m.seat].length ? '，出完了' : '')});
    });
    if (rec.result) push(st, {kind: 'end', text: '名次：' + rec.result.order.map((s, n) => (n + 1) + '.' + nameOf(s)).join('  ') + '，头游方升 ' + rec.result.gain + ' 级'});
    return frames;
  }

  function buildShengji(rec, nameOf) {
    const {frames, push} = maker(rec);
    const st = {hands: [[], [], [], []], table: [null, null, null, null], trick: 0, points: 0};
    rec.deck.slice(0, 100).forEach((c, i) => st.hands[i % 4].push(c));
    const decl = (rec.declarations || []).map((d, n) => nameOf(d.seat) + (n ? ' 反主 ' : ' 亮主 ') + trumpText(d.suit));
    push(st, {kind: 'start', text: '发牌，打 ' + rankText(rec.level) + (decl.length ? '；' + decl.join('；') : '；无人亮主')});
    if (rec.trump && rec.buried) {
      const kitty = rec.deck.slice(100), hand = take(st.hands[rec.declarerSeat].concat(kitty), rec.buried);
      if (!hand) throw new Error('记录不完整：埋的底牌不在庄家手里');
      st.hands[rec.declarerSeat] = hand;
      const aiBury = rec.buryHuman ? rec.buryAi : null;
      push(st, {kind: 'bury', seat: rec.declarerSeat, human: !!rec.buryHuman, ai: aiBury ? aiText(aiBury, 'shengji') : '',
        diff: !!aiBury && differs({human: true, ai: aiBury, cards: rec.buried}, 'shengji'),
        text: '主 ' + trumpText(rec.trump) + '，' + nameOf(rec.declarerSeat) + ' 坐庄；底牌 ' + cardsText(kitty) + '；埋下 ' + cardsText(rec.buried)});
    }
    const def = 1 - rec.declarerTeam; let n = 0, t = 0;
    rec.moves.forEach((m, i) => {
      if (m.throwFailed) {
        st.table = [null, null, null, null]; n = 0;
        push(st, {kind: 'throw', seat: m.seat, move: i, text: nameOf(m.seat) + ' 想甩 ' + cardsText(m.throwFailed) + '，失败，只能出 ' + cardsText(m.forced) + (m.penalty ? '，罚 ' + m.penalty + ' 分' : '')});
        return;
      }
      if (m.pos === 0) { st.table = [null, null, null, null]; st.trick++; n = 0; }
      const left = take(st.hands[m.seat], m.cards); if (!left) broken(i);
      st.hands[m.seat] = left; st.table[m.seat] = m.cards; n++;
      let tail = '';
      if (n === 4 && rec.tricks && rec.tricks[t]) {
        const w = rec.tricks[t++];
        if (w.winner % 2 === def) st.points += w.points;
        tail = '；' + nameOf(w.winner) + ' 赢墩' + (w.points ? '，得 ' + w.points + ' 分' : '');
      }
      push(st, {kind: 'move', seat: m.seat, move: i, lead: m.pos === 0, human: !!m.human, ai: aiText(m.ai, 'shengji'), diff: differs(m, 'shengji'),
        text: nameOf(m.seat) + (m.pos === 0 ? ' 领出 ' : ' 跟 ') + (m.cards.length ? cardsText(m.cards) : '（没牌了）') + tail});
    });
    if (rec.result) {
      const r = rec.result;
      push(st, {kind: 'end', points: r.defPoints, text: '闲家最终得分 ' + r.defPoints + '，' + (r.who === rec.declarerTeam ? '庄家守住' : '闲家上台') + (r.gain ? '，升 ' + r.gain + ' 级' : '')});
    }
    return frames;
  }

  const api = {build, normalize, parse, cardText, rankText, trumpText, isTrump, differs};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Replay = api;
})(typeof window !== 'undefined' ? window : globalThis);
