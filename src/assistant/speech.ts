/**
 * Голосовой ввод через Web Speech API браузера.
 * Распознаёт речь сам браузер (в Chrome — на серверах Google); в Firefox API нет —
 * тогда кнопка микрофона не показывается.
 */

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechCtor = new () => SpeechRecognitionLike;

function getCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: SpeechCtor; webkitSpeechRecognition?: SpeechCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function isSpeechInputSupported(): boolean {
  return getCtor() !== null;
}

export interface SpeechSession {
  stop(): void;
  abort(): void;
}

const ERRORS_RU: Record<string, string> = {
  'not-allowed': 'Нет доступа к микрофону — разрешите его в настройках сайта.',
  'service-not-allowed': 'Браузер запретил распознавание речи.',
  'no-speech': 'Речь не услышана. Попробуйте ещё раз.',
  'audio-capture': 'Микрофон не найден.',
  network: 'Распознаванию речи нужен интернет.',
};

/**
 * Запускает распознавание. `onText(text, final)` вызывается с текущей фразой,
 * `onEnd(finalText, error)` — когда пользователь замолчал или нажал «стоп».
 */
export function startSpeechInput(
  onText: (text: string, isFinal: boolean) => void,
  onEnd: (finalText: string, error?: string) => void,
): SpeechSession | null {
  const Ctor = getCtor();
  if (!Ctor) return null;
  const rec = new Ctor();
  rec.lang = 'ru-RU';
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = '';
  let error: string | undefined;
  rec.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    onText((finalText + interim).trim(), interim === '');
  };
  rec.onerror = (e) => {
    if (e.error !== 'aborted') error = ERRORS_RU[e.error] ?? 'Не удалось распознать речь.';
  };
  rec.onend = () => onEnd(finalText.trim(), error);
  try {
    rec.start();
  } catch {
    return null;
  }
  return { stop: () => rec.stop(), abort: () => rec.abort() };
}
