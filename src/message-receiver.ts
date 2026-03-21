/**
 * 消息接收管理器
 * 优先使用 Socket.IO 实时连接，失败时自动切换到 HTTP 轮询
 */

import { EventEmitter } from 'events';
import { config } from './config';
import { logger } from './logger';
import { openWebUISocketClient } from './socket-client';
import { poller } from './poller';
import { openwebuiClient } from './openwebui-client';
import {
  registerChannel,
  owuiMessageToOneBotGroupEvent,
  owuiMessageToOneBotPrivateEvent,
  registerMessageId,
  userIdToOneBotId,
  registerUserName,
} from './message-converter';
import { registerDmChannel } from './api-handler';
import { typingIndicatorManager } from './typing-indicator';
import type { ChannelListItemResponse, SocketChannelEvent } from './types/openwebui';

export class MessageReceiverManager extends EventEmitter {
  private useSocket = config.useSocketIO;
  private socketFailedCount = 0;
  private maxSocketFailures = 3;
  private fallbackToPolling = false;
  private socketReconnectTimer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private selfUserId: string | null = null;
  private channelCache = new Map<string, { id: string; name: string; type?: string | null; user_ids?: string[] | null }>();
  private pollerMessageHandler: ((event: object, channelId?: string, rawMessage?: unknown) => void) | null = null;
  private channelRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  private socketMessageHandler: ((event: SocketChannelEvent) => Promise<void>) | null = null;
  private socketDisconnectHandler: ((payload: { reason: string }) => void) | null = null;
  private socketReconnectFailedHandler: (() => void) | null = null;
  private channelRefreshInFlight: Promise<void> | null = null;
  private lastChannelRefreshAt = 0;
  private seenSocketMessageIds = new Set<string>();

  /**
   * 初始化：获取机器人自身信息和频道列表
   */
  private async init(): Promise<void> {
    // 获取机器人自身的 user_id
    try {
      const self = await openwebuiClient.getSelfInfo();
      this.selfUserId = self.id;
      logger.debug(`机器人 OpenWebUI user_id: ${this.selfUserId}`);

      // 如果 BOT_SELF_ID 未配置（为 0），自动从 OpenWebUI user_id 计算
      if (config.bot.selfId === 0) {
        const computedSelfId = userIdToOneBotId(self.id);
        config.bot.selfId = computedSelfId;
        logger.info(`自动设置 BOT_SELF_ID = ${computedSelfId}（由 OpenWebUI user_id 哈希计算）`);
      }

      // 注册机器人自身的用户名映射
      registerUserName(config.bot.selfId, self.name, self.id);
    } catch (err) {
      logger.warn('获取机器人自身信息失败:', err);
    }

    await this.refreshChannels(true);
  }

  private cacheChannel(channel: ChannelListItemResponse): boolean {
    const existed = this.channelCache.has(channel.id);
    const previous = this.channelCache.get(channel.id);

    this.channelCache.set(channel.id, {
      id: channel.id,
      name: channel.name,
      type: channel.type,
      user_ids: channel.user_ids,
    });

    if (channel.type === 'dm' && channel.user_ids) {
      const otherUserId = channel.user_ids.find(uid => uid !== this.selfUserId);
      if (otherUserId) {
        const oneBotUserId = userIdToOneBotId(otherUserId);
        registerDmChannel(oneBotUserId, channel.id);
        if (!existed || previous?.user_ids?.join(',') !== channel.user_ids.join(',')) {
          logger.debug(`[Receiver] 已缓存 DM 映射: channel=${channel.id}, user_id=${oneBotUserId}, self_owui_user_id=${this.selfUserId}`);
        }
      }
    } else if (channel.type !== 'dm') {
      const groupId = registerChannel(channel.id);
      if (!existed) {
        logger.info(`[Receiver] 群组映射已注册: group_id=${groupId}, channel=${channel.id}, name=${channel.name || 'N/A'}`);
      }
    }

    return !existed;
  }

  private async refreshChannels(force = false): Promise<void> {
    const now = Date.now();
    if (!force && this.channelRefreshInFlight) {
      return this.channelRefreshInFlight;
    }
    if (!force && now - this.lastChannelRefreshAt < 30000) {
      return;
    }

    this.channelRefreshInFlight = (async () => {
      try {
        const channels = await openwebuiClient.getChannels();
        let newChannelCount = 0;

        for (const channel of channels) {
          if (this.cacheChannel(channel)) {
            newChannelCount++;
          }
        }

        this.lastChannelRefreshAt = Date.now();
        logger.debug(`[Receiver] 频道缓存刷新完成: total=${channels.length}, new=${newChannelCount}`);
      } catch (err) {
        logger.warn('[Receiver] 刷新频道列表失败:', err);
      } finally {
        this.channelRefreshInFlight = null;
      }
    })();

    return this.channelRefreshInFlight;
  }

  private scheduleChannelRefresh(delayMs: number): void {
    if (this.fallbackToPolling || this.channelRefreshTimer) return;

    this.channelRefreshTimer = setTimeout(() => {
      this.channelRefreshTimer = null;
      void this.refreshChannels();
    }, delayMs);
  }

  private stopChannelRefresh(): void {
    if (!this.channelRefreshTimer) return;
    clearTimeout(this.channelRefreshTimer);
    this.channelRefreshTimer = null;
  }

  private markSocketMessageSeen(messageId: string): boolean {
    if (this.seenSocketMessageIds.has(messageId)) {
      return false;
    }

    this.seenSocketMessageIds.add(messageId);

    if (this.seenSocketMessageIds.size > 1000) {
      const ids = Array.from(this.seenSocketMessageIds);
      ids.slice(0, ids.length - 1000).forEach((id) => this.seenSocketMessageIds.delete(id));
    }

    return true;
  }

  /**
   * 将 Socket.IO 消息事件转换为 OneBot 事件并发送
   */
  private async processSocketMessage(event: SocketChannelEvent): Promise<void> {
    const channelId = event.channel_id;
    const eventType = event.data?.type;
    const messageData = event.data?.data;

    logger.debug(`[Receiver] 处理 Socket.IO 事件：channelId=${channelId}, type=${eventType}, messageId=${messageData?.id || 'N/A'}`);

    if (event.channel && !this.channelCache.has(channelId)) {
      this.channelCache.set(channelId, {
        id: event.channel.id,
        name: event.channel.name,
        type: event.channel.type,
      });
      if (event.channel.type !== 'dm') {
        const groupId = registerChannel(channelId);
        logger.info(`[Receiver] 从 Socket.IO 事件补充群组映射: group_id=${groupId}, channel=${channelId}, name=${event.channel.name || 'N/A'}`);
      } else {
        logger.info(`[Receiver] 从 Socket.IO 事件补充频道缓存: channel=${channelId}, type=dm, name=${event.channel.name || 'N/A'}`);
      }
    }

    if (eventType === 'channel:created') {
      logger.info(`[Receiver] 收到频道创建事件，计划刷新频道缓存: channel=${channelId}`);
      this.scheduleChannelRefresh(1000);
      return;
    }

    if (eventType === 'message:update') {
      logger.debug(`[Receiver] 忽略消息更新事件：${messageData?.id || 'N/A'}`);
      return;
    }

    // 只处理 message 类型的事件
    if (eventType !== 'message') {
      logger.debug(`[Receiver] 忽略非消息事件：${eventType}`);
      return;
    }

    if (!messageData) {
      logger.warn('[Receiver] Socket.IO 消息无数据，忽略');
      return;
    }

    if (!this.markSocketMessageSeen(messageData.id)) {
      logger.debug(`[Receiver] 忽略重复的 Socket.IO 消息：${messageData.id}`);
      return;
    }

    // 过滤机器人自己发送的消息
    if (messageData.user_id === this.selfUserId) {
      logger.debug('[Receiver] 忽略机器人自己发送的消息');
      return;
    }

    // 注册消息 ID
    const messageId = registerMessageId(messageData.id, channelId);
    logger.debug(`[Receiver] 注册消息 ID: ${messageData.id} -> ${messageId}`);

    // 注册用户名映射
    if (messageData.user) {
      const oneBotUserId = userIdToOneBotId(messageData.user.id);
      registerUserName(oneBotUserId, messageData.user.name, messageData.user.id);
      logger.debug(`[Receiver] 注册用户映射：${messageData.user.id} -> ${oneBotUserId} (${messageData.user.name})`);
    }

    // 获取频道信息
    const channelInfo = this.channelCache.get(channelId);
    const channelName = channelInfo?.name || channelId;
    const channelType = channelInfo?.type;
    logger.debug(`[Receiver] 频道信息：name=${channelName}, type=${channelType}`);

    // 转换事件
    let oneBotEvent: object;

    // 构建 MessageUserResponse 兼容对象
    const messageUserResponse = {
      ...messageData,
      user: messageData.user || undefined,
      reply_to_message: null,
      latest_reply_at: null,
      reply_count: 0,
      reactions: [] as [],
      is_pinned: messageData.is_pinned ?? false,
      updated_at: messageData.updated_at ?? 0,
    };

    if (channelType === 'dm' && channelInfo?.user_ids) {
      // DM 频道
      const otherOwuiUserId = channelInfo.user_ids.find(uid => uid !== this.selfUserId) || channelInfo.user_ids[0];
      const otherUserName = channelInfo.user_ids
        .map(uid => {
          const user = messageData.user;
          return user?.id === uid ? user.name : '用户';
        })
        .join(', ');

      logger.debug(`[Receiver] 转换为私聊消息：DM channel=${channelId}, otherUserId=${otherOwuiUserId}`);
      oneBotEvent = owuiMessageToOneBotPrivateEvent(
        messageUserResponse,
        channelId,
        otherOwuiUserId,
        otherUserName
      );
    } else {
      // 群组频道
      logger.debug(`[Receiver] 转换为群消息：channel=${channelId}, name=${channelName}`);
      oneBotEvent = owuiMessageToOneBotGroupEvent(
        messageUserResponse,
        channelId,
        channelName
      );
    }

    logger.debug(`[Receiver] 发出 OneBot 消息事件：${messageData.id}`);
    typingIndicatorManager.startForEvent(oneBotEvent);
    this.emit('message', oneBotEvent);
  }

  /**
   * 启动消息接收
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    logger.info('启动消息接收管理器...');
    logger.debug(`[Receiver] useSocket 配置：${this.useSocket} (来自 config.useSocketIO=${config.useSocketIO})`);

    // 初始化
    await this.init();

    // 首先尝试使用 Socket.IO 连接
    if (this.useSocket) {
      logger.debug('[Receiver] 尝试使用 Socket.IO 连接...');
      const connected = await this.tryConnectSocket();
      if (connected) {
        logger.info('使用 Socket.IO 实时连接接收消息');
        this.setupSocketReconnect();
        return;
      }
      logger.warn('[Receiver] Socket.IO 连接失败，准备降级到 HTTP 轮询');
    } else {
      logger.info('已配置为直接使用 HTTP 轮询');
    }

    // Socket.IO 连接失败或未启用，降级到 HTTP 轮询
    logger.warn('降级到 HTTP 轮询模式');
    this.fallbackToPolling = true;
    this.setupPollerForwarding();
    logger.debug('[Receiver] 开始启动 poller...');
    await poller.start();
    logger.info('HTTP 轮询已启动');
  }

  /**
   * 尝试连接 Socket.IO
   */
  private async tryConnectSocket(): Promise<boolean> {
    try {
      const connected = await openWebUISocketClient.connect();
      if (connected) {
        this.socketFailedCount = 0;

        if (!this.socketMessageHandler) {
          this.socketMessageHandler = async (event) => {
            logger.debug(`收到 Socket.IO 消息：${event.message_id} in ${event.channel_id}`);
            await this.processSocketMessage(event);
          };
          openWebUISocketClient.onMessage(this.socketMessageHandler);
        }

        if (!this.socketDisconnectHandler) {
          this.socketDisconnectHandler = ({ reason }) => {
            logger.warn(`Socket.IO 断开：${reason}`);
            void this.handleSocketDisconnect();
          };
          openWebUISocketClient.on('disconnect', this.socketDisconnectHandler);
        }

        if (!this.socketReconnectFailedHandler) {
          this.socketReconnectFailedHandler = () => {
            logger.error('Socket.IO 重连失败');
            void this.handleSocketReconnectFailed();
          };
          openWebUISocketClient.on('reconnect_failed', this.socketReconnectFailedHandler);
        }

        await this.refreshChannels(true);
        return true;
      }
      return false;
    } catch (err) {
      this.socketFailedCount++;
      logger.warn(`Socket.IO 连接失败 (${this.socketFailedCount}/${this.maxSocketFailures}):`, err);
      return false;
    }
  }

  /**
   * 设置 Socket.IO 重连检查
   */
  private setupSocketReconnect(): void {
    // 定期检查 Socket.IO 连接状态，如果断开则尝试重连
    this.socketReconnectTimer = setInterval(async () => {
      if (this.fallbackToPolling) return;

      if (!openWebUISocketClient.isConnected()) {
        logger.warn('Socket.IO 连接丢失，尝试重连...');
        const connected = await this.tryConnectSocket();
        if (!connected && this.socketFailedCount >= this.maxSocketFailures) {
          // 多次重连失败，切换到轮询模式
          this.switchToPolling();
        }
      }
    }, 10000); // 每 10 秒检查一次
  }

  /**
   * 处理 Socket.IO 断开
   */
  private async handleSocketDisconnect(): Promise<void> {
    if (this.fallbackToPolling) return;

    // 如果 Socket.IO 断开，尝试重连
    if (this.socketFailedCount < this.maxSocketFailures) {
      logger.warn('Socket.IO 断开，尝试重连...');
      await this.tryConnectSocket();
    } else {
      // 超过最大失败次数，切换到轮询
      this.switchToPolling();
    }
  }

  /**
   * 处理 Socket.IO 重连失败
   */
  private async handleSocketReconnectFailed(): Promise<void> {
    if (this.fallbackToPolling) return;

    this.socketFailedCount = this.maxSocketFailures;
    logger.warn('Socket.IO 重连失败，切换到 HTTP 轮询模式');
    this.switchToPolling();
  }

  /**
   * 切换到 HTTP 轮询模式
   */
  private async switchToPolling(): Promise<void> {
    if (this.fallbackToPolling) return;

    this.fallbackToPolling = true;
    this.stopChannelRefresh();
    this.seenSocketMessageIds.clear();
    openWebUISocketClient.disconnect();

    if (this.socketReconnectTimer) {
      clearInterval(this.socketReconnectTimer);
      this.socketReconnectTimer = null;
    }

    logger.info('已切换到 HTTP 轮询模式');
    this.setupPollerForwarding();
    await poller.start();
  }

  /**
   * 尝试从轮询模式切换回 Socket.IO
   */
  async trySwitchBackToSocket(): Promise<void> {
    if (!this.fallbackToPolling) return;

    logger.info('尝试切换回 Socket.IO 模式...');
    const connected = await this.tryConnectSocket();
    if (connected) {
      logger.info('成功切换回 Socket.IO 模式');
      this.fallbackToPolling = false;
      this.socketFailedCount = 0;
      this.setupSocketReconnect();
      poller.stop();
    }
  }

  /**
   * 建立轮询消息转发，确保 Poller 收到的新消息继续进入 OneBot 分发链路
   */
  private setupPollerForwarding(): void {
    if (this.pollerMessageHandler) return;

    this.pollerMessageHandler = (event: object) => {
      this.emit('message', event);
    };

    poller.on('message', this.pollerMessageHandler);
    logger.debug('[Receiver] 已建立 Poller 消息转发桥接');
  }

  /**
   * 停止消息接收
   */
  stop(): void {
    this.running = false;

    if (this.socketReconnectTimer) {
      clearInterval(this.socketReconnectTimer);
      this.socketReconnectTimer = null;
    }

    this.stopChannelRefresh();
    this.seenSocketMessageIds.clear();

    if (this.socketMessageHandler) {
      openWebUISocketClient.offMessage(this.socketMessageHandler);
      this.socketMessageHandler = null;
    }
    if (this.socketDisconnectHandler) {
      openWebUISocketClient.off('disconnect', this.socketDisconnectHandler);
      this.socketDisconnectHandler = null;
    }
    if (this.socketReconnectFailedHandler) {
      openWebUISocketClient.off('reconnect_failed', this.socketReconnectFailedHandler);
      this.socketReconnectFailedHandler = null;
    }

    openWebUISocketClient.disconnect();
    if (this.pollerMessageHandler) {
      poller.off('message', this.pollerMessageHandler);
      this.pollerMessageHandler = null;
    }
    poller.stop();

    logger.info('消息接收管理器已停止');
  }

  /**
   * 当前是否使用 Socket.IO 模式
   */
  isUsingSocket(): boolean {
    return !this.fallbackToPolling && openWebUISocketClient.isConnected();
  }

  /**
   * 当前是否使用轮询模式
   */
  isUsingPolling(): boolean {
    return this.fallbackToPolling;
  }
}

export const messageReceiverManager = new MessageReceiverManager();
