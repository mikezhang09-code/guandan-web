#!/bin/bash
# 掼蛋联机服务启动脚本（部署到 InstaBox）
# 由 keepalive.sh 或手动调用；幂等：已在跑则不重复启动。
set -u
APP_DIR="/data/guandan-online"
PORT="${GUANDAN_PORT:-8081}"
LOG="$APP_DIR/server.log"
PIDFILE="$APP_DIR/server.pid"

mkdir -p "$APP_DIR"

# 端口已在听 -> 服务已在运行（优先于 pidfile，避免 pidfile 过期导致 EADDRINUSE）
if curl -s -o /dev/null -m 2 "http://127.0.0.1:$PORT/" ; then
    echo "already running on port $PORT (pidfile=$(cat "$PIDFILE" 2>/dev/null || echo none))"
    exit 0
fi
# 端口没通但有残留进程占着端口 -> 按进程命令行清理后重启（精简镜像无 fuser/lsof）
pkill -f "node .*server/index.js" 2>/dev/null || true
for i in $(seq 1 20); do
    ss -ltn 2>/dev/null | grep -q ":$PORT " || break
    sleep 0.5
done

cd "$APP_DIR" || exit 1
nohup node server/index.js --port "$PORT" --host 0.0.0.0 >> "$LOG" 2>&1 &
echo $! > "$PIDFILE"
echo "started pid=$! port=$PORT"

# 等最多 10 秒确认起来
for i in $(seq 1 20); do
    if curl -s -o /dev/null -m 1 "http://127.0.0.1:$PORT/" ; then
        echo "ready"
        exit 0
    fi
    sleep 0.5
done
echo "WARNING: not responding yet, check $LOG"
exit 1
