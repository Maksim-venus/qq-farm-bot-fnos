import type { NextFunction, Request, Response } from 'express';
export {};

/**
 * HTTP 访问日志：记录带真实客户端 IP（CDN 回源时来自 CF-Connecting-IP / X-Real-IP / X-Forwarded-For）的请求。
 * 落盘 <数据目录>/logs/access.log，按行 JSON；超过 10 MB 轮转为 access.log.1 ~ access.log.3。
 * 默认只记录 /api/* 和非静态页面请求，跳过前端静态资源、图片与 Socket.IO，避免刷爆日志。
 */
const fs = require('node:fs');
const path = require('node:path');
const { ensureDataDir } = require('../../config/runtime-paths');
const { getClientIp } = require('./middleware');

const MAX_BYTES = 10 * 1024 * 1024;
const KEEP_FILES = 3;
const UA_MAX = 160;
const XFF_MAX = 256;
const REDACTED = '[REDACTED]';
const SENSITIVE_KEY = /(code|token|passw|pwd|auth|key|secret|ticket|session|sig|credential)/i;
const STATIC_EXT = /\.(?:png|jpe?g|gif|webp|svg|ico|js|mjs|css|map|woff2?|ttf|otf|eot|mp3|mp4|webm|wasm|txt)$/i;

function headerText(value: unknown): string {
    if (Array.isArray(value)) return value.map(v => String(v)).join(', ').trim();
    return String(value ?? '').trim();
}

/** 对 query 中的敏感参数脱敏；路径部分保持原样。 */
function redactUrl(rawUrl: string): string {
    const url = String(rawUrl || '/');
    const q = url.indexOf('?');
    if (q < 0) return url;
    const pathname = url.slice(0, q);
    const query = url.slice(q + 1);
    if (!query) return pathname;
    const parts = query.split('&').map((pair) => {
        const eq = pair.indexOf('=');
        const rawKey = eq < 0 ? pair : pair.slice(0, eq);
        let key = rawKey;
        try { key = decodeURIComponent(rawKey); } catch { /* keep raw */ }
        if (SENSITIVE_KEY.test(key)) return `${rawKey}=${REDACTED}`;
        return pair;
    });
    return `${pathname}?${parts.join('&')}`;
}

/** 是否需要记录：/api/* 与非静态页面请求；跳过静态资源、图片、Socket.IO、OPTIONS 预检。 */
function shouldLogAccess(req: Request): boolean {
    const method = String(req.method || '').toUpperCase();
    if (method === 'OPTIONS') return false;
    const pathname = String(req.path || String(req.url || '/').split('?')[0]);
    if (pathname.startsWith('/api/') || pathname === '/api') return true;
    if (pathname.startsWith('/socket.io')) return false;
    if (pathname.startsWith('/assets/') || pathname.startsWith('/game-config/')) return false;
    if (STATIC_EXT.test(pathname)) return false;
    return true;
}

function getAccessLogDir(): string {
    return path.join(ensureDataDir(), 'logs');
}

function getAccessLogPath(): string {
    return path.join(getAccessLogDir(), 'access.log');
}

function rotateIfNeeded(file: string, incomingBytes: number, maxBytes: number, keep: number): void {
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return; }
    if (size === 0 || size + incomingBytes <= maxBytes) return;
    try { fs.rmSync(`${file}.${keep}`, { force: true }); } catch { /* ignore */ }
    for (let i = keep - 1; i >= 1; i--) {
        try { if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`); } catch { /* ignore */ }
    }
    try { fs.renameSync(file, `${file}.1`); } catch { /* ignore */ }
}

function appendAccessLog(line: string, options: { file?: string; maxBytes?: number; keep?: number } = {}): void {
    try {
        const file = options.file || getAccessLogPath();
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const text = `${line}\n`;
        rotateIfNeeded(file, Buffer.byteLength(text), options.maxBytes ?? MAX_BYTES, options.keep ?? KEEP_FILES);
        fs.appendFileSync(file, text, 'utf8');
    } catch {
        // 写日志失败不影响正常请求
    }
}

function formatLocalIso(date: Date): string {
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const off = -date.getTimezoneOffset();
    const sign = off >= 0 ? '+' : '-';
    const abs = Math.abs(off);
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

function buildAccessLogEntry(req: Request, res: Response, startedAt: number, rawUrl: string): Record<string, any> {
    const entry: Record<string, any> = {
        ts: formatLocalIso(new Date()),
        ip: getClientIp(req),
    };
    const xff = headerText(req.headers['x-forwarded-for']);
    if (xff) entry.xff = xff.slice(0, XFF_MAX);
    // 飞牛版无应用内登录：记录飞牛网关注入的用户名（没有则记 -）
    entry.user = String(req.headers['x-trim-username'] || '').trim() || '-';
    entry.remote = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || 'unknown';
    entry.method = String(req.method || '');
    entry.path = redactUrl(rawUrl);
    entry.status = res.statusCode;
    entry.ms = Math.max(0, Date.now() - startedAt);
    const ua = headerText(req.headers['user-agent']);
    if (ua) entry.ua = ua.slice(0, UA_MAX);
    return entry;
}

function createAccessLogger(options: { file?: string; maxBytes?: number; keep?: number } = {}) {
    return (req: Request, res: Response, next: NextFunction): void => {
        try {
            if (shouldLogAccess(req)) {
                const startedAt = Date.now();
                const rawUrl = String(req.originalUrl || req.url || '/');
                let written = false;
                const write = () => {
                    if (written) return;
                    written = true;
                    try {
                        appendAccessLog(JSON.stringify(buildAccessLogEntry(req, res, startedAt, rawUrl)), options);
                    } catch { /* ignore */ }
                };
                res.on('finish', write);
                res.on('close', write);
            }
        } catch { /* 访问日志异常不影响请求 */ }
        next();
    };
}

module.exports = {
    createAccessLogger,
    redactUrl,
    shouldLogAccess,
    appendAccessLog,
    rotateIfNeeded,
    getAccessLogPath,
    MAX_BYTES,
};
