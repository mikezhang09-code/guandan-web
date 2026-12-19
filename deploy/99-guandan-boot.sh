#!/bin/bash
# InstaBox boot hook: 机器每次 start 后自动拉起联机服务。
# 安装到 /usr/local/lib/instabox/data-init.d/99-guandan-boot.sh
# 约束：必须快速返回、退出码 0，否则会阻止机器启动。所有动作后台化。
#
# 合规说明：这里只在开机时启动一次服务，不做任何循环/心跳/保活。
# 免费档的 idle 自动暂停由平台管理，访问公网 URL 会自动唤醒并恢复进程；
# 人为制造持续活跃违反免费档条款 2(e)(ii)，因此不部署任何 keep-alive 脚本。
APP_DIR="/data/guandan-online"
if [ -d "$APP_DIR" ]; then
    nohup bash "$APP_DIR/start-server.sh" >> "$APP_DIR/boot.log" 2>&1 &
fi
exit 0
