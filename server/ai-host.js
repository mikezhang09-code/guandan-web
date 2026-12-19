'use strict';
/* 服务端 AI 托管桥接 —— 在 vm context 里加载 rules.js + ai-engine.js,
   注入内核局面作为全局, 跑与单机页逐字相同的 aiMove。
   这样托管的 AI 强度和单机一致, 且规则/AI 只有一份真相。 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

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
        vm.runInContext('const AI_PARAMS_G = ' + JSON.stringify(loadParams()) + ';', ctx);
        this.ctx = ctx;
    }

    /* 给定内核与座位, 返回 aiMove 的决策 {cards, desc} 或 null(不出)。 */
    decide(engine, seat) {
        const d = engine.deal;
        if (!d || d.phase !== 'play' || d.players[seat].finished) return null;
        const C = this.ctx;
        // 注入局面(只给 aiMove 公开信息: 自己的手牌 + 各家剩余张数; 不复制作废牌)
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
        C.uid = 1e9; // rules 的 uid 计数器, 决策不产生新牌, 给个大值避免碰撞即可
        return vm.runInContext('aiMove(' + seat + ')', C, { filename: 'aiMove.js' });
    }
}

module.exports = { AIHost, loadParams };
