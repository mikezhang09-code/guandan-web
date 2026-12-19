#!/bin/bash
# 掼蛋联机服务启动脚本（部署到 InstaBox）
# 由 keepalive.sh 或手动调用；幂等：已在跑则不重复启动。
set -u
APP_DIR="/data/guandan-online"
PORT="${GUANDAN_PORT:-8081}"
LOG="$APP_DIR/server.log"
PIDFILE="$APP_DIR/server.pid"

mkdir -p "$APP_DIR"

# 已在运行且端口在听 -> 直接退出
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
    if curl -s -o /dev/null -m 2 "http://127.0.0.1:$PORT/" ; then
        echo "already running pid=$(cat "$PIDFILE")"
        exit 0
    fi
fi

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
