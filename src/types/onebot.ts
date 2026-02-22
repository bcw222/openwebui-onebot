/**
 * OneBot 11 协议类型定义
 * 参考: https://github.com/botuniverse/onebot-11
 */

// ===== 消息段类型 =====

export interface TextSegment {
  type: 'text';
  data: { text: string };
}

export interface AtSegment {
  type: 'at';
  data: { qq: string };
}

export interface ImageSegment {
  type: 'image';
  data: {
    file: string;
    url?: string;
    type?: 'flash';
  };
}

export interface ReplySegment {
  type: 'reply';
  data: { id: string };
}

export interface FaceSegment {
  type: 'face';
  data: { id: string };
}

export type MessageSegment =
  | TextSegment
  | AtSegment
  | ImageSegment
  | ReplySegment
  | FaceSegment
  | { type: string; data: Record<string, string> };

export type Message = string | MessageSegment[];

// ===== 事件类型 =====

export interface BaseEvent {
  time: number;
  self_id: number;
  post_type: string;
}

export interface GroupMessageEvent extends BaseEvent {
  post_type: 'message';
  message_type: 'group';
  sub_type: 'normal' | 'anonymous' | 'notice';
  message_id: number;
  group_id: number;
  user_id: number;
  anonymous: null | {
    id: number;
    name: string;
    flag: string;
  };
  message: MessageSegment[];
  raw_message: string;
  font: number;
  sender: GroupSender;
}

export interface PrivateMessageEvent extends BaseEvent {
  post_type: 'message';
  message_type: 'private';
  sub_type: 'friend' | 'group' | 'other';
  message_id: number;
  user_id: number;
  message: MessageSegment[];
  raw_message: string;
  font: number;
  sender: PrivateSender;
}

export interface GroupSender {
  user_id: number;
  nickname: string;
  card: string;
  sex: 'male' | 'female' | 'unknown';
  age: number;
  area: string;
  level: string;
  role: 'owner' | 'admin' | 'member';
  title: string;
}

export interface PrivateSender {
  user_id: number;
  nickname: string;
  sex: 'male' | 'female' | 'unknown';
  age: number;
}

export interface MetaEvent extends BaseEvent {
  post_type: 'meta_event';
  meta_event_type: 'lifecycle' | 'heartbeat';
}

export interface LifecycleEvent extends MetaEvent {
  meta_event_type: 'lifecycle';
  sub_type: 'enable' | 'disable' | 'connect';
}

export interface HeartbeatEvent extends MetaEvent {
  meta_event_type: 'heartbeat';
  status: Record<string, unknown>;
  interval: number;
}

export type OneBotEvent =
  | GroupMessageEvent
  | PrivateMessageEvent
  | LifecycleEvent
  | HeartbeatEvent;

// ===== API 请求/响应类型 =====

export interface ApiRequest {
  action: string;
  params: Record<string, unknown>;
  echo?: string | number;
}

export interface ApiResponse {
  status: 'ok' | 'failed';
  retcode: number;
  data: unknown;
  echo?: string | number;
}

// ===== API 参数类型 =====

export interface SendGroupMsgParams {
  group_id: number;
  message: Message;
  auto_escape?: boolean;
}

export interface SendPrivateMsgParams {
  user_id: number;
  message: Message;
  auto_escape?: boolean;
}

export interface GetGroupInfoParams {
  group_id: number;
  no_cache?: boolean;
}

export interface GetGroupMemberInfoParams {
  group_id: number;
  user_id: number;
  no_cache?: boolean;
}

export interface GetGroupMemberListParams {
  group_id: number;
}

export interface GetMsgParams {
  message_id: number;
}

export interface DeleteMsgParams {
  message_id: number;
}

// ===== API 响应数据类型 =====

export interface GroupInfo {
  group_id: number;
  group_name: string;
  member_count: number;
  max_member_count: number;
}

export interface GroupMemberInfo {
  group_id: number;
  user_id: number;
  nickname: string;
  card: string;
  sex: 'male' | 'female' | 'unknown';
  age: number;
  area: string;
  join_time: number;
  last_sent_time: number;
  level: string;
  role: 'owner' | 'admin' | 'member';
  unfriendly: boolean;
  title: string;
  title_expire_time: number;
  card_changeable: boolean;
}

export interface LoginInfo {
  user_id: number;
  nickname: string;
}

export interface MessageInfo {
  time: number;
  message_type: string;
  message_id: number;
  real_id: number;
  sender: GroupSender | PrivateSender;
  message: MessageSegment[];
}

export interface SendMsgResult {
  message_id: number;
}
