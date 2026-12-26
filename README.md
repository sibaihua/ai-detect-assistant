# AI 文本检测

基于腾讯朱雀模型的 AIGC 文本检测平台，提供网页端检测、可分享检测报告、检测历史管理以及开放检测 API。

在线体验：<https://aigc.sibh.cn>

## 功能特性

- **文本检测**：按段落拆分并调用腾讯朱雀模型，汇总人写、AI 生成、疑似 AI 生成三类占比、综合置信度与风险指数
- **账号登录**：接入 SIBH ID（OAuth 2.0 授权码流程），服务端换取令牌并签发 HttpOnly 会话 Cookie
- **检测报告**：每次检测生成唯一报告链接，包含检测结论、内容构成、逐段分析、原文、声明与分享二维码，支持打印
- **检测历史**：按账号保存全部历史报告，支持分页浏览、单条删除与查看详情
- **开放 API**：支持创建、查看、删除 API 密钥，通过 Bearer Token 或 `X-API-Key` 调用，内置限流与用量统计

## 技术栈

- Node.js 20 及以上，零第三方依赖
- 原生 HTML / CSS / JavaScript 多页应用
- JSON 文件本地存储（检测报告与 API 密钥）
- 本地二维码生成库 [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 2.0.4（MIT）

## 目录结构

```text
.
├── server.js              # HTTP 服务、路由、OAuth、开放 API
├── index.html / script.js # 检测首页与登录态管理
├── report.html / report.js# 可分享报告页
├── history.html / history.js # 检测历史页
├── api.html / api.js      # API 密钥管理与接入文档
├── style.css              # 全站样式
├── lib/
│   ├── session.js         # 会话签名与 OAuth 工具
│   ├── detect.js          # 腾讯朱雀模型调用封装
│   ├── reports.js         # 报告存储
│   └── apikeys.js         # API 密钥存储与校验
├── assets/                # Logo 与图标
├── vendor/                # 二维码库
├── cloud-functions/       # EdgeOne Makers 云函数版本（可选）
└── .env.example           # 环境变量示例
```

## 快速开始

1. 准备 Node.js 20 及以上版本
2. 复制环境变量示例并填写配置

```bash
cp .env.example .env
```

3. 启动服务

```bash
npm start
# 或
node server.js
```

默认监听 `http://127.0.0.1:3210`。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MAKERS_MODELS_KEY` / `AI_GATEWAY_API_KEY` | EdgeOne AI Gateway 密钥，用于调用腾讯朱雀文本检测模型 |
| `AI_GATEWAY_URL` | 模型网关地址，可选，默认 `https://ai-gateway.edgeone.link/v1/providers/zhuque-text/classify` |
| `OAUTH_CLIENT_ID` | SIBH ID OAuth 客户端 ID |
| `OAUTH_CLIENT_SECRET` | SIBH ID OAuth 客户端密钥 |
| `OAUTH_REDIRECT_URI` | OAuth 回调地址，需与客户端配置一致 |
| `OAUTH_AUTHORIZE_URL` | 授权地址 |
| `OAUTH_TOKEN_URL` | 令牌地址 |
| `OAUTH_USERINFO_URL` | 用户信息地址 |
| `OAUTH_SCOPE` | 授权范围，默认 `openid email profile` |
| `SESSION_SECRET` | 会话签名密钥，建议使用 `openssl rand -hex 32` 生成 |
| `HOST` / `PORT` | 监听地址与端口，默认 `127.0.0.1:3210` |
| `COOKIE_SECURE` | 本地 HTTP 调试时设为 `0` 关闭 Secure Cookie；线上 HTTPS 请勿设置 |
| `REPORTS_DIR` | 报告存储目录，默认 `data/` |
| `APIKEYS_FILE` | API 密钥存储文件，默认 `data/apikeys.json` |
| `API_RATE_LIMIT` | 单个密钥限流次数，默认 `60` 次 |
| `API_RATE_WINDOW_SECONDS` | 限流窗口，默认 `60` 秒 |
| `API_MAX_KEYS` | 每个账号最多可创建的密钥数量，默认 `10` |
| `PUBLIC_ORIGIN` | 对外地址，用于拼接报告链接，默认按请求域名推导 |

## 接口概览

### 页面

| 路径 | 说明 |
| --- | --- |
| `/` | 检测首页 |
| `/history` | 检测历史 |
| `/report/<id>` | 检测报告 |
| `/api.html` | API 密钥管理与接入文档 |

### 账号与报告（需登录 Cookie）

| 方法与路径 | 说明 |
| --- | --- |
| `GET /api/auth/login` | 跳转 SIBH ID 授权页 |
| `GET /api/auth/callback` | OAuth 回调 |
| `GET /api/auth/me` | 当前登录用户 |
| `POST /api/auth/logout` | 退出登录 |
| `POST /api/detect` | 检测文本并保存报告 |
| `GET /api/reports?page=&page_size=` | 分页获取本人检测历史 |
| `GET /api/reports/:id` | 获取报告（公开，凭报告编号访问） |
| `DELETE /api/reports/:id` | 删除本人报告 |
| `GET /api/keys` | 获取本人 API 密钥列表 |
| `POST /api/keys` | 创建 API 密钥 |
| `DELETE /api/keys/:id` | 删除本人 API 密钥 |

### 开放检测接口

```bash
curl -X POST https://aigc.sibh.cn/api/v1/detect \
  -H "Authorization: Bearer sk_aigc_YOUR_API_KEY_HERE" \
  -H "Content-Type: application/json" \
  -d '{"text": "需要检测的文本内容。", "is_merge": true}'
```

请求体字段：`text`（必填，最长 20000 字符）、`is_merge`（可选）、`save`（可选，默认保存报告）。

错误码：`MISSING_API_KEY`、`INVALID_API_KEY`、`INVALID_REQUEST`、`TEXT_TOO_LONG`、`RATE_LIMITED`、`DETECTION_FAILED`、`DETECTION_TIMEOUT`。

## 部署提示

- 生产环境建议通过 Nginx 反向代理到 `127.0.0.1:3210` 并启用 HTTPS
- `.env`、`data/`、`.edgeone/` 已加入 `.gitignore`，请勿提交到仓库
- `data/` 目录需要授予运行用户读写权限，并做好定期备份
- 请使用自己申请的 OAuth 应用与模型密钥，不要复用示例配置

## 致谢

- 检测能力由 [腾讯朱雀模型](https://cloud.tencent.com/document/product/1552/137539) 提供
- 二维码生成：[qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator)（MIT）
- 本项目由 [Sibaihua University](https://sibaihua.com/) 提供技术支持

## 声明

检测结果仅供参考，不构成任何形式的学术或法律结论。
