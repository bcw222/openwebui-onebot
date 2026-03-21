# openwebui-onebot

将 [OpenWebUI](https://github.com/open-webui/open-webui) 的**频道（Channel）聊天**暴露为 [OneBot 11](https://github.com/botuniverse/onebot-11) 协议服务，使任何支持 OneBot 11 的机器人框架（如 NoneBot2、Koishi 等）都能接入 OpenWebUI 频道。

> OneBot 11 协议文档见 [`docs/onebot-11/`](docs/onebot-11/)（git submodule）

## 架构

```
OpenWebUI Channels  ←→  openwebui-onebot  ←→  OneBot 11 客户端
                         (Socket.IO + HTTP)    (4 种通信方式)
                            ↑
                      实时连接优先，失败自动降级到轮询
```

- **群组频道**（`type: group` 或 `null`）→ OneBot **群消息**（`group_message`）
- **DM 频道**（`type: dm`）→ OneBot **私聊消息**（`private_message`）

## 消息接收方式

本服务支持两种消息接收方式，**自动切换**：

1. **Socket.IO 实时连接**（优先）：通过 Socket.IO 协议连接到 OpenWebUI，实时接收消息事件
2. **HTTP 轮询**（备用）：定期轮询 OpenWebUI API 获取新消息

当 Socket.IO 连接失败或断开时，会自动降级到 HTTP 轮询模式；当 Socket.IO 恢复后，会自动切换回实时连接模式。

### Socket.IO 消息去重说明

- 仅将 OpenWebUI 的新消息事件 `message` 转换为 OneBot 消息事件
- `message:update`、删除、反应等更新类事件不会被当作新消息再次上报
- 对 Socket.IO 已处理消息 ID 做最近 1000 条内存去重，避免服务端重复推送时出现“一条消息收到两次”
- HTTP 轮询模式同样会基于消息 ID 去重，避免重复上报

## 快速开始

### Docker（推荐）

```bash
docker run -d \
  -e OPENWEBUI_BASE_URL=http://your-openwebui:3000 \
  -e OPENWEBUI_EMAIL=you@example.com \
  -e OPENWEBUI_PASSWORD=your-password \
  -e OPENWEBUI_TOKEN=sk-xxx \
  -e ONEBOT_WS_REVERSE_URL=ws://your-nonebot:8080/onebot/v11/ws \
  -p 5700:5700 \
  -p 5800:5800 \
  ghcr.io/your-username/openwebui-onebot:latest
```

### 手动安装

```bash
git clone --recurse-submodules https://github.com/your-username/openwebui-onebot
cd openwebui-onebot
cp .env.example .env
# 编辑 .env
npm install && npm run build && npm start
```

## 配置

复制 [`.env.example`](.env.example) 为 `.env` 并填写：

### 必填

```env
OPENWEBUI_BASE_URL=http://localhost:3000   # OpenWebUI 地址
```

### OpenWebUI 认证

```env
OPENWEBUI_EMAIL=you@example.com            # 推荐：Socket.IO 使用登录账号
OPENWEBUI_PASSWORD=your-password           # 推荐：Socket.IO 使用登录密码
OPENWEBUI_TOKEN=sk-xxx                     # 可选：HTTP API Token；未配置邮箱密码时，Socket.IO 会回退使用它
```

说明：
- 当前项目的 [`Socket.IO`](src/socket-client.ts) 已优先对齐参考项目的登录方式，即通过 [`/api/v1/auths/signin()`](src/socket-client.ts:64) 获取登录 token。
- 如果只配置 [`OPENWEBUI_TOKEN`](src/config.ts:15) 而不配置 [`OPENWEBUI_EMAIL`](src/config.ts:16) / [`OPENWEBUI_PASSWORD`](src/config.ts:17)，HTTP API 通常可用，但在部分环境下 Socket.IO 可能连上却收不到频道事件。

### OneBot 通信方式（至少配置一种）

| 配置项 | 说明 |
|--------|------|
| `ONEBOT_HTTP_PORT=5700` | 正向 HTTP API 端口 |
| `ONEBOT_HTTP_POST_URL=http://...` | HTTP POST 上报目标（反向 HTTP） |
| `ONEBOT_WS_PORT=5800` | 正向 WebSocket 端口 |
| `ONEBOT_WS_REVERSE_URL=ws://...` | 反向 WebSocket URL（如 NoneBot2 的 WS 地址） |

留空则不启用该通信方式。

### 其他配置

```env
ONEBOT_ACCESS_TOKEN=          # 访问令牌（可选）
BOT_SELF_ID=                  # 机器人 ID（留空自动计算）
BOT_NICKNAME=OpenWebUI Bot    # 机器人昵称
POLL_INTERVAL=2000            # 轮询间隔（毫秒）
REQUEST_TIMEOUT=10000         # API 请求超时（毫秒）
LOG_LEVEL=info                # 日志级别: debug/info/warn/error
LOG_FILE=                     # 日志文件路径（留空不写文件）
LOG_MAX_SIZE=10485760         # 日志文件最大大小（字节，默认 10MB）
LOG_MAX_FILES=5               # 保留轮转文件数量
```

## 4 种 OneBot 11 通信方式

### 1. 正向 HTTP API

```
POST http://localhost:5700/{action}
```

### 2. HTTP POST 上报（反向 HTTP）

本服务将事件 POST 到配置的 URL，并处理响应中的**快速操作**（如 `reply`）。

### 3. 正向 WebSocket

```
ws://localhost:5800/        # Universal（API + Event）
ws://localhost:5800/api     # 仅 API 调用
ws://localhost:5800/event   # 仅事件推送
```

**NoneBot2 配置：**
```env
DRIVER=~fastapi+~websockets
ONEBOT_WS_URLS=["ws://localhost:5800"]
```

### 4. 反向 WebSocket

本服务主动连接到客户端的 WS 服务器，支持断线自动重连。

当 API URL 和 Event URL 相同时，自动使用 Universal 模式（单连接）。

**NoneBot2 配置：**
```env
DRIVER=~fastapi+~websockets
# NoneBot2 作为 WS 服务器，本服务主动连接
ONEBOT_WS_REVERSE_URL=ws://localhost:8080/onebot/v11/ws
```

## 支持的 OneBot API

| API | 说明 |
|-----|------|
| `send_group_msg` | 发送群消息 → OpenWebUI 群组频道 |
| `send_private_msg` | 发送私聊消息 → OpenWebUI DM 频道 |
| `send_msg` | 发送消息（自动判断类型） |
| `delete_msg` | 撤回消息 |
| `get_msg` | 获取消息详情（支持跨频道查找） |
| `get_group_info` | 获取群信息（频道名称、成员数） |
| `get_group_list` | 获取群列表（仅群组频道） |
| `get_group_member_info` | 获取群成员信息 |
| `get_group_member_list` | 获取群成员列表 |
| `get_login_info` | 获取机器人信息 |
| `get_status` | 获取运行状态 |
| `get_version_info` | 获取版本信息 |

## 消息格式映射

| OpenWebUI | OneBot 11 |
|-----------|-----------|
| `<@U:{uuid}\|{name}>` | `at` 消息段 |
| `reply_to_id` | `reply` 消息段 |
| 群组频道消息 | `group_message` 事件 |
| DM 频道消息 | `private_message` 事件 |
| 频道 UUID | `group_id`（哈希映射） |
| 用户 UUID | `user_id`（哈希映射） |

## 注意事项

- **ID 映射**：UUID ↔ 数字 ID 的哈希映射在内存中维护，重启后消息 ID 映射会重置（但频道/用户 ID 哈希保持一致）
- **历史消息**：启动时不上报历史消息，只上报启动后的新消息（初始化时预加载最近 50 条消息的 ID 映射）
- **消息更新事件**：OpenWebUI 的 `message:update` 仅视为消息更新，不会再次上报为 OneBot 新消息事件
- **去重策略**：Socket.IO 与轮询模式都会基于消息 ID 去重，降低偶发重复投递造成的双重上报
- **图片/语音**：图片显示为 URL 文本，语音显示为 `[语音消息]`（OpenWebUI 频道不支持媒体文件）

## 开发

```bash
# 克隆（含 submodule）
git clone --recurse-submodules https://github.com/your-username/openwebui-onebot

npm run dev          # 开发模式
npm run dev:watch    # 监听文件变化自动重启
npm run build        # 构建
```

### 参考文档

本项目基于以下文档开发，不随代码一起分发，请自行获取：

- **OneBot 11 协议**：`git submodule update --init` 后见 [`docs/onebot-11/`](docs/onebot-11/)，或访问 [botuniverse/onebot-11](https://github.com/botuniverse/onebot-11)
- **OpenWebUI API**：访问你的 OpenWebUI 实例 `http://localhost:3000/docs`，下载 `openapi.json`（本项目基于 OpenWebUI **0.6.42** 版本的 API）
