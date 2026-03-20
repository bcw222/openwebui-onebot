/**
 * OpenWebUI API 类型定义
 * 基于 openapi.json 中的 channels 相关接口
 */

export interface ChannelModel {
  id: string;
  user_id: string;
  type?: string | null;
  name: string;
  description?: string | null;
  is_private?: boolean | null;
  data?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
  access_control?: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
  updated_by?: string | null;
  archived_at?: number | null;
  archived_by?: string | null;
  deleted_at?: number | null;
  deleted_by?: string | null;
}

export interface ChannelListItemResponse extends ChannelModel {
  user_ids?: string[] | null;
  users?: UserIdNameStatusResponse[] | null;
  last_message_at?: number | null;
  unread_count: number;
}

export interface UserIdNameStatusResponse {
  id: string;
  name: string;
  is_active?: boolean | null;
  status_emoji?: string | null;
  status_message?: string | null;
  status_expires_at?: number | null;
}

export interface UserNameResponse {
  id: string;
  name: string;
  role: string;
}

export interface MessageModel {
  id: string;
  user_id: string;
  channel_id?: string | null;
  reply_to_id?: string | null;
  parent_id?: string | null;
  is_pinned: boolean;
  pinned_by?: string | null;
  pinned_at?: number | null;
  content: string;
  data?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
  created_at: number;
  updated_at: number;
}

export interface Reactions {
  name: string;
  users: Record<string, unknown>[];
  count: number;
}

export interface MessageUserResponse extends MessageModel {
  user?: UserNameResponse | null;
  reply_to_message?: MessageUserSlimResponse | null;
  latest_reply_at?: number | null;
  reply_count: number;
  reactions: Reactions[];
}

export interface MessageUserSlimResponse {
  id: string;
  user_id: string;
  channel_id?: string | null;
  reply_to_id?: string | null;
  parent_id?: string | null;
  is_pinned: boolean;
  content: string;
  created_at: number;
  updated_at: number;
  user?: UserNameResponse | null;
}

export interface MessageForm {
  temp_id?: string | null;
  content: string;
  reply_to_id?: string | null;
  parent_id?: string | null;
  data?: Record<string, unknown> | null;
  meta?: Record<string, unknown> | null;
}

export interface UserModel {
  id: string;
  email: string;
  username?: string | null;
  role: string;
  name: string;
  profile_image_url: string;
  last_active_at: number;
  updated_at: number;
  created_at: number;
}

export interface ChannelMembersResponse {
  users: UserModel[];
  total: number;
}

/**
 * Socket.IO 事件相关类型
 */
export interface ChannelMessage {
  id: string;
  channel_id: string;
  user_id: string;
  content: string;
  data?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  reply_to_id?: string | null;
  parent_id?: string | null;
  created_at: number;
  updated_at?: number;
  is_pinned?: boolean;
  user?: {
    id: string;
    name: string;
    role: string;
  };
}

export interface SocketChannelEvent {
  channel_id: string;
  message_id: string;
  data: {
    type: 'message' | 'message:update' | 'message:delete' | 'message:reaction:add' | 'message:reaction:remove' | 'channel:created';
    data?: ChannelMessage & { temp_id?: string };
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
