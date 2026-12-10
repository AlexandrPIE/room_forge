import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAssistantRequest, RateLimiter, readAssistantConfig, type AssistantConfig } from './assistantApi';

const GOOD_PLAN = {
  name: 'Студия',
  rooms: [
    { id: 'main', name: 'Комната', x: 0, y: 0, width: 5, depth: 4 },
    { id: 'wc', name: 'Санузел', x: 5, y: 0, width: 2, depth: 4 },
  ],
  doors: [{ room: 'main', side: 'south' }, { between: ['main', 'wc'] }],
  windows: [{ room: 'main', side: 'north', count: 1 }],
  items: [{ kind: 'bed-single', room: 'main', placement: 'wall', side: 'west' }],
};

function mockFetch(replies: { status?: number; content?: string; finish?: string }[]) {
  const calls: { url: string; body: any; auth: string | null }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      body: JSON.parse(String(init.body)),
      auth: new Headers(init.headers).get('authorization'),
    });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    const status = r.status ?? 200;
    return new Response(
      JSON.stringify({ choices: [{ message: { content: r.content ?? '' }, finish_reason: r.finish ?? 'stop' }] }),
      { status },
    );
  }) as unknown as typeof fetch;
  return { impl, calls };
}

function config(fetchImpl: typeof fetch, apiKey: string | null = 'sk-test'): AssistantConfig {
  return { ...readAssistantConfig({}), apiKey: apiKey ?? undefined, fetchImpl };
}

test('readAssistantConfig: модель по умолчанию deepseek-flash, ключ только из окружения', () => {
  const c = readAssistantConfig({ DEEPSEEK_API_KEY: '  sk-x ', ASSISTANT_RATE_PER_MINUTE: 'abc' });
  assert.equal(c.apiKey, 'sk-x');
  assert.equal(c.model, 'deepseek-flash');
  assert.equal(c.baseUrl, 'https://api.deepseek.com');
  assert.equal(c.ratePerMinute, 6);
});

test('handleAssistantRequest: без ключа — 503, пустой запрос — 400', async () => {
  const { impl, calls } = mockFetch([{ content: '{}' }]);
  assert.equal((await handleAssistantRequest({ prompt: 'кухня' }, config(impl, null))).status, 503);
  assert.equal((await handleAssistantRequest({ prompt: '   ' }, config(impl))).status, 400);
  assert.equal((await handleAssistantRequest({ prompt: 'x'.repeat(5000) }, config(impl))).status, 400);
  assert.equal(calls.length, 0);
});

test('handleAssistantRequest: корректный план с первого раза, JSON-режим и без рассуждений', async () => {
  const { impl, calls } = mockFetch([{ content: JSON.stringify(GOOD_PLAN) }]);
  const res = await handleAssistantRequest({ prompt: 'студия 7 на 4' }, config(impl));
  assert.equal(res.status, 200);
  assert.ok(res.body.ok && res.body.kind === 'plan');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepseek.com/chat/completions');
  assert.equal(calls[0].auth, 'Bearer sk-test');
  assert.equal(calls[0].body.model, 'deepseek-flash');
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' });
  assert.deepEqual(calls[0].body.thinking, { type: 'disabled' });
  assert.match(calls[0].body.messages[0].content, /json/i);
  assert.equal(calls[0].body.messages[1].content, 'студия 7 на 4');
});

test('handleAssistantRequest: перекрытие помещений → одна просьба исправить', async () => {
  const bad = { ...GOOD_PLAN, rooms: [GOOD_PLAN.rooms[0], { ...GOOD_PLAN.rooms[1], x: 4 }] };
  const { impl, calls } = mockFetch([{ content: JSON.stringify(bad) }, { content: JSON.stringify(GOOD_PLAN) }]);
  const res = await handleAssistantRequest({ prompt: 'студия' }, config(impl));
  assert.ok(res.body.ok && res.body.kind === 'plan');
  assert.equal(res.body.kind === 'plan' && res.body.attempts, 2);
  assert.equal(calls.length, 2);
  const repair = calls[1].body.messages.at(-1).content as string;
  assert.match(repair, /перекрываются/);
});

test('handleAssistantRequest: ответ без помещений — реплика ассистента', async () => {
  const { impl } = mockFetch([{ content: JSON.stringify({ rooms: [], comment: 'Опишите помещение.' }) }]);
  const res = await handleAssistantRequest({ prompt: 'привет' }, config(impl));
  assert.deepEqual(res.body, { ok: true, kind: 'message', text: 'Опишите помещение.' });
});

test('handleAssistantRequest: ошибки DeepSeek не раскрывают подробности', async () => {
  const { impl } = mockFetch([{ status: 402 }]);
  const res = await handleAssistantRequest({ prompt: 'кухня' }, config(impl));
  assert.equal(res.status, 502);
  assert.ok(!res.body.ok && res.body.error.includes('средства'));
});

test('handleAssistantRequest: предыдущий план передаётся модели для правки', async () => {
  const { impl, calls } = mockFetch([{ content: JSON.stringify(GOOD_PLAN) }]);
  await handleAssistantRequest({ prompt: 'добавь окно', previousSpec: GOOD_PLAN }, config(impl));
  const user = calls[0].body.messages[1].content as string;
  assert.match(user, /Текущий план в JSON/);
  assert.match(user, /добавь окно/);
});

test('RateLimiter: минутный лимит по ключу', () => {
  let now = 0;
  const rl = new RateLimiter(2, 100, () => now);
  assert.ok(rl.take('a'));
  assert.ok(rl.take('a'));
  assert.ok(!rl.take('a'));
  assert.ok(rl.take('b'));
  now = 61_000;
  assert.ok(rl.take('a'));
});

function makeWav(seconds = 0.5, rate = 16000): Uint8Array {
  const samples = Math.round(seconds * rate);
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const w = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + samples * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, samples * 2, true);
  return new Uint8Array(buf);
}

test('isSupportedAudio: 16-битный PCM WAV и Ogg — да, прочее — нет', async () => {
  const { isSupportedAudio } = await import('./assistantApi');
  assert.ok(isSupportedAudio(makeWav()));
  const float = makeWav();
  new DataView(float.buffer).setUint16(34, 32, true);
  assert.ok(!isSupportedAudio(float));
  assert.ok(!isSupportedAudio(new TextEncoder().encode('x'.repeat(100))));
});

test('handleTranscribeRequest: multipart с полем file на /v1/tools/asr, текст из ответа', async () => {
  const { handleTranscribeRequest } = await import('./assistantApi');
  const calls: { url: string; type: string | null; body: string }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      type: new Headers(init.headers).get('content-type'),
      body: new TextDecoder('latin1').decode(init.body as Uint8Array),
    });
    return new Response(JSON.stringify({ request_id: 'r1', text: ' Квартира девять на семь метров ', duration_ms: 1800 }), { status: 200 });
  }) as unknown as typeof fetch;
  const res = await handleTranscribeRequest(makeWav(), config(impl));
  assert.deepEqual(res.body, { ok: true, text: 'Квартира девять на семь метров' });
  assert.equal(calls[0].url, 'https://api.deepseek.com/v1/tools/asr');
  assert.match(calls[0].type ?? '', /^multipart\/form-data; boundary=/);
  assert.match(calls[0].body, /name="file"; filename="speech\.wav"/);
  assert.match(calls[0].body, /RIFF/);
});

test('handleTranscribeRequest: неверный формат и пустая речь — понятные ошибки', async () => {
  const { handleTranscribeRequest } = await import('./assistantApi');
  const empty = (async () => new Response(JSON.stringify({ text: '' }), { status: 200 })) as unknown as typeof fetch;
  assert.equal((await handleTranscribeRequest(new Uint8Array(10), config(empty))).status, 400);
  const res = await handleTranscribeRequest(makeWav(), config(empty));
  assert.ok(!res.body.ok && res.body.error.includes('не распознана'));
  const busy = (async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
  const r2 = await handleTranscribeRequest(makeWav(), config(busy));
  assert.ok(!r2.body.ok && r2.body.error.includes('занят'));
});
