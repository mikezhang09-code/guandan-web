'use strict';
/* 最小 RFC6455 WebSocket 服务端 —— 仅用 Node 内置模块, 保持项目零依赖。
   支持: 握手、文本帧收发、客户端掩码、payload 126/127 长度、分片重组、ping/pong、close。
   牌局信令都是小 JSON, 这个实现足够; 接口封装成 WsServer, 上层不感知底层实现。 */
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 1 << 22; // 4MB, 远大于任何牌局状态

class WsConnection {
    constructor(socket, handlers) {
        this.socket = socket;
        this.handlers = handlers;
        this.buf = Buffer.alloc(0);
        this.fragments = [];
        this.fragBytes = 0;
        this.closed = false;
        this.lastActivity = Date.now();
        socket.on('data', d => this._onData(d));
        socket.on('close', () => this._close());
        socket.on('error', () => this._close());
    }

    _close() {
        if (this.closed) return;
        this.closed = true;
        this.buf = Buffer.alloc(0);
        this.fragments = [];
        try { this.socket.end(); } catch { /* ignore */ }
        // 对端已失联时 end() 永远等不到 FIN, 到点强拆, 免得半开连接堆积
        setTimeout(() => { try { this.socket.destroy(); } catch { /* ignore */ } }, 3000).unref?.();
        this.handlers.onClose(this);
    }

    _onData(chunk) {
        if (this.closed) return;
        this.buf = Buffer.concat([this.buf, chunk]);
        while (this._parseFrame()) { /* 消费所有完整帧 */ }
    }

    _parseFrame() {
        const b = this.buf;
        if (this.closed || b.length < 2) return false;
        const fin = (b[0] & 0x80) !== 0;
        const opcode = b[0] & 0x0f;
        const masked = (b[1] & 0x80) !== 0;
        let len = b[1] & 0x7f;
        let off = 2;
        if (len === 126) {
            if (b.length < off + 2) return false;
            len = b.readUInt16BE(off); off += 2;
        } else if (len === 127) {
            if (b.length < off + 8) return false;
            const big = b.readBigUInt64BE(off); off += 8;
            if (big > BigInt(MAX_FRAME)) { this._close(); return false; }
            len = Number(big);
        }
        if (len > MAX_FRAME) { this._close(); return false; }
        let mask = null;
        if (masked) {
            if (b.length < off + 4) return false;
            mask = b.slice(off, off + 4); off += 4;
        }
        if (b.length < off + len) return false; // 半包, 等下次数据
        let payload = b.slice(off, off + len);
        if (mask) {
            payload = Buffer.from(payload);
            for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        }
        this.buf = b.slice(off + len);
        this._handleFrame(fin, opcode, payload);
        return true;
    }

    _handleFrame(fin, opcode, payload) {
        this.lastActivity = Date.now();
        if (opcode === 8) {            // close
            this.send(Buffer.alloc(0), 8);
            this._close();
            return;
        }
        if (opcode === 9) {            // ping -> pong
            this.send(payload, 10);
            return;
        }
        if (opcode === 10) return;      // pong
        if (opcode === 1 || opcode === 2 || opcode === 0) {
            this.fragBytes = opcode === 0 ? this.fragBytes + payload.length : payload.length;
            if (this.fragBytes > MAX_FRAME) { this._close(); return; }
            if (opcode === 0) {
                this.fragments.push(payload);
                if (!fin) return;
                payload = Buffer.concat(this.fragments);
                this.fragments = [];
            } else if (!fin) {
                this.fragments = [payload];
                return;
            }
            this.handlers.onMessage(this, payload.toString('utf8'));
        }
    }

    send(text, opcode = 1) {
        if (this.closed) return;
        const data = Buffer.isBuffer(text) ? text : Buffer.from(String(text), 'utf8');
        const len = data.length;
        let header;
        if (len < 126) {
            header = Buffer.alloc(2); header[1] = len;
        } else if (len < 65536) {
            header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2);
        } else {
            header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2);
        }
        header[0] = 0x80 | opcode; // FIN + opcode
        this.socket.write(Buffer.concat([header, data]));
    }

    /* 正常关闭: 已写入的消息会先发完 */
    close() {
        if (this.closed) return;
        this.send(Buffer.alloc(0), 8);
        this._close();
    }

    ping() { this.send(Buffer.alloc(0), 9); }

    /* 强制断开底层 socket(服务关闭时用)。httpServer.close() 不会关闭已 upgrade 的 socket。 */
    destroy() {
        if (this.closed) return;
        try { this.socket.destroy(); } catch { /* ignore */ }
        this._close();
    }
}

class WsServer {
    /* opt: { path, onOpen(conn), onMessage(conn,text), onClose(conn) } */
    constructor(server, opt = {}) {
        this.path = opt.path || '/ws';
        this.onOpen = opt.onOpen || (() => {});
        this.onMessage = opt.onMessage || (() => {});
        this.onClose = opt.onClose || (() => {});
        this.connections = new Set();
        server.on('upgrade', (req, socket, head) => this._upgrade(req, socket, head));
    }

    _upgrade(req, socket, head) {
        let pathname;
        try { pathname = new URL(req.url, 'http://localhost').pathname; }
        catch { socket.destroy(); return; }
        if (pathname !== this.path) { socket.destroy(); return; }
        const key = req.headers['sec-websocket-key'];
        if (!key) { socket.destroy(); return; }
        const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
        );
        const conn = new WsConnection(socket, {
            onMessage: (c, m) => this.onMessage(c, m),
            onClose: (c) => { this.connections.delete(c); this.onClose(c); }
        });
        this.connections.add(conn);
        if (head && head.length) conn._onData(head);
        this.onOpen(conn);
    }

    /* 保活: 每 intervalMs 给超时未活动的连接发 ping, 超时则断开。 */
    startHeartbeat(intervalMs = 30000, timeoutMs = 90000) {
        this._hb = setInterval(() => {
            const now = Date.now();
            for (const c of this.connections) {
                if (now - c.lastActivity > timeoutMs) c._close();
                else c.ping();
            }
        }, intervalMs);
        this._hb.unref?.();
        return this;
    }

    stopHeartbeat() { if (this._hb) clearInterval(this._hb); }

    /* 断开所有连接(关闭服务时用)。 */
    closeAll() { for (const c of [...this.connections]) c.destroy(); }
}

module.exports = { WsServer, WsConnection };
