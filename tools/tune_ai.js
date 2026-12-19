#!/usr/bin/env node
/* AI 自动调参: 用对打找出更强的 AI 参数(掼蛋 guandan.html 的 AI_PARAMS_G / 升级 shengji.html 的 AI_PARAMS_S, 都是单行 JSON)。

   用法:
     node tools/tune_ai.js [guandan|shengji] [--rounds 4] [--screen 120] [--confirm 400] [--holdout 600] [--seed N] [--apply]
       --rounds   爬山轮数: 每轮在当前最好的参数附近试一批改动
       --screen   初筛: 每个候选对打几副牌(每副牌换座位打两次)
       --confirm  复核: 初筛前几名再用另一批牌对打
       --holdout  终验: 最终参数用一批从没用过的牌对打, 只有"明显更强"才算数
       --apply    终验通过时, 把新参数写回 guandan.html, 然后跑规则用例和模拟门禁; 任何一项不过就自动还原
       --start J  从参数 J(JSON) 开始爬山;  --round-offset N  轮次编号起点;  --no-holdout  跳过终验
                  (内存紧张时可以每次只跑一轮, 用上一轮的结果接着跑, 最后再单独终验)
       --emit F   不运行, 只写出独立脚本(调试用)

   怎么保证不会学出违规出牌:
   1. 参数只影响 AI 在合法出法里选哪一手; 合法出法由 genMoves / evaluateSelection / compareBeat 决定。
   2. 每一局的每一步都检查: 牌在手里、牌型成立且压得过、领牌不能不出、同一张牌不出两次、
      打完牌张守恒、不卡死。任何一局出错, 这组参数直接作废(不管胜率多高)。
   3. --apply 只改写 "const AI_PARAMS_G = {...};" 这一行; 写回前核对文件其余部分一字不差,
      写回后跑 tools/test_rules.js 和 tools/check_simulations.js, 不过就还原。
   对手始终是调参前的默认参数, 比的是"新参数比原来强多少"。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { inlineRules } = require('./rules_inline');

// 每个参数可取的值(按顺序, 爬山时每次挪一格)。不在 SPACE 里的参数保持默认值不调。
const SPACE_G = {
    block: [0, 1],
    lWild: [0, 0.05, 0.1, 0.3, 0.6],
    lLen: [0, 0.002, 0.05, 0.15, 0.3],
    lVal: [0, 0.0001, 0.01, 0.03, 0.08],
    lHigh: [0, 0.3, 0.6, 1, 2],
    cleanSlack: [0, 1],
    passAboveOpp: [6, 10, 15, 20, 99],
    bombOppMin: [2, 3, 4, 5, 6, 8],
    bombMateMax: [0, 1, 2, 3, 4],
    bombUnits: [-1, 1, 2, 3]
};
const SPACE_S = {
    throwBase: [25, 40, 55, 75], zeroDec: [10, 28, 45], zeroDef: [5, 20, 35], safePtsDef: [0, 2, 4, 7],
    unsafePtsDec: [1, 3, 6], unsafePtsDef: [1, 4, 8], tractor: [40, 70, 100], pair: [20, 40, 60], perCard: [0, 12, 24],
    pullAt: [6, 7, 8, 9, 10, 11], pullBonus: [0, 32, 60], defTrump: [-40, -18, 0], shortSuit: [0, 15, 30, 50],
    breakPair: [-80, -45, -20], mateVoid: [0, 30, 60], oppVoid: [0, 24, 50], endgame: [0, 25, 50],
    forcePts: [1, 10, 15, 20], ruffPts: [1, 10, 15],   // 分牌都是 5 的倍数, 1 和 5 等价 buryP10: [150, 260, 400], buryPair: [300, 520, 800],
    buryVoid1: [150, 360, 600], buryVoid2: [80, 190, 350]
};

function gameScript(html) {
    html = inlineRules(html);
    const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(b => b.includes('function newGame'));
    if (blocks.length !== 1) throw new Error('找不到内联游戏脚本');
    return blocks[0];
}

const STUBS = String.raw`
  const fe=()=>new Proxy({classList:{add(){},remove(){},toggle(){},contains(){return false;}},style:{},dataset:{},children:[]},{get(t,k){if(k in t)return t[k]; if(k==='value'||k==='textContent'||k==='innerHTML')return ''; if(k==='length')return 0; return ()=>fe();},set(t,k,v){t[k]=v;return true;}});
  const an=()=>new Proxy({},{get:(t,k)=>k==='playbackRate'?{value:1}:(k==='value'?0:an)});
  const document={getElementById:()=>fe(),createElement:()=>fe(),querySelector:()=>fe(),querySelectorAll:()=>[],body:fe(),documentElement:fe()};
  const window={open(){},addEventListener(){}};
  const localStorage={getItem:()=>'true',setItem(){},removeItem(){}};
  const Audio=class{play(){return Promise.resolve();}};
  const AudioContext=class{constructor(){this.destination={};} get currentTime(){return 0;} createOscillator(){return an();} createGain(){return an();} createBiquadFilter(){return an();} createBufferSource(){return an();} createBuffer(){return an();}};
  const webkitAudioContext=AudioContext;
  const Theme={get:()=>'A',toggle(){},set(){}}; const Orient={pref:()=>'auto',cycle(){},resolved:()=>'portrait'};
  const bPlay=fe(),bHint=fe(),bSort=fe(),bHelp=fe(),bBury=fe(),bRecBury=fe(),bSpeed=fe(),bThrowPen=fe();
  const setTimeout=()=>0, clearTimeout=()=>{}, setInterval=()=>0, clearInterval=()=>{}, requestAnimationFrame=()=>{};
`;

// 一局: NEWTEAM 队用 PN, 另一队用 PO; 全程检查合法性
const DEAL = String.raw`
  step=()=>{}; renderAll=()=>{}; renderHand=()=>{}; updateButtons=()=>{}; showOverlay=()=>{}; log=()=>{};
  if(typeof Sound!=='undefined'){ Sound.speak=()=>{}; Sound.play=()=>{}; }
  uid=0; currentLevel=2+Math.floor(Math.random()*13);
  const deck=shuffle(makeDeck()); const total=deck.length;
  players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
  deck.forEach((c,i)=>players[i%4].hand.push(c)); players.forEach(p=>sortHand(p.hand));
  lastPlay=null; passed.clear(); finishedOrder=[]; currentPlayer=Math.floor(Math.random()*4);
  let turns=0, errors=0, info=''; const seen=new Set();
  while(turns<4000){
    if(finishedOrder.length>=2 && team(finishedOrder[0].idx)===team(finishedOrder[1].idx)) break;
    if(players.filter(p=>!p.finished).length<=1) break;
    if(players[currentPlayer].finished){ currentPlayer=nextActive(currentPlayer); turns++; continue; }
    const seat=currentPlayer, req=lastPlay?lastPlay.desc:null, handIds=new Set(players[seat].hand.map(c=>c.id));
    const mv=aiMove(seat, team(seat)===NEWTEAM ? PN : PO);
    if(mv){
      if(mv.cards.some(c=>!handIds.has(c.id))){ errors++; info=info||'出了不在手里的牌'; }
      if(!choosePlay(evaluateSelection(mv.cards,currentLevel),req)){ errors++; info=info||'牌型不成立或压不过'; }
      mv.cards.forEach(c=>{ if(seen.has(c.id)){ errors++; info=info||'同一张牌出了两次'; } seen.add(c.id); });
      applyPlay(seat,mv.cards,mv.desc);
    } else { if(!req){ errors++; info=info||'领牌时不出'; } applyPass(seat); }
    if(lastPlay){
      const others=players.filter(p=>!p.finished&&p.idx!==lastPlay.player);
      if(others.every(p=>passed.has(p.idx))){
        let l=lastPlay.player; if(players[l].finished){ const m=(l+2)%4; l=players[m].finished?nextActive(l):m; }
        lastPlay=null; passed.clear(); players.forEach(p=>p.lastShown=null); currentPlayer=l; turns++; continue;
      }
    }
    currentPlayer=nextActive(currentPlayer); turns++;
  }
  if(turns>=4000){ errors++; info=info||'卡死'; }
  const remaining=players.reduce((n,p)=>n+p.hand.length,0);
  if(remaining+seen.size!==total){ errors++; info=info||'牌张不守恒'; }
  const order=finishedOrder.map(p=>p.idx).concat(players.filter(p=>!p.finished).sort((a,b)=>a.hand.length-b.hand.length).map(p=>p.idx));
  const wt=team(order[0]), gain=[0,3,2,1][order.indexOf((order[0]+2)%4)];
  return {win:wt===NEWTEAM, swing:wt===NEWTEAM?gain:-gain, errors, info};
`;

// 升级一局: 庄家埋底、出牌都按座位换参数; 全程检查合法性; 结果换算成"新参数一方净升几级"
const DEAL_S = String.raw`
  takeTurn=()=>{}; startPlay=()=>{}; renderAll=()=>{}; renderStatus=()=>{}; log=()=>{};
  if(typeof Sound!=='undefined'){ Sound.speak=()=>{}; Sound.play=()=>{}; }
  uid=0; teamLevels=[2,2]; level=2+Math.floor(Math.random()*13);
  declarerSeat=Math.floor(Math.random()*4); declarerTeam=team(declarerSeat);
  trumpSuit=Math.random()<0.15?'NT':SUITS[Math.floor(Math.random()*4)]; buildSeq(); gameOver=false;
  dealPile=shuffle(makeDeck()); players=[0,1,2,3].map(i=>({idx:i,hand:[],lastShown:null}));
  for(let i=0;i<100;i++) players[i%4].hand.push(dealPile[i]); players.forEach(p=>sortHand(p.hand));
  kitty=dealPile.slice(100); players[declarerSeat].hand.push(...kitty); sortHand(players[declarerSeat].hand);
  teamPoints=[0,0]; throwPenalty=[0,0]; playedCards=[]; voidGroups=[0,1,2,3].map(()=>new Set()); phase='play'; trick=[]; lastTrickInfo=null;
  const use=seat=>{ aiParamsS = team(seat)===NEWTEAM ? PN : PO; };
  let errors=0, info='';
  use(declarerSeat); kitty=buryPicks(declarerSeat);
  if(kitty.length!==8 || new Set(kitty.map(c=>c.id)).size!==8){ errors++; info='埋底不是 8 张'; }
  { const ids=new Set(kitty.map(c=>c.id)); const d=players[declarerSeat]; d.hand=d.hand.filter(c=>!ids.has(c.id)); sortHand(d.hand); }
  let lead=declarerSeat, tricks=0, won=[0,0]; const seen=new Set();
  while(tricks<120 && players.some(p=>p.hand.length)){
    trick=[]; trickOrder=[lead,(lead+1)%4,(lead+2)%4,(lead+3)%4];
    for(let pos=0;pos<4;pos++){
      turnPos=pos; const seat=trickOrder[pos]; use(seat);
      const handIds=new Set(players[seat].hand.map(c=>c.id));
      let cards = pos===0 ? aiLead(seat) : aiFollow(seat);
      if(!cards||!cards.length){ errors++; info=info||'没有出牌'; break; }
      if(cards.some(c=>!handIds.has(c.id))){ errors++; info=info||'出了不在手里的牌'; }
      if(pos===0){
        if(!detectCombo(cards)){ const tw=validateThrow(cards);
          if(!tw.ok){ errors++; info=info||'非法领牌'; }
          else { const f=throwBeatable(cards,tw.group,seat); if(f){ throwFailed(seat,cards,f); cards=f; } } }
      } else if(!validateFollow(cards,players[seat].hand,trick[0].combo).ok){ errors++; info=info||'非法跟牌'; }
      cards.forEach(c=>{ if(seen.has(c.id)){ errors++; info=info||'同一张牌出了两次'; } seen.add(c.id); });
      commit(seat,cards);
    }
    const w=trickWinner(); let p=0; trick.forEach(t=>t.cards.forEach(c=>p+=pts(c))); won[team(w)]+=p;
    lastTrickInfo={winner:w,size:trick[0].cards.length,combo:trick[0].combo}; lead=w; tricks++;
  }
  if(players.some(p=>p.hand.length)){ errors++; info=info||'牌没有出完'; }
  if(seen.size!==100){ errors++; info=info||'牌张不守恒'; }
  aiParamsS=AI_PARAMS_S;
  const def=1-declarerTeam; let d=won[def];
  const kp=kitty.reduce((s,c)=>s+pts(c),0);
  if(lastTrickInfo && team(lastTrickInfo.winner)===def && kp>0){ const c=lastTrickInfo.combo;
    const pr=!c?0:c.type==='tractor'?c.size/2:c.type==='pair'?1:c.type==='throw'?(c.pairs||0):0; d+=kp*Math.pow(2,pr+1); }
  d=Math.max(0,d-throwPenalty[def])+throwPenalty[declarerTeam];
  let swing;
  if(d<80){ const g=d===0?3:d<40?2:1; swing=(declarerTeam===NEWTEAM?1:-1)*g; }
  else { const g=Math.floor((d-80)/40)+1; swing=(def===NEWTEAM?1:-1)*g; }
  return {win:swing>0, swing, errors, info};
`;
const GAMES = {
    guandan: {file: 'guandan.html', space: SPACE_G, line: /^const AI_PARAMS_G = (\{.*\});$/m, name: 'AI_PARAMS_G', deal: DEAL},
    shengji: {file: 'shengji.html', space: SPACE_S, line: /^const AI_PARAMS_S = (\{.*\});$/m, name: 'AI_PARAMS_S', deal: DEAL_S}
};

const SEARCH = String.raw`
const BASE=__BASE__, SPACE=__SPACE__, OPT=__OPT__;
const keyOf=P=>JSON.stringify(P);
function evalP(P, deals, seed0){
  let w=0, s=0, s2=0, n=0, errors=0, info='';
  for(let i=0;i<deals;i++){ const seed=(seed0+i*2654435761)>>>0;
    for(const t of [0,1]){ const r=__deal(seed,t,P,BASE); n++; w+=r.win?1:0; s+=r.swing; s2+=r.swing*r.swing; errors+=r.errors; info=info||r.info; } }
  const m=s/n, sd=Math.sqrt(Math.max(0,s2/n-m*m)*n/Math.max(1,n-1));
  return {games:n, winRate:w/n, swing:m, ci:1.96*sd/Math.sqrt(n), errors, info};
}
function rnd(st){ return ()=>{ st=(st*1664525+1013904223)>>>0; return st/0x100000000; }; }
const R=rnd(OPT.seed^0x5bd1e995);
function neighbours(P){
  const out=[];
  for(const k of Object.keys(SPACE)){ const vs=SPACE[k], i=vs.indexOf(P[k]);
    for(const d of [-1,1]){ const j=i+d; if(i<0||j<0||j>=vs.length) continue; out.push({...P,[k]:vs[j]}); } }
  for(let t=0;t<4;t++){ const Q={...P}; const ks=Object.keys(SPACE);
    for(let u=0;u<2;u++){ const k=ks[Math.floor(R()*ks.length)], vs=SPACE[k]; Q[k]=vs[Math.floor(R()*vs.length)]; }
    out.push(Q); }
  return out;
}
const fmt=r=>'胜率 '+(r.winRate*100).toFixed(1)+'%，净升 '+(r.swing>=0?'+':'')+r.swing.toFixed(3)+' ±'+r.ci.toFixed(3)+(r.errors?'，违规 '+r.errors+' 次('+r.info+')':'');
const diffTxt=P=>Object.keys(P).filter(k=>P[k]!==BASE[k]).map(k=>k+'='+P[k]).join(' ')||'(默认)';
const rejected=[]; const tried=new Set([keyOf(BASE)]);
let best=OPT.start?{...BASE,...OPT.start}:BASE;
for(let round=1+OPT.offset; round<=OPT.rounds+OPT.offset; round++){
  const seedScreen=(OPT.seed+round*0x9e3779b1)>>>0, seedConf=(OPT.seed+round*0x85ebca6b+7)>>>0;
  const cands=neighbours(best).filter(P=>{ const k=keyOf(P); if(tried.has(k)) return false; tried.add(k); return true; });
  const scored=[];
  for(const P of cands){ const r=evalP(P,OPT.screen,seedScreen);
    if(r.errors){ rejected.push({params:diffTxt(P), info:r.info}); continue; }
    scored.push({P,r}); }
  scored.sort((a,b)=>b.r.swing-a.r.swing);
  console.log('第 '+round+' 轮: 试了 '+cands.length+' 组'+(rejected.length?'，累计作废 '+rejected.length+' 组':'')+'；初筛前三: '+scored.slice(0,3).map(x=>diffTxt(x.P)+' '+x.r.swing.toFixed(3)).join(' | '));
  const bestNow=evalP(best,OPT.confirm,seedConf);
  let moved=false;
  for(const x of scored.slice(0,3)){
    const c=evalP(x.P,OPT.confirm,seedConf);
    if(c.errors){ rejected.push({params:diffTxt(x.P), info:c.info}); continue; }
    if(c.swing>bestNow.swing+0.02 && c.swing>0){ best=x.P; moved=true; console.log('  → 换成 '+diffTxt(best)+'（复核 '+fmt(c)+'）'); break; }
  }
  if(!moved){ console.log('  → 没有比当前更好的，停止'); console.log('CONVERGED'); break; }
}
console.log('BEST '+JSON.stringify(best));
if(OPT.skipHoldout){ console.log('RESULT '+JSON.stringify({best, rejected, partial:true})); } else {
const hold=evalP(best,OPT.holdout,(OPT.seed^0xdeadbeef)>>>0);
const accept=hold.errors===0 && hold.swing-hold.ci>0 && keyOf(best)!==keyOf(BASE);
console.log('终验（'+hold.games+' 局，从没用过的牌）: '+diffTxt(best)+' → '+fmt(hold)+' → '+(accept?'明显更强，可以采用':'不能确定更强，保持原参数'));
console.log('RESULT '+JSON.stringify({best, holdout:hold, accept, rejected}));
}
`;

function parseArgs(argv) {
    const o = {game: 'guandan', rounds: 4, screen: 120, confirm: 400, holdout: 600, seed: 0x2545f491, apply: false, emit: null, file: null, start: null, offset: 0, skipHoldout: false};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i], v = () => argv[++i];
        if (['--rounds', '--screen', '--confirm', '--holdout', '--seed'].includes(a)) o[a.slice(2)] = Number(v()) >>> 0;
        else if (a === '--apply') o.apply = true;
        else if (a === '--start') o.start = JSON.parse(v());          // 从这组参数继续(分几次跑时用)
        else if (a === '--round-offset') o.offset = Number(v()) >>> 0; // 轮次编号起点(决定用哪批牌)
        else if (a === '--no-holdout') o.skipHoldout = true;
        else if (a === '--emit') o.emit = v();
        else if (a === '--file') o.file = v();
        else if (a === 'guandan' || a === 'shengji') o.game = a;
        else throw new Error(`不认识的参数: ${a}`);
    }
    return o;
}

function buildBundle(html, opt) {
    const G = GAMES[opt.game || 'guandan'], SPACE = G.space;
    const m = G.line.exec(gameScript(html));
    if (!m) throw new Error(`${G.file} 里找不到单行的 "const ${G.name} = {...};"`);
    const base = JSON.parse(m[1]);
    for (const k of Object.keys(SPACE)) if (!SPACE[k].includes(base[k])) throw new Error(`默认参数 ${k}=${base[k]} 不在搜索范围 SPACE 里`);
    const seeded = 'let __st=seed>>>0||1; const Math={}; for(const k of Object.getOwnPropertyNames(globalThis.Math)) Math[k]=globalThis.Math[k]; Math.random=()=>{__st=(__st*1664525+1013904223)>>>0; return __st/0x100000000;};';
    return `function __deal(seed,NEWTEAM,PN,PO){ ${seeded}\n${STUBS}\n${gameScript(html)}\n${G.deal}\n}\n` +
        SEARCH.replace('__BASE__', JSON.stringify(base)).replace('__SPACE__', JSON.stringify(SPACE))
            .replace('__OPT__', JSON.stringify({game: opt.game, rounds: opt.rounds, screen: opt.screen, confirm: opt.confirm, holdout: opt.holdout, seed: opt.seed, start: opt.start, offset: opt.offset, skipHoldout: opt.skipHoldout}));
}

function main(argv) {
    const o = parseArgs(argv);
    const root = typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..') : '.';
    const G = GAMES[o.game];
    const file = o.file || path.join(root, G.file);
    const html = fs.readFileSync(file, 'utf8');
    const bundle = buildBundle(html, o);
    if (o.emit) { fs.writeFileSync(o.emit, bundle); console.log(`已写出 ${o.emit}`); return; }
    let result = null;
    const con = {log: (...a) => { const s = a.join(' '); if (s.startsWith('RESULT ')) result = JSON.parse(s.slice(7)); else console.log(s); }};
    console.log(`调参中（每轮约 ${o.screen * 2 * 24} 局，可能要几分钟）…`);
    require('vm').runInNewContext(bundle, {console: con}, {filename: 'tune_ai_bundle.js'});
    if (!result) throw new Error('调参没有产出结果');
    if (result.rejected.length) console.log(`作废的参数组（出现违规出牌）: ${result.rejected.length} 组`);
    if (result.partial) { console.log('（未终验）当前最好: ' + JSON.stringify(result.best)); return; }
    if (!o.apply) { console.log(result.accept ? `加 --apply 可写回 ${G.file}` : '不写回。'); return; }
    if (!result.accept) { console.log('终验没有通过，不写回。'); return; }
    const line = `const ${G.name} = ${JSON.stringify(result.best)};`;
    const updated = html.replace(G.line, line);
    if (updated.replace(G.line, '') !== html.replace(G.line, '')) throw new Error('写回时文件其他部分有变化，已中止');
    fs.writeFileSync(file, updated);
    const cp = require('child_process');
    for (const t of ['test_rules.js', 'check_simulations.js']) {
        const r = cp.spawnSync(process.execPath, [path.join(root, 'tools', t)], {cwd: root, encoding: 'utf8'});
        if (r.status !== 0) { fs.writeFileSync(file, html); throw new Error(`${t} 没通过，已还原 ${G.file}:\n${r.stdout}${r.stderr}`); }
    }
    console.log(`已写回 ${G.file}: ${line}\n规则用例与模拟门禁都通过。`);
}

if (typeof module !== 'undefined' && require.main === module) {
    try { main(process.argv.slice(2)); } catch (e) { console.error(`tune_ai: ${e.message}`); process.exitCode = 2; }
}
module.exports = {GAMES, buildBundle};
