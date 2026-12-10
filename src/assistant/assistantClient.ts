/**
 * Браузерный клиент ассистента: обращается только к своему серверу (`/api/assistant`),
 * ключ DeepSeek в браузер не попадает.
 */

import type { PlanSpec } from './planSpec';

export interface AssistantStatus {
  enabled: boolean;
  /** Сервер распознаёт голосовые записи */
  voice: boolean;
  model?: string;
}

export type AssistantReply =
  | { kind: 'plan'; spec: unknown; warnings: string[] }
  | { kind: 'message'; text: string };

/** Есть ли на сервере настроенный ассистент. Нет сервера (статический хостинг) — выключен. */
export async function fetchAssistantStatus(signal?: AbortSignal): Promise<AssistantStatus> {
  try {
    const res = await fetch('/api/assistant/status', { signal });
    if (!res.ok) return { enabled: false, voice: false };
    const data = (await res.json()) as Partial<AssistantStatus>;
    return {
      enabled: data.enabled === true,
      voice: data.voice === true,
      model: typeof data.model === 'string' ? data.model : undefined,
    };
  } catch {
    return { enabled: false, voice: false };
  }
}

export async function requestAssistantPlan(
  prompt: string,
  previousSpec: PlanSpec | null,
  signal?: AbortSignal,
): Promise<AssistantReply> {
  let res: Response;
  try {
    res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt, previousSpec }),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error(
      'Нет связи с сервером RoomForge: страница открыта, но сервер не отвечает. Проверьте, что сервер запущен (npm run dev или контейнер), и нажмите «Повторить».',
    );
  }
  // Ответ не от нашего API (например, прокси вернул HTML-страницу ошибки 502/504)
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) {
    throw new Error(`Сервер RoomForge ответил ошибкой ${res.status}. Повторите запрос чуть позже.`);
  }
  const data = (await res.json().catch(() => null)) as
    | { ok: true; kind: 'plan'; spec: unknown; warnings?: string[] }
    | { ok: true; kind: 'message'; text: string }
    | { ok: false; error: string }
    | null;
  if (!data) throw new Error(`Сервер ответил с ошибкой ${res.status}.`);
  if (!data.ok) throw new Error(data.error);
  if (data.kind === 'message') return { kind: 'message', text: data.text };
  return { kind: 'plan', spec: data.spec, warnings: Array.isArray(data.warnings) ? data.warnings : [] };
}

/** Голосовая запись (WAV) → текст. Распознаёт сервер; русский язык определяется автоматически. */
export async function transcribeVoice(wav: Blob, signal?: AbortSignal): Promise<string> {
  let res: Response;
  try {
    res = await fetch('/api/assistant/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'audio/wav' },
      body: wav,
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Error('Нет связи с сервером RoomForge: запись не отправлена. Проверьте, что сервер запущен.');
  }
  if (!(res.headers.get('content-type') ?? '').includes('application/json')) {
    throw new Error(`Сервер RoomForge ответил ошибкой ${res.status}.`);
  }
  const data = (await res.json().catch(() => null)) as { ok: true; text: string } | { ok: false; error: string } | null;
  if (!data) throw new Error(`Сервер ответил с ошибкой ${res.status}.`);
  if (!data.ok) throw new Error(data.error);
  return data.text;
}
