#!/usr/bin/env node
'use strict';
/* 规则用例测试: 用手工构造的牌面验证具体规则, 补模拟对战抓不到的"规则本身算错"。
   用法: node tools/test_rules.js [guandan.html 路径] [shengji.html 路径]
   (默认读仓库根目录的两个游戏文件; 任何一条失败则退出码为 1) */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const gdPath = process.argv[2] || path.join(root, 'guandan.html');
const sjPath = process.argv[3] || path.join(root, 'shengji.html');

function gameScript(html, label) {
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
  }
  // 甩牌失败: 强制出被压住的那一手, 而不是整组里最小的单张
  {
    setTrump(2,'S');
    players=[0,1,2,3].map(i=>({idx:i,hand:[],lastShown:null}));
    const qq=[C('H',12),C('H',12)], a=C('H',14), sel=[a,...qq];
    players[0].hand=[...sel,C('C',3)];
    players[1].hand=[C('H',13),C('H',13),C('C',5)];     // 对手有 KK, 能压 QQ
    players[2].hand=[C('C',6)]; players[3].hand=[C('C',7)];
    const fail=throwBeatable(sel,'H',0);
    const arr=Array.isArray(fail)?fail:(fail?[fail]:[]);
    check('升级: 甩牌失败时强制出被压的对子', arr.length===2 && arr.every(c=>c.rank===12), names(arr));
    players[1].hand=[C('H',3),C('C',5)];
    check('升级: 无人能压时甩牌成功', !throwBeatable(sel,'H',0));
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
