import dotenv from 'dotenv';
dotenv.config();

export interface ReverseWsConfig {
  url: string;
  apiUrl: string;
  eventUrl: string;
  useUniversalClient: boolean;
  reconnectInterval: number;
}

export interface Config {
  openwebui: {
    baseUrl: string;
    token: string;
    email: string;
    password: string;
  };
  onebot: {
    /** 正向 HTTP API 端口，null 表示不启用 */
    httpPort: number | null;
    /** 正向 WebSocket 端口，null 表示不启用 */
    wsPort: number | null;
    /** HTTP 上报目标 URL（反向 HTTP），空字符串表示不启用 */
    httpPostUrl: string;
    /** 访问令牌 */
    accessToken: string;
    /** 反向 WebSocket 配置，null 表示不启用 */
    wsReverse: ReverseWsConfig | null;
  };
  bot: {
    selfId: number;
    nickname: string;
  };
  pollInterval: number;
  /** API 请求超时（毫秒） */
  requestTimeout: number;
  /** 打字指示器超时（毫秒） */
  typingTimeoutMs: number;
  logLevel: string;
  /** 日志文件路径（留空则不写文件） */
  logFile: string;
  /** 是否使用 Socket.IO 模式（默认 true） */
  useSocketIO: boolean;
}

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) {
    throw new Error(`环境变量 ${name} 未设置，请检查 .env 文件`);
  }
  return val;
}

function parsePort(name: string): number | null {
  const val = process.env[name];
  if (!val || val.trim() === '') return null;
  const port = parseInt(val, 10);
  if (isNaN(port)) return null;
  return port;
}

function parseReverseWsConfig(): ReverseWsConfig | null {
  const url = process.env.ONEBOT_WS_REVERSE_URL || '';
  const apiUrl = process.env.ONEBOT_WS_REVERSE_API_URL || '';
  const eventUrl = process.env.ONEBOT_WS_REVERSE_EVENT_URL || '';

  // 如果没有配置任何反向 WS URL，则不启用
  if (!url && !apiUrl && !eventUrl) return null;

  return {
    url,
    apiUrl,
    eventUrl,
    useUniversalClient:
      process.env.ONEBOT_WS_REVERSE_USE_UNIVERSAL === 'true',
    reconnectInterval: parseInt(
      process.env.ONEBOT_WS_REVERSE_RECONNECT_INTERVAL || '3000',
      10
    ),
  };
}

export const config: Config = {
  openwebui: {
    baseUrl: process.env.OPENWEBUI_BASE_URL || 'http://localhost:3000',
    token: process.env.OPENWEBUI_TOKEN || '',
    email: process.env.OPENWEBUI_EMAIL || '',
    password: process.env.OPENWEBUI_PASSWORD || '',
  },
  onebot: {
    httpPort: parsePort('ONEBOT_HTTP_PORT'),
    wsPort: parsePort('ONEBOT_WS_PORT'),
    httpPostUrl: process.env.ONEBOT_HTTP_POST_URL || '',
    accessToken: process.env.ONEBOT_ACCESS_TOKEN || '',
    wsReverse: parseReverseWsConfig(),
  },
  bot: {
    // BOT_SELF_ID 留空时，将在启动时自动从 OpenWebUI 用户 ID 计算
    selfId: parseInt(process.env.BOT_SELF_ID || '0', 10),
    nickname: process.env.BOT_NICKNAME || 'OpenWebUI Bot',
  },
  pollInterval: parseInt(process.env.POLL_INTERVAL || '2000', 10),
  /** API 请求超时（毫秒） */
  requestTimeout: parseInt(process.env.REQUEST_TIMEOUT || '10000', 10),
  /** 打字指示器超时（毫秒） */
  typingTimeoutMs: parseInt(process.env.TYPING_TIMEOUT_MS || '30000', 10),
  logLevel: process.env.LOG_LEVEL || 'info',
  /** 日志文件路径（留空则不写文件） */
  logFile: process.env.LOG_FILE || '',
  /** 是否使用 Socket.IO 模式（默认 true，设置为 false 则使用轮询模式） */
  useSocketIO: process.env.USE_SOCKET_IO !== 'false',
};
