'use strict';
/* 游戏房间 —— 包裹权威内核(掼蛋 GuandanEngine / 升级 ShengjiEngine),
   管理 4 座位、身份、准备、断线重连、AI 托管与广播。
   纯逻辑, 不碰 WebSocket: 上层(index.js)把消息转给房间, 房间用 send(seat,msg) 回调推送。
   客户端按座位脱敏: 只发 viewFor(seat), 看不到别人手牌。 */
const crypto = require('crypto');
const { GuandanEngine } = require('./engine.js');
const { ShengjiEngine } = require('./shengji-engine.js');
const { AIHost } = require('./ai-host.js');

const NAMES = ['东', '南', '西', '北'];
const TOKEN_BYTES = 24;

function newToken() {
    return crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}

/* 一个房间 = 一场掼蛋(match)。seats[i] = {token, name, connected, ready} 或 null(空位/AI)。 */
class Room {
    constructor(code, opt = {}) {
        this.code = code;
        this.game = opt.game === 'shengji' ? 'shengji' : 'guandan';
        this.engine = this.game === 'shengji' ? new ShengjiEngine() : new GuandanEngine();
        this.ai = opt.ai || new AIHost();
        this.send = opt.send || (() => {});       // (seat, msg) => void, 由上层注入
        this.onEvent = opt.onEvent || (() => {}); // (evt) => void, 房间生命周期事件(日志/清理)
        this.seats = [null, null, null, null];
        this.tokens = new Map();                  // token -> seat
        this.started = false;
        this.createdAt = Date.now();
        // 升级: 逐张发牌推送 + 抢主窗口定时收官后继续 AI 托管
        if (this.game === 'shengji') {
            this.engine.onDealStep = () => { if (this.started) this.pushAll(); };
            this.engine.onFinishDeclare = () => { if (this.started) this.autoDrive(); };
        }
    }

    /* ---------- 座位与身份 ---------- */
    join(name, reconnectToken) {
        // 断线重连: token 命中原座位, 恢复连接, 不占新位
        if (reconnectToken && this.tokens.has(reconnectToken)) {
            const seat = this.tokens.get(reconnectToken);
            this.seats[seat].connected = true;
            this.seats[seat].name = name || this.seats[seat].name;
            this.pushAll();
            return { ok: true, seat, token: reconnectToken, reconnected: true };
        }
        const seat = this.seats.findIndex(s => s === null);
        if (seat < 0) return { ok: false, error: '房间已满' };
        const token = newToken();
        this.seats[seat] = { token, name: name || NAMES[seat], connected: true, ready: false };
        this.tokens.set(token, seat);
        this.onEvent({ type: 'join', room: this.code, seat, name: this.seats[seat].name });
        this.pushAll();
        return { ok: true, seat, token };
    }

    leave(token) {
        const seat = this.tokens.get(token);
        if (seat === undefined) return { ok: false, error: '不在房间中' };
        this.seats[seat] = null;
        this.tokens.delete(token);
        this.onEvent({ type: 'leave', room: this.code, seat });
        this.pushAll();
        // 牌局中离开和断线一样需要立即托管。否则如果当前回合属于
        // 这个座位, 其他在线玩家会永远等不到下一次 state。
        if (this.started) this.autoDrive();
        return { ok: true };
    }

    disconnect(token) {
        const seat = this.tokens.get(token);
        if (seat === undefined || !this.seats[seat]) return;
        this.seats[seat].connected = false;
        this.onEvent({ type: 'disconnect', room: this.code, seat });
        this.pushAll();
    }

    seatOf(token) {
        const s = this.tokens.get(token);
        return s === undefined ? -1 : s;
    }

    occupancy() {
        return this.seats.map(s => s ? { name: s.name, connected: s.connected, ready: s.ready } : null);
    }

    /* ---------- 准备与开局 ---------- */
    ready(token, val = true) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        if (this.started) return { ok: false, error: '牌局已开始' };
        this.seats[seat].ready = !!val;
        this.pushAll();
        return { ok: true };
    }

    /* 是否四席坐满且都准备。空位由 AI 托管, 但开局需至少一名真人, 且所有真人已准备。 */
    canStart() {
        const humans = this.seats.filter(s => s);
        if (!humans.length) return false;
        return humans.every(s => s.ready);
    }

    start() {
        if (this.started) return { ok: false, error: '牌局已开始' };
        if (!this.canStart()) return { ok: false, error: '还有玩家未准备' };
        this.started = true;
        this.engine.isHuman = seat => !!(this.seats[seat] && this.seats[seat].connected);
        this.engine.resetMatch();
        this.engine.startDeal();
        this.onEvent({ type: 'start', room: this.code });
        this.pushAll();
        this.autoDrive();
        return { ok: true };
    }

    /* ---------- 意图入口(客户端只能发意图, 服务端判定) ---------- */
    play(token, cardIds) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.play(seat, cardIds);
        // 真人动作后必须继续托管: 否则轮次停在下一个空位/AI 座位, 全桌静止。
        if (r.ok) this.autoDrive();
        else this.pushSeat(seat);
        return r;
    }

    pass(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.pass(seat);
        if (r.ok) this.autoDrive();
        else this.pushSeat(seat);
        return r;
    }

    submitReturn(token, cardId) {
        if (this.game === 'shengji') return { ok: false, error: '升级没有还贡' };
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.submitReturn(seat, cardId);
        if (r.ok) this.autoDrive();
        else this.pushSeat(seat);
        return r;
    }

    /* ---------- 升级专有意图 ---------- */
    declare(token, suit, strength) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有叫主' };
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.declare(seat, suit, strength);
        if (r.ok) { this.pushAll(); this.autoDrive(); }
        else this.pushSeat(seat);
        return r;
    }

    confirmDeclare(token) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有叫主' };
        if (this.seatOf(token) < 0) return { ok: false, error: '不在房间中' };
        // 内核 confirmDeclare 会触发 onFinishDeclare -> autoDrive, 这里不重复托管
        const r = this.engine.confirmDeclare();
        if (!r.ok) this.pushSeat(this.seatOf(token));
        return r;
    }

    skipDeal(token) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有发牌阶段' };
        if (this.seatOf(token) < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.skipDeal();
        if (r.ok) this.autoDrive();
        else this.pushSeat(this.seatOf(token));
        return r;
    }

    hint(token) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有升级提示' };
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        this.send(seat, { type: 'hint', cards: this.engine.hint(seat) });
        return { ok: true };
    }

    bury(token, cardIds) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有埋底' };
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.bury(seat, cardIds);
        if (r.ok) { this.pushAll(); this.autoDrive(); }
        else this.pushSeat(seat);
        return r;
    }

    nextDeal(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        if (this.engine.deal.phase !== 'over') return { ok: false, error: '本局尚未结束' };
        if (this.engine.matchOver) return { ok: false, error: '本场已结束' };
        this.engine.nextDeal();
        this.onEvent({ type: 'nextDeal', room: this.code });
        this.pushAll();
        this.autoDrive();
        return { ok: true };
    }

    /* ---------- 自动推进: 空位/掉线座位由 AI 托管, 直到轮到在线真人 ---------- */
    autoDrive() {
        // 升级内核自带托管推进(规则/AI 同源), 房间只负责收尾广播
        if (this.game === 'shengji') {
            this.engine.autoDrive(seat => this.isHumanOnline(seat));
            this.afterAction();
            return;
        }
        let guard = 0;
        while (guard++ < 400) {
            const d = this.engine.deal;
            if (!d || d.phase === 'over') break;

            // 还贡阶段: 等真人提交; 非真人则由 AI 选一张合法还贡牌
            if (d.phase === 'return') {
                if (!d.returnMode) break;
                const holder = d.returnMode.receiver;
                if (this.isHumanOnline(holder)) break;
                const cand = this.engine.returnCandidates(holder)[0];
                if (!cand) break;
                const r = this.engine.submitReturn(holder, cand.id);
                if (!r.ok) break;
                continue;
            }

            // 出牌阶段: 轮到的人离线 -> AI 托管
            const seat = d.currentPlayer;
            if (this.isHumanOnline(seat)) break;
            const mv = this.ai.decide(this.engine, seat);
            const r = mv && mv.cards && mv.cards.length
                ? this.engine.play(seat, mv.cards.map(c => c.id))
                : this.engine.pass(seat);
            if (!r.ok) break; // 防御: 托管决策异常时停下, 避免死循环
            if (d.phase === 'over') break;
        }
        this.afterAction();
    }

    isHumanOnline(seat) {
        return !!(this.seats[seat] && this.seats[seat].connected);
    }

    afterAction() {
        const d = this.engine.deal;
        if (d && d.phase === 'over' && this.engine.matchOver) {
            this.onEvent({ type: 'matchOver', room: this.code, winner: this.engine.winner });
        }
        this.pushAll();
    }

    /* ---------- 脱敏推送: 每个座位只拿自己的视图 ---------- */
    pushSeat(seat) {
        if (!this.seats[seat] || !this.seats[seat].connected) return;
        this.send(seat, { type: 'state', view: this.engine.viewFor(seat), seats: this.occupancy() });
    }

    pushAll() {
        for (let seat = 0; seat < 4; seat++) this.pushSeat(seat);
    }

    /* 掉线托管兜底: 连接断开时, 若正轮到该座位, 推进 AI。 */
    onDisconnect(token) {
        this.disconnect(token);
        if (this.started) this.autoDrive();
    }

    summary() {
        return {
            code: this.code,
            game: this.game,
            started: this.started,
            seats: this.occupancy(),
            phase: this.engine.deal ? this.engine.deal.phase : 'none'
        };
    }
}

/* 房间管理: 生成房号, 创建/查询/销毁。 */
class RoomManager {
    constructor(opt = {}) {
        this.rooms = new Map();
        this.ai = opt.ai || new AIHost();
    }

    code() {
        // 4 位无歧义大写字母数字, 避开 0/O/1/I
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        for (;;) {
            const bytes = crypto.randomBytes(4);
            const c = Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
            if (!this.rooms.has(c)) return c;
        }
    }

    create(opt = {}) {
        const code = opt.code || this.code();
        if (this.rooms.has(code)) return { ok: false, error: '房号已存在' };
        const room = new Room(code, { ai: this.ai, ...opt });
        this.rooms.set(code, room);
        room.onEvent = evt => {
            if (opt.onEvent) opt.onEvent(evt);
            if (evt.type === 'matchOver') {
                // 对局结束的房间延时回收, 给客户端看结算的时间
                setTimeout(() => {
                    if (this.rooms.get(code) === room && !room.seats.some(s => s && s.connected)) {
                        room.engine.dispose?.();   // 停掉发牌/抢主定时器, 避免房间回收后空转
                        this.rooms.delete(code);
                    }
                }, 10 * 60 * 1000).unref?.();
            }
        };
        return { ok: true, room, code };
    }

    get(code) {
        return this.rooms.get(String(code || '').toUpperCase()) || null;
    }

    destroy(code) {
        const key = String(code || '').toUpperCase();
        this.rooms.get(key)?.engine.dispose?.();
        return this.rooms.delete(key);
    }

    count() {
        return this.rooms.size;
    }
}

module.exports = { Room, RoomManager, newToken, NAMES };
