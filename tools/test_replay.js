'use strict';
/* 牌局记录与回看: 用联机内核打完整局, 记录必须能一步步重放到同样的结局, 且局中绝不外泄。 */
const { RoomManager } = require('../server/room.js');
const { AIHost } = require('../server/ai-host.js');
const { seededShuffle } = require('../server/engine.js');
const { GuandanEngine } = require('../server/engine.js');
const { ShengjiEngine } = require('../server/shengji-engine.js');
const Replay = require('../replay.js');
let pass = 0, fail = 0;
const check = (n, ok, d) => { if (ok) pass++; else { fail++; console.error('✗ ' + n + (d !== undefined ? ' — ' + d : '')); } };
const ai = new AIHost();
const count = f => f.hands.reduce((s, h) => s + h.length, 0);

/* 一名真人(按提示出牌, 偶尔故意不照做) + 三个电脑, 打 n 局 */
function playRoom(game, seed, n) {
    const mgr = new RoomManager({ ai }), got = [];
    const { room } = mgr.create({ game });
    const opt = { shuffle: seededShuffle(seed), instantDeal: true };
    room.engine = game === 'shengji' ? new ShengjiEngine(opt) : new GuandanEngine(opt);
    room.engine.isHuman = s => room.isHumanOnline(s);
    const me = room.join('真人'), out = [];
    room.send = (s, m) => { if (m.type === 'record') out.push(m.record); if (m.type === 'hint') room._hint = m; };
    room.start(me.token);
    let guard = 0, turns = 0;
    while (got.length < n && guard++ < 4000) {
        const d = room.engine.deal;
        if (d.phase === 'over') {
            const leads = [], end = room.engine.viewFor(0);
            room.record(me.token); got.push({ rec: JSON.parse(JSON.stringify(out.pop())), end, leads });
            if (room.engine.matchOver) break;
            room.nextDeal(me.token); continue;
        }
        if (turns++ === 5) { room.record(me.token); got.mid = out.pop(); got.direct = room.engine.record(); }
        if (d.phase === 'declare' || d.phase === 'dealing') { if (game === 'shengji') { room.engine.finishDeclare(); room.autoDrive(); } continue; }
        if (d.phase === 'return') { room.submitReturn(me.token, room.engine.returnCandidates(0)[0].id); continue; }
        room.hint(me.token);
        const h = room._hint;
        if (d.phase === 'bury') { room.bury(me.token, h.cards); continue; }
        const pick = game === 'guandan' && turns % 3 === 0 && h.options.length > 1 ? h.options[1] : h.cards;
        if (!(game === 'guandan' && h.pass && turns % 2) && pick.length && room.play(me.token, pick).ok) continue;
        if (game !== 'guandan' || !room.pass(me.token).ok) break;
    }
    mgr.destroy(room.code);
    return got;
}

for (const game of ['guandan', 'shengji']) {
    let diffs = 0, humans = 0;
    for (const seed of [3, 17, 99]) {
        const got = playRoom(game, seed, 3), tag = `${game}#${seed}`;
        check(`${tag} 打完 3 局`, got.length === 3, got.length);
        check(`${tag} 第一局打到一半时要不到记录`, got.mid === null && got.direct === null);
        got.forEach(({ rec, end }, i) => {
            const t = `${tag}.${i}`;
            check(`${t} 格式认得`, Replay.normalize(rec).length === 1 && rec.me === 0 && rec.names[0] === '真人' && rec.names[1] === null);
            let f;
            try { f = Replay.build(rec, s => 'P' + s); } catch (e) { check(`${t} 可重放`, false, e.message); return; }
            check(`${t} 开局 ${game === 'guandan' ? 108 : 100} 张`, count(f[0]) === (game === 'guandan' ? 108 : 100));
            const last = f[f.length - 1];
            check(`${t} 终局手牌数与内核一致`, last.hands.map(h => h.length).join() === (end.players ? end.players.map(p => p.count) : end.counts || [0, 0, 0, 0]).join());
            check(`${t} 有结局帧`, last.kind === 'end');
            const moves = f.filter(x => x.kind === 'move');
            check(`${t} 每手一帧`, moves.length === rec.moves.filter(m => !m.throwFailed).length);
            check(`${t} 领出的人不会"不出"`, moves.filter(m => m.lead).every(m => m.table[m.seat] !== 'pass' && m.table.filter(Boolean).length === 1));
            check(`${t} 真人动作都带标记`, rec.moves.filter(m => !m.throwFailed && m.seat === 0 && (m.pass || (m.play || m.cards).length)).every(m => m.human && m.ai !== undefined));
            check(`${t} 电脑动作不带标记`, rec.moves.filter(m => m.seat !== 0).every(m => !m.human && m.ai === undefined));
            if (game === 'shengji') {
                check(`${t} 闲家得分与内核一致`, moves[moves.length - 1].points === end.result.basePoints, moves[moves.length - 1].points + '/' + end.result.basePoints);
                check(`${t} 每墩四家`, moves.filter(m => m.lead).length * 4 === moves.length);
            } else check(`${t} 名次一致`, rec.result.order.join() === end.result.order.join());
            humans += moves.filter(m => m.human).length; diffs += moves.filter(m => m.diff).length;
        });
    }
    check(`${game} 有真人动作`, humans > 30, humans);
    check(`${game} 分歧标记`, game === 'guandan' ? diffs > 0 && diffs < humans : diffs === 0, diffs + '/' + humans);
}
// 导入: 坏文件不能崩, 合集和反馈文件都认
{
    const rec = playRoom('guandan', 5, 1)[0].rec;
    check('合集可导入', Replay.normalize({ kind: 'deals', deals: [rec, { x: 1 }, rec] }).length === 2);
    const fb = Replay.normalize({ game: 'guandan', format: 1, note: '不该拆', log: rec });
    check('⚑ 反馈文件可导入', fb.length === 1 && fb[0].reportNote === '不该拆');
    check('不认识的内容返回空', [null, 1, 'x', {}, [], { game: 'guandan', moves: [] }, { ...rec, dealt: [['<b>'], [], [], []] }, { ...rec, moves: [{ seat: 9 }] }].every(x => Replay.normalize(x).length === 0));
    let threw = false; try { Replay.build({ ...rec, handsAtPlay: [[], [], [], []], moves: rec.moves }); } catch { threw = true; }
    check('牌对不上时明确报错', threw);
}
console.log(`牌局记录测试: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
