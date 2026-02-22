import axios, { AxiosInstance } from 'axios';
import https from 'https';
import { config } from './config';
import { logger } from './logger';
import type {
  ChannelListItemResponse,
  ChannelModel,
  MessageUserResponse,
  MessageModel,
  MessageForm,
  UserModel,
} from './types/openwebui';

export class OpenWebUIClient {
  private http: AxiosInstance;

  constructor() {
    this.http = axios.create({
      baseURL: config.openwebui.baseUrl,
      headers: {
        Authorization: `Bearer ${config.openwebui.token}`,
        'Content-Type': 'application/json',
      },
      timeout: config.requestTimeout,
      // 忽略自签名证书（适用于本地/内网 HTTPS 部署）
      httpsAgent: new https.Agent({ rejectUnauthorized: false }),
    });

    this.http.interceptors.response.use(
      (res) => res,
      (err) => {
        const status = err.response?.status;
        const data = err.response?.data;
        logger.error(`OpenWebUI API 请求失败: ${err.config?.url} [${status}]`, data);
        return Promise.reject(err);
      }
    );
  }

  /**
   * 获取所有频道列表
   */
  async getChannels(): Promise<ChannelListItemResponse[]> {
    const res = await this.http.get<ChannelListItemResponse[]>('/api/v1/channels/');
    return res.data;
  }

  /**
   * 获取频道详情
   */
  async getChannel(channelId: string): Promise<ChannelModel | null> {
    try {
      const res = await this.http.get<ChannelModel>(`/api/v1/channels/${channelId}`);
      return res.data;
    } catch {
      return null;
    }
  }

  /**
   * 获取频道消息列表（分页）
   */
  async getChannelMessages(
    channelId: string,
    skip = 0,
    limit = 50
  ): Promise<MessageUserResponse[]> {
    const res = await this.http.get<MessageUserResponse[]>(
      `/api/v1/channels/${channelId}/messages`,
      { params: { skip, limit } }
    );
    return res.data;
  }

  /**
   * 发送频道消息
   */
  async postChannelMessage(
    channelId: string,
    form: MessageForm
  ): Promise<MessageModel | null> {
    const res = await this.http.post<MessageModel | null>(
      `/api/v1/channels/${channelId}/messages/post`,
      form
    );
    return res.data;
  }

  /**
   * 获取单条频道消息
   */
  async getChannelMessage(channelId: string, messageId: string): Promise<MessageUserResponse | null> {
    try {
      const res = await this.http.get<MessageUserResponse>(
        `/api/v1/channels/${channelId}/messages/${messageId}`
      );
      return res.data;
    } catch {
      return null;
    }
  }

  /**
   * 删除频道消息
   */
  async deleteChannelMessage(channelId: string, messageId: string): Promise<boolean> {
    const res = await this.http.delete<boolean>(
      `/api/v1/channels/${channelId}/messages/${messageId}/delete`
    );
    return res.data;
  }

  /**
   * 获取频道成员列表
   */
  async getChannelMembers(
    channelId: string,
    page = 1
  ): Promise<{ users: UserModel[]; total: number }> {
    const res = await this.http.get<{ users: UserModel[]; total: number }>(
      `/api/v1/channels/${channelId}/members`,
      { params: { page } }
    );
    return res.data;
  }

  /**
   * 获取当前登录用户信息
   */
  async getSelfInfo(): Promise<UserModel> {
    const res = await this.http.get<UserModel>('/api/v1/auths/');
    return res.data;
  }

  /**
   * 获取用户信息
   */
  async getUserById(userId: string): Promise<UserModel | null> {
    try {
      const res = await this.http.get<UserModel>(`/api/v1/users/${userId}`);
      return res.data;
    } catch {
      return null;
    }
  }
}

// 单例
export const openwebuiClient = new OpenWebUIClient();
