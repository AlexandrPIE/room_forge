/// <reference types="node" />
/**
 * Серверная часть ИИ-ассистента: прокси к DeepSeek Chat Completions.
 *
 * - Ключ `DEEPSEEK_API_KEY` живёт только на сервере (переменная окружения контейнера).
 * - Клиент присылает текст запроса и, для правок, предыдущее описание плана; PDF-подложка
 *   и файлы проекта на сервер не отправляются.
 * - Ответ модели разбирается `parsePlanSpec` и пробно строится `buildFloorFromSpec`; если
 *   есть ошибки, модели один раз отправляется просьба исправить план.
 * - Тексты запросов не логируются; есть ограничение частоты запросов по IP.
 *
 * Модуль не зависит от фреймворка: `createAssistantMiddleware` подходит и для Vite (connect),
 * и для `node:http` в production-сервере.
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import https from 'node:https';
import { buildFloorFromSpec } from '../src/assistant/planBuilder';
import { parsePlanSpec, type PlanSpec } from '../src/assistant/planSpec';
import { buildAssistantMessages, buildRepairMessage, type AssistantChatMessage } from '../src/assistant/prompt';

export const MAX_PROMPT_LENGTH = 1500;
const MAX_BODY_BYTES = 64 * 1024;

function hasProxyEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy);
}

let proxyAgent: https.Agent | null = null;

/**
 * `fetch`, учитывающий HTTPS_PROXY / HTTP_PROXY / NO_PROXY, как это делает curl.
 * Встроенный `fetch` Node переменные прокси игнорирует, а на машинах, где выход в интернет
 * есть только через локальный прокси или VPN-клиент, прямое соединение падает (например, EBADF).
 * Опция `proxyEnv` агента поддерживается с Node 24.5; без переменных прокси — обычный `fetch`.
 */
export function proxyAwareFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (!hasProxyEnv(process.env)) return fetch(url, init);
  proxyAgent ??= new https.Agent({ proxyEnv: process.env, keepAlive: true } as https.AgentOptions);
  return new Promise((resolve, reject) => {
    const req = https.request(
      url,
      {
        method: init.method ?? 'GET',
        headers: init.headers as Record<string, string>,
        agent: proxyAgent!,
        signal: init.signal ?? undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode ?? 502 })));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    const body = init.body;
    req.end(typeof body === 'string' || body instanceof Uint8Array ? body : undefined);
  });
}

export interface AssistantConfig {
  apiKey: string | undefined;
  model: string;
  baseUrl: string;
  /** Таймаут одного обращения к модели, мс */
  timeoutMs: number;
  maxTokens: number;
  ratePerMinute: number;
  ratePerDay: number;
  /** Доверять заголовку X-Forwarded-For (сервер за nginx / Caddy / Traefik) */
  trustProxy: boolean;
  fetchImpl?: typeof fetch;
}

export function readAssistantConfig(env: Record<string, string | undefined>): AssistantConfig {
  const num = (v: string | undefined, def: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : def;
  };
  return {
    apiKey: env.DEEPSEEK_API_KEY?.trim() || undefined,
    model: env.DEEPSEEK_MODEL?.trim() || 'deepseek-flash',
    baseUrl: (env.DEEPSEEK_BASE_URL?.trim() || 'https://api.deepseek.com').replace(/\/+$/, ''),
    timeoutMs: num(env.ASSISTANT_TIMEOUT_MS, 60_000),
    maxTokens: num(env.ASSISTANT_MAX_TOKENS, 8000),
    ratePerMinute: num(env.ASSISTANT_RATE_PER_MINUTE, 6),
    ratePerDay: num(env.ASSISTANT_RATE_PER_DAY, 150),
    trustProxy: env.TRUST_PROXY === '1' || env.TRUST_PROXY === 'true',
  };
}

export type AssistantApiBody =
  | { ok: true; kind: 'plan'; spec: PlanSpec; warnings: string[]; attempts: number }
  | { ok: true; kind: 'message'; text: string }
  | { ok: false; error: string };

export interface AssistantApiResponse {
  status: number;
  body: AssistantApiBody;
}

class AssistantError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new AssistantError(499, 'Запрос отменён.'));
    });
  });

/** Одно обращение к DeepSeek. Возвращает текст ответа модели (ожидается JSON). */
async function callModelOnce(
  messages: AssistantChatMessage[],
  config: AssistantConfig,
  signal?: AbortSignal,
): Promise<string> {
  const fetchImpl = config.fetchImpl ?? proxyAwareFetch;
  const timeout = AbortSignal.timeout(config.timeoutMs);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        response_format: { type: 'json_object' },
        // Режим рассуждений не нужен: короткий структурированный ответ быстрее и дешевле
        thinking: { type: 'disabled' },
        temperature: 0.3,
        max_tokens: config.maxTokens,
        stream: false,
      }),
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw new AssistantError(499, 'Запрос отменён.');
    if (timeout.aborted) throw new AssistantError(504, 'Модель не ответила вовремя. Попробуйте ещё раз или упростите запрос.', true);
    // Код сетевой ошибки (ECONNREFUSED, ENOTFOUND, UND_ERR_…) помогает понять причину; секретов в нём нет
    const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
    const code = e.cause?.code ?? e.code ?? e.cause?.message ?? e.message ?? e.name ?? 'unknown';
    console.warn(`[assistant] запрос к DeepSeek не удался: ${e.name ?? 'Error'}: ${e.message ?? ''} (cause: ${code})`);
    throw new AssistantError(502, `Не удалось связаться с языковой моделью (${String(code).slice(0, 80)}). Проверьте доступ сервера в интернет.`, true);
  }

  if (!res.ok) {
    // Тело ошибки не пересылаем клиенту: в нём могут быть служебные подробности аккаунта
    switch (res.status) {
      case 401:
        throw new AssistantError(502, 'Языковая модель не приняла ключ API сервера. Проверьте ключ.');
      case 402:
        throw new AssistantError(502, 'На счёте API языковой модели закончились средства.');
      case 400:
      case 422:
        throw new AssistantError(502, `Языковая модель отклонила запрос (код ${res.status}). Проверьте настройки модели на сервере.`);
      case 429:
        throw new AssistantError(429, 'Языковая модель ограничила частоту запросов. Подождите немного.', true);
      default:
        throw new AssistantError(502, `Языковая модель временно недоступна (код ${res.status}).`, true);
    }
  }

  const data = (await res.json().catch(() => null)) as {
    choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  } | null;
  const choice = data?.choices?.[0];
  const content = choice?.message?.content ?? '';
  if (choice?.finish_reason === 'length') {
    throw new AssistantError(502, 'План получился слишком большим и обрезан. Упростите запрос.', true);
  }
  if (!content.trim()) {
    throw new AssistantError(502, 'Модель вернула пустой ответ.', true);
  }
  return content;
}

async function callModel(
  messages: AssistantChatMessage[],
  config: AssistantConfig,
  signal?: AbortSignal,
): Promise<string> {
  try {
    return await callModelOnce(messages, config, signal);
  } catch (err) {
    if (err instanceof AssistantError && err.retryable) {
      await sleep(800, signal);
      return callModelOnce(messages, config, signal);
    }
    throw err;
  }
}

interface Candidate {
  spec: PlanSpec;
  warnings: string[];
  problems: string[];
  blocking: boolean;
}

function evaluate(content: string): Candidate | { message: string } | { problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(content);
  } catch {
    return { problems: ['Ответ не является корректным JSON.'] };
  }
  // Ответ без помещений с комментарием — это реплика модели, а не план
  if (
    raw &&
    typeof raw === 'object' &&
    Array.isArray((raw as { rooms?: unknown }).rooms) &&
    (raw as { rooms: unknown[] }).rooms.length === 0 &&
    typeof (raw as { comment?: unknown }).comment === 'string'
  ) {
    return { message: String((raw as { comment: string }).comment).slice(0, 600) };
  }
  const parsed = parsePlanSpec(raw);
  if (!parsed.ok) return { problems: [...parsed.errors, ...parsed.warnings] };
  const built = buildFloorFromSpec(parsed.spec);
  return {
    spec: parsed.spec,
    warnings: parsed.warnings,
    problems: [...built.repairHints, ...parsed.warnings.filter((w) => !w.includes('нет в каталоге'))],
    blocking: built.errors.length > 0,
  };
}

/** Основной сценарий: запрос → модель → проверка → (одно исправление) → описание плана */
export async function handleAssistantRequest(
  input: unknown,
  config: AssistantConfig,
  signal?: AbortSignal,
): Promise<AssistantApiResponse> {
  if (!config.apiKey) {
    return { status: 503, body: { ok: false, error: 'Roomer не настроен: на сервере не задан ключ API.' } };
  }
  const body = (input && typeof input === 'object' ? input : {}) as { prompt?: unknown; previousSpec?: unknown };
  const prompt = typeof body.prompt === 'string' ? body.prompt.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim() : '';
  if (!prompt) return { status: 400, body: { ok: false, error: 'Опишите чертёж текстом.' } };
  if (prompt.length > MAX_PROMPT_LENGTH) {
    return { status: 400, body: { ok: false, error: `Запрос длиннее ${MAX_PROMPT_LENGTH} символов — сократите описание.` } };
  }
  let previous: PlanSpec | null = null;
  if (body.previousSpec !== undefined && body.previousSpec !== null) {
    const parsedPrev = parsePlanSpec(body.previousSpec);
    if (parsedPrev.ok) previous = parsedPrev.spec;
  }

  const messages = buildAssistantMessages(prompt, previous);
  try {
    let best: Candidate | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const content = await callModel(messages, config, signal);
      const result = evaluate(content);
      if ('message' in result) {
        return { status: 200, body: { ok: true, kind: 'message', text: result.message } };
      }
      if ('spec' in result) {
        const better =
          !best ||
          (best.blocking && !result.blocking) ||
          (best.blocking === result.blocking && result.problems.length < best.problems.length);
        if (better) best = { ...result };
        if (!result.blocking && result.problems.length === 0) {
          return { status: 200, body: { ok: true, kind: 'plan', spec: result.spec, warnings: result.warnings, attempts: attempt } };
        }
      }
      if (attempt === 1) {
        messages.push({ role: 'assistant', content });
        messages.push(buildRepairMessage(result.problems));
      }
    }
    if (best) {
      return { status: 200, body: { ok: true, kind: 'plan', spec: best.spec, warnings: best.warnings, attempts: 2 } };
    }
    return { status: 502, body: { ok: false, error: 'Модель не смогла составить корректный план. Попробуйте описать помещения проще.' } };
  } catch (err) {
    if (err instanceof AssistantError) return { status: err.status, body: { ok: false, error: err.message } };
    return { status: 500, body: { ok: false, error: 'Внутренняя ошибка Roomer.' } };
  }
}

/** Ограничения распознавания речи DeepSeek: WAV 16 бит / Ogg Opus, до 8 МиБ и 120 с */
export const MAX_AUDIO_BYTES = 8 * 1024 * 1024;

export type TranscribeApiBody = { ok: true; text: string } | { ok: false; error: string };

/** Проверка, что это 16-битный PCM WAV (RIFF/WAVE, формат 1, 16 бит) или Ogg */
export function isSupportedAudio(buf: Uint8Array): boolean {
  if (buf.length < 44) return false;
  const tag = (o: number) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
  if (tag(0) === 'OggS') return true;
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE' || tag(12) !== 'fmt ') return false;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return view.getUint16(20, true) === 1 && view.getUint16(34, true) === 16;
}

/**
 * Голосовой запрос → текст через DeepSeek Speech to Text (`POST /v1/tools/asr`).
 * Язык определяется по записи автоматически (русский поддерживается). Аудио не сохраняется.
 */
export async function handleTranscribeRequest(
  audio: Uint8Array,
  config: AssistantConfig,
  signal?: AbortSignal,
): Promise<{ status: number; body: TranscribeApiBody }> {
  if (!config.apiKey) return { status: 503, body: { ok: false, error: 'Roomer не настроен: на сервере не задан ключ API.' } };
  if (audio.length > MAX_AUDIO_BYTES) return { status: 413, body: { ok: false, error: 'Запись слишком длинная — не больше 2 минут.' } };
  if (!isSupportedAudio(audio)) return { status: 400, body: { ok: false, error: 'Неподдерживаемый формат записи.' } };

  // multipart/form-data с полем file собираем средствами платформы
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audio)], { type: 'audio/wav' }), 'speech.wav');
  const multipart = new Request('http://localhost/', { method: 'POST', body: form });
  const payload = new Uint8Array(await multipart.arrayBuffer());
  const contentType = multipart.headers.get('content-type') ?? 'multipart/form-data';

  const fetchImpl = config.fetchImpl ?? proxyAwareFetch;
  const timeout = AbortSignal.timeout(Math.max(config.timeoutMs, 60_000));
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res: Response;
  try {
    res = await fetchImpl(`${config.baseUrl}/v1/tools/asr`, {
      method: 'POST',
      headers: { 'Content-Type': contentType, Authorization: `Bearer ${config.apiKey}` },
      body: payload,
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) return { status: 499, body: { ok: false, error: 'Запрос отменён.' } };
    if (timeout.aborted) return { status: 504, body: { ok: false, error: 'Распознавание речи не уложилось во время. Попробуйте ещё раз.' } };
    const e = err as { code?: string; cause?: { code?: string } };
    const code = e.cause?.code ?? e.code ?? 'unknown';
    console.warn(`[assistant] распознавание речи: сетевая ошибка (${code})`);
    return { status: 502, body: { ok: false, error: `Не удалось связаться с сервисом распознавания речи (${code}).` } };
  }
  if (!res.ok) {
    const messages: Record<number, string> = {
      400: 'Сервис не принял запись. Попробуйте ещё раз.',
      401: 'Сервис распознавания речи не принял ключ API сервера.',
      402: 'На счёте API закончились средства.',
      413: 'Запись слишком длинная — не больше 2 минут.',
      429: 'Сервис распознавания речи перегружен. Подождите немного.',
      503: 'Сервис распознавания речи занят. Повторите чуть позже.',
      504: 'Распознавание речи не уложилось во время. Попробуйте ещё раз.',
    };
    return {
      status: res.status === 429 ? 429 : 502,
      body: { ok: false, error: messages[res.status] ?? `Сервис распознавания речи недоступен (код ${res.status}).` },
    };
  }
  const data = (await res.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof data?.text === 'string' ? data.text.trim() : '';
  if (!text) return { status: 200, body: { ok: false, error: 'Речь не распознана. Говорите ближе к микрофону и попробуйте ещё раз.' } };
  return { status: 200, body: { ok: true, text: text.slice(0, MAX_PROMPT_LENGTH) } };
}

/** Скользящее окно запросов по IP: минутный и суточный лимиты */
export class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private perMinute: number,
    private perDay: number,
    private now: () => number = Date.now,
  ) {}

  /** true — запрос разрешён (и учтён) */
  take(key: string): boolean {
    const t = this.now();
    const dayAgo = t - 86_400_000;
    const list = (this.hits.get(key) ?? []).filter((x) => x > dayAgo);
    const lastMinute = list.filter((x) => x > t - 60_000).length;
    if (lastMinute >= this.perMinute || list.length >= this.perDay) {
      this.hits.set(key, list);
      return false;
    }
    list.push(t);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (!v.some((x) => x > dayAgo)) this.hits.delete(k);
    }
    return true;
  }
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = req.headers['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new AssistantError(413, limit > MAX_BODY_BYTES ? 'Запись слишком длинная — не больше 2 минут.' : 'Запрос слишком большой.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export type NextFn = (err?: unknown) => void;

/**
 * Обработчик маршрутов `/api/assistant/*` в стиле connect:
 * - `GET  /api/assistant/status` → `{ enabled, model }` (без ключа кнопка ассистента скрыта);
 * - `POST /api/assistant` → `{ prompt, previousSpec? }` → `AssistantApiBody`.
 */
export function createAssistantMiddleware(config: AssistantConfig) {
  const limiter = new RateLimiter(config.ratePerMinute, config.ratePerDay);
  const voiceLimiter = new RateLimiter(config.ratePerMinute, config.ratePerDay);
  return async (req: IncomingMessage, res: ServerResponse, next?: NextFn) => {
    const url = (req.url ?? '').split('?')[0];
    if (url === '/api/assistant/status' && req.method === 'GET') {
      sendJson(res, 200, { enabled: Boolean(config.apiKey), voice: Boolean(config.apiKey), model: config.model });
      return;
    }
    if (url === '/api/assistant/transcribe') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'Метод не поддерживается.' });
        return;
      }
      let audio: Buffer;
      try {
        audio = await readBody(req, MAX_AUDIO_BYTES);
      } catch (err) {
        sendJson(res, err instanceof AssistantError ? err.status : 400, {
          ok: false,
          error: err instanceof AssistantError ? err.message : 'Не удалось получить запись.',
        });
        return;
      }
      if (config.apiKey && !voiceLimiter.take(clientIp(req, config.trustProxy))) {
        sendJson(res, 429, { ok: false, error: 'Слишком много голосовых запросов. Подождите минуту.' });
        return;
      }
      const started = Date.now();
      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
      const result = await handleTranscribeRequest(audio, config, abort.signal);
      if (abort.signal.aborted) return;
      // Ни аудио, ни распознанный текст в журнал не пишем
      console.log(`[assistant] transcribe ${result.status} ${Math.round(audio.length / 1024)} KB ${Date.now() - started} ms`);
      sendJson(res, result.status, result.body);
      return;
    }
    if (url !== '/api/assistant') {
      if (next) next();
      else sendJson(res, 404, { ok: false, error: 'Не найдено.' });
      return;
    }
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Метод не поддерживается.' });
      return;
    }
    const type = req.headers['content-type'] ?? '';
    if (!type.includes('application/json')) {
      sendJson(res, 415, { ok: false, error: 'Ожидается application/json.' });
      return;
    }
    const started = Date.now();
    let input: unknown;
    try {
      input = JSON.parse((await readBody(req)).toString('utf8'));
    } catch (err) {
      const status = err instanceof AssistantError ? err.status : 400;
      sendJson(res, status, { ok: false, error: err instanceof AssistantError ? err.message : 'Некорректный JSON.' });
      return;
    }
    if (config.apiKey && !limiter.take(clientIp(req, config.trustProxy))) {
      sendJson(res, 429, { ok: false, error: 'Слишком много запросов к Roomer. Подождите минуту.' });
      return;
    }
    const abort = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
    const result = await handleAssistantRequest(input, config, abort.signal);
    if (abort.signal.aborted) return;
    // В журнал — только статус и длительность, без текста запроса
    console.log(`[assistant] ${result.status} ${result.body.ok ? result.body.kind : 'error'} ${Date.now() - started} ms`);
    sendJson(res, result.status, result.body);
  };
}
