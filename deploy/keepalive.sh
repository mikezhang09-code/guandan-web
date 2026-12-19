#!/bin/bash
# 掼蛋联机服务保活守护（部署到 InstaBox）
# 每 60 秒检查一次：进程死了就拉起；同时用自身访问保住 public URL 活跃。
# 说明：免费档 30 分钟 idle 暂停时进程是"冻结保留"的，访问 URL 会自动唤醒并继续；
#       max-run(120 分钟) 后进程不保留，需平台 resume + boot hook 重新拉起。
set -u
APP_DIR="/data/guandan-online"
PORT="${GUANDAN_PORT:-8081}"

while true; do
    if ! curl -s -o /dev/null -m 3 "http://127.0.0.1:$PORT/" ; then
        echo "[$(date -u +%FT%TZ)] service down, restarting"
        bash "$APP_DIR/start-server.sh" >> "$APP_DIR/keepalive.log" 2>&1
    fi
    sleep 60
done
