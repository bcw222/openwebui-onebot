import fs from 'fs';
import path from 'path';
import { config } from './config';

/** 日志文件最大大小（字节），超过后轮转 */
const LOG_MAX_SIZE = parseInt(process.env.LOG_MAX_SIZE || String(10 * 1024 * 1024), 10); // 默认 10MB
/** 保留的轮转文件数量 */
const LOG_MAX_FILES = parseInt(process.env.LOG_MAX_FILES || '5', 10);

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const levels: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

/** ANSI 颜色码 */
const COLORS = {
  reset:   '\x1b[0m',
  bold:    '\x1b[1m',
  dim:     '\x1b[2m',
  // 前景色
  gray:    '\x1b[90m',
  cyan:    '\x1b[36m',
  green:   '\x1b[32m',
  yellow:  '\x1b[33m',
  red:     '\x1b[31m',
  magenta: '\x1b[35m',
  white:   '\x1b[37m',
  // 背景色
  bgRed:   '\x1b[41m',
};

/** 是否支持彩色输出（TTY 环境） */
const USE_COLOR = process.stdout.isTTY && process.env.NO_COLOR === undefined;

function colorize(text: string, ...codes: string[]): string {
  if (!USE_COLOR) return text;
  return codes.join('') + text + COLORS.reset;
}

/** 各日志级别的颜色和标签 */
const LEVEL_STYLES: Record<LogLevel, { label: string; color: string }> = {
  debug: { label: 'DEBUG', color: COLORS.gray },
  info:  { label: 'INFO ', color: COLORS.cyan },
  warn:  { label: 'WARN ', color: COLORS.yellow },
  error: { label: 'ERROR', color: COLORS.red + COLORS.bold },
};

/** 单条日志中 JSON 参数的最大字符数（防止 base64 等大数据写入控制台） */
const MAX_ARG_LENGTH = 2000;

/** 日志文件写入流 */
let logStream: fs.WriteStream | null = null;
let logFileInited = false;

/**
 * 日志文件轮转：将当前日志文件重命名为 .1, .2, ... 并创建新文件
 */
function rotateLogFile(logFile: string): void {
  try {
    // 删除最旧的文件
    const oldest = `${logFile}.${LOG_MAX_FILES}`;
    if (fs.existsSync(oldest)) fs.unlinkSync(oldest);

    // 依次重命名
    for (let i = LOG_MAX_FILES - 1; i >= 1; i--) {
      const src = i === 1 ? logFile : `${logFile}.${i}`;
      const dst = `${logFile}.${i + 1}`;
      if (fs.existsSync(src)) fs.renameSync(src, dst);
    }
  } catch (err) {
    console.error(`[Logger] 日志轮转失败:`, err);
  }
}

/** 当前日志文件写入字节数 */
let logBytesWritten = 0;

function initLogFile(): void {
  if (!config.logFile) return;
  try {
    const dir = path.dirname(config.logFile);
    if (dir && dir !== '.') {
      fs.mkdirSync(dir, { recursive: true });
    }

    // 检查现有文件大小
    if (fs.existsSync(config.logFile)) {
      const stat = fs.statSync(config.logFile);
      logBytesWritten = stat.size;
      if (logBytesWritten >= LOG_MAX_SIZE) {
        rotateLogFile(config.logFile);
        logBytesWritten = 0;
      }
    }

    logStream = fs.createWriteStream(config.logFile, { flags: 'a', encoding: 'utf8' });
    logStream.on('error', (err) => {
      console.error(`[Logger] 日志文件写入失败: ${err.message}`);
      logStream = null;
    });
  } catch (err) {
    console.error(`[Logger] 无法打开日志文件 ${config.logFile}:`, err);
  }
}

function ensureLogFile(): void {
  if (!logFileInited) {
    logFileInited = true;
    initLogFile();
  }
}

function shouldLog(level: LogLevel): boolean {
  const configLevel = (config.logLevel as LogLevel) || 'info';
  return levels[level] >= levels[configLevel];
}

/**
 * 截断过长的字符串
 */
function truncate(s: string, maxLen = MAX_ARG_LENGTH): string {
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + colorize(`...(+${s.length - maxLen}字符)`, COLORS.dim);
}

/**
 * 格式化参数（截断过长内容）
 */
function formatArg(arg: unknown): string {
  if (arg === null || arg === undefined) return String(arg);
  if (typeof arg === 'string') return truncate(arg);
  if (arg instanceof Error) return `${arg.name}: ${arg.message}`;
  try {
    return truncate(JSON.stringify(arg));
  } catch {
    return String(arg);
  }
}

function formatConsole(level: LogLevel, message: string, args: unknown[]): string {
  const now = new Date();
  const ts = colorize(
    `${now.toTimeString().slice(0, 8)}.${String(now.getMilliseconds()).padStart(3, '0')}`,
    COLORS.dim
  );
  const style = LEVEL_STYLES[level];
  const label = colorize(`[${style.label}]`, style.color);
  const msg = level === 'error'
    ? colorize(message, COLORS.red)
    : level === 'warn'
    ? colorize(message, COLORS.yellow)
    : message;
  const extra = args.length > 0 ? ' ' + args.map(formatArg).join(' ') : '';
  return `${ts} ${label} ${msg}${extra}`;
}

function formatFile(level: LogLevel, message: string, args: unknown[]): string {
  const ts = new Date().toISOString();
  const label = LEVEL_STYLES[level].label;
  // 文件日志去掉 ANSI 颜色码
  const extra = args.length > 0
    ? ' ' + args.map(a => {
        const s = formatArg(a);
        // 去掉 ANSI 转义码
        return s.replace(/\x1b\[[0-9;]*m/g, '');
      }).join(' ')
    : '';
  return `[${ts}] [${label}] ${message}${extra}`;
}

function writeLog(level: LogLevel, message: string, args: unknown[]): void {
  ensureLogFile();

  // 控制台输出（彩色）
  const consoleMsg = formatConsole(level, message, args);
  switch (level) {
    case 'debug': console.debug(consoleMsg); break;
    case 'info':  console.info(consoleMsg);  break;
    case 'warn':  console.warn(consoleMsg);  break;
    case 'error': console.error(consoleMsg); break;
  }

  // 文件输出（纯文本，带轮转检查）
  if (logStream && config.logFile) {
    const line = formatFile(level, message, args) + '\n';
    logBytesWritten += Buffer.byteLength(line, 'utf8');
    logStream.write(line);

    // 检查是否需要轮转
    if (logBytesWritten >= LOG_MAX_SIZE) {
      logStream.end();
      logStream = null;
      rotateLogFile(config.logFile);
      logBytesWritten = 0;
      // 重新打开新文件
      try {
        logStream = fs.createWriteStream(config.logFile, { flags: 'a', encoding: 'utf8' });
        logStream.on('error', (err) => {
          console.error(`[Logger] 日志文件写入失败: ${err.message}`);
          logStream = null;
        });
      } catch {
        logStream = null;
      }
    }
  }
}

export const logger = {
  debug(message: string, ...args: unknown[]): void {
    if (shouldLog('debug')) writeLog('debug', message, args);
  },
  info(message: string, ...args: unknown[]): void {
    if (shouldLog('info')) writeLog('info', message, args);
  },
  warn(message: string, ...args: unknown[]): void {
    if (shouldLog('warn')) writeLog('warn', message, args);
  },
  error(message: string, ...args: unknown[]): void {
    if (shouldLog('error')) writeLog('error', message, args);
  },
};
