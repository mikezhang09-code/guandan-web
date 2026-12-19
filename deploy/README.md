# 掼蛋联机服务 · InstaBox 部署

## 现状

- 机器：`mikeinsta`（`m_agrf4u6h4dkcofu3a2x3lv3nuu`），4vCPU/8GB，免费档
- 部署目录（持久盘）：`/data/guandan-online`
- 服务端口：`8081`（8080 是 Command Center，勿动）
- 公网地址：`https://8081-agrf4u6h4dkcofu3a2x3lv3nuu.instabox.tech`
- 服务：单端口 Node（`server/index.js`），HTTP 静态 + WebSocket `/ws` 共用

## 两个免费档硬约束

1. **idle 30 分钟自动暂停**：进程与内存冻结保留，访问公网 URL 自动唤醒、原样继续。
2. **max-run 120 分钟**：到时结束当前 run，进程不保留、文件保留，需平台 resume/start 后由 boot hook 重新拉起；cooldown 5–20 分钟起，连续触发会变长。

结论：适合朋友间偶尔开局；不适合 7×24 常驻。要常驻需升级到 Pro（可关 idle、取消 max-run）。

## 维护命令（API，X-API-Key 认证）

```bash
export IBK=<your-api-key>
export MID=m_agrf4u6h4dkcofu3a2x3lv3nuu
API=https://api.instabox.sh/v1/machines/$MID

# 查状态
curl -sS $API -H "X-API-Key: $IBK" | python3 -m json.tool

# 唤醒（idle 暂停后）
curl -sS -X POST $API/resume -H "X-API-Key: $IBK"

# 重启服务（不动机器）
curl -sS -X POST $API/exec -H "X-API-Key: $IBK" -H 'Content-Type: application/json' \
  -d '{"cmd":"bash /data/guandan-online/start-server.sh"}'

# 看日志
curl -sS -X POST $API/exec -H "X-API-Key: $IBK" -H 'Content-Type: application/json' \
  -d '{"cmd":"tail -50 /data/guandan-online/server.log"}'
```

## 文件

- `start-server.sh`：幂等启动服务
- `keepalive.sh`：进程守护，每 60 秒检查
- `99-guandan-boot.sh`：开机 hook，装到 `/usr/local/lib/instabox/data-init.d/`
