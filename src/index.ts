/**
 * OpenWebUI OneBot 服务主入口
 * 将 OpenWebUI 频道聊天暴露为 OneBot 11 协议服务
 *
 * 支持全部 4 种 OneBot 11 通信方式（均可选）：
 *   1. 正向 HTTP API          - ONEBOT_HTTP_PORT
 *   2. HTTP POST 上报（反向 HTTP）- ONEBOT_HTTP_POST_URL
 *   3. 正向 WebSocket         - ONEBOT_WS_PORT
 *   4. 反向 WebSocket         - ONEBOT_WS_REVERSE_URL / ONEBOT_WS_REVERSE_API_URL / ONEBOT_WS_REVERSE_EVENT_URL
 */

import { config } from './config';
import { logger } from './logger';
import { poller } from './poller';
import { eventDispatcher } from './event-dispatcher';
import { createHttpServer } from './http-server';
import { createWsServer } from './ws-server';
import { reverseWsManager } from './ws-reverse-client';

async function main(): Promise<void> {
  logger.info('=== OpenWebUI OneBot 服务启动 ===');
  logger.info(`OpenWebUI 地址: ${config.openwebui.baseUrl}`);
  logger.info(`机器人 ID: ${config.bot.selfId} (${config.bot.nickname})`);

  let enabledCount = 0;

  // 1. 正向 HTTP API 服务器
  if (config.onebot.httpPort !== null) {
    createHttpServer();
    enabledCount++;
  } else {
    logger.info('[1] 正向 HTTP API: 未配置（ONEBOT_HTTP_PORT 为空），跳过');
  }

  // 2. HTTP POST 上报（通过 event-dispatcher 实现，无需单独启动）
  if (config.onebot.httpPostUrl) {
    logger.info(`[2] HTTP POST 上报: ${config.onebot.httpPostUrl}`);
    enabledCount++;
  } else {
    logger.info('[2] HTTP POST 上报: 未配置（ONEBOT_HTTP_POST_URL 为空），跳过');
  }

  // 3. 正向 WebSocket 服务器
  if (config.onebot.wsPort !== null) {
    createWsServer();
    enabledCount++;
  } else {
    logger.info('[3] 正向 WebSocket: 未配置（ONEBOT_WS_PORT 为空），跳过');
  }

  // 4. 反向 WebSocket 客户端
  if (config.onebot.wsReverse) {
    reverseWsManager.start();
    enabledCount++;
  } else {
    logger.info('[4] 反向 WebSocket: 未配置（ONEBOT_WS_REVERSE_URL 等为空），跳过');
  }

  if (enabledCount === 0) {
    logger.warn('警告：没有启用任何通信方式！请在 .env 中至少配置一种通信方式。');
  }

  // 监听轮询器的新消息事件，分发给所有客户端
  poller.on('message', async (event: object) => {
    await eventDispatcher.dispatch(event);
  });

  // 启动消息轮询器
  await poller.start();

  logger.info('=== 服务启动完成 ===');
  if (config.onebot.httpPort !== null) {
    logger.info(`[1] 正向 HTTP API:    http://localhost:${config.onebot.httpPort}/{action}`);
  }
  if (config.onebot.httpPostUrl) {
    logger.info(`[2] HTTP POST 上报:   ${config.onebot.httpPostUrl}`);
  }
  if (config.onebot.wsPort !== null) {
    logger.info(`[3] 正向 WebSocket:   ws://localhost:${config.onebot.wsPort}`);
  }
  if (config.onebot.wsReverse) {
    const r = config.onebot.wsReverse;
    const url = r.url || r.apiUrl || r.eventUrl;
    logger.info(`[4] 反向 WebSocket:   ${url}`);
  }

  // 优雅退出
  process.on('SIGINT', () => {
    logger.info('收到 SIGINT，正在停止服务...');
    poller.stop();
    reverseWsManager.stop();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    logger.info('收到 SIGTERM，正在停止服务...');
    poller.stop();
    reverseWsManager.stop();
    process.exit(0);
  });

  process.on('uncaughtException', (err) => {
    logger.error('未捕获的异常:', err);
  });

  process.on('unhandledRejection', (reason) => {
    logger.error('未处理的 Promise 拒绝:', reason);
  });
}

main().catch((err) => {
  console.error('启动失败:', err);
  process.exit(1);
});
