/* 掼蛋共享 AI 引擎 —— 从 guandan.html 抽出, 函数体逐字保留, 勿手改。
   浏览器用 <script src="ai-engine.js"> 加载(顶层声明进全局词法环境), 单机页调用点不变。
   Node 用 require('./ai-engine.js') 拿函数; 服务端在 vm context 里注入局面后跑同一个 aiMove。
   依赖的全局: players / lastPlay / currentLevel / team / nextActive / AI_PARAMS_G
   (由宿主页面或服务端 vm context 提供); rules 函数来自 rules.js。 */
function bombCardIds(hand){                       // 属于炸弹的牌(不可拆)
  const ids=new Set(), byRank={}, jk={S:[],B:[]};
  hand.forEach(c=>{ if(c.joker)jk[c.joker].push(c); else (byRank[c.rank]=byRank[c.rank]||[]).push(c); });
  for(const r in byRank) if(byRank[r].length>=4) byRank[r].forEach(c=>ids.add(c.id));
  if(jk.S.length>=2&&jk.B.length>=2) jk.S.concat(jk.B).forEach(c=>ids.add(c.id));
  return ids;
}
function breakage(cards,hand){                    // 拆牌惩罚: 拆散对子/三条留下零头
  const cnt={}; hand.forEach(c=>{const k=c.joker||('r'+c.rank); cnt[k]=(cnt[k]||0)+1;});
  const used={}; cards.forEach(c=>{const k=c.joker||('r'+c.rank); used[k]=(used[k]||0)+1;});
  let pen=0; for(const k in used) if(used[k]<cnt[k]) pen+=cnt[k]-used[k];
  return pen;
}
/* ---- 手牌结构评估: 把一手牌拆成最少几"手"能出完 ----
   按点数计数(百搭不计, 视为可随处补位), 先算单张/对子/三张(三张可带对子)/炸弹的基础手数,
   再递归尝试抽出顺子、三连对、钢板, 取最少手数。只看张数分布, 带缓存, 每步几百次调用也很快。 */
const _unitMemo=new Map();
function shapeCounts(cards,lvl){
  const c=new Array(17).fill(0); let w=0;
  for(const x of cards){ if(isWild(x,lvl)){ w++; continue; } if(x.joker) c[x.joker==='B'?16:15]++; else c[x.rank]++; }
  return {c,w};
}
function baseUnits(c){
  let s=0,p=0,t=0,b=0;
  for(let r=2;r<=16;r++){ const v=c[r]; if(!v) continue;
    if(r>=15){ if(v===1) s++; else p++; }                  // 王: 单王 / 王对(四王另算也不影响手数估计)
    else if(v>=4) b++; else if(v===1) s++; else if(v===2) p++; else t++; }
  return s+p+t-Math.min(t,p)+b;                             // 三张各带走一个对子
}
function shapeUnits(c,blocked){
  const key=blocked+':'+c.join(','); const hit=_unitMemo.get(key); if(hit!==undefined) return hit;
  if(_unitMemo.size>300000) _unitMemo.clear();
  let best=baseUnits(c);
  const tryRun=(g,nr,lo,hi)=>{
    for(let st=1; st<=15-nr; st++){                    // 与 seqValue 同口径: A 可作 1(A2345/AA2233/AAA222)也可作最大张
      let ok=true; for(let i=0;i<nr;i++){ const r=(st+i)===1?14:(st+i); const v=r===blocked?0:c[r]; if(v<lo||v>hi){ ok=false; break; } }
      if(!ok) continue;                                     // 不拆炸弹(张数 ≥4 的点数不参与连张); 手数估计里级牌不算进连张(见 aiMove: 留着单出更值)
      const d=c.slice(); for(let i=0;i<nr;i++){ const r=(st+i)===1?14:(st+i); d[r]-=g; }
      const u=1+shapeUnits(d,blocked); if(u<best) best=u;
    }
  };
  tryRun(1,5,1,3); tryRun(2,3,2,3); tryRun(3,2,3,3);        // 顺子 / 三连对 / 钢板
  _unitMemo.set(key,best); return best;
}
function handUnits(cards,lvl){ const {c,w}=shapeCounts(cards,lvl); return Math.max(0, shapeUnits(c,lvl)-(w?1:0)); }
function unitsAfter(cards,hand,lvl){ const ids=new Set(cards.map(c=>c.id)); return handUnits(hand.filter(c=>!ids.has(c.id)),lvl); }


/* AI 出牌。只用公开信息: 自己的手牌、各家剩余张数(牌桌上看得见), 不看别人手牌。 */
function aiMove(idx, P){
  P=P||AI_PARAMS_G;
  const hand=players[idx].hand, req=lastPlay?lastPlay.desc:null, lvl=currentLevel;
  const bombIds=bombCardIds(hand), cand=[];
  for(const m of genMoves(hand,lvl)){
    const d=choosePlay(evaluateSelection(m,lvl),null); if(!d) continue;
    // 规则允许级牌按原点数进连张, 但单出时它仅次于王: 只在能一手走完时才这么用
    // (各 10000 局对打: 放开随便用每局少升约 0.08 级, 加代价仍少 0.11, 这样与原来持平)
    if(m.length!==hand.length && ['straight','tube','plate'].includes(d.type) && m.some(c=>c.rank===lvl&&!isWild(c,lvl))) continue;
    cand.push({cards:m,desc:d,bk:breakage(m,hand),wd:wildCount(m,lvl),
      breaksBomb:d.category!=='bomb'&&m.some(c=>bombIds.has(c.id))});
  }
  const jokerKicker=c=>c.desc.type==='fullhouse' && c.cards.some(x=>x.joker);
  const beats=cand.filter(c=>compareBeat(c.desc,req) && (!jokerKicker(c) || c.cards.length===hand.length));
  const goOut=p=>p.filter(c=>c.cards.length===hand.length).sort((a,b)=>a.desc.value-b.desc.value)[0];
  // 一手能走完就走, 炸弹也算: 手里只剩 88888 时, 普通牌池里没有它, 以前会先出 888 再单出两张 8
  const finish=goOut(beats); if(finish) return finish;
  const mate=players[(idx+2)%4];
  const opps=players.filter(q=>!q.finished&&team(q.idx)!==team(idx));
  const oppMin=opps.length?Math.min(...opps.map(q=>q.hand.length)):99;
  const nxt=nextActive(idx), nxtIsOpp=team(nxt)!==team(idx);

  // 队友正压着这墩 → 配合，不抢自家人(除非能一手走完)
  if(req && lastPlay.player!==idx && team(lastPlay.player)===team(idx)){
    const out=goOut(beats); if(out) return out;
    // 下家对手剩的张数正好够一手压过队友后走人: 用同型最大的普通牌顶住
    if(P.block && nxtIsOpp && req.category==='normal' && players[nxt].hand.length===req.len){
      const block=beats.filter(c=>c.desc.category==='normal'&&!c.breaksBomb)
        .sort((a,b)=>b.desc.value-a.desc.value||a.wd-b.wd)[0];
      if(block) return block;
    }
    return null;
  }

  const U0=handUnits(hand,lvl);
  if(!req){                                       // 自由出牌
    let pool=beats.filter(c=>c.desc.category==='normal'&&!c.breaksBomb);
    if(!pool.length) pool=beats.filter(c=>c.desc.category==='normal');
    if(!pool.length) pool=beats;
    const out=goOut(pool); if(out) return out;
    // 出完后剩下的牌最好拆(手数最少); 同样好拆时省百搭、先出张数多的牌型, 再出小的
    // (默认权重下打分顺序与"手数 → 百搭 → 张数 → 点数"逐项比较完全一致)
    const score=c=>c.after + P.lWild*c.wd - P.lLen*c.cards.length + P.lVal*c.desc.value + (c.desc.value>=15?P.lHigh:0);
    pool.forEach(c=>{ c.after=unitsAfter(c.cards,hand,lvl); c.score=score(c); });
    pool.sort((a,b)=>a.score-b.score);
    return pool[0];
  }

  // 压对手: 优先不拆炸、不打乱手牌结构, 用最小的牌压
  const norm=beats.filter(c=>c.desc.category==='normal');
  const nb=norm.filter(c=>!c.breaksBomb); let pool=nb.length?nb:norm;
  if(pool.length){
    const out=goOut(pool); if(out) return out;
    pool.sort((a,b)=>a.desc.value-b.desc.value || a.wd-b.wd || a.bk-b.bk || a.cards.length-b.cards.length);
    pool.forEach(c=>c.after=unitsAfter(c.cards,hand,lvl));
    const clean=pool.filter(c=>c.after<=U0-1+P.cleanSlack);   // 压完手数正好少一手 = 没拆坏结构
    if(clean.length) return clean[0];
    if(oppMin>P.passAboveOpp) return null;
    pool.sort((a,b)=>a.after-b.after || a.desc.value-b.desc.value);
    return pool[0];
  }
  // 只能动炸弹
  const bombs=beats.filter(c=>c.desc.category==='bomb').sort((a,b)=>a.desc.strength-b.desc.strength);
  if(bombs.length){
    if(oppMin<=P.bombOppMin || hand.length<=bombs[0].cards.length) return bombs[0];
    if(!mate.finished && mate.hand.length<=P.bombMateMax) return bombs[0];   // 队友快走完时抢牌权送牌
    if(P.bombUnits>=0 && unitsAfter(bombs[0].cards,hand,lvl)<=P.bombUnits) return bombs[0];
  }
  return null;
}


if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    bombCardIds, breakage, shapeCounts, baseUnits, shapeUnits, handUnits, unitsAfter, aiMove
  };
}
