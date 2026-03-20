/**
 * OpenWebUI Socket.IO 客户端
 * 通过 Socket.IO 协议连接到 OpenWebUI，实现实时消息接收
 * 参考：https://github.com/Skyzi000/openclaw-open-webui-channels
 */

import { io, Socket } from 'socket.io-client';
import { EventEmitter } from 'events';
import { config } from './config';
import { logger } from './logger';
import type { SocketChannelEvent } from './types/openwebui';

export interface SocketMessageEvent {
  channel_id: string;
  message_id: string;
  data: {
    type: 'message' | 'message:update' | 'message:delete' | 'message:reaction:add' | 'message:reaction:remove' | 'channel:created';
    data?: import('./types/openwebui').ChannelMessage & { temp_id?: string };
  };
  user?: {
    id: string;
    name: string;
    role: string;
  };
  channel?: {
    id: string;
    name: string;
    type: string | null;
  };
}

type MessageHandler = (event: SocketMessageEvent) => void | Promise<void>;

interface AuthToken {
  token: string;
  userId: string;
  userName: string;
  expiresAt: number;
}

export class OpenWebUISocketClient extends EventEmitter {
  private socket: Socket | null = null;
  private authToken: AuthToken | null = null;
  private reconnectAttempts = 0;
  private maxReconnectAttempts = 10;
  private handlers: Set<MessageHandler> = new Set();
  private connected = false;
  private connecting = false;
  private stopped = false;
  private forceTokenRefresh = false;
  private hasRetriedWithFreshToken = false;

  /**
   * 获取认证 token（带缓存）
   */
  private async getAuthToken(forceRefresh = false): Promise<AuthToken> {
    // 使用缓存的 token（如果未过期）
    if (!forceRefresh && this.authToken && this.authToken.expiresAt > Date.now()) {
      return this.authToken;
    }

    // 优先使用邮箱密码登录，尽量与参考项目保持一致
    if (config.openwebui.email && config.openwebui.password) {
      const response = await fetch(`${config.openwebui.baseUrl}/api/v1/auths/signin`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          email: config.openwebui.email,
          password: config.openwebui.password,
        }),
      });

      if (!response.ok) {
        throw new Error(`OpenWebUI 登录失败: ${response.status} ${response.statusText}`);
      }

      const data = await response.json() as { token: string; id: string; name?: string };
      this.authToken = {
        token: data.token,
        userId: data.id,
        userName: data.name || 'User',
        expiresAt: Date.now() + 12 * 60 * 60 * 1000,
      };
      logger.debug(`[Socket.IO] 已通过邮箱密码获取登录 token${forceRefresh ? '（强制刷新）' : ''}`);
      return this.authToken;
    }

    // 回退：使用 API Token
    if (config.openwebui.token) {
      try {
        const response = await fetch(`${config.openwebui.baseUrl}/api/v1/auths/`, {
          headers: {
            Authorization: `Bearer ${config.openwebui.token}`,
            'Content-Type': 'application/json',
          },
        });
        if (response.ok) {
          const userData = await response.json() as { id: string; name: string };
          this.authToken = {
            token: config.openwebui.token,
            userId: userData.id,
            userName: userData.name || 'User',
            expiresAt: Date.now() + 12 * 60 * 60 * 1000,
          };
          logger.debug('[Socket.IO] 已通过 API Token 获取认证信息');
          return this.authToken;
        }
      } catch (err) {
        logger.warn('获取用户信息失败，将尝试其他认证方式:', err);
      }
    }

    throw new Error('无法获取有效的认证 token，请配置 OPENWEBUI_EMAIL/OPENWEBUI_PASSWORD 或 OPENWEBUI_TOKEN');
  }

  private async reconnectWithFreshToken(reason: string): Promise<void> {
    if (this.connecting || this.hasRetriedWithFreshToken || !this.socket) {
      return;
    }

    this.hasRetriedWithFreshToken = true;
    this.forceTokenRefresh = true;
    logger.warn(`[Socket.IO] 因 ${reason} 触发一次 token 刷新重连`);

    try {
      const freshAuth = await this.getAuthToken(true);
      this.authToken = freshAuth;
      this.socket.auth = { token: freshAuth.token };
      this.socket.connect();
    } catch (err) {
      logger.error('[Socket.IO] 刷新 token 重连失败:', err);
    }
  }

  /**
   * 连接到 OpenWebUI Socket.IO
   */
  async connect(): Promise<boolean> {
    if (this.connected || this.connecting) {
      return this.connected;
    }

    this.stopped = false;
    this.connecting = true;
    this.hasRetriedWithFreshToken = false;

    try {
      const auth = await this.getAuthToken();
      this.authToken = auth;

      const socketPath = '/ws/socket.io';
      logger.info(`正在连接 OpenWebUI Socket.IO: ${config.openwebui.baseUrl}`);
      logger.debug(`[Socket.IO] 连接参数：path=${socketPath}, transports=websocket,polling, token_length=${auth.token.length}, user_id=${auth.userId}`);

      this.socket = io(config.openwebui.baseUrl, {
        path: socketPath,
        auth: { token: auth.token },
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 30000,
        reconnectionAttempts: this.maxReconnectAttempts,
        rejectUnauthorized: false,
      });

      // 在连接之前设置监听器
      this.setupSocketListeners();

      const socket = this.socket;

      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          socket.off('connect', onConnect);
          socket.off('connect_error', onError);
          this.connecting = false;
          reject(new Error('Socket.IO 连接超时'));
        }, 10000);

        const onConnect = () => {
          clearTimeout(timeout);
          socket.off('connect_error', onError);
          this.connected = true;
          this.connecting = false;
          this.reconnectAttempts = 0;
          this.forceTokenRefresh = false;
          this.hasRetriedWithFreshToken = false;
          logger.info('Socket.IO 连接成功');
          logger.debug(`Socket.IO 连接详情：id=${socket.id || 'N/A'}, transport=${socket.io.engine.transport.name}`);
          resolve(true);
        };

        const onError = (err: Error) => {
          clearTimeout(timeout);
          socket.off('connect', onConnect);
          this.connecting = false;
          logger.warn('Socket.IO 连接错误:', err.message);
          reject(err);
        };

        socket.once('connect', onConnect);
        socket.once('connect_error', onError);

        // 检查是否已经连接
        if (socket.connected) {
          clearTimeout(timeout);
          this.connected = true;
          this.connecting = false;
          this.forceTokenRefresh = false;
          this.hasRetriedWithFreshToken = false;
          resolve(true);
        }
      });
    } catch (err) {
      this.connecting = false;
      logger.warn('Socket.IO 连接失败:', err);
      return false;
    }
  }

  /**
   * 设置 Socket.IO 监听器
   */
  private setupSocketListeners(): void {
    if (!this.socket) return;

    const socket = this.socket;

    socket.on('connect', () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      this.forceTokenRefresh = false;
      this.hasRetriedWithFreshToken = false;
      logger.info('Socket.IO 已连接');
      logger.debug(`Socket.IO 连接详情：id=${socket.id || 'N/A'}, transport=${socket.io.engine.transport.name}`);

      const joinPayload = { auth: { token: this.authToken?.token || '' } };
      logger.debug('[Socket.IO] 发送 user-join');
      socket.emit('user-join', joinPayload);
      logger.debug('[Socket.IO] 发送 join-channels');
      socket.emit('join-channels', joinPayload);
    });

    socket.on('disconnect', (reason) => {
      this.connected = false;
      logger.warn(`Socket.IO 断开连接：${reason}`);

      if (reason === 'io server disconnect' || reason === 'io client disconnect') {
        // 服务器断开，需要重连
        this.emit('disconnect', { reason });
      }
    });

    socket.on('connect_error', (error) => {
      logger.error(`Socket.IO 连接错误：${error.message}`);
      this.reconnectAttempts++;

      const message = error.message.toLowerCase();
      if ((message.includes('auth') || message.includes('token') || message.includes('unauthorized')) && !this.hasRetriedWithFreshToken) {
        void this.reconnectWithFreshToken(error.message);
      }
    });

    // 使用 socket.io 而不是 socket 来监听重连事件
    socket.io.on('reconnect_attempt', (attempt) => {
      logger.warn(`Socket.IO 重连尝试 #${attempt}`);
      logger.debug('[Socket.IO] 继续复用当前 token');
    });

    socket.io.on('reconnect_failed', () => {
      logger.error('Socket.IO 重连失败');
      this.connected = false;
      this.emit('reconnect_failed');
    });

    socket.io.engine.on('upgrade', () => {
      logger.debug(`[Socket.IO] 传输已升级为 ${socket.io.engine.transport.name}`);
    });

    socket.on('connect_error', (error: Error & { description?: unknown; context?: unknown }) => {
      logger.error('[Socket.IO] connect_error 详情:', {
        message: error.message,
        description: error.description,
        context: error.context,
      });
    });

    socket.onAny((eventName, ...args) => {
      if (eventName === 'events:channel') return;
      logger.debug(`[Socket.IO] 收到事件 ${eventName}:`, JSON.stringify(args, null, 2));
    });

    // 监听频道事件 - 不区分事件类型，全部交给处理器处理
    socket.on('events:channel', async (event: unknown) => {
      const evt = event as SocketChannelEvent & { data?: { type?: string; data?: unknown } };
      const messageData = evt.data?.data as Record<string, unknown> | undefined;
      logger.debug(`[Socket.IO] 收到频道事件：channel_id=${evt.channel_id || 'N/A'}, type=${evt.data?.type || 'N/A'}, message_id=${messageData?.id || 'N/A'}`);
      logger.debug(`[Socket.IO] 事件详情:`, JSON.stringify(event, null, 2));

      // 处理所有事件，让上层决定如何处理
      for (const handler of this.handlers) {
        try {
          await handler(event as SocketMessageEvent);
        } catch (err) {
          logger.error('[Socket.IO] 消息处理错误:', err);
        }
      }
    });
  }

  /**
   * 添加消息处理器
   */
  onMessage(handler: MessageHandler): void {
    this.handlers.add(handler);
  }

  /**
   * 移除消息处理器
   */
  offMessage(handler: MessageHandler): void {
    this.handlers.delete(handler);
  }

  /**
   * 断开连接
   */
  disconnect(): void {
    this.stopped = true;
    this.connected = false;
    this.connecting = false;
    this.forceTokenRefresh = false;
    this.hasRetriedWithFreshToken = false;

    if (this.socket) {
      this.socket.disconnect();
      this.socket = null;
    }

    logger.info('Socket.IO 已断开连接');
  }

  /**
   * 是否已连接
   */
  isConnected(): boolean {
    return this.connected && this.socket?.connected === true;
  }

  /**
   * 获取用户 ID
   */
  getUserId(): string | null {
    return this.authToken?.userId || null;
  }

  /**
   * 获取用户名
   */
  getUserName(): string | null {
    return this.authToken?.userName || null;
  }

  /**
   * 设置打字指示器状态
   * @param channelId 频道 ID
   * @param typing 是否显示打字中
   */
  setTypingIndicator(channelId: string, typing: boolean): void {
    if (!this.socket || !this.connected) {
      logger.debug('Socket.IO 未连接，无法发送打字指示器');
      return;
    }

    logger.debug(`设置频道 ${channelId} 打字指示器: ${typing}`);
    this.socket.emit('events:channel', {
      channel_id: channelId,
      message_id: null,
      data: {
        type: 'typing',
        data: { typing },
      },
    });
  }

  /**
   * 兼容旧调用：发送一次“开始打字”指示器
   */
  sendTypingIndicator(channelId: string): void {
    this.setTypingIndicator(channelId, true);
  }
}

export const openWebUISocketClient = new OpenWebUISocketClient();
