#!/bin/bash
# 在 InstaBox 远端执行：解压新版本 + 重启服务
# 由 GitHub Actions base64 编码后通过 exec 传入执行，避免多行脚本的引号/换行问题。
set -e
APP=/data/guandan-online

if [ -d "$APP" ]; then
  rm -rf /data/guandan-online.bak
  mv "$APP" /data/guandan-online.bak
fi
mkdir -p "$APP"
tar -xzf /data/guandan-online.tar.gz -C /data
mv /data/gd_deploy/* "$APP"/ 2>/dev/null || true
mv /data/gd_deploy/online /data/gd_deploy/server "$APP"/ 2>/dev/null || true
rmdir /data/gd_deploy 2>/dev/null || true
chmod +x "$APP"/*.sh

# 按进程命令行杀掉旧服务（精简镜像无 fuser/lsof）
pkill -f "node .*server/index.js" 2>/dev/null || true
# 等端口真正释放，避免 EADDRINUSE
for i in $(seq 1 20); do
  ss -ltn 2>/dev/null | grep -q ':8081 ' || break
  sleep 0.5
done

: > "$APP/server.log"
nohup node "$APP/server/index.js" --port 8081 --host 0.0.0.0 >> "$APP/server.log" 2>&1 &
echo $! > "$APP/server.pid"
for i in $(seq 1 20); do
  curl -s -o /dev/null -m 1 http://127.0.0.1:8081/ && { echo READY; break; }
  sleep 0.5
done
curl -s -o /dev/null -m 2 http://127.0.0.1:8081/ || { echo "service not up"; tail -30 "$APP/server.log"; exit 1; }
# 不部署任何 keep-alive 守护：免费档禁止人为保持机器活跃（条款 2(e)(ii)）。
# 服务随机器 idle 暂停由平台管理，访问公网 URL 即自动唤醒。
echo "service ready (no keepalive)"
