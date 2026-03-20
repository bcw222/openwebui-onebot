/**
 * OneBot 11 反向 WebSocket 客户端
 * 本服务主动连接到用户配置的 WebSocket 服务器（如 NoneBot2 的 WS 服务器）
 * 支持三种客户端角色：API、Event、Universal
 *
 * 参考: docs/onebot-11/communication/ws-reverse.md
 */

import { WebSocket } from 'ws';
import https from 'https';
import { config } from './config';
import { logger } from './logger';
import { handleApiRequest } from './api-handler';
import { eventDispatcher } from './event-dispatcher';
import type { ApiRequest } from './types/onebot';

/**
 * 将 http(s):// URL 转换为 ws(s):// URL
 */
function toWsUrl(url: string): string {
  if (url.startsWith('http://')) return 'ws://' + url.slice(7);
  if (url.startsWith('https://')) return 'wss://' + url.slice(8);
  return url; // 已经是 ws:// 或 wss://
}

type ClientRole = 'API' | 'Event' | 'Universal';

interface ReverseWsConfig {
  url: string;
  role: ClientRole;
  reconnectInterval: number;
}

/**
 * 单个反向 WebSocket 连接
 */
class ReverseWsConnection {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;

  constructor(private cfg: ReverseWsConfig) {}

  /**
   * 启动连接
   */
  start(): void {
    this.stopped = false;
    this.connect();
  }

  /**
   * 停止连接
   */
  stop(): void {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * 建立 WebSocket 连接
   */
  private connect(): void {
    if (this.stopped) return;

    const wsUrl = toWsUrl(this.cfg.url);
    logger.info(`反向 WS [${this.cfg.role}] 正在连接`);
    logger.debug(`反向 WS [${this.cfg.role}] 连接地址: ${wsUrl}`);

    const headers: Record<string, string> = {
      'X-Self-ID': String(config.bot.selfId),
      'X-Client-Role': this.cfg.role,
    };

    if (config.onebot.accessToken) {
      headers['Authorization'] = `Bearer ${config.onebot.accessToken}`;
    }

    // 忽略自签名证书
    const agent = wsUrl.startsWith('wss://')
      ? new https.Agent({ rejectUnauthorized: false })
      : undefined;

    try {
      this.ws = new WebSocket(wsUrl, { headers, agent });
    } catch (err) {
      logger.error(`反向 WS [${this.cfg.role}] 创建连接失败:`, err);
      this.scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      logger.info(`反向 WS [${this.cfg.role}] 连接成功`);
      logger.debug(`反向 WS [${this.cfg.role}] 已连接到: ${this.cfg.url}`);

      // Event 和 Universal 客户端：注册到事件分发器
      if (this.cfg.role === 'Event' || this.cfg.role === 'Universal') {
        if (this.ws) {
          eventDispatcher.addWsClient(this.ws);
        }

        // 发送生命周期事件
        const connectEvent = {
          time: Math.floor(Date.now() / 1000),
          self_id: config.bot.selfId,
          post_type: 'meta_event',
          meta_event_type: 'lifecycle',
          sub_type: 'connect',
        };
        this.ws?.send(JSON.stringify(connectEvent));
      }
    });

    // API 和 Universal 客户端：处理来自服务器的 API 请求
    if (this.cfg.role === 'API' || this.cfg.role === 'Universal') {
      this.ws.on('message', async (data: Buffer) => {
        let req: ApiRequest;
        try {
          req = JSON.parse(data.toString()) as ApiRequest;
        } catch {
          logger.warn(`反向 WS [${this.cfg.role}] 收到无效消息`);
          return;
        }

        logger.debug(`反向 WS [${this.cfg.role}] 收到 API 请求:`, req);
        const response = await handleApiRequest(req);

        if (this.ws?.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify(response));
        }
      });
    }

    this.ws.on('error', (err) => {
      logger.warn(`反向 WS [${this.cfg.role}] 连接错误: ${err.message}`);
    });

    this.ws.on('close', (code, reason) => {
      logger.warn(
        `反向 WS [${this.cfg.role}] 连接断开 [${code}] ${reason.toString()}`
      );
      this.ws = null;
      this.scheduleReconnect();
    });
  }

  /**
   * 安排重连
   */
  private scheduleReconnect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) return;

    logger.info(
      `反向 WS [${this.cfg.role}] 将在 ${this.cfg.reconnectInterval}ms 后重连...`
    );
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.cfg.reconnectInterval);
  }
}

/**
 * 反向 WebSocket 管理器
 * 根据配置创建并管理多个反向 WS 连接
 */
export class ReverseWsManager {
  private connections: ReverseWsConnection[] = [];

  /**
   * 根据配置启动所有反向 WS 连接
   */
  start(): void {
    const reverseConfig = config.onebot.wsReverse;
    if (!reverseConfig) return;

    const reconnectInterval = reverseConfig.reconnectInterval;

    if (reverseConfig.useUniversalClient) {
      // Universal 客户端：使用统一 URL
      const url = reverseConfig.url;
      if (url) {
        const conn = new ReverseWsConnection({
          url,
          role: 'Universal',
          reconnectInterval,
        });
        this.connections.push(conn);
        conn.start();
        logger.info('反向 WS Universal 客户端已启动');
        logger.debug(`反向 WS Universal 客户端地址: ${toWsUrl(url)}`);
      }
    } else {
      // 分别启动 API 和 Event 客户端
      const apiUrl = reverseConfig.apiUrl || reverseConfig.url;
      const eventUrl = reverseConfig.eventUrl || reverseConfig.url;

      if (apiUrl && eventUrl && apiUrl === eventUrl) {
        // API URL 和 Event URL 相同时，使用 Universal 模式（单连接）
        // 避免重复处理 API 请求
        logger.info('反向 WS API URL 和 Event URL 相同，自动使用 Universal 模式');
        const conn = new ReverseWsConnection({
          url: apiUrl,
          role: 'Universal',
          reconnectInterval,
        });
        this.connections.push(conn);
        conn.start();
        logger.info('反向 WS Universal 客户端已启动');
        logger.debug(`反向 WS Universal 客户端地址: ${toWsUrl(apiUrl)}`);
      } else {
        // API URL 和 Event URL 不同，分别建立连接
        if (apiUrl) {
          const conn = new ReverseWsConnection({
            url: apiUrl,
            role: 'API',
            reconnectInterval,
          });
          this.connections.push(conn);
          conn.start();
          logger.info('反向 WS API 客户端已启动');
          logger.debug(`反向 WS API 客户端地址: ${toWsUrl(apiUrl)}`);
        }

        if (eventUrl) {
          const conn = new ReverseWsConnection({
            url: eventUrl,
            role: 'Event',
            reconnectInterval,
          });
          this.connections.push(conn);
          conn.start();
          logger.info('反向 WS Event 客户端已启动');
          logger.debug(`反向 WS Event 客户端地址: ${toWsUrl(eventUrl)}`);
        }
      }
    }
  }

  /**
   * 停止所有反向 WS 连接
   */
  stop(): void {
    for (const conn of this.connections) {
      conn.stop();
    }
    this.connections = [];
  }
}

export const reverseWsManager = new ReverseWsManager();
