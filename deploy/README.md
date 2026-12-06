# 部署到公网

架构：浏览器 ⇄ Caddy（80/443，自动 HTTPS，处理 WebSocket 升级）⇄ poker 容器（8080，权威服务器，并托管网页）。
牌局状态写在 Docker 卷 `poker-data` 里，容器重启或重新部署后牌局能恢复。

## 1. 准备服务器（只做一次）

- 一台 Linux VPS，1 核 1G 足够起步。
  - 如果服务器在中国大陆、又要用域名访问 80/443 端口，域名必须先完成 ICP 备案。
  - 香港或海外的服务器不需要备案。
- 安装 Docker（官方脚本）：`curl -fsSL https://get.docker.com | sh`
- 防火墙或云厂商的安全组放行 TCP 80、443，以及 UDP 443（HTTP/3 用）。
- 在本机配置 SSH 公钥登录：`ssh-copy-id user@host`，这样部署脚本不需要你输入密码。

## 2. 域名（推荐）

在 Cloudflare 给 `matrixcqy.org` 加一条 A 记录，例如 `poker` 指向服务器 IP。

- 先把代理状态设成 **DNS only（灰云）**，让 Caddy 能直接申请证书。
- 也可以开橙云，但 SSL 模式必须选 **Full (strict)**。Cloudflare 的代理支持 WebSocket。

没有域名的话，可以先用 IP 走纯 HTTP 测试（见下一步），但手机浏览器会提示"不安全"。

## 3. 配置并上线

```bash
# 在服务器上：首次部署前创建配置
mkdir -p ~/poker/deploy && cd ~/poker/deploy
cat > .env <<'CFG'
DOMAIN=poker.matrixcqy.org
PUBLIC_ORIGIN=https://poker.matrixcqy.org
CFG
```

```bash
# 在本机：把当前提交上传到服务器，构建并启动
deploy/remote-deploy.sh user@host
```

以后每次更新，提交代码后再运行一次同样的命令即可。牌局数据在卷里，不会丢失。

## 4. 运维

| 事项 | 命令 |
|---|---|
| 健康检查 | `curl https://poker.matrixcqy.org/healthz` |
| 查看日志 | `cd ~/poker/deploy && docker compose logs -f poker` |
| 重启（状态会先落盘） | `docker compose restart poker` |
| 备份牌局数据 | `docker compose cp poker:/data/state.json ./backup-$(date +%F).json` |

## 环境变量（poker 容器）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `ALLOWED_ORIGINS` | 空（不限制） | 允许建立 WebSocket 的页面来源，多个用逗号分隔；docker-compose 里填 `PUBLIC_ORIGIN` |
| `TRUST_PROXY` | 0 | 部署在反向代理后面时设为 1，从 X-Forwarded-For 取客户端 IP |
| `MAX_CONNS_PER_IP` | 30 | 同一个 IP 最多同时连接的数量 |
| `MAX_ROOMS` | 5000 | 内存中最多保留的房间数 |
| `ROOM_TTL_HOURS` | 168 | 没人连接、也没有活动的房间，超过这么久后清理 |
| `DATA_FILE` | `/data/state.json` | 牌局状态文件的位置 |
