#!/bin/bash
# InstaBox boot hook: 机器每次 start 后自动拉起掼蛋联机服务 + 保活守护。
# 安装到 /usr/local/lib/instabox/data-init.d/99-guandan-boot.sh
# 约束：必须快速返回、退出码 0，否则会阻止机器启动。所有动作后台化。
APP_DIR="/data/guandan-online"
if [ -d "$APP_DIR" ]; then
    # 后台拉起服务，不阻塞 boot
    nohup bash "$APP_DIR/start-server.sh" >> "$APP_DIR/boot.log" 2>&1 &
    # 后台保活守护（若已在跑，keepalive 自身不做去重，这里用 pgrep 挡一下）
    if ! pgrep -f "bash $APP_DIR/keepalive.sh" >/dev/null 2>&1; then
        nohup bash "$APP_DIR/keepalive.sh" >> "$APP_DIR/keepalive.log" 2>&1 &
    fi
fi
exit 0
