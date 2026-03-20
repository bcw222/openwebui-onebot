/**
 * OneBot 事件分发器
 * 负责将事件推送给所有连接的 WebSocket 客户端和 HTTP 上报目标
 * 同时处理 HTTP POST 上报的快速操作响应
 */

import axios from 'axios';
import { WebSocket } from 'ws';
import { config } from './config';
import { logger } from './logger';
import { handleApiRequest } from './api-handler';
import { typingIndicatorManager } from './typing-indicator';

type EventListener = (event: object) => void;

/**
 * HTTP POST 快速操作响应
 * 参考: docs/onebot-11/communication/http-post.md
 */
interface QuickOperation {
  /** 快速回复内容 */
  reply?: string;
  /** 是否自动转义（默认 false） */
  auto_escape?: boolean;
  /** 是否拦截事件（不再向下传递） */
  block?: boolean;
  /** 群消息：是否踢出发送者 */
  kick?: boolean;
  /** 群消息：是否禁言发送者（秒数，0 表示解除） */
  ban?: boolean;
  ban_duration?: number;
  /** 加群请求：是否同意 */
  approve?: boolean;
  /** 加群请求：拒绝理由 */
  reason?: string;
}

class EventDispatcher {
  /** 已连接的 WebSocket 客户端集合 */
  private wsClients = new Set<WebSocket>();
  /** 事件监听器（用于内部使用） */
  private listeners: EventListener[] = [];

  /**
   * 注册 WebSocket 客户端
   */
  addWsClient(ws: WebSocket): void {
    this.wsClients.add(ws);
    ws.on('close', () => {
      this.wsClients.delete(ws);
      logger.debug('WebSocket 客户端断开连接');
    });
    logger.debug('WebSocket 客户端已连接');
  }

  /**
   * 添加事件监听器
   */
  on(listener: EventListener): void {
    this.listeners.push(listener);
  }

  /**
   * 分发事件到所有目标
   */
  async dispatch(event: object): Promise<void> {
    const e = event as { message_type?: string; message_id?: number };
    logger.debug(`[Dispatcher] 开始分发事件：type=${e.message_type || 'unknown'}, message_id=${e.message_id || 'N/A'}`);
    logger.debug('分发事件:', event);

    // 1. 推送到所有 WebSocket 客户端
    const deadClients: WebSocket[] = [];
    for (const ws of this.wsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify(event));
          logger.debug('[Dispatcher] 已发送到 WebSocket 客户端');
        } catch (err) {
          logger.warn('[Dispatcher] 向 WebSocket 客户端发送事件失败:', err);
          deadClients.push(ws);
        }
      } else {
        deadClients.push(ws);
      }
    }
    deadClients.forEach((ws) => this.wsClients.delete(ws));

    if ((e.message_type === 'group' || e.message_type === 'private') && e.message_id) {
      typingIndicatorManager.startForEvent(event);
    }

    // 2. HTTP 上报（如果配置了上报 URL）
    if (config.onebot.httpPostUrl) {
      logger.debug(`[Dispatcher] 发送 HTTP POST 上报到：${config.onebot.httpPostUrl}`);
      await this.httpPost(event);
    } else {
      logger.debug('[Dispatcher] 未配置 HTTP POST 上报 URL，跳过');
    }

    // 3. 内部监听器
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        logger.warn('[Dispatcher] 事件监听器出错:', err);
      }
    }

    logger.debug('[Dispatcher] 事件分发完成');
  }

  /**
   * HTTP 上报事件，并处理快速操作响应
   */
  private async httpPost(event: object): Promise<void> {
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Self-ID': String(config.bot.selfId),
      };

      if (config.onebot.accessToken) {
        headers['Authorization'] = `Bearer ${config.onebot.accessToken}`;
      }

      const res = await axios.post(config.onebot.httpPostUrl, event, {
        headers,
        timeout: 5000,
        // 不抛出非 2xx 错误，手动处理
        validateStatus: () => true,
      });

      logger.debug(`HTTP 上报 [${res.status}]: ${config.onebot.httpPostUrl}`);

      // 处理快速操作响应（状态码 200 且有响应体）
      if (res.status === 200 && res.data && typeof res.data === 'object') {
        await this.handleQuickOperation(res.data as QuickOperation, event);
      }
    } catch (err) {
      logger.warn(`HTTP 上报失败: ${config.onebot.httpPostUrl}`, err);
    }
  }

  /**
   * 处理快速操作
   */
  private async handleQuickOperation(
    op: QuickOperation,
    originalEvent: object
  ): Promise<void> {
    const ev = originalEvent as Record<string, unknown>;

    // 快速回复
    if (op.reply) {
      logger.debug('处理快速操作: reply', op.reply);

      const groupId = ev.group_id as number | undefined;
      const userId = ev.user_id as number | undefined;
      const messageType = ev.message_type as string | undefined;

      if (messageType === 'group' && groupId) {
        await handleApiRequest({
          action: 'send_group_msg',
          params: {
            group_id: groupId,
            message: op.reply,
            auto_escape: op.auto_escape ?? false,
          },
        });
        typingIndicatorManager.stopForEvent(originalEvent);
      } else if (messageType === 'private' && userId) {
        await handleApiRequest({
          action: 'send_private_msg',
          params: {
            user_id: userId,
            message: op.reply,
            auto_escape: op.auto_escape ?? false,
          },
        });
        typingIndicatorManager.stopForEvent(originalEvent);
      }
    }
  }

  /**
   * 获取当前连接的 WebSocket 客户端数量
   */
  get wsClientCount(): number {
    return this.wsClients.size;
  }
}

export const eventDispatcher = new EventDispatcher();
