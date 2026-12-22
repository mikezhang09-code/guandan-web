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

  /* 帧: {kind, hands[4], table[4](本墩各家: 牌数组 / 'pass' / null), seat, move(动作下标), play(这一手: 牌数组 / 'pass'),
         trick, text, points, human, ai, diff, out(掼蛋: 已出完的座位, 按先后), won(升级: 本墩打完时 {seat, points})} */
  function build(rec, nameOf) {
    nameOf = nameOf || (s => (rec.names && rec.names[s]) || '座位' + (s + 1));
    return rec.game === 'shengji' ? buildShengji(rec, nameOf) : buildGuandan(rec, nameOf);
  }
  function maker(rec) {
    const frames = [];
    const push = (st, extra) => frames.push({
      hands: st.hands.map(h => sorted(h, rec)), table: st.table.slice(), trick: st.trick, points: st.points,
      out: st.out ? st.out.slice() : [], seat: -1, move: -1, play: null, won: null, human: false, ai: '', diff: false, ...extra});
    return {frames, push};
  }
  const broken = i => { throw new Error('记录不完整：第 ' + (i + 1) + ' 手的牌不在手里'); };

  function buildGuandan(rec, nameOf) {
    const {frames, push} = maker(rec);
    const st = {hands: rec.dealt.map(h => h.slice()), table: [null, null, null, null], trick: 0, points: null, out: []};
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
        if (!left.length && !st.out.includes(m.seat)) st.out.push(m.seat);
      }
      push(st, {kind: 'move', seat: m.seat, move: i, lead: over, play: m.pass ? 'pass' : m.play.slice(), type: m.pass ? '' : m.type, human: !!m.human, ai: aiText(m.ai, 'guandan'), diff: differs(m, 'guandan'),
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
      let tail = '', won = null;
      if (n === 4 && rec.tricks && rec.tricks[t]) {
        const w = rec.tricks[t++];
        if (w.winner % 2 === def) st.points += w.points;
        won = {seat: w.winner, points: w.points};
        tail = '；' + nameOf(w.winner) + ' 赢墩' + (w.points ? '，得 ' + w.points + ' 分' : '');
      }
      push(st, {kind: 'move', seat: m.seat, move: i, lead: m.pos === 0, play: m.cards.slice(), won, human: !!m.human, ai: aiText(m.ai, 'shengji'), diff: differs(m, 'shengji'),
        text: nameOf(m.seat) + (m.pos === 0 ? ' 领出 ' : ' 跟 ') + (m.cards.length ? cardsText(m.cards) : '（没牌了）') + tail});
    });
    if (rec.result) {
      const r = rec.result;
      push(st, {kind: 'end', points: r.defPoints, text: '闲家最终得分 ' + r.defPoints + '，' + (r.who === rec.declarerTeam ? '庄家守住' : '闲家上台') + (r.gain ? '，升 ' + r.gain + ' 级' : '')});
    }
    return frames;
  }

  /* ---------- 给牌桌视图和文字版用的辅助 ---------- */
  const SEAT_REL = ['你', '右家', '对家', '左家'];
  const rel = (rec, s) => (s - (rec.me || 0) + 4) % 4;
  /* 默认的名字: 记录里的昵称(联机电脑座位为 null 时叫「电脑·右家」), 自己的座位后面加「（你）」 */
  function nameFor(rec) {
    return s => {
      const k = rel(rec, s), n = (rec.names && rec.names[s]) || (k === 0 ? '你' : (rec.names ? '电脑·' : '') + SEAT_REL[k]);
      return k === 0 && n !== '你' ? n + '（你）' : n;
    };
  }
  /* 手牌分组: 掼蛋按点数(级牌一组、王一组), 升级按主牌 / 各副牌花色。返回 [[牌...], ...], 顺序与 sorted 一致 */
  function groups(hand, rec) {
    const key = s => {
      const c = parse(s);
      if (c.joker) return 'J';
      if (rec.game === 'shengji') return isTrump(c, rec) ? 'T' : c.suit;
      return c.rank === rec.level ? 'L' : String(c.rank);
    };
    const out = [];
    sorted(hand, rec).forEach(s => {
      const k = key(s), g = out[out.length - 1];
      if (g && g.key === k) g.cards.push(s); else out.push({key: k, cards: [s]});
    });
    // 升级: 王与主牌是同一门主, 合成一组
    if (rec.game === 'shengji' && out.length > 1 && out[0].key === 'J' && out[1].key === 'T') { out[0].cards.push(...out[1].cards); out.splice(1, 1); }
    return out.map(g => g.cards);
  }
  const fmtTime = iso => {
    const t = new Date(iso), p = n => String(n).padStart(2, '0');
    return isNaN(t) ? '时间不详' : (t.getMonth() + 1) + '-' + t.getDate() + ' ' + p(t.getHours()) + ':' + p(t.getMinutes());
  };
  /* 列表里的一行: {game, title, result, when, source} */
  function summary(d) {
    const mine = (d.me || 0) % 2;
    let result = '未打完';
    if (d.result && d.game === 'guandan' && d.result.order) result = (d.result.order[0] % 2 === mine ? '你方' : '对方') + '头游，升 ' + d.result.gain + ' 级';
    else if (d.result && d.game === 'shengji') result = '闲家 ' + d.result.defPoints + ' 分，' + (d.result.who % 2 === mine ? '你方' : '对方') + (d.result.gain ? '升 ' + d.result.gain + ' 级' : '胜');
    const game = d.game === 'guandan' ? '掼蛋' : '升级';
    return {game, result, when: fmtTime(d.startedAt), source: d.source || '', title: game + ' · 打 ' + rankText(d.level) + ' · ' + result};
  }
  /* 按墩(掼蛋是一轮)分组的出牌记录, 给「出牌记录」列表和文字版: [{trick, plays:[{seat, play, type, frame, human, ai, diff}], won}] */
  function rounds(frames) {
    const out = [];
    frames.forEach((f, i) => {
      if (f.kind !== 'move' && f.kind !== 'throw') return;
      let r = out[out.length - 1];
      if (!r || r.trick !== f.trick) out.push(r = {trick: f.trick, plays: [], won: null, notes: []});
      if (f.kind === 'throw') { r.notes.push({frame: i, text: f.text}); return; }
      r.plays.push({seat: f.seat, play: f.play, type: f.type || '', frame: i, human: f.human, ai: f.ai, diff: f.diff});
      if (f.won) r.won = f.won;
    });
    return out;
  }

  /* 文字版(Markdown): 开局手牌、进贡 / 亮主埋底、每一墩、结果和备注。你的出牌标 ＊, 与电脑建议不同时附上建议 */
  function markdown(rec, nameOf) {
    nameOf = nameOf || nameFor(rec);
    const frames = build(rec, nameOf), sum = summary(rec), L = [];
    const seatLine = s => nameOf(s) + (rel(rec, s) === 0 ? '' : '（' + SEAT_REL[rel(rec, s)] + (rel(rec, s) === 2 ? '，队友' : '') + '）');
    const play = p => p === 'pass' ? '不出' : cardsText(p);
    L.push('# ' + sum.title, '');
    L.push('- 时间：' + sum.when + (sum.source ? '（' + sum.source + '）' : ''));
    L.push('- 打 ' + rankText(rec.level) + (rec.teamLevels ? '；开局时你方打 ' + rankText(rec.teamLevels[(rec.me || 0) % 2]) + '，对方打 ' + rankText(rec.teamLevels[1 - (rec.me || 0) % 2]) : ''));
    if (rec.game === 'shengji') {
      L.push('- 主：' + trumpText(rec.trump) + '；庄家：' + (rec.declarerSeat >= 0 ? nameOf(rec.declarerSeat) : '—'));
      (rec.declarations || []).forEach((d, n) => L.push('- ' + nameOf(d.seat) + (n ? ' 反主 ' : ' 亮主 ') + trumpText(d.suit)));
    }
    if (rec.reportNote) L.push('- 反馈：' + rec.reportNote);
    L.push('- 真人的出牌标 ＊；和电脑在同一位置的选择不同时，附上电脑会出的牌', '');
    L.push('## 开局手牌', '');
    frames[0].hands.forEach((h, s) => L.push('- ' + seatLine(s) + '：' + cardsText(h)));
    const pre = frames.filter(f => f.kind === 'tribute' || f.kind === 'bury');
    if (pre.length) {
      L.push('', rec.game === 'guandan' ? '## 进贡' : '## 底牌', '');
      pre.forEach(f => L.push('- ' + f.text + (f.diff ? '（电脑会埋：' + f.ai + '）' : '')));
      if (rec.game === 'guandan' && rec.handsAtPlay) { L.push('', '进贡后的手牌：', ''); frames[1].hands.forEach((h, s) => L.push('- ' + seatLine(s) + '：' + cardsText(h))); }
    }
    L.push('', '## 出牌', '');
    const rs = rounds(frames);
    if (rec.game === 'shengji') {
      L.push('| 墩 | 领出 | 第二家 | 第三家 | 第四家 | 赢墩 | 分 |', '| --- | --- | --- | --- | --- | --- | --- |');
      rs.forEach(r => {
        const cells = r.plays.map(p => nameOf(p.seat) + (p.human ? '＊' : '') + ' ' + play(p.play) + (p.diff ? '（' + p.ai + '）' : ''));
        while (cells.length < 4) cells.push('');
        L.push('| ' + r.trick + ' | ' + cells.join(' | ') + ' | ' + (r.won ? nameOf(r.won.seat) : '') + ' | ' + (r.won && r.won.points ? r.won.points : '') + ' |');
        r.notes.forEach(n => L.push('| | ' + n.text + ' | | | | | |'));
      });
    } else {
      rs.forEach(r => {
        L.push('**第 ' + r.trick + ' 轮**', '');
        r.plays.forEach((p, n) => L.push((n + 1) + '. ' + nameOf(p.seat) + (p.human ? '＊' : '') + '：' + (p.play === 'pass' ? '不出' : play(p.play) + '（' + p.type + '）') + (p.diff ? '（电脑会出：' + p.ai + '）' : '')));
        L.push('');
      });
    }
    const end = frames[frames.length - 1];
    if (end.kind === 'end') L.push('', '## 结果', '', end.text);
    const notes = rec.notes ? Object.keys(rec.notes).filter(k => frames[+k]).sort((a, b) => a - b) : [];
    if (notes.length) { L.push('', '## 备注', ''); notes.forEach(k => L.push('- 第 ' + k + ' 步（' + frames[+k].text + '）：' + rec.notes[k])); }
    L.push('');
    return L.join('\n').replace(/\n{3,}/g, '\n\n');
  }

  const api = {build, normalize, parse, cardText, cardsText, rankText, trumpText, isTrump, differs, sorted, groups, nameFor, summary, rounds, markdown};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Replay = api;
})(typeof window !== 'undefined' ? window : globalThis);
