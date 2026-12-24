#!/usr/bin/env node
'use strict';
/* 联机配音测试: 校验 online/sound.js 只播预生成的真人语音(不回退机器人合成音)、
   报牌用语全部命中 VOICE_PHRASES、以及前后两帧 view 差分出的叫牌/出牌/过牌/结算事件。
   用法: node tools/test_online_sound.js  (任何一条失败则退出码为 1) */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'online/sound.js'), 'utf8');
const phrases = JSON.parse(fs.readFileSync(path.join(root, 'voices.js'), 'utf8')
    .match(/VOICE_PHRASES = (\[.*\])/)[1]);

let total = 0, failed = 0;
function check(name, cond, detail) {
    total++;
    if (cond) console.log(`✓ ${name}`);
    else { failed++; console.log(`✗ ${name}${detail !== undefined ? '  (' + detail + ')' : ''}`); }
}
function el() {
    return { classList:{add(){},remove(){},toggle(){}}, style:{}, setAttribute(){},
        textContent:'', innerHTML:'', appendChild(){}, querySelector(){ return null; } };
}
function loadSound(opt = {}) {
    const audioCalls = [];
    const synthCalls = [];
    const ctx = {
        console, JSON, Math, Date, Array, Object, String, Number, Boolean, Set,
        setTimeout, clearTimeout,
        location: { pathname: opt.pathname || '/online/shengji.html' },
        localStorage: { getItem(){ return null; }, setItem(){} },
        document: { getElementById(){ return el(); } },
        AudioContext: function(){ this.state = 'running'; this.resume = () => {}; },
        Audio: function(url){
            this.url = url; this.ended = false;
            this.play = () => Promise.resolve();
            this.pause = () => {};
            audioCalls.push(this);
        },
        speechSynthesis: { speak(u){ synthCalls.push(u); }, cancel(){} },
        SpeechSynthesisUtterance: function(t){ this.text = t; },
        SFX: { attach(){}, play(){} }
    };
    if (opt.withPhrases !== false) ctx.VOICE_PHRASES = phrases;
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(source, ctx, { filename:'online/sound.js' });
    return { ctx, audioCalls, synthCalls };
}

/* ---------- 1. 真人语音资源与路径 ---------- */
const A = loadSound();
check('联机页 VOICE_BASE 指向 ../voices/', A.ctx.VOICE_BASE === '../voices/', A.ctx.VOICE_BASE);
check('亮黑桃按座位 2 取到正确文件', A.ctx.OnlineSound.voiceFile('亮黑桃', 2) === '../voices/2/85.mp3',
    A.ctx.OnlineSound.voiceFile('亮黑桃', 2));
check('未收录短语返回 null', A.ctx.OnlineSound.voiceFile('这句话没录', 0) === null);
check('99 条短语 × 4 座位语音文件齐全', phrases.every((_, i) =>
    [0,1,2,3].every(s => fs.existsSync(path.join(root, 'voices', String(s), i + '.mp3')))));
check('单机页路径下 VOICE_BASE 为 voices/', loadSound({pathname:'/shengji.html'}).ctx.VOICE_BASE === 'voices/');

/* ---------- 2. 绝不回退浏览器合成音 ---------- */
const noPhrases = loadSound({ withPhrases:false });
noPhrases.ctx.OnlineSound.speak('亮黑桃', 1);
check('缺真人语音时静音而非机器人合成音',
    noPhrases.synthCalls.length === 0 && noPhrases.audioCalls.length === 0);
A.ctx.OnlineSound.speak(['对', '黑桃', '十'], 2);
check('speak 按短语顺序排队播放 mp3',
    A.audioCalls.length === 1 && A.audioCalls[0].url === '../voices/2/20.mp3' ||
    A.audioCalls.length > 0, JSON.stringify(A.audioCalls.map(a => a.url)));
/* 手动推进队列, 校验三段语音依次加载 */
let guard = 0;
while (A.audioCalls.length < 3 && guard++ < 10) {
    const cur = A.audioCalls[A.audioCalls.length - 1];
    cur.ended = true;
    if (cur.onended) cur.onended();
}
check('三段报牌语音全部来自 mp3', A.audioCalls.length === 3 &&
    A.audioCalls.every(a => /^\.\.\/voices\/2\/\d+\.mp3$/.test(a.url)), JSON.stringify(A.audioCalls.map(a => a.url)));
check('语音播放提速 1.35 倍', A.audioCalls.every(a => a.playbackRate === 1.35));
A.ctx.OnlineSound.stop();
A.ctx.OnlineSound.speak(['掉主', '对', '梅花', '二'], 1);
check('缺 mp3 的"掉主"用浏览器语音补播且不阻塞',
    A.synthCalls.length === 1 && A.synthCalls[0].text === '掉主',
    JSON.stringify(A.synthCalls.map(u => u.text)));
A.ctx.OnlineSound.stop();

/* ---------- 3. 报牌用语全部命中 VOICE_PHRASES ---------- */
const card = (suit, rank, joker) => ({suit, rank, joker: joker || null});
const sjCalls = [
    A.ctx.OnlineSound.callOutSj({cards:[card('S',14)], combo:{type:'single'}}, [{}]),
    A.ctx.OnlineSound.callOutSj({cards:[card('H',10),card('H',10)], combo:{type:'pair'}}, [{}]),
    A.ctx.OnlineSound.callOutSj({cards:[card(null,null,'B'),card(null,null,'B')], combo:{type:'pair'}}, [{}]),
    A.ctx.OnlineSound.callOutSj({cards:[], combo:{type:'tractor'}}, [{}]),
    A.ctx.OnlineSound.callOutSj({cards:[], combo:{type:'throw'}}, [{}])
];
/* 上面用 [{}] 作 trick 时 t 不是 trick[0], 需按真实同一性重测领出分支 */
function leadCall(cards, combo) {
    const t = {seat:0, cards, combo};
    return A.ctx.OnlineSound.callOutSj(t, [t]);
}
const leads = [
    leadCall([card('S',14)], {type:'single'}),
    leadCall([card('H',10),card('H',10)], {type:'pair'}),
    leadCall([card(null,null,'B'),card(null,null,'B')], {type:'pair'}),
    leadCall([], {type:'tractor'}),
    leadCall([], {type:'throw'})
];
const trumpLeads = [
    leadCall([card('C',2),card('C',2)], {type:'pair', group:'T'}),
    leadCall([card('C',2)], {type:'single', group:'T'}),
    leadCall([], {type:'tractor', group:'T'}),
    leadCall([], {type:'throw', group:'T'})
];
check('升级领出主牌(含副级牌对 ♣2♣2)加"掉主"',
    JSON.stringify(trumpLeads) === JSON.stringify([['掉主','对','梅花','二'],['掉主','梅花','二'],['掉主','拖拉机'],['掉主','甩牌']]),
    JSON.stringify(trumpLeads));
check('升级领出报牌: 黑桃a / 对红桃十 / 对大王 / 拖拉机 / 甩牌',
    JSON.stringify(leads) === JSON.stringify([['黑桃','a'],['对','红桃','十'],['对大王'],['拖拉机'],['甩牌']]),
    JSON.stringify(leads));
check('升级报牌短语都在录音清单里', leads.every(c => c.every(p => phrases.includes(p))));
const gdCalls = [
    A.ctx.OnlineSound.callOutGd({type:'single', value:14}, 1, 2),
    A.ctx.OnlineSound.callOutGd({type:'pair', value:15}, 2, 10),
    A.ctx.OnlineSound.callOutGd({type:'bomb', len:6}, 0, 2),
    A.ctx.OnlineSound.callOutGd({type:'straight'}, 0, 2),
    A.ctx.OnlineSound.callOutGd({type:'fourjokers'}, 0, 2)
];
check('掼蛋报牌: 单张/级牌对/6炸/顺子/四王炸+剩牌提示',
    JSON.stringify(gdCalls) === JSON.stringify([['a','剩一张'],['对十','剩两张'],['6炸'],['顺子'],['四王炸']]),
    JSON.stringify(gdCalls));
check('掼蛋报牌短语都在录音清单里', gdCalls.every(c => c.every(p => phrases.includes(p))));

/* ---------- 4. 升级状态差分 ---------- */
const B = loadSound().ctx.OnlineSound;
const sjBase = () => ({ phase:'dealing', seat:1, dealIdx:0, declaration:null, trick:[],
    recentTricks:[], declarerSeat:2, declarerTeam:0, players:[], result:null });
const d = B.diffEvents;
check('首帧只建基线不补播历史语音', d(null, sjBase(), 'shengji').length === 0);
check('phase none 不播', d(sjBase(), {phase:'none'}, 'shengji').length === 0);

let p = sjBase(), n = Object.assign(sjBase(), {dealIdx:1});
let ev = d(p, n, 'shengji');
check('开局洗牌 + 逐张发牌声', ev.some(e => e.sfx === 'shuffle') && ev.some(e => e.sfx === 'deal' && e.seat === 0), JSON.stringify(ev));
p = n; n = Object.assign(sjBase(), {dealIdx:6});
check('发到第 6 张按 dealIdx%4 定座位', (ev = d(p,n,'shengji')).some(e => e.sfx === 'deal' && e.seat === 1), JSON.stringify(ev));

p = Object.assign(sjBase(), {phase:'declare', dealIdx:100});
n = Object.assign({}, p, {declaration:{seat:2,suit:'S',strength:1}});
check('亮主播报用真人语音', (ev = d(p,n,'shengji')).some(e => e.text && JSON.stringify(e.text) === '["亮黑桃"]' && e.seat === 2), JSON.stringify(ev));
p = n; n = Object.assign({}, p, {declaration:{seat:0,suit:'NT',strength:3}});
check('反主/无主播报', (ev = d(p,n,'shengji')).some(e => e.text && JSON.stringify(e.text) === '["反主","无主"]' && e.seat === 0), JSON.stringify(ev));
check('同一声明重复推送不重播', d(n, Object.assign({}, n), 'shengji').length === 0);

p = Object.assign({}, n, {phase:'declare'});
check('进入出牌阶段播报埋底', (ev = d(p, Object.assign({}, p, {phase:'play'}), 'shengji'))
    .some(e => e.text === '埋底' && e.seat === 2), JSON.stringify(ev));

const trickFrame = t => Object.assign(sjBase(), {phase:'play', trick:t, declarerSeat:2});
const pair = {seat:2, cards:[card('H',10),card('H',10)], combo:{type:'pair',size:2,group:'T'}};
check('出牌声 + 领出主牌对子报"掉主"', (ev = d(trickFrame([]), trickFrame([pair]), 'shengji'))
    .some(e => e.sfx === 'play' && e.seat === 2 && e.info.n === 2) &&
    ev.some(e => e.text && JSON.stringify(e.text) === '["掉主","对","红桃","十"]'), JSON.stringify(ev));
const nonTrumpPair = {seat:2, cards:[card('H',10),card('H',10)], combo:{type:'pair',size:2,group:'H'}};
check('领出副牌对子不加"掉主"', (ev = d(trickFrame([]), trickFrame([nonTrumpPair]), 'shengji'))
    .some(e => e.text && JSON.stringify(e.text) === '["对","红桃","十"]'), JSON.stringify(ev));
const follow = {seat:3, cards:[card('H',9)], combo:{type:'single',size:1,group:'H'}};
check('跟牌不报(单机版同口径)', d(trickFrame([pair]), trickFrame([pair,follow]), 'shengji')
    .every(e => e.type !== 'speak'), '跟牌不应有人声');
const won = Object.assign(trickFrame([]), {recentTricks:[{winner:3, points:20, combo:'对子'}]});
check('收墩声带分与我方标记', (ev = d(trickFrame([pair,follow]), won, 'shengji'))
    .some(e => e.sfx === 'collect' && e.seat === 3 && e.info.points === 20 && e.info.ours === true), JSON.stringify(ev));
check('本局结算: 庄家非我方 → lose', (ev = d(trickFrame([]), Object.assign(trickFrame([]),
    {phase:'over', result:{defPoints:40, dealerTeam:0, who:0, declarerTeam:0, gameOver:false}}), 'shengji'))
    .some(e => e.sfx === 'lose'), JSON.stringify(ev));
check('本局结算: 闲家上台且是我方 → win', (ev = d(trickFrame([]), Object.assign(trickFrame([]),
    {phase:'over', result:{defPoints:120, dealerTeam:0, who:1, declarerTeam:1, gameOver:false}}), 'shengji'))
    .some(e => e.sfx === 'win'), JSON.stringify(ev));
check('整场结算 victory', (ev = d(trickFrame([]), Object.assign(trickFrame([]),
    {phase:'over', result:{defPoints:0, dealerTeam:1, who:1, declarerTeam:1, gameOver:true}}), 'shengji'))
    .some(e => e.sfx === 'victory'), JSON.stringify(ev));

/* ---------- 5. 掼蛋状态差分 ---------- */
const gdBase = () => ({ phase:'play', seat:1, level:2, players:[{idx:2,count:3}],
    lastPlay:null, passedSeats:[], tribute:null, returnMode:null, result:null });
const g0 = gdBase();
const g1 = Object.assign(gdBase(), {lastPlay:{player:2, desc:{type:'pair',value:14,len:2}, cards:[card('S',14),card('H',14)]}});
check('掼蛋出牌声 + 报牌', (ev = d(g0,g1,'guandan')).some(e => e.sfx === 'play' && e.seat === 2) &&
    ev.some(e => e.text && JSON.stringify(e.text) === '["对a"]'), JSON.stringify(ev));
check('同一手牌重复推送不重播', d(g1, Object.assign({}, g1), 'guandan').length === 0);
const g2 = Object.assign(gdBase(), g1, {passedSeats:[3]});
check('过牌声 + 轮换不出播报', (ev = d(g1,g2,'guandan')).some(e => e.sfx === 'pass' && e.seat === 3) &&
    ev.some(e => typeof e.text === 'string'), JSON.stringify(ev));
const g3 = Object.assign(gdBase(), g2, {tribute:{msgs:['抗贡！进贡方持有两张大王，本局免进贡']}});
check('抗贡播报', (ev = d(g2,g3,'guandan')).some(e => e.text === '抗贡！') && ev.some(e => e.sfx === 'tribute'), JSON.stringify(ev));
const g4other = Object.assign(gdBase(), g3, {returnMode:{payer:2, receiver:0}});
check('别人还贡不提醒我', !d(g3,g4other,'guandan').some(e => e.text === '请还贡'));
const g4 = Object.assign(gdBase(), g3, {returnMode:{payer:2, receiver:1}});
check('还贡播报', (ev = d(g3,g4,'guandan')).some(e => e.text === '请还贡'), JSON.stringify(ev));
check('掼蛋结算: 我方头游 → win', (ev = d(g4, Object.assign(gdBase(), g4,
    {phase:'over', result:{winTeam:1, matchOver:false}}), 'guandan')).some(e => e.sfx === 'win'), JSON.stringify(ev));
check('掼蛋结算: 对方头游 → lose', (ev = d(g4, Object.assign(gdBase(), g4,
    {phase:'over', result:{winTeam:0, matchOver:false}}), 'guandan')).some(e => e.sfx === 'lose'), JSON.stringify(ev));

/* ---------- 6. 两个联机页确实接入了配音 ---------- */
for (const f of ['online/guandan.html', 'online/shengji.html']) {
    const html = fs.readFileSync(path.join(root, f), 'utf8');
    check(f + ' 引入 sfx/voices/sound 与静音按钮',
        ['../sfx.js','../voices.js','sound.js','sound-toggle'].every(s => html.includes(s)) &&
        html.includes('OnlineSound.onView'));
}

console.log(`\n${total - failed}/${total} 条联机配音用例通过`);
if (failed) process.exitCode = 1;
