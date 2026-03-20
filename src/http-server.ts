/**
 * OneBot 11 HTTP 服务器
 * 提供 HTTP API 接口，客户端通过 POST 请求调用 API
 */

import express, { Request, Response, NextFunction } from 'express';
import { config } from './config';
import { logger } from './logger';
import { handleApiRequest } from './api-handler';
import type { ApiRequest } from './types/onebot';

/**
 * 验证访问令牌中间件
 */
function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!config.onebot.accessToken) {
    next();
    return;
  }

  const authHeader = req.headers.authorization;
  const queryToken = req.query.access_token as string;

  const token = authHeader?.startsWith('Bearer ')
    ? authHeader.slice(7)
    : queryToken;

  if (token !== config.onebot.accessToken) {
    res.status(401).json({ status: 'failed', retcode: 1403, data: null });
    return;
  }

  next();
}

/**
 * 创建并启动 HTTP 服务器
 */
export function createHttpServer(): void {
  const app = express();

  app.use(express.json());
  app.use(authMiddleware);

  // OneBot API 端点：POST /{action}
  app.post('/:action', async (req: Request, res: Response) => {
    const action = String(req.params.action);
    const params = req.body || {};
    const echo = req.body?.echo as string | number | undefined;

    const apiReq: ApiRequest = { action, params, echo };
    const result = await handleApiRequest(apiReq);

    res.json(result);
  });

  // 根路径健康检查
  app.get('/', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      message: 'OpenWebUI OneBot Service',
      version: '1.0.0',
    });
  });

  const port = config.onebot.httpPort!;
  app.listen(port, () => {
    logger.info(`OneBot HTTP 服务器已启动，监听端口 ${port}`);
    logger.debug(`API 端点: http://localhost:${port}/{action}`);
  });
}
