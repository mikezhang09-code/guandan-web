'use strict';
/* 服务端 AI 托管桥接 —— 在 vm context 里加载 rules.js + ai-engine.js,
   注入内核局面作为全局, 跑与单机页逐字相同的 aiMove。
   这样托管的 AI 强度和单机一致, 且规则/AI 只有一份真相。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { descText } = require('../rules.js');

const ROOT = path.join(__dirname, '..');
const RULES_SRC = fs.readFileSync(path.join(ROOT, 'rules.js'), 'utf8');
const AI_SRC = fs.readFileSync(path.join(ROOT, 'ai-engine.js'), 'utf8');

/* 参数真相仍在 guandan.html 的 AI_PARAMS_G 那行(tune_ai.js 会改写它)。这里读取, 避免硬编码出第二份。 */
function loadParams() {
    const html = fs.readFileSync(path.join(ROOT, 'guandan.html'), 'utf8');
    const m = html.match(/^const AI_PARAMS_G = (\{.*\});$/m);
    if (!m) throw new Error('找不到 AI_PARAMS_G 参数行');
    return JSON.parse(m[1]);
}

class AIHost {
    constructor() {
        const ctx = vm.createContext({ console });
        vm.runInContext(RULES_SRC, ctx, { filename: 'rules.js' });
        vm.runInContext(AI_SRC, ctx, { filename: 'ai-engine.js' });
        // aiMove 依赖的全局: team / nextActive / AI_PARAMS_G
        vm.runInContext('const team = i => i % 2;', ctx);
        vm.runInContext(
            'function nextActive(i){ let j=(i+1)%4, g=0; while(players[j].finished && g<4){ j=(j+1)%4; g++; } return j; }',
            ctx
        );
        this.params = loadParams();
        vm.runInContext('const AI_PARAMS_G = ' + JSON.stringify(this.params) + ';', ctx);
        this.ctx = ctx;
    }

    /* 给定内核与座位, 返回 aiMove 的决策 {cards, desc} 或 null(不出)。 */
    decide(engine, seat) {
        const d = engine.deal;
        if (!d || d.phase !== 'play' || d.players[seat].finished) return null;
        this._inject(engine);
        return vm.runInContext('aiMove(' + seat + ')', this.ctx, { filename: 'aiMove.js' });
    }

    /* 牌局记录用: AI 在这个局面会怎么出, 格式与单机 glogSuggest 相同; 算不出来返回 null, 绝不影响出牌 */
    suggestion(engine, seat) {
        try {
            const m = this.decide(engine, seat);
            return m ? { play: m.cards.map(c => c.joker ? 'J' + c.joker : c.suit + c.rank), type: descText(m.desc) } : 'pass';
        } catch (err) { console.error('[ai] 记录建议失败:', err && err.message); return null; }
    }

    /* 提示候选(与单机 onHint 同口径): 同一手牌去重, 第一条是 AI 自己会出的那手, 之后由小到大。
       返回 {options:[[id..]..], pass: AI 是否倾向不出}; 每一条都保证能出。 */
    hints(engine, seat, limit = 12) {
        const d = engine.deal;
        if (!d || d.phase !== 'play' || d.currentPlayer !== seat) return { options: [], pass: false };
        this._inject(engine);
        const r = vm.runInContext(`(()=>{
            const hand=players[${Number(seat)}].hand, req=lastPlay?lastPlay.desc:null, byPlay=new Map();
            const key=d=>d.category+'|'+d.type+'|'+d.len+'|'+d.value;
            for(const m of genMoves(hand,currentLevel)){
                const d=choosePlay(evaluateSelection(m,currentLevel),req);
                if(!d||!compareBeat(d,req)) continue;
                const c={cards:m,desc:d,wd:wildCount(m,currentLevel),bk:breakage(m,hand)}, k=key(d), cur=byPlay.get(k);
                if(!cur || c.wd<cur.wd || (c.wd===cur.wd && c.bk<cur.bk)) byPlay.set(k,c);
            }
            const all=[...byPlay.values()], norm=all.filter(c=>c.desc.category==='normal');
            let pool=norm.length?norm:all;
            pool.sort(req
                ? (a,b)=>(a.desc.value-b.desc.value)||(a.wd-b.wd)||(a.bk-b.bk)||(a.cards.length-b.cards.length)
                : (a,b)=>(a.bk-b.bk)||(a.wd-b.wd)||(a.desc.value-b.desc.value)||(b.cards.length-a.cards.length));
            const ai=aiMove(${Number(seat)});
            if(ai) pool=[ai,...pool.filter(c=>key(c.desc)!==key(ai.desc))];
            return JSON.stringify({options:pool.map(c=>c.cards.map(x=>x.id)), pass:!ai&&!!req});
        })()`, this.ctx, { filename: 'hints.js' });
        const out = JSON.parse(r);
        out.options = out.options.slice(0, limit);
        return out;
    }

    /* 注入局面(aiMove 只用公开信息: 自己的手牌 + 各家剩余张数) */
    _inject(engine) {
        const d = engine.deal, C = this.ctx;
        C.players = d.players.map(p => ({
            idx: p.idx,
            hand: p.hand.map(c => ({ ...c })),
            finished: p.finished
        }));
        C.lastPlay = d.lastPlay ? {
            player: d.lastPlay.player,
            desc: d.lastPlay.desc,
            cards: d.lastPlay.cards.map(c => ({ ...c }))
        } : null;
        C.currentLevel = engine.currentLevel;
    }
}

module.exports = { AIHost, loadParams };
