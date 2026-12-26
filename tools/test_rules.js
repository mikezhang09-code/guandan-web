#!/usr/bin/env node
'use strict';
/* 规则用例测试: 用手工构造的牌面验证具体规则, 补模拟对战抓不到的"规则本身算错"。
   用法: node tools/test_rules.js [guandan.html 路径] [shengji.html 路径]
   (默认读仓库根目录的两个游戏文件; 任何一条失败则退出码为 1) */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { inlineRules } = require('./rules_inline');

const root = path.resolve(__dirname, '..');
const gdPath = process.argv[2] || path.join(root, 'guandan.html');
const sjPath = process.argv[3] || path.join(root, 'shengji.html');

function gameScript(html, label) {
    html = inlineRules(html);
    const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
        .map(m => m[1]).filter(b => b.includes('function newGame'));
    if (blocks.length !== 1) throw new Error(`Could not locate ${label} inline script`);
    return blocks[0];
}

function fakeElement() {
    const el = {
        classList: {add() {}, remove() {}, toggle() {}}, style: {}, dataset: {}, children: [],
        appendChild() {}, remove() {}, focus() {}, querySelector() { return fakeElement(); },
        querySelectorAll() { return []; }, addEventListener() {}, setAttribute() {},
        getBoundingClientRect() { return {width: 0, height: 0}; }
    };
    return new Proxy(el, {
        get(t, k) {
            if (k in t) return t[k];
            if (k === 'value' || k === 'textContent' || k === 'innerHTML') return '';
            if (k === 'length') return 0;
            return () => {};
        },
        set(t, k, v) { t[k] = v; return true; }
    });
}

function makeContext() {
    const audioNode = () => new Proxy({}, {get: (t, k) => (k === 'playbackRate' ? {value: 1} : (k in t ? t[k] : audioNode))});
    const document = {
        getElementById() { return fakeElement(); }, createElement() { return fakeElement(); },
        querySelectorAll() { return []; }, body: fakeElement(), documentElement: fakeElement()
    };
    const ctx = {
        console, Math, document,
        window: {open() {}, addEventListener() {}},
        localStorage: {getItem() { return 'true'; }, setItem() {}, removeItem() {}},
        Audio: class { play() { return Promise.resolve(); } },
        AudioContext: class { constructor() { this.destination = {}; } get currentTime() { return 0; } createOscillator() { return audioNode(); } createGain() { return audioNode(); } createBiquadFilter() { return audioNode(); } createBufferSource() { return audioNode(); } createBuffer() { return audioNode(); } },
        Theme: {get() { return 'A'; }, toggle() {}, set() {}},
        Orient: {pref() { return 'auto'; }, cycle() {}},
        setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
        requestAnimationFrame() {}
    };
    ctx.webkitAudioContext = ctx.AudioContext;
    // 升级页面的控制栏按钮是用 id 直接当全局变量引用的(bPlay.onclick=…), 浏览器里自动存在
    for (const id of ['bPlay', 'bHint', 'bSort', 'bHelp', 'bBury', 'bRecBury', 'bSpeed']) ctx[id] = fakeElement();
    ctx.globalThis = ctx;
    return vm.createContext(ctx);
}

/* 测试代码与游戏脚本拼在同一个 Script 里运行, 才能读写游戏里的 let 全局变量 */
const HELPERS = `
  const __results=[];
  function check(name, cond, detail){ __results.push({name, ok:!!cond, detail: cond ? '' : (detail||'')}); }
  function C(suit,rank){ return {id:uid++,suit,rank,joker:null}; }
  function J(j){ return {id:uid++,suit:'J',rank:null,joker:j}; }
  function names(cards){ return cards.map(c=>c.joker?('J'+c.joker):(c.suit+c.rank)).join(' '); }
  step=()=>{}; renderAll=()=>{}; renderHand=()=>{}; renderGuidance=()=>{}; updateButtons=()=>{};
  showOverlay=()=>{}; toast=()=>{}; flash=()=>{}; log=()=>{};
`;

const GUANDAN_TESTS = `
  uid=1000;
  // 同花顺识别为炸弹, 不再降级成普通顺子
  {
    const sf=[C('S',3),C('S',4),C('S',5),C('S',6),C('S',7)];
    const ds=evaluateSelection(sf,2);
    check('掼蛋: 同花顺只按炸弹识别', ds.length===1 && ds[0].type==='straightflush', ds.map(d=>d.type).join(','));
    const lead=choosePlay(ds,null);
    check('掼蛋: 领出同花顺按炸弹算', lead && lead.type==='straightflush', lead&&lead.type);
    const bomb5={category:'bomb',type:'bomb',len:5,value:14,strength:514};
    const bomb6={category:'bomb',type:'bomb',len:6,value:3,strength:603};
    check('掼蛋: 同花顺大于 5 炸', !!choosePlay(ds,bomb5));
    check('掼蛋: 同花顺小于 6 炸', !choosePlay(ds,bomb6));
    const mixed=[C('S',3),C('H',4),C('S',5),C('S',6),C('S',7)];
    const md=evaluateSelection(mixed,2);
    check('掼蛋: 杂色顺子仍是顺子', md.length===1 && md[0].type==='straight', md.map(d=>d.type).join(','));
    // 百搭补成的同花顺(级牌 9, 红桃 9 百搭)
    const wsf=[C('D',3),C('D',4),C('H',9),C('D',6),C('D',7)];
    const wd=evaluateSelection(wsf,9);
    check('掼蛋: 百搭补齐的同花顺是炸弹', wd.some(d=>d.type==='straightflush') && !wd.some(d=>d.type==='straight'), wd.map(d=>d.type).join(','));
  }
  // AI 能用同花顺去压 5 炸
  {
    currentLevel=2; lastPlay=null; passed.clear(); finishedOrder=[];
    const sf=[C('S',3),C('S',4),C('S',5),C('S',6),C('S',7)];
    players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
    players[0].hand=sf.slice();
    players[1].hand=[C('C',9),C('C',10),C('C',11)];
    players[2].hand=[C('D',9),C('D',10)];
    players[3].hand=[C('C',4),C('C',5),C('C',6)];
    const b=[C('H',8),C('D',8),C('C',8),C('S',8),C('H',8)];
    lastPlay={player:1,desc:{category:'bomb',type:'bomb',len:5,value:8,strength:508},cards:b};
    const mv=aiMove(0);
    check('掼蛋: AI 用同花顺压 5 炸', mv && mv.desc.type==='straightflush', mv?mv.desc.type:'pass');
  }
  // 手里只剩一个炸弹时整手打出走人(真实牌局: 打 3, 对家剩 88888, 曾先出 888 再单出两张 8)
  {
    currentLevel=3; passed.clear(); finishedOrder=[];
    players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
    const five=[C('S',8),C('H',8),C('H',8),C('C',8),C('D',8)];
    players[0].hand=five.slice();
    players[1].hand=[C('C',9),C('C',10),C('C',11)];
    players[2].hand=[C('D',9),C('D',10)];
    players[3].hand=[C('C',4),C('C',5),C('C',6)];
    lastPlay=null;
    const lead=aiMove(0);
    check('掼蛋: 只剩 88888 时领出整个炸弹', lead && lead.cards.length===5 && lead.desc.category==='bomb', lead?names(lead.cards):'pass');
    // 跟牌: 对手出了 4 炸, 用 88888 走人而不是 8888 留一张
    lastPlay={player:1,desc:{category:'bomb',type:'bomb',len:4,value:5,strength:405},cards:[C('S',5),C('H',5),C('D',5),C('C',5)]};
    const follow=aiMove(0);
    check('掼蛋: 压 4 炸时用 88888 走人而不是 8888', follow && follow.cards.length===5, follow?names(follow.cards):'pass');
  }
  // 标准竞技规则边界: A 可作 1(最小顺子 A2345 / 三连对 AA2233 / 钢板 AAA222),
  // 也可作最大张(最大 10JQKA / QQKKAA / KKKAAA), 但不能绕圈(如 KA234 不合法); 红桃百搭可代位
  {
    // 级牌进连张按原点数算(单出才抬高)
    const lv5=[C('C',3),C('D',4),C('S',5),C('H',6),C('C',7)];
    const lvOf=(cs,l,t)=>evaluateSelection(cs,l).find(d=>d.type===t);
    check('掼蛋: 打5 时 34567 是顺子, 顶张 7', (lvOf(lv5,5,'straight')||{}).value===7, JSON.stringify(evaluateSelection(lv5,5)));
    const s2=[C('C',2),C('D',3),C('S',4),C('H',5),C('C',6)];
    check('掼蛋: 打2 时 23456 是顺子, 顶张 6(级牌不抬高顺子)', (lvOf(s2,2,'straight')||{}).value===6, JSON.stringify(evaluateSelection(s2,2)));
    check('掼蛋: 打2 时 34567 压得过 23456', compareBeat(lvOf([C('C',3),C('D',4),C('S',5),C('H',6),C('C',7)],2,'straight'), lvOf(s2,2,'straight')));
    check('掼蛋: 打A 时 10JQKA 合法(顶张14), A2345 合法(顶张5, 级牌不抬高顺子)', (lvOf([C('C',10),C('D',11),C('S',12),C('H',13),C('C',14)],14,'straight')||{}).value===14 && (lvOf([C('C',14),C('D',2),C('S',3),C('H',4),C('C',5)],14,'straight')||{}).value===5);
    const sf5=[C('S',3),C('S',4),C('S',5),C('S',6),C('S',7)];
    check('掼蛋: 打5 时黑桃 34567 是同花顺炸弹', (lvOf(sf5,5,'straightflush')||{}).value===7 && !lvOf(sf5,5,'straight'));
    check('掼蛋: 黑桃 A2345 是同花顺炸弹, 顶张 5', (lvOf([C('S',14),C('S',2),C('S',3),C('S',4),C('S',5)],7,'straightflush')||{}).value===5);
    const wild=[C('C',3),C('D',4),C('H',5),C('S',6),C('C',7)];
    check('掼蛋: 红桃百搭代位级牌槽仍成顺子(3467+红5)', evaluateSelection(wild,5).some(d=>d.type==='straight'&&d.value===7), JSON.stringify(evaluateSelection(wild,5)));
    check('掼蛋: 2345+红桃A百搭取最大顶张 6', (lvOf([C('H',14),C('C',2),C('D',3),C('S',4),C('C',5)],14,'straight')||{}).value===6);
    // 标准连张下界与绕圈限制
    check('掼蛋: 最小顺子 A2345 合法, 顶张 5', (lvOf([C('C',14),C('D',2),C('S',3),C('H',4),C('C',5)],7,'straight')||{}).value===5);
    check('掼蛋: 顺子 23456 合法, 压得过 A2345', compareBeat(lvOf([C('C',2),C('D',3),C('S',4),C('H',5),C('C',6)],7,'straight'), lvOf([C('C',14),C('D',2),C('S',3),C('H',4),C('C',5)],7,'straight')));
    check('掼蛋: KA234 绕圈顺子不合法', !lvOf([C('C',13),C('D',14),C('S',2),C('H',3),C('C',4)],7,'straight'));
    const tA=[C('C',14),C('D',14),C('S',2),C('H',2),C('S',3),C('H',3)];
    const t2=[C('C',2),C('D',2),C('S',3),C('H',3),C('S',4),C('H',4)];
    const t3=[C('C',3),C('D',3),C('S',4),C('H',4),C('S',5),C('C',5)];
    check('掼蛋: AA2233 是最小三连对, 顶张 3', (lvOf(tA,7,'tube')||{}).value===3);
    check('掼蛋: 223344 是三连对, 顶张 4, 压得过 AA2233', compareBeat(lvOf(t2,7,'tube'), lvOf(tA,7,'tube')));
    check('掼蛋: 打A 时 AA2233 顶张仍为 3', (lvOf(tA,14,'tube')||{}).value===3);
    check('掼蛋: KKAA22 绕圈三连对不合法', !lvOf([C('C',13),C('D',13),C('S',14),C('H',14),C('S',2),C('H',2)],7,'tube'));
    const pA=[C('C',14),C('D',14),C('S',14),C('C',2),C('D',2),C('S',2)];
    const p2=[C('C',2),C('D',2),C('H',2),C('S',3),C('C',3),C('D',3)];
    check('掼蛋: AAA222 是最小钢板, 顶张 2', (lvOf(pA,7,'plate')||{}).value===2);
    check('掼蛋: 222333 是钢板, 顶张 3, 压得过 AAA222', compareBeat(lvOf(p2,7,'plate'), lvOf(pA,7,'plate')));
    check('掼蛋: 打2 时 222333 顶张仍为 3', (lvOf(p2,2,'plate')||{}).value===3);
    // 级牌按原点数进连对/钢板
    check('掼蛋: 打5 时 334455 是三连对', (lvOf(t3,5,'tube')||{}).value===5);
    check('掼蛋: 打2 时 223344 是三连对, 顶张 4(级牌不抬高三连对)', (lvOf(t2,2,'tube')||{}).value===4);
    check('掼蛋: 打2 时 334455 压得过 223344', compareBeat(lvOf(t3,2,'tube'), lvOf(t2,2,'tube')));
    check('掼蛋: 红桃2百搭补齐 223344 仍是三连对, 顶张 4', (lvOf([C('H',2),C('D',2),C('S',3),C('H',3),C('S',4),C('H',4)],2,'tube')||{}).value===4);
    check('掼蛋: AI 候选包含 A2345 / AA2233 / AAA222',
      genMoves([C('C',14),C('D',2),C('S',3),C('H',4),C('C',5)],7).some(m=>m.length===5 && evaluateSelection(m,7).some(d=>d.type==='straight'&&d.value===5)) &&
      genMoves(tA,7).some(m=>m.length===6 && evaluateSelection(m,7).some(d=>d.type==='tube'&&d.value===3)) &&
      genMoves(pA,7).some(m=>m.length===6 && evaluateSelection(m,7).some(d=>d.type==='plate'&&d.value===2))
    );
    check('掼蛋: 打5 时 444555 是钢板', (lvOf([C('C',4),C('D',4),C('S',4),C('S',5),C('D',5),C('C',5)],5,'plate')||{}).value===5);
    // 合法边界仍成立
    check('掼蛋: 最小顺子 34567 合法', evaluateSelection([C('C',3),C('D',4),C('S',5),C('H',6),C('C',7)],2).some(d=>d.type==='straight'&&d.value===7));
    check('掼蛋: 最大顺子 10JQKA 合法', evaluateSelection([C('C',10),C('D',11),C('S',12),C('H',13),C('C',14)],7).some(d=>d.type==='straight'&&d.value===14));
    check('掼蛋: 最大三连对 QQKKAA 合法', evaluateSelection([C('C',12),C('D',12),C('S',13),C('H',13),C('C',14),C('D',14)],7).some(d=>d.type==='tube'&&d.value===14));
    check('掼蛋: 最大钢板 KKKAAA 合法', evaluateSelection([C('C',13),C('D',13),C('S',13),C('H',14),C('C',14),C('D',14)],7).some(d=>d.type==='plate'&&d.value===14));
    // AI 候选与提示要看得见含级牌的连张
    currentLevel=5; lastPlay=null; passed.clear(); finishedOrder=[];
    players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
    players[0].hand=[C('C',3),C('D',4),C('S',5),C('H',6),C('C',7),C('D',9),C('H',9)];
    const withLv=genMoves(players[0].hand,5).filter(m=>evaluateSelection(m,5).some(d=>d.type==='straight')&&m.some(c=>!isWild(c,5)&&c.rank===5));
    check('掼蛋: AI 候选包含级牌顺子 34567', withLv.length>0);
    const mvLead=aiMove(0);
    check('掼蛋: AI 手里还有别的牌时不拿级牌凑顺子', mvLead && !(mvLead.desc.type==='straight'&&mvLead.cards.some(c=>c.rank===5&&!isWild(c,5))), mvLead&&names(mvLead.cards));
    players[0].hand=players[0].hand.slice(0,5);
    const mvOut=aiMove(0);
    check('掼蛋: AI 能用含级牌的顺子一手走完', mvOut && mvOut.cards.length===5 && mvOut.desc.type==='straight', mvOut&&names(mvOut.cards));
  }
  // 双下进贡: 贡牌大的给头游
  {
    currentLevel=2;
    players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
    const bigA=C('S',14), smallK=C('D',13);
    players[0].hand=[bigA,C('C',3),C('C',4),C('D',5)];      // 三游, 最大牌 A
    players[2].hand=[smallK,C('C',6),C('C',7),C('D',8)];    // 四游, 最大牌 K
    players[1].hand=[C('H',9),C('H',10)];
    players[3].hand=[C('S',9),C('S',10)];
    prevOrder=[1,3,0,2];                                    // 头游 1, 二游 3 (双下)
    runTribute();
    check('掼蛋: 双下时较大的贡牌给头游', players[1].hand.some(c=>c.id===bigA.id), '头游手牌: '+names(players[1].hand));
    check('掼蛋: 双下时较小的贡牌给二游', players[3].hand.some(c=>c.id===smallK.id), '二游手牌: '+names(players[3].hand));
    check('掼蛋: 贡牌大者先出', tributeLead===0, 'tributeLead='+tributeLead);
  }
  // 双下且两张贡牌一样大: 贡左还右 —— 头游收他下家(头游+1)的贡牌, 由这个人先出
  {
    currentLevel=2;
    players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
    const a0=C('S',14), a2=C('D',14);
    players[0].hand=[a0,C('C',3)]; players[2].hand=[a2,C('C',4)];
    players[1].hand=[C('H',9)]; players[3].hand=[C('S',9)];
    prevOrder=[1,3,2,0];                                    // 头游 1, 二游 3; 头游的下家是 2
    runTribute();
    check('掼蛋: 贡牌一样大时头游收他下家的贡牌', players[1].hand.some(c=>c.id===a2.id), '头游手牌: '+names(players[1].hand));
    check('掼蛋: 贡牌一样大时由贡给头游的人先出', tributeLead===2, 'tributeLead='+tributeLead);
  }
  // 抗贡: 进贡方持有两张大王, 本局免进贡
  {
    currentLevel=2;
    players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
    const bj1=J('B'), bj2=J('B'), low=C('C',3);
    players[2].hand=[bj1,bj2,low]; players[0].hand=[C('C',4),C('C',5)];
    players[1].hand=[C('H',9)]; players[3].hand=[C('S',9)];
    prevOrder=[1,3,0,2];                                    // 双下: 进贡方是 2 和 0
    showTributeInfo=()=>{};
    runTribute();
    check('掼蛋: 双大王抗贡时免进贡(牌没有移动)', players[2].hand.length===3 && players[1].hand.length===1 && players[1].hand[0].rank===9, 'payer手牌: '+names(players[2].hand));
  }
  // 炸弹完整序: 4炸 < 5炸 < 同花顺 < 6炸 < 7炸 < 四王炸; 同强度不压同强度
  {
    const bomb=cards=>evaluateSelection(cards,2).find(d=>d.category==='bomb');
    const b4=bomb([C('S',5),C('D',5),C('C',5),C('H',5)]);
    const b5=bomb([C('S',9),C('D',9),C('C',9),C('H',9),C('S',9)]);
    const sf=bomb([C('S',3),C('S',4),C('S',5),C('S',6),C('S',7)]);
    const b6=bomb([C('S',8),C('D',8),C('C',8),C('H',8),C('S',8),C('D',8)]);
    const b7=bomb([C('S',6),C('D',6),C('C',6),C('H',6),C('S',6),C('D',6),C('C',6)]);
    const four=bomb([J('S'),J('S'),J('B'),J('B')]);
    check('掼蛋: 4炸压不过 5炸', b4 && b5 && !compareBeat(b4,b5) && compareBeat(b5,b4));
    check('掼蛋: 同花顺压过 5炸', sf && b5 && compareBeat(sf,b5) && !compareBeat(b5,sf));
    check('掼蛋: 同花顺压不过 6炸', sf && b6 && !compareBeat(sf,b6) && compareBeat(b6,sf));
    check('掼蛋: 7炸压过同花顺', b7 && sf && compareBeat(b7,sf) && !compareBeat(sf,b7));
    check('掼蛋: 四王炸最大', four && b7 && compareBeat(four,b7) && !compareBeat(b7,four));
    check('掼蛋: 同强度炸弹不能互相压', b4 && !compareBeat(b4,b4));
    check('掼蛋: 炸弹压任何普通牌', b4 && compareBeat(b4,{category:'normal',type:'single',len:1,value:14}));
  }
  // 三带二可以带一对王
  {
    const fh=evaluateSelection([C('S',9),C('H',9),C('D',9),J('B'),J('B')],2);
    check('掼蛋: 三张带一对大王是三带二', fh.some(d=>d.type==='fullhouse'&&d.value===9), fh.map(d=>d.type).join(','));
    const bad=evaluateSelection([C('S',9),C('H',9),C('D',9),J('B'),J('S')],2);
    check('掼蛋: 大小王各一张不算对子, 不能带', !bad.some(d=>d.type==='fullhouse'));
    const w=evaluateSelection([C('S',9),C('D',9),C('H',5),J('S'),J('S')],5);   // 百搭补成三张
    check('掼蛋: 百搭补三张再带王对', w.some(d=>d.type==='fullhouse'&&d.value===9));
    const mv=genMoves([C('S',9),C('H',9),C('D',9),J('S'),J('S'),C('C',4)],2);
    check('掼蛋: 候选牌里有三带王对', mv.some(m=>m.length===5&&m.filter(c=>c.joker).length===2));
  }
  // 还贡: 规则只限点数 ≤10, 打 7 时红桃 7(百搭)也能还
  {
    currentLevel=7;
    const h7=C('H',7), cand=returnCandidates([h7,C('S',13),C('C',14)]);
    check('掼蛋: 还贡可以还点数 ≤10 的红桃级牌', cand.some(c=>c.id===h7.id), names(cand));
    currentLevel=12;
    const hq=C('H',12), cand2=returnCandidates([hq,C('S',3)]);
    check('掼蛋: 打 Q 时红桃 Q 不能还贡', !cand2.some(c=>c.id===hq.id), names(cand2));
  }
  // 对局记录: 每一手都记下来(给「这手不对」导出用)
  {
    currentLevel=2; lastPlay=null; passed.clear(); finishedOrder=[];
    players=[0,1,2,3].map(i=>({idx:i,hand:[C('S',3),C('S',4)],finished:false,lastShown:null}));
    GLOG={moves:[]};
    const c=players[1].hand[0]; applyPlay(1,[c],{category:'normal',type:'single',len:1,value:3}); applyPass(2);
    check('掼蛋: 对局记录记下出牌和不出', GLOG.moves.length===2 && GLOG.moves[0].play[0]==='S3' && GLOG.moves[1].pass===true, JSON.stringify(GLOG.moves));
    GLOG=null;
  }
  // 本局打的是哪一方的级: 跟随上一局头游方
  {
    prevOrder=null; check('掼蛋: 首局不属于哪一方', levelOwnerG()===null && levelOwnerText()==='首局');
    prevOrder=[1,3,0,2]; check('掼蛋: 上局右家头游 → 本局打对方的级', levelOwnerG()===1 && levelOwnerText()==='对方的级');
    prevOrder=[2,1,0,3]; check('掼蛋: 上局对家头游 → 本局打我方的级', levelOwnerG()===0 && levelOwnerText()==='我方的级');
    prevOrder=null;
  }
  check('掼蛋: 出牌逆时针, 你的下家坐在右手边', NAMES[1]==='右家' && NAMES[3]==='左家', NAMES.join(','));
  this.__results=__results;
`;

const SHENGJI_TESTS = `
  uid=2000;
  function setTrump(lv,suit){ level=lv; trumpSuit=suit; buildSeq(); }
  // 无主时 级牌对 + 小王对 是拖拉机
  {
    setTrump(2,'NT');
    const t=detectCombo([C('H',2),C('H',2),J('S'),J('S')]);
    check('升级: 无主时级牌对+小王对是拖拉机', t && t.type==='tractor', JSON.stringify(t));
    const t2=detectCombo([J('S'),J('S'),J('B'),J('B')]);
    check('升级: 无主时小王对+大王对是拖拉机', t2 && t2.type==='tractor');
    const t3=detectCombo([C('H',2),C('H',2),C('C',2),C('C',2)]);
    check('升级: 两个不同花色的级牌对不是拖拉机', !t3);
    setTrump(2,'S');
    const t4=detectCombo([C('H',2),C('H',2),C('S',2),C('S',2)]);
    check('升级: 有主时副级牌对+主级牌对仍是拖拉机', t4 && t4.type==='tractor');
    const t5=detectCombo([C('S',2),C('S',2),J('S'),J('S')]);
    check('升级: 有主时主级牌对+小王对仍是拖拉机', t5 && t5.type==='tractor');
  }
  // 级牌按花色配对: 不同花色的级牌不能互成对子/连对(单张比大小仍等大)
  {
    setTrump(2,'S');
    const mp=detectCombo([C('H',2),C('C',2)]);
    check('升级: 有主时混色副级牌不成对子', !mp, JSON.stringify(mp));
    check('升级: 有主时主级牌与副级牌不配对', !detectCombo([C('S',2),C('H',2)]));
    const sp=detectCombo([C('H',2),C('H',2)]);
    check('升级: 同花色副级牌配成对子', sp && sp.type==='pair', JSON.stringify(sp));
    const tr=detectCombo([C('H',2),C('C',2),C('S',2),C('S',2)]);
    check('升级: 混色副级牌凑不出拖拉机', !tr, JSON.stringify(tr));
    // 跟主牌对: 持同花色副级对必须跟对, 不能拆成单张
    const lead=detectCombo([C('S',3),C('S',3)]);
    const h=[C('H',2),C('H',2),C('S',7),C('S',8)];
    check('升级: 持副级对时拆开跟主对不合法', !validateFollow([h[0],h[2]],h,lead).ok, JSON.stringify(validateFollow([h[0],h[2]],h,lead)));
    check('升级: 用副级对跟主对合法', validateFollow([h[0],h[1]],h,lead).ok);
    check('升级: countPairs 数得到副级对', countPairs(h,'T')===1, 'countPairs='+countPairs(h,'T'));
    const ff=forcedFollow(h,lead);
    check('升级: 兜底跟牌会出副级对', ff.length===2 && detectCombo(ff) && detectCombo(ff).type==='pair', names(ff));
    // 抠底倍率: 最后一墩是副级对, 底分按对子 ×4
    setTrump(5,'S');
    declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; gameOver=false;
    teamPoints=[0,60]; kitty=[C('H',10),C('D',10)];
    lastTrickInfo={winner:1,combo:detectCombo([C('H',5),C('H',5)])};
    endDeal();
    check('升级: 抠底副级对按 ×4 计(60+20×4=140, 升 1 级)', teamLevels[1]===3 && declarerTeam===1, 'teamLevels='+teamLevels+' declarerTeam='+declarerTeam);
    // 无主: 级牌也按花色配对, 同花色级牌对+小王对仍是拖拉机
    setTrump(2,'NT');
    const nt=detectCombo([C('H',2),C('C',2)]);
    check('升级: 无主时混色级牌不成对子', !nt, JSON.stringify(nt));
    const ntT=detectCombo([C('H',2),C('H',2),J('S'),J('S')]);
    check('升级: 无主时级牌对+小王对是拖拉机', ntT && ntT.type==='tractor', JSON.stringify(ntT));
  }
  // 单张牌序: 主级牌 > 副级牌 > 主花色 A; 等大单张先出者赢
  {
    setTrump(2,'S');
    const one=c=>detectCombo([c]);
    trick=[{seat:0,cards:[C('S',14)],combo:one(C('S',14))},{seat:1,cards:[C('H',2)],combo:one(C('H',2))}];
    check('升级: 副级牌单张压得过主花色 A', trickWinner()===1, 'winner='+trickWinner());
    trick=[{seat:0,cards:[C('H',2)],combo:one(C('H',2))},{seat:2,cards:[C('S',2)],combo:one(C('S',2))}];
    check('升级: 主级牌单张压得过副级牌', trickWinner()===2, 'winner='+trickWinner());
    trick=[{seat:0,cards:[C('H',2)],combo:one(C('H',2))},{seat:1,cards:[C('C',2)],combo:one(C('C',2))}];
    check('升级: 副级牌跨花色单张等大, 先出者赢', trickWinner()===0, 'winner='+trickWinner());
  }
  // 跟拖拉机: 手里有同门拖拉机就必须出拖拉机
  {
    setTrump(2,'S');
    const lead=detectCombo([C('H',5),C('H',5),C('H',6),C('H',6)]);
    const h=[C('H',8),C('H',8),C('H',9),C('H',9),C('H',3),C('H',3),C('C',4)];
    const bad=[h[0],h[1],h[4],h[5]];
    const v=validateFollow(bad,h,lead);
    check('升级: 有拖拉机时拆成两个散对跟牌不合法', !v.ok, JSON.stringify(v));
    const good=[h[0],h[1],h[2],h[3]];
    check('升级: 用拖拉机跟拖拉机合法', validateFollow(good,h,lead).ok);
    const ff=forcedFollow(h,lead);
    check('升级: 兜底跟牌会出拖拉机', validateFollow(ff,h,lead).ok && detectCombo(ff) && detectCombo(ff).type==='tractor', names(ff));
    const h2=[C('H',8),C('H',8),C('H',10),C('H',10),C('H',3),C('C',4)];
    check('升级: 没有拖拉机时用两个对子跟仍合法', validateFollow([h2[0],h2[1],h2[2],h2[3]],h2,lead).ok);
  }
  // 毙甩牌要求牌型对应: 甩了对子, 毙牌也得有对子
  {
    setTrump(2,'S');
    const thr=[C('H',14),C('H',14),C('H',13)];
    const singles=[C('S',3),C('S',4),C('S',6)];
    trick=[{seat:0,cards:thr,combo:makeThrowCombo(thr,'H')},{seat:1,cards:singles,combo:detectCombo(singles)}];
    check('升级: 三张散主毙不了"对子+单张"的甩牌', trickWinner()===0, 'winner='+trickWinner());
    const withPair=[C('S',3),C('S',3),C('S',4)];
    trick=[{seat:0,cards:thr,combo:makeThrowCombo(thr,'H')},{seat:1,cards:withPair,combo:detectCombo(withPair)}];
    check('升级: 带对子的主牌能毙"对子+单张"的甩牌', trickWinner()===1, 'winner='+trickWinner());
    const thrT=[C('H',14),C('H',14),C('H',13),C('H',13),C('H',9)];   // 拖拉机 AAKK + 单张
    const twoPairs=[C('S',3),C('S',3),C('S',6),C('S',6),C('S',8)];
    trick=[{seat:0,cards:thrT,combo:makeThrowCombo(thrT,'H')},{seat:2,cards:twoPairs,combo:detectCombo(twoPairs)}];
    check('升级: 两个不连的主对子毙不了含拖拉机的甩牌', trickWinner()===0, 'winner='+trickWinner());
    const tractorRuff=[C('S',3),C('S',3),C('S',4),C('S',4),C('S',8)];
    trick=[{seat:0,cards:thrT,combo:makeThrowCombo(thrT,'H')},{seat:2,cards:tractorRuff,combo:detectCombo(tractorRuff)}];
    check('升级: 主拖拉机能毙含拖拉机的甩牌', trickWinner()===2, 'winner='+trickWinner());
    // 两家都毙: 甩牌带对子时比最大的主牌对子, 不是比最大的单张
    const r1=[C('S',3),C('S',3),C('S',14)], r2=[C('S',5),C('S',5),C('S',4)];
    trick=[{seat:0,cards:thr,combo:makeThrowCombo(thr,'H')},{seat:1,cards:r1,combo:detectCombo(r1)},{seat:2,cards:r2,combo:detectCombo(r2)}];
    check('升级: 两家毙甩牌时对子大的赢(不看单张)', trickWinner()===2, 'winner='+trickWinner());
  }
  // 闲家得分超过 200(扣底翻倍): 240 分升 4 级
  {
    setTrump(2,'S'); declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; gameOver=false;
    teamPoints=[0,240]; kitty=[]; lastTrickInfo=null;
    endDeal();
    check('升级: 闲家 240 分升 4 级并上台', teamLevels[1]===6 && declarerTeam===1, 'teamLevels='+teamLevels+' declarerTeam='+declarerTeam);
    declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; teamPoints=[0,195]; endDeal();
    check('升级: 闲家 195 分升 2 级', teamLevels[1]===4, 'teamLevels='+teamLevels);
  }
  // 甩牌失败不罚分: 结算不受影响
  {
    setTrump(2,'S'); declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; gameOver=false;
    players=[0,1,2,3].map(i=>({idx:i,hand:[],lastShown:null}));
    const sel=[C('H',14),C('H',12),C('H',12),C('H',9)], forced=[sel[3]];
    check('升级: 甩 4 张失败只出 1 张, 不罚分', throwFailed(1, sel, forced)===0, 'throwFailed');
    teamPoints=[0,80]; kitty=[]; lastTrickInfo=null; endDeal();
    check('升级: 闲家 80 分甩牌失败后仍按 80 分上台(不扣分)', declarerTeam===1, 'declarerTeam='+declarerTeam);
    declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; teamPoints=[0,75];
    throwFailed(0, sel, forced); endDeal();
    check('升级: 庄家甩牌失败不加分给闲家, 闲家 75 分庄家守住', declarerTeam===0, 'declarerTeam='+declarerTeam);
  }
  // 翻底定主
  {
    setTrump(5,null); level=5;
    let k=kittyTrumpSj([C('S',3),C('D',14),C('C',5),C('H',5),C('S',9),C('S',8),C('D',2),C('C',4)]);
    check('升级: 翻底先翻到级牌就定那门(梅花 5)', k.suit==='C' && k.idx===2 && k.how==='level', JSON.stringify(k));
    k=kittyTrumpSj([C('S',3),J('B'),C('D',13),C('C',13),C('S',9),C('H',8),C('D',2),C('C',4)]);
    check('升级: 没有级牌按最大的一张, 一样大取先翻到的(方块 K)', k.suit==='D' && k.idx===2, JSON.stringify(k));
  }
  check('升级: 出牌逆时针, 你的下家坐在右手边', NAMES[1]==='右家' && NAMES[3]==='左家', NAMES.join(','));
  // 甩牌失败: 强制出被压住的那一手(比如甩 A44 且 44 被压, 就出 44 而不是单张 4)
  {
    setTrump(2,'S');
    players=[0,1,2,3].map(i=>({idx:i,hand:[],lastShown:null}));
    const qq=[C('H',12),C('H',12)], a=C('H',14), sel=[a,...qq];
    players[0].hand=[...sel,C('C',3)];
    players[1].hand=[C('H',13),C('H',13),C('C',5)];     // 对手有 KK, 能压 QQ
    players[2].hand=[C('C',6)]; players[3].hand=[C('C',7)];
    const fail=throwBeatable(sel,'H',0);
    const arr=Array.isArray(fail)?fail:(fail?[fail]:[]);
    check('升级: 对子被压甩牌失败时强制出被压的对子', arr.length===2 && arr.every(c=>c.rank===12), names(arr));
    const sel44=[C('H',14),C('H',4),C('H',4)];
    players[0].hand=[...sel44,C('C',3)];
    players[1].hand=[C('H',5),C('H',5),C('C',5)];       // 对手有 55, 压住 44
    const fail44=throwBeatable(sel44,'H',0);
    const arr44=Array.isArray(fail44)?fail44:(fail44?[fail44]:[]);
    check('升级: 甩 A44 且 44 被压时强制出 44(不是单张 4)', arr44.length===2 && arr44.every(c=>c.rank===4), names(arr44));
    players[1].hand=[C('H',3),C('C',5)];
    check('升级: 无人能压时甩牌成功', !throwBeatable(sel,'H',0));
  }
  // 亮主: 强度 = 单级牌1 < 级牌对2 < 小王对3 < 大王对4; 只能反更高的主, 自己加固限同花色
  {
    setTrump(2,'S');
    declaration=null;
    players=[0,1,2,3].map(i=>({idx:i,hand:[],lastShown:null}));
    players[1].hand=[C('C',2)];
    let o=declareOptions(1);
    check('升级: 单张级牌亮主强度 1', o.length===1 && o[0].suit==='C' && o[0].strength===1, JSON.stringify(o));
    players[1].hand=[C('C',2),C('C',2)];
    o=declareOptions(1);
    check('升级: 级牌对亮主强度 2', o.some(x=>x.suit==='C'&&x.strength===2), JSON.stringify(o));
    players[1].hand=[J('S'),J('S')];
    o=declareOptions(1);
    check('升级: 小王对亮无主强度 3', o.some(x=>x.suit==='NT'&&x.strength===3), JSON.stringify(o));
    players[1].hand=[J('B'),J('B')];
    o=declareOptions(1);
    check('升级: 大王对亮无主强度 4', o.some(x=>x.suit==='NT'&&x.strength===4), JSON.stringify(o));
    declaration={seat:1,suit:'C',strength:2};
    check('升级: 不能反更弱的主', !canDeclare(0,'D',1));
    check('升级: 别人可以用更强的反主', canDeclare(0,'D',4));
    check('升级: 自己可以用更高强度换花色反自己', canDeclare(1,'S',4));
    check('升级: 自己同花色加固可以', canDeclare(1,'C',3));
    declaration=null;
    setDeclaration(0,'C',1);
    check('升级: 亮主后定主色', trumpSuit==='C' && declaration.seat===0 && declaration.strength===1, JSON.stringify(declaration));
    declaration=null;
  }
  // 抠底: 最后一墩是单张时倍数 ×2
  {
    setTrump(5,'S'); declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; gameOver=false;
    teamPoints=[0,30]; kitty=[C('H',10),C('D',10)];
    lastTrickInfo={winner:1,combo:{type:'single',size:1,group:'S',topVal:100}};
    SLOG={}; endDeal(); const r=SLOG.result; SLOG=null;
    check('升级: 抠底单张按 ×2 计(30+20×2=70, 庄家升 1 级)', r && r.defPoints===70 && r.gain===1 && teamLevels[0]===3 && declarerTeam===0, JSON.stringify(r)+' teamLevels='+teamLevels);
  }
  // 抠底倍数(中国升级竞赛规则·两副牌): 单张 2 / 对子 4 / 连对从两连对起 6 且每多一对 +2 / 甩牌 3 或按张数最多的组合
  {
    setTrump(2,'S');
    check('升级: 抠底倍数 单张 ×2', kittyMultSj({type:'single',size:1})===2);
    check('升级: 抠底倍数 对子 ×4', kittyMultSj({type:'pair',size:2})===4);
    check('升级: 抠底倍数 两连对 ×6', kittyMultSj({type:'tractor',size:4})===6);
    check('升级: 抠底倍数 三连对 ×8', kittyMultSj({type:'tractor',size:6})===8);
    check('升级: 抠底倍数 四连对 ×10', kittyMultSj({type:'tractor',size:8})===10);
    const allSingles=makeThrowCombo([C('H',9),C('H',5),C('H',7)],'H');
    check('升级: 甩牌全是单张按 ×3', allSingles.pairs===0 && kittyMultSj(allSingles)===3, JSON.stringify(allSingles));
    const withPair=makeThrowCombo([C('H',9),C('H',9),C('H',5)],'H');
    check('升级: 甩牌含对子按 ×4', withPair.maxTractor===0 && kittyMultSj(withPair)===4, JSON.stringify(withPair));
    const withTractor=makeThrowCombo([C('H',9),C('H',9),C('H',10),C('H',10),C('H',5)],'H');
    check('升级: 甩牌含两连对按最长组合 ×6', withTractor.maxTractor===2 && kittyMultSj(withTractor)===6, JSON.stringify(withTractor));
    const withTractor3=makeThrowCombo([C('H',9),C('H',9),C('H',10),C('H',10),C('H',11),C('H',11),C('H',5)],'H');
    check('升级: 甩牌含三连对按最长组合 ×8', withTractor3.maxTractor===3 && kittyMultSj(withTractor3)===8, JSON.stringify(withTractor3));
    // 端到端: 最后一墩是三连对, 底分 20 → 30 + 20×8 = 190
    declarerTeam=0; declarerSeat=0; teamLevels=[2,2]; gameOver=false;
    teamPoints=[0,30]; kitty=[C('H',10),C('D',10)];
    lastTrickInfo={winner:1,combo:detectCombo([C('H',9),C('H',9),C('H',10),C('H',10),C('H',11),C('H',11)])};
    SLOG={}; endDeal(); const r3=SLOG.result; SLOG=null;
    check('升级: 抠底三连对按 ×8 计(30+20×8=190)', r3 && r3.defPoints===190, JSON.stringify(r3));
  }
  // 领出主牌报"掉主"(包括打红桃 2 时出梅花 2 对子)
  {
    setTrump(2,'H');
    turnPos=0;
    const c2pair=[C('C',2),C('C',2)];
    check('升级: 打红桃2时领出梅花2对子报"掉主对梅花二"',
      JSON.stringify(callOutSj(0,c2pair,detectCombo(c2pair)))===JSON.stringify(['掉主','对','梅花','二']),
      JSON.stringify(callOutSj(0,c2pair,detectCombo(c2pair))));
    const c2=[C('C',2)];
    check('升级: 打红桃2时领出单张梅花2报"掉主梅花二"',
      JSON.stringify(callOutSj(0,c2,detectCombo(c2)))===JSON.stringify(['掉主','梅花','二']),
      JSON.stringify(callOutSj(0,c2,detectCombo(c2))));
    const sa=[C('S',14)];
    check('升级: 领出副牌黑桃A不报"掉主"',
      JSON.stringify(callOutSj(0,sa,detectCombo(sa)))===JSON.stringify(['黑桃','a']),
      JSON.stringify(callOutSj(0,sa,detectCombo(sa))));
  }
  // 无人亮主时直接打无主(首局与后续局都不重洗、不翻底)
  {
    for (const fd of [true, false]) {
      firstDeal=fd; redealCount=0; declaration=null; trumpSuit=null; phase='declare';
      kitty=[C('S',5),C('H',6),C('C',7),C('D',8),C('S',9),C('H',10),C('C',11),C('D',12)];
      players=[0,1,2,3].map(i=>({idx:i,hand:[C('S',3),C('H',4)],lastShown:null}));
      declarerSeat=0; declarerTeam=0;
      finishDeclare();
      check('升级: '+(fd?'首局':'后续局')+'无人亮主直接打无主(redealCount=0)',
        trumpSuit==='NT' && redealCount===0 && phase==='bury',
        'trumpSuit='+trumpSuit+' redealCount='+redealCount+' phase='+phase);
    }
  }
  this.__results=__results;
`;

function runSuite(label, file, tests) {
    const html = fs.readFileSync(file, 'utf8');
    const ctx = makeContext();
    new vm.Script(`${gameScript(html, label)}\n${HELPERS}\n${tests}`, {filename: path.basename(file)}).runInContext(ctx);
    return ctx.__results;
}

let failed = 0, total = 0;
for (const [label, file, tests] of [['Guandan', gdPath, GUANDAN_TESTS], ['Shengji', sjPath, SHENGJI_TESTS]]) {
    let results;
    try { results = runSuite(label, file, tests); }
    catch (e) { console.error(`✗ ${label}: 测试脚本运行出错 — ${e.message}`); failed++; total++; continue; }
    for (const r of results) {
        total++;
        if (r.ok) console.log(`✓ ${r.name}`);
        else { failed++; console.log(`✗ ${r.name}${r.detail ? '  (' + r.detail + ')' : ''}`); }
    }
}
console.log(`\n${total - failed}/${total} 条规则用例通过`);
if (failed) process.exitCode = 1;
