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
