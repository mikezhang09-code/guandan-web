#!/usr/bin/env node
/* 新旧 AI 对打: 衡量 AI 改动到底是变强还是变弱。
   模拟脚本(simulate_*.js)只能说明"没出错", 说明不了"变强了"; 这个脚本让工作区(新)AI 坐一队、
   基准版本(旧)AI 坐另一队, 同一副牌交换座位各打一次, 统计胜率 / 平均升级数。

   用法:
     node tools/compare_ai.js [guandan|shengji|both] [--deals N] [--base REF|目录] [--new 目录]
                              [--seed N] [--json] [--emit 文件]
       --base   旧 AI 的来源: git 版本(默认 HEAD, 如 HEAD~3、main、某个 commit), 或一个放着
                guandan.html / shengji.html 的目录
       --new    新 AI 的来源目录(默认仓库根目录, 即工作区)
       --deals  每个游戏发几副牌(默认 300; 每副牌换座位打两次, 实际对局数 ×2)
       --seed   随机种子起点(默认与 simulate_*.js 相同)
       --json   额外输出一行 JSON 结果
       --emit   不运行, 只把生成的独立脚本写到文件(调试用)

   旧 AI 怎么来的: 从基准版本里取出 AI 入口函数(掼蛋 aiMove; 升级 aiLead / aiFollow / buryPicks),
   以及它们调用到的、和新版本不一样的辅助函数, 统一改名加 Old 后缀放进同一局里。规则函数
   (牌型识别、比大小、跟牌合法性、甩牌判定等, 见 RULES)一律用新版本 —— 比的是 AI 水平, 不是规则。
   如果旧 AI 依赖的某个顶层变量在新版本里删掉了, 会报 "xxx is not defined", 需要手工处理。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { inlineRules } = require('./rules_inline');

const GAMES = {
    guandan: {
        file: 'guandan.html',
        entries: ['aiMove'],
        rules: ['makeDeck', 'shuffle', 'isWild', 'rvCard', 'valueName', 'rankText', 'tryNOAK', 'seqValue',
            'tryFullHouse', 'seqOnSel', 'tryStraightFlush', 'evaluateSelection', 'compareBeat', 'choosePlay',
            'descText', 'wildCount', 'applyPlay', 'applyPass', 'nextActive', 'sortHand', 'cardName', 'log'],
        defaultDeals: 300
    },
    shengji: {
        file: 'shengji.html',
        entries: ['aiLead', 'aiFollow', 'buryPicks'],
        rules: ['makeDeck', 'shuffle', 'pts', 'buildSeq', 'isTrump', 'effSuit', 'tval', 'rankText', 'comboKey',
            'sameCard', 'detectCombo', 'tractorVal', 'asTractor', 'inGroup', 'hasPair', 'validateFollow',
            'forcedFollow', 'trickWinner', 'sortHand', 'commit', 'groupPairs', 'pairsInSeq', 'adjacentPair',
            'tractorsOf', 'longestTractor', 'validateThrow', 'decomposeThrow', 'oppMaxPairVal', 'smallestOf',
            'cardsTextSj', 'pairCardsOf', 'coversThrowShape', 'makeThrowCombo', 'countPairs', 'throwBeatable',
            'log', 'renderAll', 'renderStatus'],
        defaultDeals: 300
    }
};

/* ---------- 源码处理 ---------- */
function gameScript(html, label, read) {
    html = inlineRules(html, read);
    const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
        .map(m => m[1]).filter(b => b.includes('function newGame'));
    if (blocks.length !== 1) throw new Error(`找不到 ${label} 的内联游戏脚本`);
    return blocks[0];
}

// 找出脚本里所有顶层 function 声明 {名字: 源码}。会跳过字符串、模板字符串、注释和正则字面量里的括号。
function topLevelFunctions(src) {
    const out = {};
    let pending = null;
    const isIdStart = c => /[A-Za-z_$]/.test(c);
    function skipString(i, q) {
        for (i++; i < src.length; i++) {
            if (src[i] === '\\') { i++; continue; }
            if (src[i] === q) return i + 1;
        }
        return src.length;
    }
    function skipRegex(i) {
        let inClass = false;
        for (i++; i < src.length; i++) {
            const c = src[i];
            if (c === '\\') { i++; continue; }
            if (c === '[') inClass = true;
            else if (c === ']') inClass = false;
            else if (c === '/' && !inClass) { i++; break; }
            else if (c === '\n') break;
        }
        while (i < src.length && /[a-z]/.test(src[i])) i++;
        return i;
    }
    function skipTemplate(i) {
        for (i++; i < src.length; i++) {
            if (src[i] === '\\') { i++; continue; }
            if (src[i] === '`') return i + 1;
            if (src[i] === '$' && src[i + 1] === '{') i = scan(i + 2, true, false) - 1;
        }
        return src.length;
    }
    // untilClose: 扫到与起点配对的 '}' 后返回; record: 顶层时记录 function 声明
    function scan(i, untilClose, record) {
        let depth = 0, lastSig = '', lastWord = '';
        while (i < src.length) {
            const c = src[i], d = src[i + 1];
            if (c === '/' && d === '/') { const j = src.indexOf('\n', i); i = j < 0 ? src.length : j; continue; }
            if (c === '/' && d === '*') { const j = src.indexOf('*/', i + 2); i = j < 0 ? src.length : j + 2; continue; }
            if (c === '"' || c === "'") { i = skipString(i, c); lastSig = 'a'; lastWord = ''; continue; }
            if (c === '`') { i = skipTemplate(i); lastSig = 'a'; lastWord = ''; continue; }
            if (c === '/') {
                const regexCtx = lastSig === '' || '(,=:[!&|?{};+-*%<>~^'.includes(lastSig) ||
                    ['return', 'typeof', 'case', 'in', 'of', 'else'].includes(lastWord);
                if (regexCtx) { i = skipRegex(i); lastSig = 'a'; lastWord = ''; continue; }
            }
            if (isIdStart(c)) {
                let j = i + 1; while (j < src.length && /[\w$]/.test(src[j])) j++;
                const word = src.slice(i, j);
                if (record && depth === 0 && word === 'function' && !pending) {
                    const m = /^\s+([A-Za-z_$][\w$]*)\s*\(/.exec(src.slice(j, j + 80));
                    if (m) pending = {name: m[1], start: i};
                }
                lastSig = 'a'; lastWord = word; i = j; continue;
            }
            if (c === '{') depth++;
            else if (c === '}') {
                if (untilClose && depth === 0) return i + 1;
                depth--;
                if (record && depth === 0 && pending) { out[pending.name] = src.slice(pending.start, i + 1); pending = null; }
            }
            if (!/\s/.test(c)) { lastSig = c; lastWord = ''; }
            i++;
        }
        return i;
    }
    scan(0, false, true);
    return out;
}

const idsIn = text => new Set(text.match(/[A-Za-z_$][\w$]*/g) || []);

// 需要用旧版本的函数: 入口函数 + 从入口可达(不经过规则函数)且与新版不同、或会调用到这类函数的辅助函数
function oldFunctionSet(baseFns, newFns, entries, rules) {
    const reach = new Set(), graph = {}, queue = [...entries];
    while (queue.length) {
        const name = queue.shift();
        if (reach.has(name) || !baseFns[name]) continue;
        reach.add(name);
        graph[name] = [...idsIn(baseFns[name])].filter(id => id !== name && baseFns[id] && !rules.has(id));
        queue.push(...graph[name]);
    }
    const old = new Set(entries.filter(e => baseFns[e]));
    for (const name of reach) if (!newFns[name] || newFns[name] !== baseFns[name]) old.add(name);
    let grew = true;
    while (grew) {
        grew = false;
        for (const name of reach) if (!old.has(name) && graph[name].some(id => old.has(id))) { old.add(name); grew = true; }
    }
    return old;
}

function renamedOld(baseFns, names) {
    const list = [...names];
    return list.map(name => {
        let text = baseFns[name];
        for (const n of list) text = text.replace(new RegExp(`(?<![.\\w$])${n}(?![\\w$])`, 'g'), n + 'Old');
        return text;
    }).join('\n');
}

/* ---------- 生成的独立脚本 ---------- */
const STUBS = String.raw`
  const fe=()=>new Proxy({classList:{add(){},remove(){},toggle(){},contains(){return false;}},style:{},dataset:{},children:[]},{get(t,k){if(k in t)return t[k]; if(k==='value'||k==='textContent'||k==='innerHTML')return ''; if(k==='length')return 0; return ()=>fe();},set(t,k,v){t[k]=v;return true;}});
  const an=()=>new Proxy({},{get:(t,k)=>k==='playbackRate'?{value:1}:(k==='value'?0:an)});
  const document={getElementById:()=>fe(),createElement:()=>fe(),querySelector:()=>fe(),querySelectorAll:()=>[],body:fe(),documentElement:fe()};
  const window={open(){},addEventListener(){}};
  const localStorage={getItem:()=>'true',setItem(){},removeItem(){}};
  const Audio=class{play(){return Promise.resolve();}};
  const AudioContext=class{constructor(){this.destination={};} get currentTime(){return 0;} get sampleRate(){return 48000;} createOscillator(){return an();} createGain(){return an();} createBiquadFilter(){return an();} createBufferSource(){return an();} createBuffer(){return an();}};
  const webkitAudioContext=AudioContext;
  const Theme={get:()=>'A',toggle(){},set(){}}; const Orient={pref:()=>'auto',cycle(){},resolved:()=>'portrait'};
  const bPlay=fe(),bHint=fe(),bSort=fe(),bHelp=fe(),bBury=fe(),bRecBury=fe(),bSpeed=fe();
  const setTimeout=()=>0, clearTimeout=()=>{}, setInterval=()=>0, clearInterval=()=>{}, requestAnimationFrame=()=>{};
`;
const SEEDED_MATH = 'let __st=seed>>>0||1; const Math={}; for(const k of Object.getOwnPropertyNames(globalThis.Math)) Math[k]=globalThis.Math[k]; Math.random=()=>{__st=(__st*1664525+1013904223)>>>0; return __st/0x100000000;};';

const DRIVER = {
    guandan: String.raw`
  step=()=>{}; renderAll=()=>{}; renderHand=()=>{}; updateButtons=()=>{}; showOverlay=()=>{}; log=()=>{};
  uid=0; currentLevel=2+Math.floor(Math.random()*13);
  const deck=shuffle(makeDeck()); const total=deck.length;
  players=[0,1,2,3].map(i=>({idx:i,hand:[],finished:false,lastShown:null}));
  deck.forEach((c,i)=>players[i%4].hand.push(c)); players.forEach(p=>sortHand(p.hand));
  lastPlay=null; passed.clear(); finishedOrder=[]; selected.clear(); returnMode=null;
  currentPlayer=Math.floor(Math.random()*4);
  let turns=0, errors=0, info=''; const seen=new Set();
  while(turns<4000){
    if(finishedOrder.length>=2 && team(finishedOrder[0].idx)===team(finishedOrder[1].idx)) break;
    if(players.filter(p=>!p.finished).length<=1) break;
    if(players[currentPlayer].finished){ currentPlayer=nextActive(currentPlayer); turns++; continue; }
    const seat=currentPlayer, req=lastPlay?lastPlay.desc:null, handIds=new Set(players[seat].hand.map(c=>c.id));
    const mv = team(seat)===NEWTEAM ? aiMove(seat) : aiMoveOld(seat);
    if(mv){
      if(mv.cards.some(c=>!handIds.has(c.id))){ errors++; info=info||'出了不在手里的牌'; }
      if(!choosePlay(evaluateSelection(mv.cards,currentLevel),req)){ errors++; info=info||'非法出牌'; }
      mv.cards.forEach(c=>{ if(seen.has(c.id)){ errors++; info=info||'同一张牌出了两次'; } seen.add(c.id); });
      applyPlay(seat,mv.cards,mv.desc);
    } else { if(!req){ errors++; info=info||'领牌时选择不出'; } applyPass(seat); }
    if(lastPlay){
      const others=players.filter(p=>!p.finished&&p.idx!==lastPlay.player);
      if(others.every(p=>passed.has(p.idx))){
        let leader=lastPlay.player;
        if(players[leader].finished){ const m=(leader+2)%4; leader=players[m].finished?nextActive(leader):m; }
        lastPlay=null; passed.clear(); players.forEach(p=>p.lastShown=null);
        currentPlayer=leader; turns++; continue;
      }
    }
    currentPlayer=nextActive(currentPlayer); turns++;
  }
  const order=finishedOrder.map(p=>p.idx).concat(players.filter(p=>!p.finished).sort((a,b)=>a.hand.length-b.hand.length).map(p=>p.idx));
  const winTeam=team(order[0]), gain=[0,3,2,1][order.indexOf((order[0]+2)%4)];
  const remaining=players.reduce((n,p)=>n+p.hand.length,0);
  return {win: winTeam===NEWTEAM, swing: winTeam===NEWTEAM?gain:-gain, errors, info,
          conserved: remaining+seen.size===total, stalled: turns>=4000};
`,
    shengji: String.raw`
  takeTurn=()=>{}; startPlay=()=>{}; renderAll=()=>{}; renderStatus=()=>{}; log=()=>{};
  uid=0; teamLevels=[2,2]; level=2+Math.floor(Math.random()*13);
  declarerSeat=Math.floor(Math.random()*4); declarerTeam=team(declarerSeat);
  trumpSuit=SUITS[Math.floor(Math.random()*4)]; buildSeq(); gameOver=false;
  dealPile=shuffle(makeDeck()); players=[0,1,2,3].map(i=>({idx:i,hand:[],lastShown:null}));
  for(let i=0;i<100;i++) players[i%4].hand.push(dealPile[i]); players.forEach(p=>sortHand(p.hand));
  kitty=dealPile.slice(100); players[declarerSeat].hand.push(...kitty); sortHand(players[declarerSeat].hand);
  teamPoints=[0,0]; playedCards=[]; voidGroups=[0,1,2,3].map(()=>new Set()); phase='play'; trick=[]; lastTrickInfo=null;
  const nw=seat=>team(seat)===NEWTEAM;
  kitty=(nw(declarerSeat)?buryPicks:buryPicksOld)(declarerSeat);
  { const ids=new Set(kitty.map(c=>c.id)); const d=players[declarerSeat]; d.hand=d.hand.filter(c=>!ids.has(c.id)); sortHand(d.hand); }
  let lead=declarerSeat, tricks=0, errors=0, info='', won=[0,0], throws=0, throwFails=0;
  while(tricks<120 && players.some(p=>p.hand.length)){
    trick=[]; trickOrder=[lead,(lead+1)%4,(lead+2)%4,(lead+3)%4];
    for(let pos=0;pos<4;pos++){
      turnPos=pos; const seat=trickOrder[pos];
      let cards = pos===0 ? (nw(seat)?aiLead:aiLeadOld)(seat) : (nw(seat)?aiFollow:aiFollowOld)(seat);
      if(!cards||!cards.length){ errors++; info=info||'没有出牌'; break; }
      if(pos===0){
        if(!detectCombo(cards)){
          const tw=validateThrow(cards);
          if(!tw.ok){ errors++; info=info||'非法领牌'; }
          else { throws++; let f=throwBeatable(cards,tw.group,seat); if(f){ throwFails++; cards=Array.isArray(f)?f:[f]; } }
        }
      } else if(!validateFollow(cards,players[seat].hand,trick[0].combo).ok){ errors++; info=info||'非法跟牌'; }
      commit(seat,cards);
    }
    const w=trickWinner(); let p=0; trick.forEach(t=>t.cards.forEach(c=>p+=pts(c))); won[team(w)]+=p;
    lastTrickInfo={winner:w,size:trick[0].cards.length,combo:trick[0].combo}; lead=w; tricks++;
  }
  const def=1-declarerTeam; let d=won[def];
  const kp=kitty.reduce((s,c)=>s+pts(c),0);
  if(lastTrickInfo && team(lastTrickInfo.winner)===def && kp>0){
    const c=lastTrickInfo.combo;
    const pr=!c?0:c.type==='tractor'?c.size/2:c.type==='pair'?1:c.type==='throw'?(c.pairs||0):0;
    d+=kp*Math.pow(2,pr+1);
  }
  // 换算成"新 AI 一方净升几级": 庄家守住升 1~3 级; 闲家上台算 +1, 再加升的级数
  let swing;
  if(d<80){ const g=d===0?3:d<40?2:1; swing=(declarerTeam===NEWTEAM?1:-1)*g; }
  else { const g=(d<120?0:d<160?1:d<200?2:3)+1; swing=(def===NEWTEAM?1:-1)*g; }
  return {defPts:d, newDefends:def===NEWTEAM, swing, errors, info, throws, throwFails,
          remaining:players.reduce((n,p)=>n+p.hand.length,0)};
`
};

const REPORT = String.raw`
function __ci(xs){ const n=xs.length, m=xs.reduce((a,b)=>a+b,0)/n;
  const sd=Math.sqrt(xs.reduce((a,b)=>a+(b-m)*(b-m),0)/Math.max(1,n-1)); return [m, 1.96*sd/Math.sqrt(n)]; }
function __verdict(m,h,zero){ return m-h>zero ? '新 AI 明显更强' : m+h<zero ? '新 AI 明显更弱' : '差别不显著(在误差范围内)'; }
function __run(label, fn, deals, seed0){
  const rs=[]; let crash='';
  for(let i=0;i<deals;i++){ const seed=(seed0+i*1013904223)>>>0;
    for(const t of [0,1]){ try{ rs.push(fn(seed,t)); }catch(e){ crash=crash||String(e&&e.stack||e).split('\n').slice(0,3).join(' | '); } } }
  if(!rs.length) return {label, crash};
  const errors=rs.reduce((s,r)=>s+r.errors,0), info=(rs.find(r=>r.info)||{}).info||'';
  return {label, rs, errors, info, crash};
}
`;

function buildBundle(opts) {
    const parts = [REPORT, 'const __results={};'];
    for (const g of opts.games) {
        const {newSrc, oldSrc, deals} = opts.sources[g];
        parts.push(`function __deal_${g}(seed,NEWTEAM){ ${SEEDED_MATH}\n${STUBS}\n${newSrc}\n${oldSrc}\n${DRIVER[g]}\n}`);
        parts.push(`__results.${g}=__run('${g}', __deal_${g}, ${deals}, ${opts.seed});`);
    }
    parts.push(String.raw`
for(const g of Object.keys(__results)){
  const r=__results[g];
  if(r.crash) console.log('⚠ '+g+' 运行出错: '+r.crash);
  if(!r.rs) continue;
  const n=r.rs.length;
  if(g==='guandan'){
    const [w,wh]=__ci(r.rs.map(x=>x.win?1:0)), [s,sh]=__ci(r.rs.map(x=>x.swing));
    console.log('掼蛋  '+n+' 局: 新 AI 胜率 '+(w*100).toFixed(1)+'% ±'+(wh*100).toFixed(1)+'，平均每局净升 '+s.toFixed(2)+' ±'+sh.toFixed(2)+' 级 → '+__verdict(w,wh,0.5));
    console.log('      非法动作 '+r.errors+'，牌张守恒 '+r.rs.filter(x=>x.conserved).length+'/'+n+'，卡死 '+r.rs.filter(x=>x.stalled).length+(r.info?'，首个错误: '+r.info:''));
    r.summary={deals:n, winRate:w, winRateCI:wh, swing:s, swingCI:sh, errors:r.errors};
  } else {
    const [s,sh]=__ci(r.rs.map(x=>x.swing));
    const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
    const dn=avg(r.rs.filter(x=>x.newDefends).map(x=>x.defPts)), dold=avg(r.rs.filter(x=>!x.newDefends).map(x=>x.defPts));
    const thr=r.rs.reduce((a,x)=>a+x.throws,0), tf=r.rs.reduce((a,x)=>a+x.throwFails,0);
    console.log('升级  '+n+' 局: 新 AI 平均每局净升 '+s.toFixed(3)+' ±'+sh.toFixed(3)+' 级 → '+__verdict(s,sh,0));
    console.log('      闲家得分: 新 AI 当闲家 '+dn.toFixed(1)+'，旧 AI 当闲家 '+dold.toFixed(1)+'；甩牌 '+thr+' 次，失败 '+tf+' 次');
    console.log('      非法动作 '+r.errors+'，剩余手牌 '+r.rs.reduce((a,x)=>a+x.remaining,0)+(r.info?'，首个错误: '+r.info:''));
    r.summary={deals:n, swing:s, swingCI:sh, defPtsNew:dn, defPtsOld:dold, throws:thr, throwFails:tf, errors:r.errors};
  }
}
${'$'}{JSON}
`.replace('${JSON}', opts.json ? "console.log(JSON.stringify(Object.fromEntries(Object.entries(__results).map(([k,v])=>[k,v.summary||{crash:v.crash}]))));" : ''));
    return parts.join('\n');
}

/* ---------- 命令行 ---------- */
function parseArgs(argv) {
    const o = {game: 'both', deals: null, base: 'HEAD', newDir: null, seed: 0x9e3779b9, json: false, emit: null};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i], v = () => argv[++i];
        if (a === '--deals') o.deals = Number(v());
        else if (a === '--base') o.base = v();
        else if (a === '--new') o.newDir = v();
        else if (a === '--seed') o.seed = Number(v()) >>> 0;
        else if (a === '--json') o.json = true;
        else if (a === '--emit') o.emit = v();
        else if (['guandan', 'shengji', 'both'].includes(a)) o.game = a;
        else throw new Error(`不认识的参数: ${a}`);
    }
    if (o.deals !== null && (!Number.isSafeInteger(o.deals) || o.deals < 1)) throw new Error('--deals 必须是正整数');
    return o;
}

function readSource(spec, file, root) {
    if (fs.existsSync(spec) && fs.statSync(spec).isDirectory()) return fs.readFileSync(path.join(spec, file), 'utf8');
    return require('child_process').execFileSync('git', ['show', `${spec}:${file}`], {cwd: root, encoding: 'utf8'});
}

function main(argv) {
    const o = parseArgs(argv);
    const root = typeof __dirname !== 'undefined' ? path.resolve(__dirname, '..') : '.';
    const newDir = o.newDir || root;
    const games = o.game === 'both' ? ['guandan', 'shengji'] : [o.game];
    const sources = {};
    for (const g of games) {
        const cfg = GAMES[g];
        const newSrc = gameScript(fs.readFileSync(path.join(newDir, cfg.file), 'utf8'), g,
            name => fs.readFileSync(path.join(newDir, name), 'utf8'));
        const baseSrc = gameScript(readSource(o.base, cfg.file, root), g, name => readSource(o.base, name, root));
        const baseFns = topLevelFunctions(baseSrc), newFns = topLevelFunctions(newSrc);
        for (const e of cfg.entries) {
            if (!baseFns[e]) throw new Error(`基准版本 ${o.base} 的 ${cfg.file} 里没有 ${e}()`);
            if (!newFns[e]) throw new Error(`新版本 ${cfg.file} 里没有 ${e}()`);
        }
        const old = oldFunctionSet(baseFns, newFns, cfg.entries, new Set(cfg.rules));
        const changed = [...old].filter(n => newFns[n] !== baseFns[n]);
        console.log(`${g}: 旧 AI 取自 ${o.base}，共 ${old.size} 个函数（与新版不同的: ${changed.join(', ') || '无'}）`);
        if (!changed.length) console.log(`  ⚠ ${g} 的 AI 函数和基准版本完全一样，结果应接近 50%/0`);
        sources[g] = {newSrc, oldSrc: renamedOld(baseFns, old), deals: o.deals || cfg.defaultDeals};
    }
    const bundle = buildBundle({games, sources, seed: o.seed, json: o.json});
    if (o.emit) { fs.writeFileSync(o.emit, bundle); console.log(`已写出 ${o.emit}`); return; }
    console.log('对打中（同一副牌换座位各打一次）…');
    require('vm').runInNewContext(bundle, {console}, {filename: 'compare_ai_bundle.js'});
}

if (typeof module !== 'undefined' && require.main === module) {
    try { main(process.argv.slice(2)); }
    catch (e) { console.error(`compare_ai: ${e.message}`); process.exitCode = 2; }
}
