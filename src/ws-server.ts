/**
 * OneBot 11 正向 WebSocket 服务器
 * 监听 /api、/event、/ 三个路径，分别提供 API 调用和事件推送服务
 *
 * 参考: docs/onebot-11/communication/ws.md
 *   - /api  : 客户端发送 API 请求，服务端返回结果
 *   - /event: 服务端推送事件，客户端只接收
 *   - /     : 同时提供 API 和事件推送（Universal）
 */

import { WebSocketServer, WebSocket } from 'ws';
import { IncomingMessage, createServer } from 'http';
import { config } from './config';
import { logger } from './logger';
import { handleApiRequest } from './api-handler';
import { eventDispatcher } from './event-dispatcher';
import type { ApiRequest } from './types/onebot';

/**
 * 验证访问令牌
 */
function verifyToken(req: IncomingMessage): boolean {
  if (!config.onebot.accessToken) return true;

  const url = new URL(req.url || '/', `http://localhost`);
  const queryToken = url.searchParams.get('access_token');
  const authHeader = req.headers.authorization;
  const headerToken = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : null;

  return (headerToken || queryToken) === config.onebot.accessToken;
}

/**
 * 发送生命周期连接事件
 */
function sendConnectEvent(ws: WebSocket): void {
  const event = {
    time: Math.floor(Date.now() / 1000),
    self_id: config.bot.selfId,
    post_type: 'meta_event',
    meta_event_type: 'lifecycle',
    sub_type: 'connect',
  };
  ws.send(JSON.stringify(event));
}

/**
 * 为 WebSocket 连接绑定 API 请求处理
 */
function bindApiHandler(ws: WebSocket): void {
  ws.on('message', async (data: Buffer) => {
    let req: ApiRequest;
    try {
      req = JSON.parse(data.toString()) as ApiRequest;
    } catch {
      logger.warn('收到无效的 WebSocket 消息（非 JSON）');
      return;
    }

    logger.debug('收到 WebSocket API 请求:', req);
    const response = await handleApiRequest(req);

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(response));
    }
  });
}

/**
 * 创建并启动正向 WebSocket 服务器
 */
export function createWsServer(): void {
  // 使用 HTTP 服务器 + noServer 模式，以便手动处理路径路由
  const httpServer = createServer();

  // /api 路径：仅 API 调用
  const apiWss = new WebSocketServer({ noServer: true });
  // /event 路径：仅事件推送
  const eventWss = new WebSocketServer({ noServer: true });
  // / 路径：Universal（API + 事件）
  const universalWss = new WebSocketServer({ noServer: true });

  // 路由升级请求
  httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
    // 鉴权
    if (!verifyToken(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }

    const url = new URL(req.url || '/', `http://localhost`);
    const pathname = url.pathname.replace(/\/$/, '') || '/';

    if (pathname === '/api') {
      apiWss.handleUpgrade(req, socket, head, (ws) => {
        apiWss.emit('connection', ws, req);
      });
    } else if (pathname === '/event') {
      eventWss.handleUpgrade(req, socket, head, (ws) => {
        eventWss.emit('connection', ws, req);
      });
    } else if (pathname === '/') {
      universalWss.handleUpgrade(req, socket, head, (ws) => {
        universalWss.emit('connection', ws, req);
      });
    } else {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
    }
  });

  // /api 连接处理：只处理 API 请求
  apiWss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    logger.info('WebSocket /api 客户端已连接');
    logger.debug(`WebSocket /api 客户端地址: ${req.socket.remoteAddress}`);
    bindApiHandler(ws);
    ws.on('error', (err) => logger.warn('WebSocket /api 错误:', err.message));
    ws.on('close', () => logger.debug('WebSocket /api 客户端断开'));
  });

  // /event 连接处理：只推送事件
  eventWss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    logger.info('WebSocket /event 客户端已连接');
    logger.debug(`WebSocket /event 客户端地址: ${req.socket.remoteAddress}`);
    eventDispatcher.addWsClient(ws);
    sendConnectEvent(ws);
    ws.on('error', (err) => logger.warn('WebSocket /event 错误:', err.message));
    ws.on('close', () => logger.debug('WebSocket /event 客户端断开'));
  });

  // / 连接处理：Universal（API + 事件）
  universalWss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    logger.info('WebSocket / Universal 客户端已连接');
    logger.debug(`WebSocket / Universal 客户端地址: ${req.socket.remoteAddress}`);
    eventDispatcher.addWsClient(ws);
    sendConnectEvent(ws);
    bindApiHandler(ws);
    ws.on('error', (err) => logger.warn('WebSocket / 错误:', err.message));
    ws.on('close', () => logger.debug('WebSocket / 客户端断开'));
  });

  const port = config.onebot.wsPort!;
  httpServer.listen(port, () => {
    logger.info(`OneBot WebSocket 服务器已启动，监听端口 ${port}`);
    logger.debug(`  ws://localhost:${port}/     (Universal: API + Event)`);
    logger.debug(`  ws://localhost:${port}/api  (仅 API 调用)`);
    logger.debug(`  ws://localhost:${port}/event (仅事件推送)`);
  });

  // 心跳定时器（每 30 秒发送一次）
  setInterval(() => {
    const heartbeat = {
      time: Math.floor(Date.now() / 1000),
      self_id: config.bot.selfId,
      post_type: 'meta_event',
      meta_event_type: 'heartbeat',
      status: { online: true, good: true },
      interval: 30000,
    };
    eventDispatcher.dispatch(heartbeat).catch((err) => {
      logger.debug('发送心跳失败:', err);
    });
  }, 30000);
}
