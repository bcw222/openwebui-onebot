/**
 * 消息格式转换：OpenWebUI ↔ OneBot 11
 */

import type { MessageSegment, Message } from './types/onebot';
import type { MessageUserResponse } from './types/openwebui';
import { config } from './config';

// OneBot user_id → OpenWebUI 用户名的映射（用于 @ 消息）
const oneBotIdToNameMap = new Map<number, string>();
// OneBot user_id → OpenWebUI user_id（UUID）的映射
const oneBotIdToOwuiIdMap = new Map<number, string>();

/**
 * 注册用户名映射（在收到消息时调用）
 */
export function registerUserName(oneBotUserId: number, name: string, owuiUserId?: string): void {
  oneBotIdToNameMap.set(oneBotUserId, name);
  if (owuiUserId) {
    oneBotIdToOwuiIdMap.set(oneBotUserId, owuiUserId);
  }
}

/**
 * 将 OpenWebUI 消息内容（Markdown 文本）转换为 OneBot 消息段数组
 * OpenWebUI 使用纯文本/Markdown，OneBot 使用消息段
 *
 * OpenWebUI 的 @ 提及格式：<@U:{user_id}|{username}>
 * 例如：<@U:5b7b0708-a864-4569-a4d8-9fc3736d5399|Bot01>
 */
export function owuiContentToOneBotSegments(content: string): MessageSegment[] {
  const segments: MessageSegment[] = [];

  if (!content.trim()) return segments;

  // 解析 OpenWebUI 的 Slack 风格 @ 提及：<@U:{user_id}|{username}>
  const atPattern = /<@U:([^|>]+)\|([^>]+)>/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = atPattern.exec(content)) !== null) {
    // 添加 @ 之前的文本
    if (match.index > lastIndex) {
      const text = content.slice(lastIndex, match.index);
      if (text) {
        segments.push({ type: 'text', data: { text } });
      }
    }

    // 将 OpenWebUI user_id 转换为 OneBot user_id
    const owuiUserId = match[1];
    const username = match[2];
    const oneBotUserId = userIdToOneBotId(owuiUserId);

    // 注册用户名和 UUID 映射
    registerUserName(oneBotUserId, username, owuiUserId);

    segments.push({
      type: 'at',
      data: { qq: String(oneBotUserId) },
    });

    lastIndex = match.index + match[0].length;
  }

  // 添加剩余文本（包括没有 @ 提及时的整个内容）
  if (lastIndex < content.length) {
    const text = content.slice(lastIndex);
    if (text) {
      segments.push({ type: 'text', data: { text } });
    }
  }

  return segments;
}

/**
 * 将 OneBot 消息（字符串或消息段数组）转换为 OpenWebUI 消息内容字符串
 */
export function oneBotMessageToOwuiContent(message: Message): string {
  if (typeof message === 'string') {
    return message;
  }

  // 消息段数组 → 文本
  return message
    .map((seg) => {
      switch (seg.type) {
        case 'text':
          return seg.data.text;
        case 'at': {
          const qq = seg.data.qq;
          // 如果是 "all"，表示 @全体成员
          if (qq === 'all') return '@全体成员';

          const userId = parseInt(qq, 10);
          if (!isNaN(userId)) {
            // 尝试从映射表中获取 OpenWebUI user_id 和用户名
            const owuiUserId = oneBotIdToOwuiIdMap.get(userId);
            const name = oneBotIdToNameMap.get(userId);
            if (owuiUserId && name) {
              // 使用 OpenWebUI 的 Slack 风格提及格式
              return `<@U:${owuiUserId}|${name}>`;
            }
            if (name) {
              return `@${name}`;
            }
          }
          // 否则直接使用 qq 号
          return `@${qq}`;
        }
        case 'image':
          // 图片消息：返回图片 URL 或文件名
          return seg.data.url ? `[图片: ${seg.data.url}]` : '[图片]';
        case 'record':
          // 语音消息：OpenWebUI 频道不支持音频
          return '[语音消息]';
        case 'video':
          return '[视频消息]';
        case 'reply':
          // 回复消息：忽略，由 reply_to_id 处理
          return '';
        case 'face':
          return `[表情: ${seg.data.id}]`;
        default:
          return `[${seg.type}]`;
      }
    })
    .join('');
}

/**
 * 从 OneBot 消息段中提取回复的消息 ID（reply 段）
 */
export function extractReplyId(message: Message): string | null {
  if (typeof message === 'string') return null;
  const replySeg = message.find((s) => s.type === 'reply');
  if (replySeg && replySeg.type === 'reply') {
    return replySeg.data.id;
  }
  return null;
}

/**
 * 将 OpenWebUI 频道 ID 映射为 OneBot group_id（数字）
 * 使用简单的字符串哈希，保证同一频道 ID 始终对应同一 group_id
 */
export function channelIdToGroupId(channelId: string): number {
  let hash = 0;
  for (let i = 0; i < channelId.length; i++) {
    const char = channelId.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash; // 转为 32 位整数
  }
  // 确保为正数，范围在 100000000 ~ 999999999
  return Math.abs(hash) % 900000000 + 100000000;
}

/**
 * 频道 ID ↔ group_id 双向映射表
 */
const groupIdToChannelIdMap = new Map<number, string>();
const channelIdToGroupIdMap = new Map<string, number>();

export function registerChannel(channelId: string): number {
  if (channelIdToGroupIdMap.has(channelId)) {
    return channelIdToGroupIdMap.get(channelId)!;
  }
  const groupId = channelIdToGroupId(channelId);
  channelIdToGroupIdMap.set(channelId, groupId);
  groupIdToChannelIdMap.set(groupId, channelId);
  return groupId;
}

export function getChannelIdByGroupId(groupId: number): string | undefined {
  return groupIdToChannelIdMap.get(groupId);
}

export function getGroupIdByChannelId(channelId: string): number | undefined {
  return channelIdToGroupIdMap.get(channelId);
}

/**
 * 将 OpenWebUI 用户 ID（字符串 UUID）映射为 OneBot user_id（数字）
 */
export function userIdToOneBotId(userId: string): number {
  let hash = 0;
  for (let i = 0; i < userId.length; i++) {
    const char = userId.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash = hash & hash;
  }
  return Math.abs(hash) % 900000000 + 100000000;
}

/**
 * 将 OpenWebUI 消息 ID（字符串 UUID）映射为 OneBot message_id（数字）
 */
const msgIdMap = new Map<string, number>();
const msgIdReverseMap = new Map<number, string>();
/** 消息 ID → 频道 ID 的映射（用于 get_msg 查询） */
const msgIdToChannelIdMap = new Map<string, string>();
let msgIdCounter = 1;

export function registerMessageId(owuiMsgId: string, channelId?: string): number {
  if (msgIdMap.has(owuiMsgId)) {
    if (channelId) msgIdToChannelIdMap.set(owuiMsgId, channelId);
    return msgIdMap.get(owuiMsgId)!;
  }
  const oneBotMsgId = msgIdCounter++;
  msgIdMap.set(owuiMsgId, oneBotMsgId);
  msgIdReverseMap.set(oneBotMsgId, owuiMsgId);
  if (channelId) msgIdToChannelIdMap.set(owuiMsgId, channelId);
  return oneBotMsgId;
}

export function getOwuiMessageId(oneBotMsgId: number): string | undefined {
  return msgIdReverseMap.get(oneBotMsgId);
}

export function getOneBotMessageId(owuiMsgId: string): number | undefined {
  return msgIdMap.get(owuiMsgId);
}

export function getChannelIdByMessageId(owuiMsgId: string): string | undefined {
  return msgIdToChannelIdMap.get(owuiMsgId);
}

// ===== 内部工具函数 =====

/**
 * 将时间戳转换为秒级 Unix 时间戳
 */
function toTimeSec(ts: number): number {
  if (ts > 1e15) return Math.floor(ts / 1e6); // 微秒 → 秒
  if (ts > 1e12) return Math.floor(ts / 1e3); // 毫秒 → 秒
  return Math.floor(ts); // 已经是秒
}

/**
 * 处理引用消息段（在消息段前插入 reply 段）
 */
function prependReplySegment(
  segments: MessageSegment[],
  replyToId: string,
  channelId: string
): void {
  const replyOneBotId = getOneBotMessageId(replyToId) ?? registerMessageId(replyToId, channelId);
  segments.unshift({
    type: 'reply',
    data: { id: String(replyOneBotId) },
  });
}

// ===== 事件转换函数 =====

/**
 * 将 OpenWebUI 群组频道消息转换为 OneBot GroupMessageEvent 数据
 */
export function owuiMessageToOneBotGroupEvent(
  msg: MessageUserResponse,
  channelId: string,
  channelName: string
): object {
  const groupId = getGroupIdByChannelId(channelId) ?? registerChannel(channelId);
  const userId = userIdToOneBotId(msg.user_id);
  const messageId = registerMessageId(msg.id, channelId);
  const segments = owuiContentToOneBotSegments(msg.content);

  // 注册用户名映射（用于 @ 消息转换）
  if (msg.user?.name) {
    registerUserName(userId, msg.user.name, msg.user_id);
  }

  // 处理引用（回复）消息
  if (msg.reply_to_id) {
    prependReplySegment(segments, msg.reply_to_id, channelId);
  }

  return {
    time: toTimeSec(msg.created_at),
    self_id: config.bot.selfId,
    post_type: 'message',
    message_type: 'group',
    sub_type: 'normal',
    message_id: messageId,
    group_id: groupId,
    user_id: userId,
    anonymous: null,
    message: segments,
    raw_message: msg.content,
    font: 0,
    sender: {
      user_id: userId,
      nickname: msg.user?.name ?? '未知用户',
      card: msg.user?.name ?? '',
      sex: 'unknown',
      age: 0,
      area: '',
      level: '0',
      role: 'member',
      title: '',
    },
    // 附加频道名称（非标准字段）
    group_name: channelName,
  };
}

/**
 * 将 OpenWebUI DM 频道消息转换为 OneBot PrivateMessageEvent 数据
 * DM 频道中，消息发送者是 msg.user_id，对方是 otherUserId
 */
export function owuiMessageToOneBotPrivateEvent(
  msg: MessageUserResponse,
  channelId: string,
  otherOwuiUserId: string,
  otherUserName: string
): object {
  const userId = userIdToOneBotId(msg.user_id);
  const messageId = registerMessageId(msg.id, channelId);
  const segments = owuiContentToOneBotSegments(msg.content);

  // 注册用户名映射
  if (msg.user?.name) {
    registerUserName(userId, msg.user.name, msg.user_id);
  }

  // 注册对方用户名映射
  const otherOneBotUserId = userIdToOneBotId(otherOwuiUserId);
  registerUserName(otherOneBotUserId, otherUserName, otherOwuiUserId);

  // 处理引用消息
  if (msg.reply_to_id) {
    prependReplySegment(segments, msg.reply_to_id, channelId);
  }

  return {
    time: toTimeSec(msg.created_at),
    self_id: config.bot.selfId,
    post_type: 'message',
    message_type: 'private',
    sub_type: 'friend',
    message_id: messageId,
    user_id: userId,
    message: segments,
    raw_message: msg.content,
    font: 0,
    sender: {
      user_id: userId,
      nickname: msg.user?.name ?? '未知用户',
      sex: 'unknown',
      age: 0,
    },
  };
}
