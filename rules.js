/* 掼蛋共享规则层 —— 从 guandan.html 抽出, 逐字保留, 勿手改函数体。
   浏览器用 <script src="rules.js"> 加载(顶层声明进入全局词法环境);
   Node 用 require('./rules.js') 拿导出, 供服务端内核与测试工具复用。
   规则只此一份: 单机页与联机服务端都引用它。 */
const SUITS = ['S','H','C','D'];           // 黑桃 红桃 梅花 方块
const SUIT_SYM = {S:'♠',H:'♥',C:'♣',D:'♦'};
const RED = new Set(['H','D']);
let uid = 0;

function makeDeck(){
  const d=[];
  for(let k=0;k<2;k++){
    for(const s of SUITS) for(let r=2;r<=14;r++) d.push({id:uid++,suit:s,rank:r,joker:null});
    d.push({id:uid++,suit:'J',rank:null,joker:'S'});
    d.push({id:uid++,suit:'J',rank:null,joker:'B'});
  }
  return d;
}
function shuffle(a){ for(let i=a.length-1;i>0;i--){const j=Math.random()*(i+1)|0;[a[i],a[j]]=[a[j],a[i]];} return a; }

/* level 是当前级牌(数字 2..14)。红桃级牌为百搭(逢人配)。 */
function isWild(c,level){ return c.suit==='H' && c.rank===level; }
function rvCard(c,level){
  if(c.joker==='B') return 17;
  if(c.joker==='S') return 16;
  if(c.rank===level) return 15;
  return c.rank;
}
function valueName(v){
  if(v===18) return '四王'; if(v===17) return '大王'; if(v===16) return '小王';
  if(v===15) return '级牌'; if(v===14) return 'A'; if(v===13) return 'K';
  if(v===12) return 'Q'; if(v===11) return 'J'; return ''+v;
}
function rankText(c){
  if(c.joker==='B') return '大王'; if(c.joker==='S') return '小王';
  return ({11:'J',12:'Q',13:'K',14:'A'})[c.rank] || ''+c.rank;
}

/* ============================ 牌型识别 ============================ */
function tryNOAK(rest,wc,level){          // n 张同点 (含百搭填充)
  if(rest.some(c=>c.joker)){
    if(wc>0) return null;
    const t=new Set(rest.map(c=>c.joker));
    if(t.size!==1) return null;
    return {value: rest[0].joker==='B'?17:16, n:rest.length};
  }
  if(rest.length===0) return {value:15,n:wc};
  const r=rest[0].rank;
  if(rest.some(c=>c.rank!==r)) return null;
  return {value: r===level?15:r, n:rest.length+wc};
}
function seqValue(rest,wc,g,nr){       // 连张: g=每点张数, nr=连续点数个数
  if(rest.length+wc !== g*nr) return null;
  if(rest.some(c=>c.joker)) return null;
  // 标准掼蛋规则: A 既可作 1(最小顺子 A2345、三连对 AA2233、钢板 AAA222), 也可作最大张(最大 10JQKA / QQKKAA / KKKAAA),
  // 但不能首尾绕圈(如 KA234 不合法)。2 可进入所有连张(23456 / 223344 / 222333)。
  // 级牌只在单张/对子/三张等比大小时抬高, 进连张一律按原来的点数算(打 A 时 A2345 顶张 5, 打 2 时 223344 顶张 4);
  // 红桃级牌是百搭, 走 wc 填充, 当然也能代位它自己的点数。
  const cnt={}; rest.forEach(c=>cnt[c.rank]=(cnt[c.rank]||0)+1);
  let best=null;
  for(let start=1; start<=15-nr; start++){
    let ok=true, inWin=0;
    for(let i=0;i<nr;i++){
      const slot=start+i;
      const r=slot===1?14:slot;
      let h=cnt[r]||0;
      if(h>g){ok=false;break;}
      inWin+=h;
    }
    if(!ok) continue;
    if(inWin!==rest.length) continue;      // 有牌落在窗口外
    // 百搭能把同一组牌填进多个窗口(比如 678+两张百搭 既可当 4-8 也可当 6-10, 2345+百搭 既可当 A2345 也可当 23456),
    // 必须取能凑到的最大顶点 —— 否则选到的是最弱的解释, 明明压得过也会被判"打不过"。
    const top=start+nr-1;
    if(best===null||top>best) best=top;
  }
  return best;
}
function tryFullHouse(sel,level){          // 三带二
  const rest=sel.filter(c=>!isWild(c,level)), wc=sel.length-rest.length;
  const jk=rest.filter(c=>c.joker);
  if(jk.length){                            // 带的对子可以是一对大王或一对小王(百搭不能当王)
    if(jk.length!==2 || jk[0].joker!==jk[1].joker) return null;
    const t=rest.filter(c=>!c.joker);
    if(t.length+wc!==3 || t.some(c=>c.rank!==(t[0]||{}).rank)) return null;
    const r=t.length ? t[0].rank : level;
    return r===level ? 15 : r;
  }
  const cnt={}; rest.forEach(c=>cnt[c.rank]=(cnt[c.rank]||0)+1);
  const cands=[...new Set([...Object.keys(cnt).map(Number),level])];
  let best=null;
  for(const tR of cands) for(const pR of cands){
    if(tR===pR) continue;
    const hT=cnt[tR]||0, hP=cnt[pR]||0;
    if(hT>3||hP>2) continue;
    if(hT+hP!==rest.length) continue;
    if((3-hT)+(2-hP)!==wc) continue;
    const v=(tR===level)?15:tR;
    if(best===null||v>best) best=v;
  }
  return best;
}
function seqOnSel(sel,level,g,nr){
  const rest=sel.filter(c=>!isWild(c,level)), wc=sel.length-rest.length;
  return seqValue(rest,wc,g,nr);
}
function tryStraightFlush(sel,level){
  const rest=sel.filter(c=>!isWild(c,level)), wc=sel.length-rest.length;
  if(rest.some(c=>c.joker)) return null;
  if(new Set(rest.map(c=>c.suit)).size>1) return null;
  return seqValue(rest,wc,1,5);
}

// 返回该组牌可表达的所有合法牌型
function evaluateSelection(sel,level){
  const rest=sel.filter(c=>!isWild(c,level)), wc=sel.length-rest.length, n=sel.length;
  const ds=[];
  const noak=tryNOAK(rest,wc,level);
  if(noak){
    if(noak.n===1) ds.push({category:'normal',type:'single',len:1,value:noak.value});
    else if(noak.n===2) ds.push({category:'normal',type:'pair',len:2,value:noak.value});
    else if(noak.n===3) ds.push({category:'normal',type:'triple',len:3,value:noak.value});
    else if(noak.n>=4) ds.push({category:'bomb',type:'bomb',len:noak.n,value:noak.value,strength:noak.n*100+noak.value});
  }
  if(n===5){
    const fh=tryFullHouse(sel,level); if(fh!=null) ds.push({category:'normal',type:'fullhouse',len:5,value:fh});
    // 同花顺就是炸弹, 不再同时当普通顺子 —— 否则领出/AI 选牌时会优先按"顺子"算,
    // 同花顺永远压不了炸弹, 领出后还会被更大的普通顺子压掉。
    const sf=tryStraightFlush(sel,level); if(sf!=null) ds.push({category:'bomb',type:'straightflush',len:5,value:sf,strength:550+sf});
    const st=sf!=null ? null : seqOnSel(sel,level,1,5);
    if(st!=null) ds.push({category:'normal',type:'straight',len:5,value:st});
  }
  if(n===6){
    const tb=seqOnSel(sel,level,2,3); if(tb!=null) ds.push({category:'normal',type:'tube',len:6,value:tb});
    const pl=seqOnSel(sel,level,3,2); if(pl!=null) ds.push({category:'normal',type:'plate',len:6,value:pl});
  }
  if(n===4 && sel.every(c=>c.joker)){
    const s=sel.filter(c=>c.joker==='S').length, b=sel.filter(c=>c.joker==='B').length;
    if(s===2&&b===2) ds.push({category:'bomb',type:'fourjokers',len:4,value:18,strength:100000});
  }
  return ds;
}
function compareBeat(d,req){
  if(!req) return true;
  if(d.category==='bomb'){ if(req.category!=='bomb') return true; return d.strength>req.strength; }
  if(req.category==='bomb') return false;
  return d.type===req.type && d.len===req.len && d.value>req.value;
}
const TYPE_ORDER=['straight','tube','plate','fullhouse','triple','pair','single'];
function choosePlay(ds,req){
  if(!ds.length) return null;
  if(req){
    const norm=ds.filter(d=>d.category==='normal');
    for(const d of norm) if(compareBeat(d,req)) return d;
    const bombs=ds.filter(d=>d.category==='bomb').sort((a,b)=>a.strength-b.strength);
    for(const d of bombs) if(compareBeat(d,req)) return d;
    return null;
  }
  const norm=ds.filter(d=>d.category==='normal');
  if(norm.length){ norm.sort((a,b)=>TYPE_ORDER.indexOf(a.type)-TYPE_ORDER.indexOf(b.type)); return norm[0]; }
  return ds.filter(d=>d.category==='bomb').sort((a,b)=>a.strength-b.strength)[0]||null;
}
function descText(d){
  const m={single:'单张',pair:'对子',triple:'三张',fullhouse:'三带二',straight:'顺子',
    tube:'三连对',plate:'钢板',bomb:d.len+'炸',straightflush:'同花顺',fourjokers:'四王炸'};
  return (m[d.type]||d.type)+' '+valueName(d.value);
}

/* ============================ AI 候选生成 ============================ */
/* 候选牌型枚举。关键点: 红桃级牌是百搭(逢人配), 必须参与组牌 —— 旧版按原始点数分组,
   百搭只能当级牌用, 于是 AI 和「提示」都看不见 "百搭+KK=三张K"、"百搭补顺子" 这类合法手,
   该压的压不住, 提示还会误报"没有能出的牌"。这里按"用 0..W 张百搭补齐"的方式枚举。 */
function genMoves(hand,level){
  const moves=[], seen=new Set();
  const wilds=hand.filter(c=>isWild(c,level));
  const base=hand.filter(c=>!isWild(c,level));
  const W=wilds.length;
  const push=sel=>{ if(!sel||!sel.length) return;
    const k=sel.map(c=>c.id).sort((a,b)=>a-b).join(',');
    if(seen.has(k)) return; seen.add(k); moves.push(sel); };
  const byRank={}, jk={S:[],B:[]};
  base.forEach(c=>{ if(c.joker) jk[c.joker].push(c); else (byRank[c.rank]=byRank[c.rank]||[]).push(c); });

  hand.forEach(c=>push([c]));                                   // 单张(百搭单张按级牌算)
  for(let w=2; w<=W; w++) push(wilds.slice(0,w));               // 纯百搭对(=级牌对)

  // 同点 n 张: 对子 / 三张 / 炸弹, 允许用 w 张百搭补齐
  for(const r in byRank){ const g=byRank[r];
    for(let take=1; take<=g.length; take++)
      for(let w=0; w<=W; w++){
        if(take+w<2) continue;
        if(w>0 && take+w>g.length+W) continue;
        push([...g.slice(0,take),...wilds.slice(0,w)]);
      }
  }
  if(jk.S.length>=2) push(jk.S.slice(0,2));                     // 王不能和百搭混用
  if(jk.B.length>=2) push(jk.B.slice(0,2));
  if(jk.S.length>=2&&jk.B.length>=2) push([...jk.S.slice(0,2),...jk.B.slice(0,2)]);

  // 三带二: 三张和对子都可以掺百搭, 但两边合用的百搭不能超过手上的张数
  const nOfAKind=n=>{ const res=[];
    for(const r in byRank){ const g=byRank[r];
      for(let w=0; w<=Math.min(W,n-1); w++) if(g.length>=n-w) res.push({cards:[...g.slice(0,n-w),...wilds.slice(0,w)],w,rank:+r});
    } return res; };
  const triples=nOfAKind(3), duos=nOfAKind(2);
  for(const t of triples) for(const d of duos){
    if(t.rank===d.rank || t.w+d.w>W) continue;
    push([...t.cards, ...d.cards.filter(c=>!isWild(c,level)), ...wilds.slice(t.w, t.w+d.w)]);
  }
  for(const t of triples) for(const j of ['S','B'])               // 三张 + 一对王
    if(jk[j].length>=2) push([...t.cards, ...jk[j].slice(0,2)]);
  if(W>=2) for(const t of triples)                                // 三张 + 一对百搭(当级牌对)
    if(t.w===0 && t.rank!==level) push([...t.cards, ...wilds.slice(0,2)]);

  // 连张: 顺子 / 三连对(木板) / 钢板。缺的点数用百搭顶上。
  // 与 seqValue 同一口径: 窗口从 1(A 作 1)起至 15-nr(A 作最大张), 不能绕圈,
  // 级牌按原点数参与(红桃级牌是百搭, 已不在 byRank 里)。
  const run=(g,nr,suit)=>{
    for(let st=1; st<=15-nr; st++){
      const sel=[]; let need=0;
      for(let i=0;i<nr;i++){
        const slot=st+i;
        const r=slot===1?14:slot;
        const cs=(byRank[r]||[]).filter(c=>!suit||c.suit===suit);
        const take=Math.min(g,cs.length);
        for(let k=0;k<take;k++) sel.push(cs[k]);
        need+=g-take;
      }
      if(need>W) continue;
      push([...sel,...wilds.slice(0,need)]);
    }
  };
  run(1,5); run(2,3); run(3,2);
  for(const su of SUITS) run(1,5,su);                            // 同花顺(炸弹), 旧版只能瞎碰上
  return moves;
}
function wildCount(cards,level){ return cards.reduce((n,c)=>n+(isWild(c,level)?1:0),0); }

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    SUITS, SUIT_SYM, RED, makeDeck, shuffle, isWild, rvCard, valueName, rankText,
    tryNOAK, seqValue, tryFullHouse, seqOnSel, tryStraightFlush,
    evaluateSelection, compareBeat, TYPE_ORDER, choosePlay, descText, genMoves, wildCount,
    getUid: () => uid, setUid: (n) => { uid = n; }
  };
}
