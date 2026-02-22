# 多阶段构建：构建阶段
FROM node:22-alpine AS builder

WORKDIR /app

# 复制 package 文件并安装依赖
COPY package*.json ./
RUN npm ci --only=production=false

# 复制源码并构建
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# 生产阶段
FROM node:22-alpine AS runner

WORKDIR /app

# 只安装生产依赖
COPY package*.json ./
RUN npm ci --only=production && npm cache clean --force

# 从构建阶段复制编译产物
COPY --from=builder /app/dist ./dist

# 创建日志目录
RUN mkdir -p /app/logs

# 非 root 用户运行
RUN addgroup -g 1001 -S nodejs && \
    adduser -S onebot -u 1001 -G nodejs && \
    chown -R onebot:nodejs /app
USER onebot

# 暴露端口（正向 HTTP API 和 WebSocket）
EXPOSE 5700 5800

# 启动命令
CMD ["node", "dist/index.js"]
