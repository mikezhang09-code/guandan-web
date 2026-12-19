'use strict';
/* 掼蛋服务端权威内核 —— 纯逻辑, 不碰 DOM / UI / 网络 / 存储。
   客户端只能发意图(出牌/不出/还贡/开新局), 服务端判定合法性并推进状态。
   规则复用 ../rules.js(与单机页同一份真相); 流程对照 guandan.html 重写。

   座位 0..3 逆时针出牌, 队 = seat%2 (0/2 一队, 1/3 一队)。
   一局(deal): 从发牌到四家出完结算。
   一场(match): 从 2 级打起, 直到某队过 A 获胜。 */

const crypto = require('crypto');
const R = require('../rules.js');

const team = seat => seat % 2;
const partner = seat => (seat + 2) % 4;
const other = t => 1 - t;

/* 服务端权威洗牌: crypto 随机源, 不接受客户端传入的牌序。
   注入 rng 只为测试可复现(种子), 生产一律用 crypto。 */
function cryptoShuffle(deck) {
    const a = deck.slice();
    for (let i = a.length - 1; i > 0; i--) {
        const j = crypto.randomInt(i + 1);
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
}

function seededShuffle(seed) {
    let st = seed >>> 0 || 1;
    return deck => {
        const a = deck.slice();
        for (let i = a.length - 1; i > 0; i--) {
            st = (Math.imul(st, 1664525) + 1013904223) >>> 0;
            const j = st % (i + 1);
            [a[i], a[j]] = [a[j], a[i]];
        }
        return a;
    };
}

/* 内核只保留规则相关的牌面身份; id 全局唯一(发牌时重置)。 */
function sortHand(hand, level) {
    hand.sort((a, b) => R.rvCard(b, level) - R.rvCard(a, level) || R.SUITS.indexOf(a.suit) - R.SUITS.indexOf(b.suit));
}

const cc = c => c.joker ? 'J' + c.joker : c.suit + c.rank;   // 牌局记录里的短写, 与单机页一致

class GuandanEngine {
    /* opt: { shuffle(fn) } —— 注入洗牌器用于测试, 默认 crypto。 */
    constructor(opt = {}) {
        this.shuffle = opt.shuffle || cryptoShuffle;
        // true: 一轮全过后先停在 trickDone(牌面保留), 由外层稍后调 finishTrick() 收墩 ——
        // 否则最后几家的"不出"和整桌的牌在同一瞬间被清空, 玩家什么都看不到。
        this.holdTrick = !!opt.holdTrick;
        this.resetMatch();
    }

    /* ---------- 一场级别 ---------- */
    resetMatch() {
        this.teamLevels = [2, 2];
        this.aFails = [0, 0];   // 各队"打A未过"次数
        this.currentLevel = 2;
        this.prevOrder = null;  // 上一局名次(seat 数组), 决定进贡
        this.matchOver = false;
        this.winner = null;
        this.deal = null;
    }

    /* ---------- 一局: 发牌 ---------- */
    startDeal() {
        if (this.matchOver) throw new Error('本场已结束, 请先 resetMatch()');
        R.setUid(0);
        const deck = this.shuffle(R.makeDeck());
        this.deal = {
            level: this.currentLevel, // 本局级牌: 结算后 currentLevel 已是下一局的, 视图要用这个
            trickDone: null,          // 收墩停留中: {leader} (见 holdTrick)
            players: [0, 1, 2, 3].map(idx => ({ idx, hand: [], finished: false, lastShown: null })),
            currentPlayer: 0,
            lastPlay: null,          // {player, desc, cards}
            passed: new Set(),
            finishedOrder: [],       // player idx 数组
            playedCards: [],
            // 进贡过程(首局无)
            tribute: null,           // {msgs, transfers:[{payer,receiver,card}]}
            pendingReturns: [],      // 待还贡 [{payer,receiver}]
            retIndex: 0,
            returnMode: null,        // 当前等待谁还贡 {payer,receiver}
            tributeLead: 0,
            phase: 'play',           // 'play' | 'return' | 'over'
            result: null
        };
        deck.forEach((c, i) => this.deal.players[i % 4].hand.push(c));
        this.deal.players.forEach(p => sortHand(p.hand, this.currentLevel));
        // 本局完整记录(含四家手牌), 只在局末经 record() 交出去
        this.deal.rec = {
            game: 'guandan', startedAt: new Date().toISOString(), level: this.currentLevel, teamLevels: this.teamLevels.slice(),
            prevOrder: this.prevOrder ? this.prevOrder.slice() : null, dealt: this.deal.players.map(p => p.hand.map(cc)), moves: []
        };

        if (!this.prevOrder) {
            // 首局: 随机先出(用洗牌器派生, 保持可复现)
            this.deal.currentPlayer = this._pickFirstSeat();
            this._recStartPlay();
            return this.snapshot();
        }
        this._runTribute();
        return this.snapshot();
    }

    _pickFirstSeat() {
        // 用一次单张洗牌的首张点数派生 0..3, 不额外引入随机源
        const s = this.shuffle([{ x: 0 }, { x: 1 }, { x: 2 }, { x: 3 }]);
        return s[0].x;
    }

    /* ---------- 进贡 / 还贡 ---------- */
    _runTribute() {
        const d = this.deal, order = this.prevOrder, winT = team(order[0]);
        const dbl = team(order[1]) === winT;
        const payers = dbl ? [order[3], order[2]] : [order[3]];
        const receivers = dbl ? [order[0], order[1]] : [order[0]];

        // 抗贡: 进贡方合计持有两张大王
        const bigJokers = payers.reduce((s, p) => s + d.players[p].hand.filter(c => c.joker === 'B').length, 0);
        if (bigJokers >= 2) {
            d.tribute = { msgs: ['抗贡！进贡方持有两张大王，本局免进贡'], transfers: [], events: [{ type: 'resist' }] };
            d.tributeLead = order[0];
            d.currentPlayer = order[0];
            this._recStartPlay();
            return;
        }

        const picks = payers.map(p => ({
            payer: p,
            card: d.players[p].hand.filter(c => !R.isWild(c, this.currentLevel))
                .sort((a, b) => R.rvCard(b, this.currentLevel) - R.rvCard(a, this.currentLevel))[0]
        }));
        // 双下: 贡牌大的给头游; 一样大"贡左还右"
        if (dbl) {
            const v0 = R.rvCard(picks[0].card, this.currentLevel), v1 = R.rvCard(picks[1].card, this.currentLevel);
            if (v1 > v0 || (v1 === v0 && picks[1].payer === (order[0] + 1) % 4)) picks.reverse();
        }
        const info = [], msgs = [];
        picks.forEach((x, i) => {
            const r = receivers[i], card = x.card;
            d.players[x.payer].hand = d.players[x.payer].hand.filter(c => c.id !== card.id);
            d.players[r].hand.push(card);
            info.push({ payer: x.payer, receiver: r, card });
            msgs.push(`${x.payer} 进贡 ${R.rankText(card)}${card.joker ? '' : R.SUIT_SYM[card.suit]} 给 ${r}`);
        });
        // events 带绝对座位号, 由客户端换成各自视角的昵称(msgs 里是裸座位号, 只给日志/测试)
        d.tribute = { msgs, transfers: info, events: info.map(t => ({ type: 'pay', from: t.payer, to: t.receiver, card: { ...t.card } })) };
        d.tributeLead = info[0].payer;
        d.pendingReturns = info.map(t => ({ payer: t.payer, receiver: t.receiver }));
        d.retIndex = 0;
        d.phase = 'return';
        this._processReturns();
    }

    /* 还贡候选: 一张不大于 10 的普通牌; 逐级放宽避免卡死。 */
    returnCandidates(seat) {
        const hand = this.deal.players[seat].hand;
        let cand = hand.filter(c => !c.joker && c.rank <= 10);
        if (!cand.length) cand = hand.filter(c => !c.joker && !R.isWild(c, this.currentLevel));
        if (!cand.length) cand = hand.filter(c => !R.isWild(c, this.currentLevel));
        if (!cand.length) cand = hand.slice();
        return cand;
    }

    /* 托管还贡: 与单机 autoReturn 一致, 还最小的一张。 */
    autoReturnCard(seat) {
        return this.returnCandidates(seat).slice()
            .sort((a, b) => R.rvCard(a, this.currentLevel) - R.rvCard(b, this.currentLevel))[0] || null;
    }

    _processReturns() {
        const d = this.deal;
        while (d.retIndex < d.pendingReturns.length) {
            const pr = d.pendingReturns[d.retIndex];
            // 服务端对 AI 自动还贡; 人类座位(由外层指定)返回 returnMode 等待意图
            if (this.isHuman && this.isHuman(pr.receiver)) {
                d.returnMode = pr;
                return;
            }
            this._applyReturn(pr, this.autoReturnCard(pr.receiver));
            d.retIndex++;
        }
        this._finalizeTribute();
    }

    _applyReturn(pr, card) {
        const d = this.deal;
        if (!card) throw new Error('还贡候选为空');
        d.players[pr.receiver].hand = d.players[pr.receiver].hand.filter(c => c.id !== card.id);
        d.players[pr.payer].hand.push(card);
        d.tribute.events.push({ type: 'return', from: pr.receiver, to: pr.payer, card: { ...card } });
        d.tribute.msgs.push(`${pr.receiver} 还贡 ${R.rankText(card)}${card.joker ? '' : R.SUIT_SYM[card.suit]} 给 ${pr.payer}`);
    }

    /* 外层为某人类座位提交还贡意图。 */
    submitReturn(seat, cardId) {
        const d = this.deal;
        if (!d || d.phase !== 'return' || !d.returnMode || d.returnMode.receiver !== seat) {
            return { ok: false, error: '当前不是你的还贡回合' };
        }
        const ok = new Set(this.returnCandidates(seat).map(c => c.id));
        if (!ok.has(cardId)) return { ok: false, error: '还贡必须是一张不大于 10 的普通牌' };
        const card = d.players[seat].hand.find(c => c.id === cardId);
        d.returnMode = null;
        this._applyReturn(d.pendingReturns[d.retIndex], card);
        d.retIndex++;
        this._processReturns();
        return { ok: true, snapshot: this.snapshot() };
    }

    _finalizeTribute() {
        const d = this.deal;
        d.returnMode = null;
        d.players.forEach(p => sortHand(p.hand, this.currentLevel));
        d.phase = 'play';
        d.currentPlayer = d.tributeLead;
        d.lastPlay = null;
        d.passed.clear();
        this._recStartPlay();
    }

    /* ---------- 牌局记录(回看 / 下载) ---------- */
    _recStartPlay() {
        const d = this.deal;
        d.rec.leader = d.currentPlayer;
        d.rec.handsAtPlay = d.players.map(p => p.hand.map(cc));
        d.rec.tribute = d.tribute ? d.tribute.events.map(e => e.card ? { ...e, card: cc(e.card) } : { ...e }) : [];
    }

    /* 打完才给: 牌局中交出去等于把别家手牌告诉客户端 */
    record() {
        const d = this.deal;
        return d && d.phase === 'over' ? { ...d.rec, result: { order: d.result.order.slice(), gain: d.result.gain } } : null;
    }

    /* ---------- 出牌 / 不出 (客户端意图入口) ---------- */
    /* 出牌: 校验座位轮次、牌在手里、牌型合法且压得过。合法才生效。 */
    /* meta: 写进牌局记录的附注, 房间层对真人动作传 {human:true, ai:电脑的建议} */
    play(seat, cardIds, meta) {
        const d = this.deal;
        if (!d || d.phase !== 'play') return { ok: false, error: '当前不是出牌阶段' };
        if (seat !== d.currentPlayer) return { ok: false, error: '还没轮到你' };
        if (!Array.isArray(cardIds) || !cardIds.length) return { ok: false, error: '没选牌' };

        const p = d.players[seat];
        const ids = new Set(cardIds);
        const cards = p.hand.filter(c => ids.has(c.id));
        if (cards.length !== ids.size) return { ok: false, error: '牌不在手里' };

        const req = d.lastPlay ? d.lastPlay.desc : null;
        const desc = R.choosePlay(R.evaluateSelection(cards, this.currentLevel), req);
        if (!desc) return { ok: false, error: req ? '打不过上家 / 不是合法牌型' : '不是合法牌型' };

        // 校验通过 —— 生效
        d.rec.moves.push({ seat, play: cards.map(cc), type: R.descText(desc), ...meta });
        p.hand = p.hand.filter(c => !ids.has(c.id));
        d.lastPlay = { player: seat, desc, cards: cards.slice() };
        d.passed.clear();
        d.players.forEach(q => { if (q.idx !== seat) q.lastShown = null; });
        p.lastShown = cards.slice();
        d.playedCards.push(...cards);
        if (p.hand.length === 0) {
            p.finished = true;
            d.finishedOrder.push(p);
        }
        this._afterAction();
        return { ok: true, snapshot: this.snapshot() };
    }

    pass(seat, meta) {
        const d = this.deal;
        if (!d || d.phase !== 'play') return { ok: false, error: '当前不是出牌阶段' };
        if (seat !== d.currentPlayer) return { ok: false, error: '还没轮到你' };
        if (!d.lastPlay) return { ok: false, error: '领出时不能不出' };
        d.rec.moves.push({ seat, pass: true, ...meta });
        d.passed.add(seat);
        d.players[seat].lastShown = 'pass';
        this._afterAction();
        return { ok: true, snapshot: this.snapshot() };
    }

    /* 一个动作后的轮次推进: 收墩、定下一手、双下提前结束。 */
    _afterAction() {
        const d = this.deal;
        if (d.phase !== 'play') return;
        const active = d.players.filter(p => !p.finished);

        // 双下提前结束: 头游+二游同队即胜负已定, 余下按手牌数定名次
        if (d.finishedOrder.length >= 2 && team(d.finishedOrder[0].idx) === team(d.finishedOrder[1].idx)) {
            active.sort((a, b) => a.hand.length - b.hand.length)
                .forEach(p => { p.finished = true; d.finishedOrder.push(p); });
            this._endDeal();
            return;
        }
        if (active.length <= 1) {
            if (active.length === 1) { active[0].finished = true; d.finishedOrder.push(active[0]); }
            this._endDeal();
            return;
        }
        if (d.players[d.currentPlayer].finished) {
            d.currentPlayer = this._nextActive(d.currentPlayer);
            return;
        }

        if (d.lastPlay) {
            const others = d.players.filter(p => !p.finished && p.idx !== d.lastPlay.player);
            if (others.every(p => d.passed.has(p.idx))) {
                let leader = d.lastPlay.player;
                // 出完牌者赢墩, 牌权给队友; 队友也出完才给下家
                if (d.players[leader].finished) {
                    const mate = partner(leader);
                    leader = d.players[mate].finished ? this._nextActive(leader) : mate;
                }
                d.trickDone = { leader };
                d.currentPlayer = -1;       // 停留期间谁都不能出牌
                if (!this.holdTrick) this.finishTrick();
                return;
            }
        }
        d.currentPlayer = this._nextActive(d.currentPlayer);
    }

    /* 收墩: 清空桌面, 牌权交给赢家。 */
    finishTrick() {
        const d = this.deal;
        if (!d || !d.trickDone) return false;
        const leader = d.trickDone.leader;
        d.trickDone = null;
        d.lastPlay = null;
        d.passed.clear();
        d.players.forEach(p => { p.lastShown = null; });
        d.currentPlayer = leader;
        return true;
    }

    _nextActive(i) {
        const d = this.deal;
        let j = (i + 1) % 4, g = 0;
        while (d.players[j].finished && g < 4) { j = (j + 1) % 4; g++; }
        return j;
    }

    /* ---------- 结算 ---------- */
    _endDeal() {
        const d = this.deal;
        const order = d.finishedOrder.map(p => p.idx);
        const winner = order[0], winTeam = team(winner);
        const mate = partner(winner);
        const pRank = order.indexOf(mate);           // 队友名次 0..3
        const gain = [0, 3, 2, 1][pRank];             // 头游+队友名次对应升级数
        const demote = t => { this.teamLevels[t] = 2; this.aFails[t] = 0; };
        const notes = [];
        let over = false;

        if (this.teamLevels[winTeam] === 14) {        // 打A方头游
            if (gain >= 2) {                           // 双下或1、3名 → 过A获胜
                over = true;
                this.matchOver = true;
                this.winner = winTeam;
                notes.push(`team${winTeam} 过A获胜 (gain=${gain})`);
            } else {                                   // 1、4名 → 打A未过
                this.aFails[winTeam]++;
                if (this.aFails[winTeam] >= 3) { demote(winTeam); notes.push(`team${winTeam} 三打A未过, 降回2级`); }
                else notes.push(`team${winTeam} 打A未过第${this.aFails[winTeam]}次`);
            }
        } else {
            this.teamLevels[winTeam] = Math.min(14, this.teamLevels[winTeam] + gain);
            notes.push(`team${winTeam} 升${gain}级至${this.teamLevels[winTeam]}`);
        }

        const loseTeam = other(winTeam);
        if (this.teamLevels[loseTeam] === 14) {        // 对方停A却未得头游, 也算一次未过
            this.aFails[loseTeam]++;
            if (this.aFails[loseTeam] >= 3) { demote(loseTeam); notes.push(`team${loseTeam} 三打A未过, 降回2级`); }
            else notes.push(`team${loseTeam} 打A未过第${this.aFails[loseTeam]}次`);
        }

        this.currentLevel = this.teamLevels[winTeam];  // 下局级牌随头游方
        this.prevOrder = order;
        d.phase = 'over';
        d.result = { order, winner, winTeam, gain, notes, matchOver: over };
    }

    /* 本局结束后开下一局(若整场未结束)。 */
    nextDeal() {
        if (!this.deal || this.deal.phase !== 'over') throw new Error('本局尚未结束');
        if (this.matchOver) throw new Error('本场已结束');
        return this.startDeal();
    }

    /* ---------- 视图(脱敏): 只给每个座位看自己的手牌 ---------- */
    viewFor(seat) {
        const d = this.deal;
        if (!d) return {
            phase: 'none', seat, level: this.currentLevel,
            teamLevels: this.teamLevels.slice(), matchOver: this.matchOver
        };
        const self = d.players[seat];
        return {
            phase: d.phase,
            level: d.level,
            nextLevel: this.currentLevel,
            teamLevels: this.teamLevels.slice(),
            currentPlayer: d.currentPlayer,
            trickDone: d.trickDone ? { ...d.trickDone } : null,
            playedCount: d.playedCards.length,
            seat,
            hand: self.hand.map(c => ({ ...c })),
            finished: self.finished,
            handCount: self.hand.length,
            players: d.players.map(p => ({
                idx: p.idx,
                count: p.hand.length,
                finished: p.finished,
                lastShown: p.lastShown === 'pass' ? 'pass'
                    : (Array.isArray(p.lastShown) ? p.lastShown.map(c => ({ ...c })) : null)
            })),
            lastPlay: d.lastPlay ? {
                player: d.lastPlay.player,
                desc: d.lastPlay.desc,
                cards: d.lastPlay.cards.map(c => ({ ...c }))
            } : null,
            passed: d.passed.has(seat),
            passedSeats: [...d.passed],
            finishedOrder: d.finishedOrder.map(p => p.idx),
            returnMode: d.returnMode ? { ...d.returnMode } : null,
            tribute: d.tribute ? { msgs: d.tribute.msgs.slice(), events: d.tribute.events.map(e => ({ ...e })) } : null,
            result: d.result ? { ...d.result } : null,
            matchOver: this.matchOver,
            winner: this.winner
        };
    }

    /* 全量内部快照(给测试和持久化用, 含所有手牌 —— 不下发给客户端)。 */
    snapshot() {
        const d = this.deal;
        return {
            level: this.currentLevel,
            teamLevels: this.teamLevels.slice(),
            aFails: this.aFails.slice(),
            prevOrder: this.prevOrder ? this.prevOrder.slice() : null,
            matchOver: this.matchOver,
            winner: this.winner,
            phase: d.phase,
            currentPlayer: d.currentPlayer,
            hands: d.players.map(p => p.hand.map(c => ({ ...c }))),
            finished: d.players.map(p => p.finished),
            finishedOrder: d.finishedOrder.map(p => p.idx),
            playedCount: d.playedCards.length,
            result: d.result ? { ...d.result } : null
        };
    }
}

module.exports = { GuandanEngine, cryptoShuffle, seededShuffle, team, partner };
