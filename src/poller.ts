/**
 * OpenWebUI 频道消息轮询器
 * 定期检查新消息并触发事件
 */

import { EventEmitter } from 'events';
import { openwebuiClient } from './openwebui-client';
import { config } from './config';
import { logger } from './logger';
import {
  registerChannel,
  owuiMessageToOneBotGroupEvent,
  owuiMessageToOneBotPrivateEvent,
  registerMessageId,
  userIdToOneBotId,
  registerUserName,
} from './message-converter';
import { registerDmChannel } from './api-handler';
import type { ChannelListItemResponse, MessageUserResponse } from './types/openwebui';

export class ChannelPoller extends EventEmitter {
  /**
   * 每个频道最后一条已处理消息的 created_at 时间戳（与 OpenWebUI 返回的单位一致）
   * OpenWebUI 的 created_at 可能是微秒时间戳
   */
  private lastSeenAt = new Map<string, number>();
  /** 已处理的消息 ID 集合（防止重复处理） */
  private seenMessageIds = new Set<string>();
  /** 机器人自身在 OpenWebUI 中的 user_id（用于过滤自己发送的消息） */
  private selfUserId: string | null = null;
  /** 频道信息缓存（id → 频道对象） */
  private channelCache = new Map<string, ChannelListItemResponse>();
  /** 轮询定时器 */
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 是否正在运行 */
  private running = false;

  /**
   * 启动轮询
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    logger.info('启动频道消息轮询器...');

    // 获取机器人自身的 user_id（用于过滤自己发送的消息，以及设置 self_id）
    try {
      const self = await openwebuiClient.getSelfInfo();
      this.selfUserId = self.id;
      logger.debug(`机器人 OpenWebUI user_id: ${this.selfUserId}`);

      // 如果 BOT_SELF_ID 未配置（为 0），自动从 OpenWebUI user_id 计算
      if (config.bot.selfId === 0) {
        const computedSelfId = userIdToOneBotId(self.id);
        config.bot.selfId = computedSelfId;
        logger.info(`自动设置 BOT_SELF_ID = ${computedSelfId}（由 OpenWebUI user_id 哈希计算）`);
        logger.info(`提示：可在 .env 中设置 BOT_SELF_ID=${computedSelfId} 以固定此值`);
      }

      // 注册机器人自身的用户名映射
      registerUserName(config.bot.selfId, self.name, self.id);
    } catch (err) {
      logger.warn('获取机器人自身信息失败，将上报所有消息（包括机器人自己发送的）:', err);
    }

    // 初始化：获取所有频道，记录当前最新消息时间戳（不上报历史消息）
    await this.initChannels();

    this.timer = setInterval(() => {
      this.poll().catch((err) => {
        logger.error('轮询出错:', err);
      });
    }, config.pollInterval);

    logger.debug(`轮询间隔: ${config.pollInterval}ms`);
  }

  /**
   * 停止轮询
   */
  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.running = false;
    logger.info('频道消息轮询器已停止');
  }

  /**
   * 初始化：获取所有频道并记录当前最新消息时间戳
   */
  private async initChannels(): Promise<void> {
    try {
      const channels = await openwebuiClient.getChannels();
      const groupCount = channels.filter(c => c.type !== 'dm').length;
      const dmCount = channels.filter(c => c.type === 'dm').length;
      logger.info(`已加载 ${channels.length} 个频道（${groupCount} 个群组，${dmCount} 个私信）`);

      for (const channel of channels) {
        // 缓存频道信息
        this.channelCache.set(channel.id, channel);

        if (channel.type === 'dm') {
          // DM 频道：注册对方用户 → DM 频道 ID 的映射
          if (channel.user_ids) {
            const otherUserId = channel.user_ids.find(uid => uid !== this.selfUserId);
            if (otherUserId) {
              const oneBotUserId = userIdToOneBotId(otherUserId);
              registerDmChannel(oneBotUserId, channel.id);
              logger.debug(`[Poller] 已缓存 DM 映射: channel=${channel.id}, user_id=${oneBotUserId}, self_owui_user_id=${this.selfUserId}`);
            }
          }
        } else {
          // 群组频道：注册 group_id 映射
          registerChannel(channel.id);
        }

        // 获取最新消息，记录时间戳（不上报）
        try {
          // 获取最近 50 条消息，注册 ID 映射（用于 get_msg 查询）
          const messages = await openwebuiClient.getChannelMessages(channel.id, 0, 50);
          if (messages.length > 0) {
            const latest = messages[0];
            this.lastSeenAt.set(channel.id, latest.created_at);
            // 将所有已有消息标记为已处理，并注册 ID 映射
            messages.forEach(m => {
              this.seenMessageIds.add(m.id);
              registerMessageId(m.id, channel.id);
              if (m.reply_to_id) {
                registerMessageId(m.reply_to_id, channel.id);
              }
            });
            logger.debug(`频道 ${channel.name || channel.id} (${channel.type ?? 'group'}) 最新消息时间: ${latest.created_at}`);
          } else {
            this.lastSeenAt.set(channel.id, Date.now() * 1000);
          }
        } catch (err) {
          logger.warn(`获取频道 ${channel.id} 消息失败:`, err);
          this.lastSeenAt.set(channel.id, Date.now() * 1000);
        }
      }
    } catch (err) {
      logger.error('初始化频道失败:', err);
    }
  }

  /**
   * 执行一次轮询
   */
  private async poll(): Promise<void> {
    try {
      const channels = await openwebuiClient.getChannels();

      // 检查是否有新频道，并及时注册映射
      for (const channel of channels) {
        this.channelCache.set(channel.id, channel);

        if (channel.type === 'dm' && channel.user_ids) {
          const otherUserId = channel.user_ids.find(uid => uid !== this.selfUserId);
          if (otherUserId) {
            const oneBotUserId = userIdToOneBotId(otherUserId);
              registerDmChannel(oneBotUserId, channel.id);
              logger.debug(`[Poller] 已缓存 DM 映射: channel=${channel.id}, user_id=${oneBotUserId}, self_owui_user_id=${this.selfUserId}`);
          }
        }

        if (!this.lastSeenAt.has(channel.id)) {
          if (channel.type !== 'dm') {
            registerChannel(channel.id);
          }
          this.lastSeenAt.set(channel.id, Date.now() * 1000);
          logger.info(`发现新频道: ${channel.name || channel.id} (${channel.type ?? 'group'})`);
        }
      }

      // 对每个频道检查新消息
      for (const channel of channels) {
        await this.pollChannel(channel.id, channel.name, channel.type);
      }
    } catch (err) {
      logger.warn('轮询频道列表失败:', err);
    }
  }

  /**
   * 轮询单个频道的新消息
   */
  private async pollChannel(channelId: string, channelName: string, channelType?: string | null): Promise<void> {
    try {
      const lastAt = this.lastSeenAt.get(channelId) ?? 0;

      // 获取最新的消息（取最多 20 条，然后过滤）
      const messages = await openwebuiClient.getChannelMessages(channelId, 0, 20);

      // 按时间升序排列（API 返回的是降序）
      const sorted = [...messages].sort((a, b) => a.created_at - b.created_at);

      // 过滤出新消息（排除已处理的和机器人自己发送的）
      const newMessages = sorted.filter(
        (msg) =>
          msg.created_at > lastAt &&
          !this.seenMessageIds.has(msg.id) &&
          // 过滤机器人自己发送的消息，避免循环上报
          msg.user_id !== this.selfUserId
      );

      if (newMessages.length === 0) return;

      logger.debug(`频道 ${channelName} 有 ${newMessages.length} 条新消息`);

      // 将所有新消息（包括机器人自己的）标记为已处理，更新时间戳
      for (const msg of sorted.filter(
        (msg) => msg.created_at > lastAt && !this.seenMessageIds.has(msg.id)
      )) {
        this.seenMessageIds.add(msg.id);
        if (msg.created_at > (this.lastSeenAt.get(channelId) ?? 0)) {
          this.lastSeenAt.set(channelId, msg.created_at);
        }
      }

      // 只上报非机器人自己发送的新消息
      const isDm = channelType === 'dm';
      const channelInfo = this.channelCache.get(channelId);

      for (const msg of newMessages) {
        // 注册消息 ID（带频道 ID，用于 get_msg 查询）
        registerMessageId(msg.id, channelId);

        // 预先注册被引用消息的 ID（用于 get_msg 查询）
        if (msg.reply_to_id) {
          registerMessageId(msg.reply_to_id, channelId);
        }

        let event: object;

        if (isDm && channelInfo?.user_ids) {
          // DM 频道：找到对方用户（不是机器人自己）
          const otherOwuiUserId = channelInfo.user_ids.find(
            uid => uid !== this.selfUserId
          ) ?? channelInfo.user_ids[0];
          const otherUser = channelInfo.users?.find(u => u.id === otherOwuiUserId);
          const otherUserName = otherUser?.name ?? '用户';

          event = owuiMessageToOneBotPrivateEvent(
            msg,
            channelId,
            otherOwuiUserId,
            otherUserName
          );
        } else {
          // 群组频道
          event = owuiMessageToOneBotGroupEvent(msg, channelId, channelName);
        }

        this.emit('message', event, channelId, msg);
      }

      // 清理过旧的 seenMessageIds（保留最近 1000 条）
      if (this.seenMessageIds.size > 1000) {
        const arr = Array.from(this.seenMessageIds);
        arr.slice(0, arr.length - 1000).forEach((id) => this.seenMessageIds.delete(id));
      }
    } catch (err) {
      logger.warn(`轮询频道 ${channelId} 失败:`, err);
    }
  }

  /**
   * 手动添加频道到监控列表
   */
  addChannel(channelId: string): void {
    if (!this.lastSeenAt.has(channelId)) {
      registerChannel(channelId);
      this.lastSeenAt.set(channelId, Date.now() / 1000);
    }
  }
}

export const poller = new ChannelPoller();
