# 掼蛋 / 升级联机服务 · InstaBox 部署

## 现状

- 机器：`mikeinsta`（`m_agrf4u6h4dkcofu3a2x3lv3nuu`），4vCPU/8GB，免费档
- 部署目录（持久盘）：`/data/guandan-online`
- 服务端口：`8081`（8080 是 Command Center，勿动）
- 公网地址：`https://8081-agrf4u6h4dkcofu3a2x3lv3nuu.instabox.tech`
- 服务：单端口 Node（`server/index.js`），HTTP 静态 + WebSocket `/ws` 共用，双游戏（掼蛋 / 升级）
- **运行时依赖**：`shengji.html` 会被升级内核 `server/shengji-engine.js` 在 VM 里装载，打包白名单必须包含它（不只是源码，是运行时文件）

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

## 自动部署（GitHub Actions）

`.github/workflows/deploy-instabox.yml`：push 到 `main` 自动触发。Secrets：`INSTABOX_API_KEY`、`INSTABOX_MACHINE_ID`。

流程：打包 → **激活机器**（见下）→ 上传 tar.gz → 解压重启 → 公网健康检查。

**关键：部署前必须先激活 InstaBox**（Mike 实测踩坑）。exec/files 只能唤醒"自己 idle 暂停"的机器；手动暂停/停止或 max-run 后必须 resume/start，且 resume 进行中 exec 会撞 409。workflow 里的激活步骤：GET 状态 → 按状态 POST `start`/`resume`/`wake` → POST `/connections`（SSH 证书请求，需 `Idempotency-Key`，会等 resume 完成；409 换幂等键重试，键里必须带 `GITHUB_RUN_ID`：固定的键在以前的部署里用过就会一直 409，曾因此用尽 20 次重试）→ exec 轮询确认就绪。

远端重启脚本用 `deploy/remote-update.sh` 经 base64 编码后通过 exec 传入执行——避免多行脚本在 YAML/JSON/引号间的解析陷阱。踩过的坑：精简镜像无 `fuser`/`lsof`，改 `pkill -f "node .*server/index.js"`。

### ⚠ 不要部署 keep-alive 脚本

免费档条款 2(e)(ii) 禁止人为保持沙箱活跃。曾部署过 `keepalive.sh`（每 60 秒 curl 本地端口）并收到官方警告邮件，已彻底移除：从仓库删除、从线上删除进程与文件、boot hook 和 CI 重启脚本都不再拉起它。

平台本来就把 idle 暂停设计成"进程与内存冻结保留，访问公网 URL 自动唤醒、原样继续"，所以**服务不需要保活也能正常用**。开机 hook 只在机器 start 时启动一次服务，不产生持续活动，合规。WS 协议层的心跳（`server/ws.js` 的 ping）属于连接保活，只在有连接时工作，与"阻止机器 idle"无关。

## 文件

- `start-server.sh`：幂等启动服务（端口已通则退出，否则按进程名清理残留后启动）
- `remote-update.sh`：CI 远端解压重启脚本（base64 传入执行）
- `99-guandan-boot.sh`：开机 hook，装到 `/usr/local/lib/instabox/data-init.d/`，只启动服务一次、不做循环
