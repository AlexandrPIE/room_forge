/// <reference types="node" />
/**
 * Production-сервер RoomForge для Docker: раздаёт собранный SPA из `dist/` и обрабатывает
 * `/api/assistant/*` (ассистент на DeepSeek). Без внешних зависимостей — только `node:http`.
 *
 * Переменные окружения: PORT (8080), STATIC_DIR (./dist), DEEPSEEK_API_KEY, DEEPSEEK_MODEL,
 * DEEPSEEK_BASE_URL, ASSISTANT_RATE_PER_MINUTE, ASSISTANT_RATE_PER_DAY, ASSISTANT_TIMEOUT_MS,
 * TRUST_PROXY (1 — сервер за обратным прокси nginx / Caddy / Traefik).
 */

import { createReadStream, promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { createAssistantMiddleware, readAssistantConfig } from './assistantApi';

const PORT = Number(process.env.PORT) || 8080;
const STATIC_DIR = path.resolve(process.env.STATIC_DIR || 'dist');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'SAMEORIGIN',
};

const assistantConfig = readAssistantConfig(process.env);
const assistant = createAssistantMiddleware(assistantConfig);

async function serveStatic(urlPath: string, res: import('node:http').ServerResponse, method: string) {
  let rel: string;
  try {
    rel = decodeURIComponent(urlPath);
  } catch {
    res.writeHead(400).end();
    return;
  }
  // Защита от выхода за пределы STATIC_DIR (../, %2e%2e и т.п.)
  let filePath = path.resolve(STATIC_DIR, '.' + path.posix.normalize('/' + rel));
  if (filePath !== STATIC_DIR && !filePath.startsWith(STATIC_DIR + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  let stat = await fs.stat(filePath).catch(() => null);
  if (stat?.isDirectory()) {
    filePath = path.join(filePath, 'index.html');
    stat = await fs.stat(filePath).catch(() => null);
  }
  const isSpaFallback = !stat || !stat.isFile();
  if (isSpaFallback) {
    // Запрос файла с расширением, которого нет, — 404; остальное — SPA (index.html)
    if (path.extname(rel)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS }).end('Not found');
      return;
    }
    filePath = path.join(STATIC_DIR, 'index.html');
    stat = await fs.stat(filePath).catch(() => null);
    if (!stat) {
      res.writeHead(500).end('dist/index.html not found');
      return;
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  const hashedAsset = urlPath.startsWith('/assets/');
  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Content-Length': stat!.size,
    'Cache-Control': hashedAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
    ...SECURITY_HEADERS,
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  createReadStream(filePath).pipe(res);
}

const server = createServer((req, res) => {
  const urlPath = (req.url ?? '/').split('?')[0];
  if (urlPath === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('ok');
    return;
  }
  if (urlPath.startsWith('/api/')) {
    assistant(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500).end();
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405).end();
    return;
  }
  serveStatic(urlPath, res, req.method).catch(() => {
    if (!res.headersSent) res.writeHead(500).end();
  });
});

// Модель может отвечать до минуты, с одной попыткой исправления — дольше стандартных таймаутов
server.requestTimeout = 180_000;
server.headersTimeout = 30_000;

server.listen(PORT, () => {
  console.log(
    `RoomForge: http://0.0.0.0:${PORT} (static: ${STATIC_DIR}; ассистент: ${
      assistantConfig.apiKey ? `включён, модель ${assistantConfig.model}` : 'выключен — нет DEEPSEEK_API_KEY'
    })`,
  );
});

const shutdown = () => server.close(() => process.exit(0));
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
