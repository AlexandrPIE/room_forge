/**
 * Запись голосового запроса для Roomer: микрофон → моно 16 кГц → 16-битный PCM WAV.
 * Распознаёт речь сервер (DeepSeek Speech to Text, русский поддерживается), а не браузер,
 * поэтому качество одинаково в Chrome, Safari и Firefox.
 *
 * Запись останавливается сама после паузы в речи (простой детектор по уровню сигнала),
 * если речь не началась, или по лимиту длительности (сервис принимает до 120 с).
 * Чистые функции кодирования (`downsample`, `encodeWav16`) не трогают DOM и покрыты тестами.
 */

export const VOICE_SAMPLE_RATE = 16000;
export const VOICE_MAX_SECONDS = 115;

/** Понижение частоты дискретизации усреднением (простой ФНЧ против наложения спектров) */
export function downsample(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return input;
  const ratio = fromRate / toRate;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = sum / (end - start);
  }
  return out;
}

/** 16-битный PCM WAV, моно */
export function encodeWav16(samples: Float32Array, sampleRate: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const tag = (o: number, s: string) => {
    for (let i = 0; i < 4; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  tag(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  tag(8, 'WAVE');
  tag(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // моно
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  tag(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Uint8Array(buf);
}

export type VoiceStopReason = 'manual' | 'silence' | 'no-speech' | 'limit';

export interface VoiceRecordingResult {
  /** WAV-запись или null, если речь не обнаружена / запись отменена */
  wav: Blob | null;
  reason: VoiceStopReason | 'cancel';
  seconds: number;
}

export interface VoiceRecording {
  stop(): void;
  cancel(): void;
  finished: Promise<VoiceRecordingResult>;
}

export interface VoiceRecordingOptions {
  /** Уровень сигнала 0..1 для индикатора, вызывается ~20 раз в секунду */
  onLevel?: (level: number, seconds: number) => void;
  /** Пауза после речи, после которой запись останавливается, мс */
  silenceMs?: number;
  /** Сколько ждать начала речи, мс */
  noSpeechMs?: number;
}

export function isVoiceRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof AudioContext !== 'undefined'
  );
}

const WORKLET_SOURCE = `
class RoomerCapture extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage(ch.slice(0));
    return true;
  }
}
registerProcessor('roomer-capture', RoomerCapture);
`;

/** Сообщение об ошибке доступа к микрофону по-русски */
export function microphoneErrorRu(err: unknown): string {
  const name = (err as { name?: string })?.name;
  if (!window.isSecureContext) return 'Микрофон доступен только по HTTPS (или на localhost).';
  if (name === 'NotAllowedError' || name === 'SecurityError')
    return 'Нет доступа к микрофону — разрешите его для этого сайта в настройках браузера.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Микрофон не найден.';
  if (name === 'NotReadableError') return 'Микрофон занят другим приложением.';
  return 'Не удалось включить микрофон.';
}

export async function startVoiceRecording(options: VoiceRecordingOptions = {}): Promise<VoiceRecording> {
  const silenceMs = options.silenceMs ?? 2000;
  const noSpeechMs = options.noSpeechMs ?? 8000;
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  const ctx = new AudioContext();
  await ctx.resume().catch(() => undefined);
  const source = ctx.createMediaStreamSource(stream);
  const mute = ctx.createGain();
  mute.gain.value = 0;
  mute.connect(ctx.destination);

  const chunks: Float32Array[] = [];
  let total = 0;
  const rate = ctx.sampleRate;
  const windowSize = Math.round(rate * 0.05);
  let winSum = 0;
  let winCount = 0;
  let noiseFloor = Infinity;
  let calibrationWindows = 0;
  let voiced = false;
  let silentFor = 0;
  let done = false;
  let resolveFinished!: (r: VoiceRecordingResult) => void;
  const finished = new Promise<VoiceRecordingResult>((r) => (resolveFinished = r));

  const onSamples = (data: Float32Array) => {
    if (done) return;
    chunks.push(data);
    total += data.length;
    for (let i = 0; i < data.length; i++) {
      winSum += data[i] * data[i];
      if (++winCount < windowSize) continue;
      const rms = Math.sqrt(winSum / winCount);
      winSum = 0;
      winCount = 0;
      const seconds = total / rate;
      // Первые ~300 мс — оценка шума, дальше порог речи относительно него
      if (calibrationWindows < 6) {
        noiseFloor = Math.min(noiseFloor, rms);
        calibrationWindows++;
      } else if (rms < noiseFloor) {
        noiseFloor = rms;
      } else {
        // Медленная подстройка к росту шума (вентилятор, улица), но не к самой речи
        noiseFloor = Math.min(noiseFloor * 1.002 + 1e-5, Math.max(noiseFloor, rms * 0.5));
      }
      // Если человек начал говорить сразу, оценка шума завышена — ограничиваем её сверху
      const threshold = Math.max(0.012, Math.min(noiseFloor, 0.02) * 3);
      if (rms > threshold) {
        voiced = true;
        silentFor = 0;
      } else if (voiced) {
        silentFor += 50;
      }
      options.onLevel?.(Math.min(1, rms / 0.15), seconds);
      if (voiced && silentFor >= silenceMs) finish('silence');
      else if (!voiced && seconds * 1000 >= noSpeechMs) finish('no-speech');
      else if (seconds >= VOICE_MAX_SECONDS) finish('limit');
      if (done) return;
    }
  };

  let node: AudioNode;
  try {
    const url = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' }));
    await ctx.audioWorklet.addModule(url);
    URL.revokeObjectURL(url);
    const worklet = new AudioWorkletNode(ctx, 'roomer-capture');
    worklet.port.onmessage = (e: MessageEvent<Float32Array>) => onSamples(e.data);
    node = worklet;
  } catch {
    // Запасной путь для браузеров без AudioWorklet
    const proc = ctx.createScriptProcessor(4096, 1, 1);
    proc.onaudioprocess = (e) => onSamples(new Float32Array(e.inputBuffer.getChannelData(0)));
    node = proc;
  }
  source.connect(node);
  node.connect(mute);

  function cleanup() {
    try {
      source.disconnect();
      node.disconnect();
    } catch {
      /* уже отключено */
    }
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close().catch(() => undefined);
  }

  function finish(reason: VoiceStopReason | 'cancel') {
    if (done) return;
    done = true;
    cleanup();
    const seconds = total / rate;
    if (reason === 'cancel' || !voiced || total === 0) {
      resolveFinished({ wav: null, reason: reason === 'cancel' ? 'cancel' : voiced ? reason : 'no-speech', seconds });
      return;
    }
    const merged = new Float32Array(total);
    let off = 0;
    for (const c of chunks) {
      merged.set(c, off);
      off += c.length;
    }
    const pcm = downsample(merged, rate, VOICE_SAMPLE_RATE);
    const wav = encodeWav16(pcm, VOICE_SAMPLE_RATE);
    resolveFinished({ wav: new Blob([wav], { type: 'audio/wav' }), reason, seconds });
  }

  return {
    stop: () => finish('manual'),
    cancel: () => finish('cancel'),
    finished,
  };
}
