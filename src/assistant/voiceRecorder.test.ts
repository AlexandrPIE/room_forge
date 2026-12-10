import test from 'node:test';
import assert from 'node:assert/strict';
import { isSupportedAudio } from '../../server/assistantApi';
import { downsample, encodeWav16, VOICE_SAMPLE_RATE } from './voiceRecorder';

test('downsample: 48 кГц -> 16 кГц сохраняет длительность и постоянную составляющую', () => {
  const input = new Float32Array(48000).fill(0.5);
  const out = downsample(input, 48000, 16000);
  assert.equal(out.length, 16000);
  assert.ok(out.every((x) => Math.abs(x - 0.5) < 1e-6));
  // 44.1 кГц — нецелое соотношение
  assert.equal(downsample(new Float32Array(44100), 44100, 16000).length, 16000);
});

test('encodeWav16: заголовок 16-битного PCM WAV, который принимает сервер', () => {
  const wav = encodeWav16(new Float32Array([0, 1, -1, 2, -2]), VOICE_SAMPLE_RATE);
  assert.equal(wav.length, 44 + 10);
  const v = new DataView(wav.buffer);
  assert.equal(v.getUint32(24, true), 16000);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getInt16(46, true), 32767, 'клиппинг сверху');
  assert.equal(v.getInt16(48, true), -32768, 'клиппинг снизу');
  assert.ok(isSupportedAudio(encodeWav16(new Float32Array(1000), VOICE_SAMPLE_RATE)));
});
