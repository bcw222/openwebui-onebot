/**
 * OneBot 11 API 动作处理器
 * 处理来自客户端的 API 请求，调用 OpenWebUI API
 */

import { openwebuiClient } from './openwebui-client';
import { logger } from './logger';
import { config } from './config';
import {
  oneBotMessageToOwuiContent,
  extractReplyId,
  getChannelIdByGroupId,
  getOwuiMessageId,
  registerChannel,
  registerMessageId,
  userIdToOneBotId,
  getGroupIdByChannelId,
  owuiContentToOneBotSegments,
  getChannelIdByMessageId,
} from './message-converter';
import { openWebUISocketClient } from './socket-client';
import { typingIndicatorManager } from './typing-indicator';
import type { Message } from './types/onebot';

/** OneBot user_id → DM 频道 ID 的映射 */
const dmChannelByOneBotUserId = new Map<number, string>();

/**
 * 注册 DM 频道映射（由 poller 调用）
 */
export function registerDmChannel(oneBotUserId: number, channelId: string): void {
  dmChannelByOneBotUserId.set(oneBotUserId, channelId);
}

export function getDmChannelIdByOneBotUserId(oneBotUserId: number): string | undefined {
  return dmChannelByOneBotUserId.get(oneBotUserId);
}
import type {
  ApiRequest,
  ApiResponse,
  SendGroupMsgParams,
  GroupInfo,
  GroupMemberInfo,
  LoginInfo,
} from './types/onebot';

/**
 * 处理 OneBot API 请求，返回响应
 */
export async function handleApiRequest(req: ApiRequest): Promise<ApiResponse> {
  const { action, params, echo } = req;

  logger.debug(`处理 API 请求: ${action}`, params);

  try {
    const data = await dispatch(action, params as Record<string, unknown>);
    return {
      status: 'ok',
      retcode: 0,
      data,
      echo,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`API 请求失败: ${action} - ${message}`);
    return {
      status: 'failed',
      retcode: 1400,
      data: null,
      echo,
    };
  }
}

/**
 * 分发 API 请求到对应处理函数
 */
async function dispatch(
  action: string,
  params: Record<string, unknown>
): Promise<unknown> {
  switch (action) {
    // ===== 消息相关 =====
    case 'send_msg': {
      const msgType = params.message_type as string;
      if (msgType === 'group' || params.group_id) {
        return sendGroupMsg(params as unknown as SendGroupMsgParams);
      }
      throw new Error('不支持的消息类型');
    }

    case 'send_group_msg':
      return sendGroupMsg(params as unknown as SendGroupMsgParams);

    case 'send_private_msg':
      return sendPrivateMsg(
        params.user_id as number,
        params.message as import('./types/onebot').Message
      );

    case 'delete_msg':
      return deleteMsg(params.message_id as number);

    case 'get_msg': {
      // message_id 可能是数字或字符串
      const msgId = params.message_id ?? params.id;
      return getMsg(typeof msgId === 'string' ? parseInt(msgId, 10) : (msgId as number));
    }

    // ===== 群组相关 =====
    case 'get_group_info':
      return getGroupInfo(params.group_id as number);

    case 'get_group_list':
      return getGroupList();

    case 'get_group_member_info':
      return getGroupMemberInfo(
        params.group_id as number,
        params.user_id as number
      );

    case 'get_group_member_list':
      return getGroupMemberList(params.group_id as number);

    // ===== 账号相关 =====
    case 'get_login_info':
      return getLoginInfo();

    case 'get_stranger_info':
      return getStrangerInfo(params.user_id as number);

    case 'get_friend_list':
      return [];

    // ===== 系统相关 =====
    case 'get_status':
      return {
        online: true,
        good: true,
      };

    case 'get_version_info':
      return {
        app_name: 'openwebui-onebot',
        app_version: '1.0.0',
        protocol_version: 'v11',
      };

    case 'set_group_card':
    case 'set_group_name':
    case 'set_group_kick':
    case 'set_group_ban':
    case 'set_group_admin':
    case 'set_group_whole_ban':
    case 'set_group_leave':
      // 这些操作 OpenWebUI 不支持，返回成功但不执行
      logger.warn(`API ${action} 不支持，已忽略`);
      return null;

    default:
      logger.warn(`未知 API 动作: ${action}`);
      throw new Error(`不支持的 API: ${action}`);
  }
}

/**
 * 发送群组消息（映射到 OpenWebUI 频道消息）
 */
function createTempMessageId(channelId: string): string {
  return `onebot-${channelId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function sendGroupMsg(params: SendGroupMsgParams): Promise<{ message_id: number }> {
  const { group_id, message } = params;

  const channelId = getChannelIdByGroupId(group_id);
  if (!channelId) {
    throw new Error(`找不到 group_id ${group_id} 对应的频道`);
  }

  // 发送打字指示器（如果 Socket.IO 已连接）
  openWebUISocketClient.sendTypingIndicator(channelId);

  // 提取引用回复 ID
  const replyOneBotId = extractReplyId(message);
  const replyOwuiId = replyOneBotId ? getOwuiMessageId(parseInt(replyOneBotId, 10)) : undefined;

  // 转换消息内容
  const content = oneBotMessageToOwuiContent(message);
  if (!content.trim()) {
    throw new Error('消息内容为空');
  }

  const result = await openwebuiClient.postChannelMessage(channelId, {
    content,
    ...(replyOwuiId ? { reply_to_id: replyOwuiId } : {}),
  });

  if (!result) {
    throw new Error('发送消息失败');
  }

  const messageId = registerMessageId(result.id, channelId);
  typingIndicatorManager.stop(channelId);
  logger.debug(`消息已发送到频道 ${channelId}: ${content.substring(0, 50)}`);

  return { message_id: messageId };
}

/**
 * 删除消息
 */
async function deleteMsg(messageId: number): Promise<null> {
  const owuiMsgId = getOwuiMessageId(messageId);
  if (!owuiMsgId) {
    throw new Error(`找不到 message_id ${messageId} 对应的消息`);
  }

  // 需要知道消息所在的频道 ID，这里需要额外存储
  // 简化处理：遍历所有频道查找
  const channels = await openwebuiClient.getChannels();
  for (const channel of channels) {
    try {
      const success = await openwebuiClient.deleteChannelMessage(channel.id, owuiMsgId);
      if (success) {
        logger.info(`消息 ${owuiMsgId} 已从频道 ${channel.id} 删除`);
        return null;
      }
    } catch {
      // 继续尝试下一个频道
    }
  }

  throw new Error(`删除消息失败: ${owuiMsgId}`);
}

/**
 * 获取消息详情
 */
async function getMsg(messageId: number): Promise<unknown> {
  const owuiMsgId = getOwuiMessageId(messageId);
  if (!owuiMsgId) {
    throw new Error(`找不到 message_id ${messageId}`);
  }

  // 先尝试从已知的频道 ID 映射中查找
  const knownChannelId = getChannelIdByMessageId(owuiMsgId);

  // 获取所有频道
  const channels = await openwebuiClient.getChannels();

  // 优先查找已知频道
  const channelsToSearch = knownChannelId
    ? [{ id: knownChannelId }, ...channels.filter(c => c.id !== knownChannelId)]
    : channels;

  for (const channel of channelsToSearch) {
    try {
      // 直接通过消息 ID 获取单条消息（不需要遍历列表）
      const msg = await openwebuiClient.getChannelMessage(channel.id, owuiMsgId);
      if (msg) {
        const groupId = registerChannel(channel.id);
        const userId = userIdToOneBotId(msg.user_id);
        const ts = msg.created_at;
        let timeSec: number;
        if (ts > 1e15) timeSec = Math.floor(ts / 1e6);
        else if (ts > 1e12) timeSec = Math.floor(ts / 1e3);
        else timeSec = Math.floor(ts);

        return {
          time: timeSec,
          message_type: 'group',
          message_id: messageId,
          real_id: messageId,
          group_id: groupId,
          sender: {
            user_id: userId,
            nickname: msg.user?.name ?? '未知',
            card: msg.user?.name ?? '',
            sex: 'unknown',
            age: 0,
            area: '',
            level: '0',
            role: 'member',
            title: '',
          },
          message: owuiContentToOneBotSegments(msg.content),
          raw_message: msg.content,
        };
      }
    } catch {
      // 继续查找下一个频道
    }
  }

  // 找不到消息，返回基本信息
  return {
    time: Math.floor(Date.now() / 1000),
    message_type: 'group',
    message_id: messageId,
    real_id: messageId,
    sender: { user_id: 0, nickname: '未知' },
    message: [{ type: 'text', data: { text: '' } }],
    raw_message: '',
  };
}

/**
 * 获取群组信息（映射到 OpenWebUI 频道）
 */
async function getGroupInfo(groupId: number): Promise<GroupInfo> {
  let channelId = getChannelIdByGroupId(groupId);

  // 如果找不到映射，尝试从所有频道中重新注册
  if (!channelId) {
    const channels = await openwebuiClient.getChannels();
    for (const ch of channels) {
      if (ch.type === 'dm') continue; // DM 频道不映射为群组
      const gid = registerChannel(ch.id);
      if (gid === groupId) {
        channelId = ch.id;
        break;
      }
    }
  }

  if (!channelId) {
    throw new Error(`找不到 group_id ${groupId} 对应的频道`);
  }

  const channel = await openwebuiClient.getChannel(channelId);
  if (!channel) {
    throw new Error(`频道 ${channelId} 不存在`);
  }

  let memberCount = 0;
  try {
    const members = await openwebuiClient.getChannelMembers(channelId);
    memberCount = members.total;
  } catch {
    // 忽略成员数获取失败
  }

  // 群组名称：使用频道名称（DM 频道名称为空，但 DM 不应该走这里）
  const groupName = channel.name || `频道 ${channelId.slice(0, 8)}`;

  return {
    group_id: groupId,
    group_name: groupName,
    member_count: memberCount,
    max_member_count: 10000,
  };
}

/**
 * 获取所有群组列表（只返回群组频道，不包括 DM 频道）
 */
async function getGroupList(): Promise<GroupInfo[]> {
  const channels = await openwebuiClient.getChannels();
  return channels
    .filter(ch => ch.type !== 'dm')
    .map((ch) => {
      const groupId = registerChannel(ch.id);
      return {
        group_id: groupId,
        group_name: ch.name,
        member_count: 0,
        max_member_count: 10000,
      };
    });
}

/**
 * 获取群成员信息
 */
async function getGroupMemberInfo(
  groupId: number,
  userId: number
): Promise<GroupMemberInfo> {
  const channelId = getChannelIdByGroupId(groupId);
  if (!channelId) {
    throw new Error(`找不到 group_id ${groupId} 对应的频道`);
  }

  // 简化：返回基本信息
  return {
    group_id: groupId,
    user_id: userId,
    nickname: '用户',
    card: '',
    sex: 'unknown',
    age: 0,
    area: '',
    join_time: 0,
    last_sent_time: 0,
    level: '0',
    role: 'member',
    unfriendly: false,
    title: '',
    title_expire_time: 0,
    card_changeable: false,
  };
}

/**
 * 获取群成员列表
 */
async function getGroupMemberList(groupId: number): Promise<GroupMemberInfo[]> {
  const channelId = getChannelIdByGroupId(groupId);
  if (!channelId) {
    throw new Error(`找不到 group_id ${groupId} 对应的频道`);
  }

  try {
    const result = await openwebuiClient.getChannelMembers(channelId);
    return result.users.map((user) => ({
      group_id: groupId,
      user_id: userIdToOneBotId(user.id),
      nickname: user.name,
      card: user.name,
      sex: 'unknown' as const,
      age: 0,
      area: '',
      join_time: user.created_at,
      last_sent_time: user.last_active_at,
      level: '0',
      role: 'member' as const,
      unfriendly: false,
      title: '',
      title_expire_time: 0,
      card_changeable: false,
    }));
  } catch {
    return [];
  }
}

/**
 * 获取登录信息（机器人自身信息）
 */
async function getLoginInfo(): Promise<LoginInfo> {
  return {
    user_id: config.bot.selfId,
    nickname: config.bot.nickname,
  };
}

/**
 * 获取陌生人信息
 */
async function getStrangerInfo(userId: number): Promise<unknown> {
  return {
    user_id: userId,
    nickname: '用户',
    sex: 'unknown',
    age: 0,
  };
}

/**
 * 发送私聊消息（映射到 OpenWebUI DM 频道）
 */
async function sendPrivateMsg(userId: number, message: Message): Promise<{ message_id: number }> {
  // 查找对应的 DM 频道
  const channelId = dmChannelByOneBotUserId.get(userId);
  if (!channelId) {
    throw new Error(`找不到 user_id ${userId} 对应的 DM 频道，请先收到该用户的私信`);
  }

  // 发送打字指示器（如果 Socket.IO 已连接）
  openWebUISocketClient.sendTypingIndicator(channelId);

  // 提取引用回复 ID
  const replyOneBotId = extractReplyId(message);
  const replyOwuiId = replyOneBotId ? getOwuiMessageId(parseInt(replyOneBotId, 10)) : undefined;

  const content = oneBotMessageToOwuiContent(message);
  if (!content.trim()) {
    throw new Error('消息内容为空');
  }

  const result = await openwebuiClient.postChannelMessage(channelId, {
    content,
    ...(replyOwuiId ? { reply_to_id: replyOwuiId } : {}),
  });

  if (!result) {
    throw new Error('发送私聊消息失败');
  }

  const messageId = registerMessageId(result.id, channelId);
  typingIndicatorManager.stop(channelId);
  logger.debug(`私聊消息已发送到 DM 频道 ${channelId}: ${content.substring(0, 50)}`);

  return { message_id: messageId };
}
