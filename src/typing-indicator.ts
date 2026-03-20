import { config } from './config';
import { logger } from './logger';
import { openWebUISocketClient } from './socket-client';
import { getChannelIdByGroupId } from './message-converter';
import { getDmChannelIdByOneBotUserId } from './api-handler';

function resolveChannelId(event: Record<string, unknown>): string | null {
  const messageType = event.message_type as string | undefined;
  if (messageType === 'group') {
    const groupId = event.group_id as number | undefined;
    if (!groupId) return null;
    return getChannelIdByGroupId(groupId) || null;
  }

  if (messageType === 'private') {
    const userId = event.user_id as number | undefined;
    if (!userId) return null;
    return getDmChannelIdByOneBotUserId(userId) || null;
  }

  return null;
}

class TypingIndicatorManager {
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private refreshTimers = new Map<string, ReturnType<typeof setInterval>>();

  startForEvent(event: object): void {
    const channelId = resolveChannelId(event as Record<string, unknown>);
    if (!channelId) return;
    this.start(channelId);
  }

  stopForEvent(event: object): void {
    const channelId = resolveChannelId(event as Record<string, unknown>);
    if (!channelId) return;
    this.stop(channelId);
  }

  start(channelId: string): void {
    if (!openWebUISocketClient.isConnected()) {
      logger.debug(`[Typing] Socket.IO 未连接，跳过频道 ${channelId} 的打字指示器`);
      return;
    }

    this.stop(channelId);

    logger.debug(`[Typing] 开始频道 ${channelId} 的打字指示器，超时 ${config.typingTimeoutMs}ms`);
    openWebUISocketClient.setTypingIndicator(channelId, true);

    const refreshTimer = setInterval(() => {
      openWebUISocketClient.setTypingIndicator(channelId, true);
    }, 4000);
    this.refreshTimers.set(channelId, refreshTimer);

    const timeout = setTimeout(() => {
      logger.debug(`[Typing] 频道 ${channelId} 的打字指示器超时自动关闭`);
      this.stop(channelId);
    }, config.typingTimeoutMs);
    this.timers.set(channelId, timeout);
  }

  stop(channelId: string): void {
    const timeout = this.timers.get(channelId);
    if (timeout) {
      clearTimeout(timeout);
      this.timers.delete(channelId);
    }

    const refreshTimer = this.refreshTimers.get(channelId);
    if (refreshTimer) {
      clearInterval(refreshTimer);
      this.refreshTimers.delete(channelId);
    }

    if (openWebUISocketClient.isConnected()) {
      logger.debug(`[Typing] 关闭频道 ${channelId} 的打字指示器`);
      openWebUISocketClient.setTypingIndicator(channelId, false);
    }
  }

  stopAll(): void {
    for (const channelId of Array.from(this.timers.keys())) {
      this.stop(channelId);
    }
  }
}

export const typingIndicatorManager = new TypingIndicatorManager();
