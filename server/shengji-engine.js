'use strict';
/* 升级服务端权威内核 —— 在 VM 里加载 shengji.html 的整份脚本, 桩掉 UI / 定时器,
   由服务端显式驱动。规则与 AI 因此和单机页是同一份物理代码(不重写、不分叉)。

   与掼蛋 engine.js 的区别: 掼蛋规则是纯函数, 抽成 rules.js 引用; 升级的规则函数
   直接读全局 level / trumpSuit / SEQIDX, 且叫主、甩牌、抠底与流程深度耦合,
   逐字抽离反而会制造两份真相。所以这里让整份脚本成为内核, shengji.html 一字不改。

   客户端只发意图(declare / bury / play / next), 服务端判定合法性后才生效。
   空位与掉线座位由 autoDrive() 用同一份 AI 托管。 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const DEFAULT_HTML = path.join(__dirname, '..', 'shengji.html');
/* 与 shengji.html 的 DEAL_MS / DECLARE_WINDOW_MS 保持一致 —— 联机版复刻单机发牌节奏 */
const DEAL_MS = 130;
const DECLARE_WINDOW_MS = 8000;
const DEAL_TOTAL = 100;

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

/* ---------- DOM / 平台桩 ---------- */
function fakeElement() {
    const el = {
        classList: {add() {}, remove() {}, toggle() {}},
        style: {}, dataset: {}, children: [],
        appendChild() {}, remove() {},
        querySelector() { return fakeElement(); },
        querySelectorAll() { return []; },
        addEventListener() {}, setAttribute() {},
        getBoundingClientRect() { return {width: 0, height: 0}; }
    };
    return new Proxy(el, {
        get(t, k) {
            if (k in t) return t[k];
            if (['value', 'textContent', 'innerHTML'].includes(k)) return '';
            if (k === 'length') return 0;
            return () => {};
        },
        set(t, k, v) { t[k] = v; return true; }
    });
}

function fakeAudioContext() {
    const node = () => ({
        connect() {}, start() {}, stop() {}, setTargetAtTime() {},
        frequency: {setValueAtTime() {}},
        gain: {setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}},
        playbackRate: {value: 1}
    });
    return class {
        constructor() { this.destination = {}; }
        get currentTime() { return 0; }
        createOscillator() { return node(); }
        createGain() { return node(); }
        createBiquadFilter() { return node(); }
        createBufferSource() { return node(); }
        createBuffer() { return {}; }
    };
}

class ShengjiEngine {
    /* opt: { shuffle(fn), htmlPath, instantDeal } —— shuffle / instantDeal 仅供测试注入可复现牌序、
       跳过 13 秒发牌等待; 生产用 crypto 洗牌 + 逐张 130ms 发牌。 */
    constructor(opt = {}) {
        this.htmlPath = opt.htmlPath || DEFAULT_HTML;
        this.shuffle = opt.shuffle || cryptoShuffle;
        this.instantDeal = !!opt.instantDeal;
        // true: 四家出完先停在 trickDone(牌面保留), 由外层稍后调 finishTrick() 收墩
        this.holdTrick = !!opt.holdTrick;
        this._trickDone = null;          // {winner, points, last}
        this.throwFail = null;           // 最近一次甩牌失败 {seq, seat, back}, 给全桌提示用
        this._throwSeq = 0;
        this.isHuman = () => false;      // 由房间层设置: seat => 是否在线真人
        this.onFinishDeclare = null;     // 抢主窗口结束回调(房间层推送状态并继续托管)
        this.onDealStep = null;          // 每发一张牌的回调(房间层按座位推送脱敏视图)
        this._timer = null;              // 抢主窗口定时器
        this._dealTimer = null;          // 逐张发牌定时器
        this.resetMatch();
    }

    /* ---------- VM 装载 ---------- */
    _buildVM() {
        const html = fs.readFileSync(this.htmlPath, 'utf8');
        const block = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
            .map(m => m[1]).find(b => b.includes('function newGame'));
        if (!block) throw new Error('未找到 shengji.html 的主脚本块');

        const document = {
            getElementById() { return fakeElement(); },
            createElement() { return fakeElement(); },
            querySelectorAll() { return []; },
            body: fakeElement(), documentElement: fakeElement()
        };
        const ctx = {
            console, Math, Date, JSON, Set, Map, Object, Array, String, Number, Boolean,
            Promise, Error, isNaN, parseInt, parseFloat, RegExp,
            document,
            bPlay: fakeElement(), bHint: fakeElement(), bSort: fakeElement(), bHelp: fakeElement(),
            window: {open() {}, addEventListener() {}},
            localStorage: {getItem() { return null; }, setItem() {}, removeItem() {}},
            Audio: class { play() { return Promise.resolve(); } },
            AudioContext: fakeAudioContext(), webkitAudioContext: fakeAudioContext(),
            Theme: {get() { return 'A'; }, toggle() {}},
            Orient: {pref() { return 'auto'; }, cycle() {}},
            setTimeout() { return 0; }, clearTimeout() {},
            setInterval() { return 0; }, clearInterval() {},
            requestAnimationFrame() {},
            __shuffleImpl: this.shuffle,
            __overlay: null
        };
        ctx.globalThis = ctx;
        this.ctx = vm.createContext(ctx);

        /* 覆盖: 断掉内部定时器/UI 的连锁推进, 由服务端显式驱动。
           showOverlay 不执行回调 —— 结算后停在 over 阶段, 等客户端发 next。 */
        const overrides = `
            shuffle = a => __shuffleImpl(a);
            takeTurn = () => {};
            /* 第一墩也要显式初始化(单机版由 startTrick 做, 这里被桩掉了) */
            startPlay = () => { phase='play'; leadSeat=declarerSeat;
              trick=[]; trickOrder=[leadSeat,(leadSeat+1)%4,(leadSeat+2)%4,(leadSeat+3)%4]; turnPos=0;
              players.forEach(p=>p.lastShown=null); };
            startTrick = () => {};
            renderAll=()=>{}; renderDeal=()=>{}; renderStatus=()=>{}; renderCenter=()=>{};
            renderGuidance=()=>{}; renderHand=()=>{}; updateControls=()=>{}; baseControls=()=>{};
            updateDeclareControls=()=>{}; updateBuryLabel=()=>{}; setControls=()=>{};
            /* 埋底阶段不碰 UI: 人类庄家等 bury 意图, AI 庄家由 autoDrive 驱动 */
            beginBury=()=>{};
            /* 单机版 dealStep 里的 aiMaybeDeclare 只跑 1..3 座, 会替真人亮主。
               联机版由服务端在每次发牌后按 isHuman 过滤, 用同源 AI 逻辑驱动非真人座位。 */
            aiMaybeDeclare=()=>{};
            showQuickStart=()=>false; toast=()=>{}; log=()=>{}; flash=()=>{};
            saveActiveSj=()=>{}; saveMatchSj=()=>{}; clearActiveSj=()=>{}; clearMatchSj=()=>{};
            recordStatsS=()=>{};
            showOverlay=(title, body, cb, label)=>{ __overlay={title, body, label}; };
            /* 服务端按座位驱动 AI 亮主(单机版 aiMaybeDeclare 只跑 1..3) */
            function __aiDeclare(seats){
              for(const seat of seats){
                const h=players[seat].hand; if(!h) continue;
                const opts=declareOptions(seat).filter(o=>canDeclare(seat,o.suit,o.strength));
                if(!opts.length) continue;
                opts.sort((a,b)=>declarationScore(h,b)-declarationScore(h,a));
                const best=opts[0];
                if(shouldAiDeclare(h,best)) setDeclaration(seat,best.suit,best.strength);
              }
            }
        `;
        new vm.Script(block + '\n' + overrides, {filename: 'shengji.html'}).runInContext(this.ctx);
    }

    _run(code) { return vm.runInContext(code, this.ctx); }
    _get(name) { return this._run(name); }

    /* ---------- 一场级别 ---------- */
    resetMatch() {
        this._clearTimer();
        this._clearDealTimer();
        this._buildVM();
        this._run(`uid=0; teamLevels=[2,2]; declarerTeam=0; declarerSeat=0; level=2;
                   firstDeal=true; gameOver=false; selected=new Set();
                   trumpSuit=null; declaration=null; declareSig=''; declareDeadline=0;`);
        this.matchOver = false;
        this.winner = null;
        this._trickDone = null;
        this._dealResult = null;
        this.throwFail = null;
        this.deal = {phase: 'none', currentPlayer: -1, result: null};
        this.declareDeadline = 0;
    }

    _clearTimer() { if (this._timer) { clearTimeout(this._timer); this._timer = null; } }
    _clearDealTimer() { if (this._dealTimer) { clearInterval(this._dealTimer); this._dealTimer = null; } }
    dispose() { this._clearTimer(); this._clearDealTimer(); this.onDealStep = null; this.onFinishDeclare = null; }

    /* ---------- 一局: 逐张发牌(与单机 DEAL_MS 同节奏) → 抢主窗口 → 埋底/出牌 ---------- */
    startDeal() {
        if (this.matchOver) throw new Error('本场已结束, 请先 resetMatch()');
        this._clearTimer();
        this._clearDealTimer();
        this._run('startDeal();');        // 内部 showQuickStart 被桩掉, 会先发第 1 张
        this.declareDeadline = 0;
        this._aiDeclarePass();            // 首张后按座位驱动 AI 亮主(只跑非真人座位)
        this._syncDeal();
        if (this.onDealStep) this.onDealStep();
        if (this.instantDeal) this._finishDealing();       // 测试: 不等 13 秒
        else this._startDealTimer();
        return this.snapshot();
    }

    /* 定时器回调里抛异常会直接打死整个进程(连带所有房间), 一律兜住并记日志 */
    _guard(label, fn) {
        try { fn(); }
        catch (err) { this.lastDriveError = label + ': ' + (err && err.message); console.error('[shengji]', label, err && err.stack || err); }
    }

    _startDealTimer() {
        this._clearDealTimer();
        this._dealTimer = setInterval(() => this._guard('deal', () => this._dealTick()), DEAL_MS);
    }

    /* 发一张牌 + 同源 AI 亮主判定; 满 100 张时补跑单机 dealStep 的 else 分支(生成底牌) */
    _dealOnce() {
        this._run('if(phase==="deal") dealStep();');
        // 单机版 dealStep 在 dealIdx<100 时 setTimeout 自驱, 到 100 时下一次调用走 else 分支
        // (kitty=末 8 张 + 开抢主窗口); 这里定时器被桩掉, 显式补这一次。
        if (this._run('phase==="deal" && dealIdx===100')) this._run('if(phase==="deal") dealStep();');
        this._aiDeclarePass();
        this._syncDeal();
    }

    /* 发一张牌 → 推送脱敏视图; 满 100 张则开抢主窗口 */
    _dealTick() {
        if (this.deal.phase !== 'dealing') { this._clearDealTimer(); return; }
        this._dealOnce();
        if (this.onDealStep) this.onDealStep();
        if (this.deal.phase !== 'dealing') {
            this._clearDealTimer();
            this._beginDeclareWindow();
        }
    }

    /* "跳过发牌": 一次性补齐剩余牌, 然后照常进入 8 秒抢主窗口(单机 skipDeal 的等价物) */
    skipDeal() {
        if (this.deal.phase !== 'dealing') return {ok: false, error: '当前不是发牌阶段'};
        this._finishDealing();
        return {ok: true};
    }

    _finishDealing() {
        if (this.deal.phase !== 'dealing') return;
        this._clearDealTimer();
        for (let i = 0; i <= DEAL_TOTAL; i++) {
            if (this.deal.phase !== 'dealing') break;
            this._dealOnce();
        }
        if (this.deal.phase === 'declare') this._beginDeclareWindow();
        if (this.onDealStep) this.onDealStep();
    }

    _beginDeclareWindow() {
        this._clearTimer();
        this.declareDeadline = Date.now() + DECLARE_WINDOW_MS;
        this._run(`declareDeadline=Date.now()+${DECLARE_WINDOW_MS};`);
        this._syncDeal();
        // 8 秒窗口结束(与单机 DECLARE_WINDOW_MS 一致), 可被 confirmDeclare 提前结束
        this._timer = setTimeout(() => {
            this._timer = null;
            this._guard('declare', () => {
                if (this.deal.phase !== 'declare') return;
                this.finishDeclare();
                if (this.onFinishDeclare) this.onFinishDeclare();
            });
        }, DECLARE_WINDOW_MS);
    }

    /* 从 VM 同步轻量镜像, 供房间层读 phase / currentPlayer */
    _syncDeal() {
        const st = this._run(`({
            phase, dealIdx, declarerSeat, declarerTeam, trumpSuit, level, teamLevels:teamLevels.slice(),
            declaration: declaration?{...declaration}:null,
            kitty:kitty.length, hands:players.map(p=>p.hand.length),
            trickOrder:trickOrder.slice(), turnPos,
            lastTrickInfo:lastTrickInfo?{...lastTrickInfo}:null,
            gameOver, matchLevel: gameOver
        })`);
        let phase = 'declare', currentPlayer = -1;
        if (st.phase === 'deal' && st.dealIdx < DEAL_TOTAL) phase = 'dealing';
        else if (st.phase === 'bury') { phase = 'bury'; currentPlayer = st.declarerSeat; }
        else if (st.phase === 'play') {
            phase = 'play';
            currentPlayer = this._trickDone ? -1 : st.trickOrder.length ? st.trickOrder[Math.min(st.turnPos, 3)] : st.declarerSeat;
        }
        // 结算后 VM 的 phase 仍是 'play', 用 __overlay 判定本局结束
        if (this._get('__overlay')) phase = 'over';
        this.deal = {
            phase, currentPlayer,
            declarerSeat: st.declarerSeat, declarerTeam: st.declarerTeam,
            trumpSuit: st.trumpSuit, level: st.level, teamLevels: st.teamLevels,
            declaration: st.declaration, kittyCount: st.kitty, handCounts: st.hands,
            dealIdx: st.dealIdx,
            turnPos: st.turnPos, trickOrder: st.trickOrder,
            trickDone: this._trickDone,
            result: phase === 'over' ? this._result() : null
        };
        if (phase === 'over') {
            this.matchOver = !!st.gameOver;
            if (this.matchOver) this.winner = st.declarerTeam;
        }
    }

    /* 本局完整记录(含四家的牌), 打完才给: 牌局中交出去等于把别家手牌告诉客户端 */
    record() {
        if (this.deal.phase !== 'over') return null;
        const json = this._run('JSON.stringify(SLOG)');
        return json ? JSON.parse(json) : null;
    }

    _result() {
        const o = this._get('__overlay');
        /* endDeal 已把 declarerTeam/declarerSeat 换成"下一局的庄", 本局的庄闲要用结算前的快照。
           title/body 是单机页以 0 号座位为"你方"写死的文案, 只留作日志, 客户端用下面的结构化字段自己排版。 */
        const st = this._run(`({ declarerTeam, declarerSeat, teamLevels:teamLevels.slice(),
                                kittyPts:kitty.reduce((s,c)=>s+pts(c),0), gameOver,
                                final: SLOG && SLOG.result ? {...SLOG.result} : null })`);
        const b = this._dealResult || {};
        const fin = st.final || {};
        return {
            title: o ? o.title : '本局结束',
            body: o ? o.body : '',
            label: o ? o.label : '下一局',
            defPoints: fin.defPoints === undefined ? b.basePoints : fin.defPoints, // 最终得分: 含扣底
            basePoints: b.basePoints,        // 牌面抓分
            bonus: b.bonus, kittyMult: b.mult,
            dealerTeam: b.dealerTeam, dealerSeat: b.dealerSeat, // 本局的庄
            who: fin.who, gain: fin.gain,    // 本局胜方(守住/上台)与升级数
            declarerTeam: st.declarerTeam, declarerSeat: st.declarerSeat, // 下一局的庄
            teamLevels: st.teamLevels,
            kittyPoints: st.kittyPts,
            gameOver: st.gameOver
        };
    }

    /* ---------- 叫主意图 ---------- */
    declare(seat, suit, strength) {
        // 单机版发牌途中摸到级牌即可亮主/反主, 发完后还有 8 秒窗口; 两个阶段都允许
        if (this.deal.phase !== 'declare' && this.deal.phase !== 'dealing')
            return {ok: false, error: '当前不是叫主阶段'};
        const r = this._run(`(()=>{
            const seat=${seat}, suit=${JSON.stringify(suit)}, strength=${Number(strength)||0};
            if(phase!=='deal') return {ok:false,error:'当前不是叫主阶段'};
            const opts=declareOptions(seat);
            const o=opts.find(x=>x.suit===suit && x.strength===strength);
            if(!o) return {ok:false,error:'没有这个亮主选项'};
            if(!canDeclare(seat,suit,strength)) return {ok:false,error:'强度不够或不能反自己'};
            setDeclaration(seat,suit,strength);
            return {ok:true};
        })()`);
        if (r.ok) {
            this._syncDeal();
            // 真人亮主后 AI 可立即反主(强度必须更高), 保持"实时抢主"手感
            this._aiDeclarePass();
        }
        return r;
    }

    confirmDeclare() {
        if (this.deal.phase !== 'declare') return {ok: false, error: '当前不是抢主窗口'};
        this.finishDeclare();
        if (this.onFinishDeclare) this.onFinishDeclare();
        return {ok: true};
    }

    finishDeclare() {
        if (this.deal.phase !== 'declare' && this.deal.phase !== 'dealing') return;
        if (this.deal.phase === 'dealing') this._finishDealing();  // 兜底: 先补齐牌再定主
        this._clearTimer();
        this._clearDealTimer();
        this.declareDeadline = 0;
        this._run('finishDeclare();');   // 内部会 beginBury -> AI 座位自动 aiBury -> startPlay
        this._syncDeal();
        // 无人亮主 → 内核直接打无主并进入埋底; 若仍处于发牌阶段则重起发牌节奏
        if (this.deal.phase === 'dealing') {
            this._aiDeclarePass();
            this._syncDeal();
            if (this.onDealStep) this.onDealStep();
            if (this.instantDeal) this._finishDealing();
            else this._startDealTimer();
        }
    }

    _aiDeclarePass() {
        const seats = [0, 1, 2, 3].filter(s => !this.isHuman(s));
        if (!seats.length) return;
        this._run(`__aiDeclare(${JSON.stringify(seats)});`);
        this._syncDeal();
    }

    /* ---------- 埋底意图 ---------- */
    bury(seat, cardIds) {
        if (this.deal.phase !== 'bury') return {ok: false, error: '当前不是埋底阶段'};
        if (seat !== this.deal.declarerSeat) return {ok: false, error: '只有庄家能埋底'};
        if (!Array.isArray(cardIds) || cardIds.length !== 8) return {ok: false, error: '必须正好选 8 张'};
        const r = this._run(`(()=>{
            const ids=new Set(${JSON.stringify(cardIds)});
            const d=players[${seat}];
            if(ids.size!==8) return {ok:false,error:'必须正好选 8 张'};
            const picked=d.hand.filter(c=>ids.has(c.id));
            if(picked.length!==8) return {ok:false,error:'牌不在手里'};
            kitty=picked.slice();
            if(SLOG){ SLOG.buryHuman=true; SLOG.buryAi=buryPicks(${seat}).map(cc); SLOG.buried=kitty.map(cc); }
            d.hand=d.hand.filter(c=>!ids.has(c.id)); sortHand(d.hand);
            selected.clear(); startPlay();
            return {ok:true};
        })()`);
        if (r.ok) this._syncDeal();
        return r;
    }

    /* ---------- 提示: 与单机 onHint 同源(aiLead / aiFollow / buryPicks), 保证一定合法 ---------- */
    hint(seat) {
        if (this.deal.phase === 'bury') {
            if (seat !== this.deal.declarerSeat) return [];
            return this._run(`buryPicks(${seat}).map(c=>c.id)`) || [];
        }
        if (this.deal.phase !== 'play' || seat !== this.deal.currentPlayer) return [];
        const ids = this._run(`(()=>{
            const seat=${seat}, pos=turnPos;
            let cards = pos===0 ? aiLead(seat) : aiFollow(seat);
            /* 复刻单机 takeTurn 的甩牌防御; aiFollow 内部已有 forcedFollow 兜底 */
            if(pos===0 && cards && cards.length && !detectCombo(cards)){
                const tw=validateThrow(cards);
                const fail=tw.ok ? throwBeatable(cards,tw.group,seat) : null;
                if(fail){ cards=fail; }
                else if(!tw.ok){ cards=[cards[0]]; }
            }
            return cards && cards.length ? cards.map(c=>c.id) : [];
        })()`) || [];
        // 提示必须真能出: 内核校验不过就退到一定合法的兜底, 否则玩家按提示出牌会被拒
        if (ids.length && this._wouldAccept(seat, ids)) return ids;
        return this._fallbackPlay(seat) || [];
    }

    /* 干跑校验: 这手牌交给 play() 会不会被接受(不改变局面) */
    _wouldAccept(seat, ids) {
        return this._run(`(()=>{
            const seat=${seat}, ids=new Set(${JSON.stringify(ids)});
            const hand=players[seat].hand;
            const cards=hand.filter(c=>ids.has(c.id));
            if(cards.length!==ids.size) return false;
            const lead=trick.length? trick[0].combo : null;
            if(lead){
                const need=Math.min(lead.size, hand.length);
                if(cards.length!==need) return false;
                if(need===lead.size) return validateFollow(cards,hand,lead).ok;
                const G=hand.filter(c=>inGroup(c,lead.group));
                return cards.filter(c=>inGroup(c,lead.group)).length===G.length;
            }
            if(detectCombo(cards)) return true;
            const tw=validateThrow(cards);
            if(!tw.ok) return false;
            return !throwBeatable(cards,tw.group,seat);
        })()`);
    }

    /* ---------- 出牌意图(权威校验) ---------- */
    /* human: 真人出的牌, 记录里附上 AI 在同一局面的建议(AI 动作不附) */
    play(seat, cardIds, human = false) {
        if (this.deal.phase !== 'play') return {ok: false, error: '当前不是出牌阶段'};
        const cur = this.deal.currentPlayer;
        if (seat !== cur) return {ok: false, error: '还没轮到你'};
        if (!Array.isArray(cardIds) || !cardIds.length) return {ok: false, error: '没选牌'};

        const r = this._run(`(()=>{
            const seat=${seat}, ids=new Set(${JSON.stringify(cardIds)});
            const hand=players[seat].hand;
            const cards=hand.filter(c=>ids.has(c.id));
            if(cards.length!==ids.size) return {ok:false,error:'牌不在手里'};
            const lead=trick.length? trick[0].combo : null;
            if(lead){
                // 手牌不足领出张数时(牌局尾声), 单机版容忍"有多少出多少": 全出即合法。
                // validateFollow 硬要求张数相等, 这里先按实际手牌数放行再校验。
                const need=Math.min(lead.size, hand.length);
                if(cards.length!==need) return {ok:false,error:'需要出 '+need+' 张'};
                if(need===lead.size){
                    const v=validateFollow(cards,hand,lead);
                    if(!v.ok) return {ok:false,error:v.why};
                } else {
                    // 全出: 本门牌必须全跟(不能藏牌), 其余随意
                    const G=hand.filter(c=>inGroup(c,lead.group));
                    const selG=cards.filter(c=>inGroup(c,lead.group)).length;
                    if(selG!==G.length) return {ok:false,error:'本门牌必须全部跟出'};
                }
            } else {
                const combo=detectCombo(cards);
                if(!combo){
                    const tw=validateThrow(cards);
                    if(!tw.ok) return {ok:false,error:tw.why||'不是合法甩牌'};
                    const fail=throwBeatable(cards,tw.group,seat);
                    if(fail){
                        if(${!!human}) sjSuggest(seat);
                        // 与单机一致: 甩牌失败不罚分, 强制打出被压住的那一手
                        throwFailed(seat,cards,fail);
                        commit(seat,fail);
                        return {ok:true,throwFail:{seat, back:cards.length-fail.length}};
                    }
                }
            }
            if(${!!human}) sjSuggest(seat);
            commit(seat,cards);
            return {ok:true};
        })()`);
        if (r.throwFail) this._noteThrowFail(r.throwFail);
        if (r.ok) this._afterCommit();
        return r;
    }

    /* 一手 commit 后: 墩满 4 家则结算该墩, 全出完则结算本局 */
    _afterCommit() {
        const st = this._run(`({turnPos, trickLen:trick.length, hands:players.map(p=>p.hand.length)})`);
        if (st.trickLen === 4) {
            this._run('resolveTrick();');
            const r = this._run('({winner:recentTricksSj[0].winner, points:recentTricksSj[0].points})');
            this._trickDone = {winner: r.winner, points: r.points, last: st.hands.every(n => n === 0)};
            if (!this.holdTrick) { this.finishTrick(); return; }
        }
        this._syncDeal();
    }

    /* 收墩: 清空桌面并由赢家领出; 最后一墩则进入结算 */
    finishTrick() {
        const td = this._trickDone;
        if (!td) return false;
        this._trickDone = null;
        if (td.last) {
            // 结算前快照: endDeal 会改写 declarerTeam/declarerSeat
            this._dealResult = this._run(`(()=>{
                const def=1-declarerTeam, kp=kitty.reduce((s,c)=>s+pts(c),0);
                const dig=lastTrickInfo && team(lastTrickInfo.winner)===def && kp>0;
                const mult=dig?kittyMultSj(lastTrickInfo.combo):1;
                return {dealerTeam:declarerTeam, dealerSeat:declarerSeat, basePoints:teamPoints[def],
                        mult, bonus:dig?kp*mult:0};
            })()`);
            this._run('endDeal();');
            this._clearTimer();
        } else {
            const w = this._run('pendingNextLead');
            // 赢墩者可能已出完最后一张 -> 领出权顺延给下一个有牌的座位,
            // 否则领出 combo 为 null, 后面 aiFollow / trickWinner 无从判定。
            const lead = this._run(`(()=>{ let s=${w};
                for(let i=0;i<4;i++){ if(players[s].hand.length) return s; s=(s+1)%4; }
                return ${w}; })()`);
            this._run(`trick=[]; trickOrder=[${lead},(${lead}+1)%4,(${lead}+2)%4,(${lead}+3)%4]; turnPos=0;
                       leadSeat=${lead}; players.forEach(p=>p.lastShown=null);`);
        }
        this._syncDeal();
        return true;
    }

    _noteThrowFail(info) { this.throwFail = {seq: ++this._throwSeq, ...info}; }

    /* ---------- AI 托管: 空位/掉线座位用同一份 AI 推进, 直到轮到在线真人 ---------- */
    autoDrive(isHuman) {
        if (isHuman) this.isHuman = isHuman;
        // 发牌由 _dealTimer 驱动, 抢主窗口由 _timer 收官; 这里只补 AI 亮主, 不推进
        if (this.autoDeclare()) return;
        let guard = 0;
        while (guard++ < 500 && this.step()) { /* 一直推进到在线真人或本局结束 */ }
    }

    autoDeclare() {
        if (this.deal.phase !== 'dealing' && this.deal.phase !== 'declare') return false;
        this._aiDeclarePass();
        return true;
    }

    /* 推进恰好一步(收墩 / AI 埋底 / AI 出一手); 没有可自动推进的事则返回 false。
       房间层按节奏逐步调用, 让每一手牌都单独推给客户端。 */
    step() {
        if (this._trickDone) return this.finishTrick();
        if (this.deal.phase === 'bury') {
            if (this.isHuman(this.deal.declarerSeat)) return false;
            this._run('aiBury();');
            this._syncDeal();
            return true;
        }
        if (this.deal.phase !== 'play') return false;
        const seat = this.deal.currentPlayer;
        if (this.isHuman(seat)) return false;
        let ids = null;
        try {
            ids = this._run(`(()=>{
                const seat=${seat}, pos=turnPos;
                const cards = pos===0 ? aiLead(seat) : aiFollow(seat);
                // 非法甩牌兜底: 单张必合法; 会被压的甩牌由 play() 统一按"甩牌失败"处理
                if(pos===0 && cards && cards.length && !detectCombo(cards) && !validateThrow(cards).ok) return [cards[0].id];
                return cards && cards.length ? cards.map(c=>c.id) : null;
            })()`);
        } catch (err) { console.error('[shengji] AI 决策异常, 改用兜底出法:', err && err.stack || err); }
        if (ids && ids.length && this.play(seat, ids).ok) return true;
        if (this._run(`players[${seat}].hand.length`) === 0) {
            // 已出完牌的座位: 单机版靠 commit(seat, []) 凑满一墩 4 家纪录
            this._run(`commit(${seat}, []);`);
            this._afterCommit();
            return true;
        }
        // AI 无决策或被内核拒绝: 静默停住会让全桌静止, 退到一定合法的兜底出法
        const fb = this._fallbackPlay(seat);
        const r = fb ? this.play(seat, fb) : {ok: false, error: '无可用出法'};
        if (!r.ok) {
            this.lastDriveError = `座位 ${seat} 兜底出牌失败: ${r.error}`;
            console.error('[shengji]', this.lastDriveError);
        }
        return r.ok;
    }

    /* 一定合法的兜底出法: 领出出最小单张, 跟牌用 forcedFollow(单机同源, 保证合法) */
    _fallbackPlay(seat) {
        return this._run(`(()=>{
            const seat=${seat}, hand=players[seat].hand;
            if(!hand.length) return null;
            if(turnPos===0 || !trick.length){
                const c=hand.slice().sort((a,b)=>tval(a)-tval(b))[0];
                return [c.id];
            }
            const f=forcedFollow(hand, trick[0].combo);
            return f && f.length ? f.map(c=>c.id) : null;
        })()`);
    }

    /* ---------- 下一局 ---------- */
    nextDeal() {
        if (this.deal.phase !== 'over') return {ok: false, error: '本局尚未结束'};
        if (this.matchOver) return {ok: false, error: '本场已结束'};
        this._clearTimer();
        this._clearDealTimer();
        this._trickDone = null;
        this._dealResult = null;
        this.throwFail = null;
        this._run('__overlay=null; startDeal();');   // 内部先发第 1 张
        this.declareDeadline = 0;
        this._aiDeclarePass();
        this._syncDeal();
        if (this.onDealStep) this.onDealStep();
        if (this.instantDeal) this._finishDealing();
        else this._startDealTimer();
        return {ok: true};
    }

    /* ---------- 脱敏视图: 只给本人手牌, 别家只有张数与明牌 ---------- */
    viewFor(seat) {
        const st = this._run(`({
            phase, declarerSeat, declarerTeam, trumpSuit, level, teamLevels:teamLevels.slice(),
            declaration: declaration?{...declaration}:null,
            hand: players[${seat}] ? players[${seat}].hand.map(c=>({...c})) : [],
            counts: players.map(p=>p.hand.length),
            shown: players.map(p=>p.lastShown && Array.isArray(p.lastShown) ? p.lastShown.map(c=>({...c})) : null),
            trick: trick.map(t=>({seat:t.seat, cards:t.cards.map(c=>({...c})),
                                  combo:t.combo?{type:t.combo.type,size:t.combo.size,group:t.combo.group}:null})),
            trickLeader: (phase==='play' && trick.length) ? trickWinner() : -1,
            trickPoints: trick.reduce((s,t)=>s+t.cards.reduce((a,c)=>a+pts(c),0), 0),
            trickOrder:trickOrder.slice(), turnPos, leadSeat,
            kitty:kitty.map(c=>({...c})), kittyCount:kitty.length,
            teamPoints:teamPoints.slice(), voidGroups:voidGroups.map(g=>[...g]),
            recent:recentTricksSj.slice(0,4), firstDeal, redeal:redealCount, declareLeft:declareLeft(), gameOver
        })`);
        const phase = this.deal.phase;
        const result = phase === 'over' ? this._result() : null;
        // 结算后 VM 里的庄家已换成下一局的, 视图仍按本局的庄展示
        if (result && result.dealerSeat !== undefined) {
            st.declarerSeat = result.dealerSeat; st.declarerTeam = result.dealerTeam;
        }
        return {
            phase, seat,
            trickDone: this._trickDone ? {...this._trickDone} : null,
            throwFail: this.throwFail ? {...this.throwFail} : null,
            level: st.level, teamLevels: st.teamLevels,
            declarerSeat: st.declarerSeat, declarerTeam: st.declarerTeam,
            trumpSuit: st.trumpSuit, declaration: st.declaration,
            currentPlayer: this.deal.currentPlayer,
            hand: st.hand, handCount: st.hand.length,
            players: st.counts.map((n, i) => ({idx: i, count: n, lastShown: st.shown[i]})),
            trick: st.trick, trickLeader: st.trickLeader, trickPoints: st.trickPoints, trickOrder: st.trickOrder, turnPos: st.turnPos, leadSeat: st.leadSeat,
            kitty: phase === 'over' ? st.kitty : null, kittyCount: st.kittyCount,
            teamPoints: st.teamPoints, voidGroups: st.voidGroups,
            recentTricks: st.recent, firstDeal: st.firstDeal, redeal: st.redeal,
            declareLeft: st.declareLeft,
            dealIdx: this.deal.dealIdx || 0, dealTotal: DEAL_TOTAL,
            declareOptions: (phase === 'declare' || phase === 'dealing')
                ? this._run(`declareOptions(${seat}).filter(o=>canDeclare(${seat},o.suit,o.strength))`)
                : [],
            result,
            matchOver: this.matchOver, winner: this.winner
        };
    }

    /* 全量内部快照(测试/持久化用, 含所有手牌 —— 不下发客户端) */
    snapshot() {
        const st = this._run(`({
            phase, declarerSeat, declarerTeam, trumpSuit, level, teamLevels:teamLevels.slice(),
            hands:players.map(p=>p.hand.map(c=>({...c}))), kitty:kitty.map(c=>({...c})),
            trick:trick.map(t=>({seat:t.seat,cards:t.cards.map(c=>({...c}))})),
            teamPoints:teamPoints.slice(), playedCount:playedCards.length,
            declaration:declaration?{...declaration}:null, gameOver, redeal:redealCount,
            trickOrder:trickOrder.slice(), turnPos
        })`);
        return {
            phase: this.deal.phase, currentPlayer: this.deal.currentPlayer,
            level: st.level, teamLevels: st.teamLevels,
            declarerSeat: st.declarerSeat, declarerTeam: st.declarerTeam,
            trumpSuit: st.trumpSuit, declaration: st.declaration,
            hands: st.hands, kitty: st.kitty, trick: st.trick,
            teamPoints: st.teamPoints, playedCount: st.playedCount,
            trickOrder: st.trickOrder, turnPos: st.turnPos,
            gameOver: st.gameOver, matchOver: this.matchOver, winner: this.winner,
            redeal: st.redeal,
            result: this.deal.phase === 'over' ? this._result() : null
        };
    }
}

module.exports = {ShengjiEngine, cryptoShuffle, seededShuffle};
