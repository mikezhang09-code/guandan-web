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

/* 联机节奏(毫秒)。服务端必须一手一手地推: 如果把三家电脑的动作一口气算完只推最后一帧,
   玩家看到的就是"我出了牌, 电脑都没动"(尤其三家全过、桌面立刻被清空时)。
   grace: 玩家掉线后先等一会儿再由 AI 代打, 手机切后台/网络抖动不至于被抢着出牌。 */
const DEFAULT_PACE = { ai: 900, trick: 1300, tribute: 2500, grace: 15000 };
const STALE_SEAT_MS = 60 * 1000;          // 离线超过这么久的座位可以让给别人(等待室换座 / 牌局中选座)
const ROOM_IDLE_MS = 30 * 60 * 1000;      // 全员离线这么久后回收房间
const RECORDS_MAX = 20;                   // 每个房间保留最近这么多局, 给牌局回看(一局约 10KB)
const NAME_MAX = 12;

/* 昵称来自客户端, 只信任"短的纯文本" */
function cleanName(name, fallback) {
    if (typeof name !== 'string') return fallback;
    const n = Array.from(name.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim()).slice(0, NAME_MAX).join('');
    return n || fallback;
}

/* 一个房间 = 一场掼蛋(match)。seats[i] = {token, name, connected, ready} 或 null(空位/AI)。 */
class Room {
    constructor(code, opt = {}) {
        this.code = code;
        this.game = opt.game === 'shengji' ? 'shengji' : 'guandan';
        /* pace 为空 = 同步模式(测试用): AI 动作一次性算完; 生产由 index.js 传入节奏 */
        this.pace = opt.pace || null;
        const eo = { holdTrick: !!this.pace };
        this.engine = this.game === 'shengji' ? new ShengjiEngine(eo) : new GuandanEngine(eo);
        this.engine.isHuman = seat => this.isHumanOnline(seat);
        this._timer = null;                       // 下一步自动动作
        this.confirmed = new Set();               // 升级抢主窗口: 已点"看好了"的座位
        this._declSig = '';
        this.lastRecord = null;                   // 最近打完的一局(回看 / 下载)
        this.records = [];                        // 本房间打完的牌局, 新的在前, 最多 RECORDS_MAX 局(牌局回看的「本房间」)
        this._recorded = false;
        this.ai = opt.ai || new AIHost();
        this.send = opt.send || (() => {});       // (seat, msg) => void, 由上层注入
        this.onEvent = opt.onEvent || (() => {}); // (evt) => void, 房间生命周期事件(日志/清理)
        this.seats = [null, null, null, null];
        this.tokens = new Map();                  // token -> seat
        this.started = false;
        this.createdAt = Date.now();
        this.hidden = !!opt.hidden;               // 不公开: 不进大厅列表, 只能凭房号/邀请链接加入
        // 升级: 逐张发牌推送 + 抢主窗口定时收官后继续 AI 托管
        if (this.game === 'shengji') {
            this.engine.onDealStep = () => {
                this.confirmed.clear();
                if (this.started) this.pushAll();
            };
            this.engine.onFinishDeclare = () => {
                this.confirmed.clear();
                if (this.started) this.autoDrive();
            };
        }
    }

    /* ---------- 座位与身份 ---------- */
    join(name, reconnectToken, preferredSeat) {
        // 断线重连: token 命中原座位, 恢复连接, 不占新位
        if (reconnectToken) {
            if (!this.tokens.has(reconnectToken)) return { ok: false, code: 'SESSION_EXPIRED', error: '原座位已失效，请重新加入' };
            const seat = this.tokens.get(reconnectToken), s = this.seats[seat];
            s.connected = true;
            s.offlineAt = 0;
            s.name = cleanName(name, s.name);
            this.pushAll();
            this.schedule();      // 取消可能已排好的代打, 或恢复全员离线时暂停的牌局
            return { ok: true, seat, token: reconnectToken, reconnected: true };
        }
        let seat = -1;
        if (preferredSeat !== undefined && preferredSeat !== null) {
            if (!Number.isInteger(preferredSeat) || preferredSeat < 0 || preferredSeat > 3) {
                return { ok: false, error: '无效的座位号' };
            }
            const occ = this.seats[preferredSeat];
            if (occ && !this._stale(occ)) {
                return { ok: false, code: 'SEAT_TAKEN', error: '这个座位已经有人了，请选其他空位' };
            }
            if (occ) this.tokens.delete(occ.token);
            seat = preferredSeat;
        } else {
            seat = this.seats.findIndex(s => s === null);
            if (seat < 0 && !this.started) {
                seat = this.seats.findIndex(s => this._stale(s));
                if (seat >= 0) this.tokens.delete(this.seats[seat].token);
            }
        }
        if (seat < 0) return { ok: false, code: 'ROOM_FULL', error: '房间已满' };
        const token = newToken();
        this.seats[seat] = { token, name: cleanName(name, NAMES[seat]), connected: true, ready: false, offlineAt: 0 };
        this.tokens.set(token, seat);
        this.onEvent({ type: 'join', room: this.code, seat, name: this.seats[seat].name });
        this.pushAll();
        this.schedule();          // 中途入座: 接手原本由 AI 托管的座位
        return { ok: true, seat, token };
    }

    /* 离线太久的座位可以让给别人(等待室里换座, 牌局中选座接替): 掉线 15 秒后已由电脑代打,
       超过 STALE_SEAT_MS 还没回来就视同空位。本人之后带旧 token 回来会拿到 SESSION_EXPIRED, 回大厅重新选座。
       以前牌局中的掉线座位永远给本人留着, 换了设备(或会话丢了)回来连自己原来的座位都选不了。 */
    _stale(s) {
        return !!s && !s.connected && Date.now() - s.offlineAt > STALE_SEAT_MS;
    }

    /* 新人现在能坐的座位数, 与 join 同一口径 */
    freeSeats() {
        return this.seats.filter(s => s === null || this._stale(s)).length;
    }

    leave(token) {
        const seat = this.tokens.get(token);
        if (seat === undefined) return { ok: false, error: '不在房间中' };
        this.seats[seat] = null;
        this.tokens.delete(token);
        this.confirmed.delete(seat);
        this.pushAll();
        // 牌局中离开后这个座位立即由 AI 接手, 否则其他玩家会永远等不到下一手
        if (this.started) { this._checkConfirmed(); this.autoDrive(); }
        this.onEvent({ type: 'leave', room: this.code, seat, empty: !this.seats.some(Boolean) });
        return { ok: true };
    }

    disconnect(token) {
        const seat = this.tokens.get(token);
        if (seat === undefined || !this.seats[seat]) return;
        this.seats[seat].connected = false;
        this.seats[seat].offlineAt = Date.now();
        this.confirmed.delete(seat);
        this.onEvent({ type: 'disconnect', room: this.code, seat });
        this.pushAll();
    }

    seatOf(token) {
        const s = this.tokens.get(token);
        return s === undefined ? -1 : s;
    }

    occupancy() {
        return this.seats.map(s => s ? { name: s.name, connected: s.connected, ready: s.ready, stale: this._stale(s) } : null);
    }

    /* ---------- 准备与开局 ---------- */
    /* 开局前允许玩家自由换座(0=东, 1=南, 2=西, 3=北; 0/2 一队, 1/3 一队) */
    sit(token, targetSeat) {
        const from = this.seatOf(token);
        if (from < 0) return { ok: false, error: '不在房间中' };
        if (this.started) return { ok: false, error: '牌局已开始，不能换座' };
        if (!Number.isInteger(targetSeat) || targetSeat < 0 || targetSeat > 3) {
            return { ok: false, error: '无效的座位号' };
        }
        if (targetSeat === from) return { ok: true, seat: from };
        const occupant = this.seats[targetSeat];
        if (occupant && !this._stale(occupant)) {
            return { ok: false, error: '这个座位已经有人了' };
        }
        if (occupant) this.tokens.delete(occupant.token);
        const me = this.seats[from];
        this.seats[targetSeat] = me;
        this.seats[from] = null;
        this.tokens.set(token, targetSeat);
        this.onEvent({ type: 'sit', room: this.code, from, seat: targetSeat, name: me.name });
        this.pushAll();
        return { ok: true, seat: targetSeat };
    }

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
        // 离线的人不拦开局(开局后按掉线托管), 否则有人关掉页面全桌都开不了
        const humans = this.seats.filter(s => s && s.connected);
        if (!humans.length) return false;
        return humans.every(s => s.ready);
    }

    /* 点「开始」的人视为已准备(token 可省略) */
    start(token) {
        if (this.started) return { ok: false, error: '牌局已开始' };
        const seat = token === undefined ? -1 : this.seatOf(token);
        if (seat >= 0) this.seats[seat].ready = true;
        if (!this.canStart()) { this.pushAll(); return { ok: false, error: '还有玩家未准备' }; }
        this.started = true;
        this.engine.resetMatch();
        this.engine.startDeal();
        this.onEvent({ type: 'start', room: this.code });
        this.autoDrive();
        return { ok: true };
    }

    /* ---------- 意图入口(客户端只能发意图, 服务端判定) ---------- */
    play(token, cardIds) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.play(seat, cardIds, this._humanMeta(seat));
        // 真人动作后必须继续托管: 否则轮次停在下一个空位/AI 座位, 全桌静止。
        if (r.ok) this.autoDrive();
        else this.pushSeat(seat);
        return r;
    }

    /* 真人动作的记录附注: 掼蛋在这里算 AI 建议, 升级由内核自己算 */
    _humanMeta(seat) {
        if (this.game === 'shengji') return true;
        const d = this.engine.deal;
        if (!d || d.phase !== 'play' || d.currentPlayer !== seat) return undefined;   // 反正会被内核拒绝
        return { human: true, ai: this.ai.suggestion(this.engine, seat) };
    }

    /* 最近打完的一局的完整记录(四家手牌、每一手); 正在打的这局绝不给 */
    record(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        this.send(seat, { type: 'record', record: this.lastRecord ? { ...this.lastRecord, me: seat } : null });
        return { ok: true };
    }

    /* 本房间保留的牌局(都已打完), 给牌局回看列表; me 换成请求者的座位 */
    recordList(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        this.send(seat, { type: 'records', records: this.records.map(r => ({ ...r, me: seat })) });
        return { ok: true };
    }

    _keepRecord() {
        const d = this.engine.deal;
        if (!d || d.phase !== 'over') { this._recorded = false; return; }
        if (this._recorded) return;
        this._recorded = true;
        const rec = this.engine.record();
        if (rec) this.lastRecord = {
            ...rec, id: `${this.game}-${this.code}-${Date.parse(rec.startedAt)}`, format: 2, endedAt: new Date().toISOString(), source: '联机',
            names: this.seats.map(s => s ? s.name : null), aiParams: this.game === 'guandan' ? this.ai.params : undefined
        };
        if (this.lastRecord) this.records = [this.lastRecord, ...this.records.filter(r => r.id !== this.lastRecord.id)].slice(0, RECORDS_MAX);
    }

    pass(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.pass(seat, this._humanMeta(seat));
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
        if (r.ok) {
            this.confirmed.clear();      // 主变了, 大家重新看牌
            this.autoDrive();
        } else this.pushSeat(seat);
        return r;
    }

    confirmDeclare(token) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有叫主' };
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        if (this.engine.deal.phase !== 'declare') { this.pushSeat(seat); return { ok: false, error: '当前不是抢主窗口' }; }
        // 所有在线真人都点了「看好了」才提前收官, 一个人不能掐掉别人的反主时间
        this.confirmed.add(seat);
        if (!this._checkConfirmed()) this.pushAll();
        return { ok: true };
    }

    _checkConfirmed() {
        if (this.game !== 'shengji' || this.engine.deal.phase !== 'declare' || !this.confirmed.size) return false;
        for (let s = 0; s < 4; s++) if (this.isHumanOnline(s) && !this.confirmed.has(s)) return false;
        return this.engine.confirmDeclare().ok;   // 触发 onFinishDeclare -> autoDrive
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
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        if (!this.started) return { ok: false, error: '牌局尚未开始' };
        if (this.game === 'shengji') { this.send(seat, { type: 'hint', cards: this.engine.hint(seat) }); return { ok: true }; }
        const h = this.ai.hints(this.engine, seat);
        this.send(seat, { type: 'hint', cards: h.options[0] || [], options: h.options, pass: h.pass });
        return { ok: true };
    }

    bury(token, cardIds) {
        if (this.game !== 'shengji') return { ok: false, error: '掼蛋没有埋底' };
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        const r = this.engine.bury(seat, cardIds);
        if (r.ok) this.autoDrive();
        else this.pushSeat(seat);
        return r;
    }

    nextDeal(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        if (!this.engine.deal || this.engine.deal.phase !== 'over') return { ok: false, error: '本局尚未结束' };
        if (this.engine.matchOver) return { ok: false, error: '本场已结束' };
        this.engine.nextDeal();
        this.onEvent({ type: 'nextDeal', room: this.code });
        this.autoDrive();
        return { ok: true };
    }

    resetMatch(token) {
        const seat = this.seatOf(token);
        if (seat < 0) return { ok: false, error: '不在房间中' };
        if (!this.started) return { ok: false, error: '牌局尚未开始' };
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
        this.confirmed.clear();
        this._recorded = false;
        this._matchOverSent = false;
        this._declSig = '';
        this.engine.resetMatch();
        this.engine.isHuman = s => this.isHumanOnline(s);
        this.engine.startDeal();
        for (let s = 0; s < 4; s++) {
            if (this.seats[s] && this.seats[s].connected) this.send(s, { type: 'reset', by: seat });
        }
        this.onEvent({ type: 'resetMatch', room: this.code, seat });
        this.autoDrive();
        return { ok: true };
    }

    /* ---------- 自动推进: 空位/掉线座位由 AI 托管, 直到轮到在线真人 ---------- */
    /* 任何改变局面的动作之后都走这里: 先把当前局面推给全桌, 再安排下一步自动动作。 */
    autoDrive() {
        if (this.game === 'shengji') this.engine.autoDeclare();
        if (!this.pace) {
            let guard = 0;
            while (guard++ < 2000 && this.step()) { /* 同步模式: 一口气推进 */ }
            this.afterAction();
            return;
        }
        this.afterAction();
        this.schedule();
    }

    /* 推进恰好一步(收墩 / AI 还贡 / AI 埋底 / AI 出一手); 该真人动作或本局已结束时返回 false。 */
    step() {
        const e = this.engine, d = e.deal;
        if (!this.started || !d) return false;
        if (this.game === 'shengji') return e.step();
        if (d.trickDone) return e.finishTrick();
        const seat = this.waitingSeat();
        if (seat < 0 || this.isHumanOnline(seat)) return false;
        if (d.phase === 'return') {
            const c = e.autoReturnCard(seat);
            return !!c && e.submitReturn(seat, c.id).ok;
        }
        let mv = null;
        try { mv = this.ai.decide(e, seat); }
        catch (err) { console.error(`[room ${this.code}] AI 决策异常, 改用兜底出法:`, err && err.stack || err); }
        if (mv && mv.cards && mv.cards.length && e.play(seat, mv.cards.map(c => c.id)).ok) return true;
        if (e.pass(seat).ok) return true;
        // 领出不能"不出", AI 又没给出合法牌: 出最小单张, 绝不让全桌静止
        const hand = d.players[seat].hand;
        return !!hand.length && e.play(seat, [hand[hand.length - 1].id]).ok;
    }

    /* 当前在等哪个座位动作; 没有(发牌/收墩停留/已结束)则 -1 */
    waitingSeat() {
        const d = this.engine.deal;
        if (!d || d.trickDone) return -1;
        if (d.phase === 'return') return d.returnMode ? d.returnMode.receiver : -1;
        if (d.phase === 'play' || d.phase === 'bury') return d.currentPlayer;
        return -1;
    }

    /* 距离下一步自动动作的毫秒数; null = 不需要(等真人 / 已结束 / 全员离线则暂停牌局) */
    _nextDelay() {
        const d = this.engine.deal, p = this.pace;
        if (!this.started || !d || !this.seats.some(s => s && s.connected)) return null;
        if (d.trickDone) return p.trick;
        const seat = this.waitingSeat();
        if (seat < 0 || this.isHumanOnline(seat)) return null;
        const s = this.seats[seat];
        if (s) return Math.max(p.ai, p.grace - (Date.now() - s.offlineAt)); // 掉线宽限
        if (this.game === 'guandan' && d.tribute && !d.playedCards.length) return p.tribute; // 留时间看进贡
        return p.ai;
    }

    schedule() {
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
        if (!this.pace) return;
        const wait = this._nextDelay();
        if (wait === null) return;
        this._timer = setTimeout(() => {
            this._timer = null;
            // 定时器里的异常会打死整个进程(连带所有房间), 必须兜住
            try { if (this.step()) this.autoDrive(); else this.pushAll(); }
            catch (err) { console.error(`[room ${this.code}] 自动推进失败:`, err && err.stack || err); }
        }, wait);
    }

    dispose() {
        if (this._timer) { clearTimeout(this._timer); this._timer = null; }
        this.started = false;
        this.engine.dispose?.();
    }

    isHumanOnline(seat) {
        return !!(this.seats[seat] && this.seats[seat].connected);
    }

    afterAction() {
        const d = this.engine.deal;
        this._keepRecord();
        if (d && d.phase === 'over' && this.engine.matchOver && !this._matchOverSent) {
            this._matchOverSent = true;
            this.onEvent({ type: 'matchOver', room: this.code, winner: this.engine.winner });
        }
        this.pushAll();
    }

    /* ---------- 脱敏推送: 每个座位只拿自己的视图 ---------- */
    pushSeat(seat) {
        if (!this.seats[seat] || !this.seats[seat].connected) return;
        this.send(seat, { type: 'state', seat, view: this.engine.viewFor(seat), seats: this.occupancy(), confirmed: [...this.confirmed] });
    }

    pushAll() {
        for (let seat = 0; seat < 4; seat++) this.pushSeat(seat);
    }

    /* 掉线托管兜底: 连接断开时, 若正轮到该座位, 推进 AI。 */
    onDisconnect(token) {
        this.disconnect(token);
        if (!this.started) return;
        this._checkConfirmed();          // 没点「看好了」的人掉线了, 剩下的人可能已全部确认
        if (this.pace) this.schedule();  // 宽限期后才代打
        else this.autoDrive();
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
        this.pace = opt.pace || null;
        this.idleMs = opt.idleMs || ROOM_IDLE_MS;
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
        const room = new Room(code, { ai: this.ai, pace: this.pace, ...opt });
        this.rooms.set(code, room);
        room.onEvent = evt => {
            if (opt.onEvent) opt.onEvent(evt);
            if (evt.type === 'leave' && evt.empty) this.destroy(code);        // 人都走了, 房间立即回收
            else if (evt.type === 'disconnect') this._reapLater(room);
        };
        return { ok: true, room, code };
    }

    get(code) {
        return this.rooms.get(String(code || '').toUpperCase()) || null;
    }

    /* 全员离线满 ROOM_IDLE_MS 仍没人回来就回收, 否则弃局房间会一直占内存 */
    _reapLater(room) {
        if (room.seats.some(s => s && s.connected)) return;
        clearTimeout(room._reapTimer);
        room._reapTimer = setTimeout(() => {
            if (this.rooms.get(room.code) === room && !room.seats.some(s => s && s.connected)) this.destroy(room.code);
        }, this.idleMs);
        room._reapTimer.unref?.();
    }

    destroy(code) {
        const key = String(code || '').toUpperCase();
        const room = this.rooms.get(key);
        if (room) { clearTimeout(room._reapTimer); room.dispose(); }
        return this.rooms.delete(key);
    }

    /* 大厅列表: 公开的、有真人在线、还有空位、本场没打完的房间。等人的排前面, 其次人多的、新建的。
       只给房号、昵称和空位数, 不含 token 和牌局内容。 */
    openRooms(game, limit = 30) {
        return [...this.rooms.values()]
            .filter(r => r.game === game && !r.hidden && !r.engine.matchOver && r.freeSeats() > 0 && r.seats.some(s => s && s.connected))
            .map(r => ({ r, players: r.seats.filter(s => s && s.connected).map(s => s.name) }))
            .sort((a, b) => (a.r.started - b.r.started) || (b.players.length - a.players.length) || (b.r.createdAt - a.r.createdAt))
            .slice(0, limit)
            .map(({ r, players }) => ({ code: r.code, started: r.started, players, free: r.freeSeats() }));
    }

    count() {
        return this.rooms.size;
    }
}

module.exports = { Room, RoomManager, newToken, cleanName, NAMES, DEFAULT_PACE };
