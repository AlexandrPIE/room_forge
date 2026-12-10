import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Check, LoaderCircle, MessageSquare, Mic, SendHorizontal, Sparkles, Square, X } from 'lucide-react';
import { fetchAssistantStatus, requestAssistantPlan, transcribeVoice } from '../assistant/assistantClient';
import { buildFloorFromSpec, type PlanBuildResult } from '../assistant/planBuilder';
import { parsePlanSpec, type PlanSpec } from '../assistant/planSpec';
import {
  isVoiceRecordingSupported,
  microphoneErrorRu,
  startVoiceRecording,
  type VoiceRecording,
} from '../assistant/voiceRecorder';
import { getCatalogItem } from '../model/catalog';
import { drawPlanSymbol } from './planSymbols';

/**
 * Плавающий чат ИИ-ассистента: по текстовому или голосовому запросу строит 2D-план
 * с проёмами и мебелью (а значит, и 3D-модель). Результат — предпросмотр в чате;
 * проект меняется только по кнопке «Применить» (одним шагом истории, Undo работает).
 *
 * Кнопка показывается, только если на сервере настроен ключ DeepSeek (`/api/assistant/status`).
 * Размытие «стекла» включается только при аппаратном WebGL: при программном (SwiftShader,
 * llvmpipe) `backdrop-filter` поверх 3D-холста заметно тормозит (AGENTS.md §2, п. 7).
 */

export interface AssistantChatProps {
  /** Применить план к проекту. Возвращает true, если план применён (пользователь подтвердил). */
  onApply: (result: PlanBuildResult) => Promise<boolean>;
  /** true — WebGL программный: без backdrop-filter */
  softwareGl: boolean;
}

interface ChatMessage {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  plan?: PlanBuildResult;
  spec?: PlanSpec;
  warnings?: string[];
  applied?: boolean;
  error?: boolean;
  /** Текст запроса, который можно отправить повторно (для ошибок связи и сервера) */
  retryPrompt?: string;
}

const EXAMPLE_PROMPT =
  'Квартира 9×7 м: кухня-гостиная с диваном и обеденным столом, спальня с двуспальной кроватью и шкафом, санузел с душем';

let messageSeq = 0;

function formatArea(m2: number): string {
  return `${m2.toFixed(1).replace('.', ',')} м²`;
}

/** Мини-чертёж плана для предпросмотра в сообщении */
const PlanPreview: React.FC<{ result: PlanBuildResult }> = ({ result }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const W = 316;
  const H = 196;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const { walls, openings, objects } = result.floor;
    if (walls.length === 0) return;
    const xs = walls.flatMap((w) => [w.start.x, w.end.x]);
    const ys = walls.flatMap((w) => [w.start.y, w.end.y]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const spanX = Math.max(...xs) - minX || 1;
    const spanY = Math.max(...ys) - minY || 1;
    const pad = 14;
    const s = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
    const ox = (W - spanX * s) / 2 - minX * s;
    const oy = (H - spanY * s) / 2 - minY * s;
    const P = (x: number, y: number) => [ox + x * s, oy + y * s] as const;

    // Помещения
    for (const r of result.rooms) {
      const [x, y] = P(r.x, r.y);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.07)';
      ctx.fillRect(x, y, r.width * s, r.depth * s);
    }
    // Мебель
    for (const obj of objects) {
      const spec = getCatalogItem(obj.kind);
      const [cx, cy] = P(obj.position.x, obj.position.y);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(obj.rotationRadians);
      drawPlanSymbol(ctx, obj.kind, obj.widthMeters * s, obj.depthMeters * s, {
        fill: spec.planFill,
        stroke: spec.planStroke,
        accent: spec.modelColor,
        lineWidth: 0.8,
      });
      ctx.restore();
    }
    // Стены
    ctx.strokeStyle = '#102033';
    ctx.lineCap = 'square';
    for (const w of walls) {
      ctx.lineWidth = Math.max(1.5, w.thicknessMeters * s);
      ctx.beginPath();
      ctx.moveTo(...P(w.start.x, w.start.y));
      ctx.lineTo(...P(w.end.x, w.end.y));
      ctx.stroke();
    }
    // Проёмы: окна — голубые вставки, двери — разрыв с меткой
    const wallById = new Map(walls.map((w) => [w.id, w]));
    for (const o of openings) {
      const w = wallById.get(o.wallId);
      if (!w) continue;
      const len = Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y);
      const ux = (w.end.x - w.start.x) / len;
      const uy = (w.end.y - w.start.y) / len;
      const cx = w.start.x + ux * len * o.positionRatio;
      const cy = w.start.y + uy * len * o.positionRatio;
      const h = o.widthMeters / 2;
      ctx.lineCap = 'butt';
      ctx.lineWidth = Math.max(2, w.thicknessMeters * s) + 1;
      ctx.strokeStyle = o.type === 'window' ? '#BFDBFE' : '#F8FAFC';
      ctx.beginPath();
      ctx.moveTo(...P(cx - ux * h, cy - uy * h));
      ctx.lineTo(...P(cx + ux * h, cy + uy * h));
      ctx.stroke();
      if (o.type === 'door') {
        ctx.strokeStyle = '#EA580C';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(...P(cx - ux * h, cy - uy * h));
        ctx.lineTo(...P(cx + ux * h, cy + uy * h));
        ctx.stroke();
      }
    }
    // Подписи помещений, если помещаются
    ctx.font = '600 9px Manrope, system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const r of result.rooms) {
      const [x, y] = P(r.x + r.width / 2, r.y + r.depth / 2);
      const label = `${r.name} · ${formatArea(r.areaM2)}`;
      if (ctx.measureText(label).width + 8 > r.width * s || r.depth * s < 16) continue;
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      const tw = ctx.measureText(label).width + 8;
      ctx.fillRect(x - tw / 2, y - 7, tw, 14);
      ctx.fillStyle = '#102033';
      ctx.fillText(label, x, y);
    }
  }, [result]);
  return (
    <canvas
      ref={canvasRef}
      style={{ width: W, height: H }}
      className="block rounded-[10px] bg-white/80 border border-[#102033]/10"
      aria-label="Предпросмотр плана"
    />
  );
};

export const AssistantChat: React.FC<AssistantChatProps> = ({ onApply, softwareGl }) => {
  // null — статус ещё не получен; false — на сервере нет ключа DeepSeek (или нет сервера)
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  // Голосовой ввод: запись в браузере, распознавание на сервере (русский язык)
  const [voiceState, setVoiceState] = useState<'idle' | 'recording' | 'transcribing'>('idle');
  const [voiceLevel, setVoiceLevel] = useState(0);
  const [voiceSeconds, setVoiceSeconds] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceAvailable, setVoiceAvailable] = useState(false);
  const [baseSpec, setBaseSpec] = useState<PlanSpec | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const recordingRef = useRef<VoiceRecording | null>(null);
  const voiceAbortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchAssistantStatus(ctrl.signal).then((s) => {
      setEnabled(s.enabled);
      setVoiceAvailable(s.voice && isVoiceRecordingSupported());
    });
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, busy]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      recordingRef.current?.cancel();
      voiceAbortRef.current?.abort();
    },
    [],
  );

  // Закрыли окно — запись прекращается и никуда не отправляется
  useEffect(() => {
    if (!open) {
      recordingRef.current?.cancel();
      voiceAbortRef.current?.abort();
    }
  }, [open]);

  const push = (m: Omit<ChatMessage, 'id'>) => setMessages((prev) => [...prev, { ...m, id: ++messageSeq }]);

  const send = useCallback(
    async (textRaw: string) => {
      const text = textRaw.trim();
      if (!text || busy) return;
      setInput('');
      push({ role: 'user', text });
      setBusy(true);
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        const reply = await requestAssistantPlan(text, baseSpec, ctrl.signal);
        if (reply.kind === 'message') {
          push({ role: 'assistant', text: reply.text });
          return;
        }
        // Описание ещё раз проверяется и строится в браузере тем же кодом, что и на сервере
        const parsed = parsePlanSpec(reply.spec);
        if (!parsed.ok) {
          push({ role: 'assistant', text: `Не удалось разобрать план: ${parsed.errors.join(' ')}`, error: true });
          return;
        }
        const plan = buildFloorFromSpec(parsed.spec);
        if (plan.errors.length === 0) setBaseSpec(parsed.spec);
        push({
          role: 'assistant',
          text: parsed.spec.comment ?? '',
          plan,
          spec: parsed.spec,
          warnings: [...new Set([...reply.warnings, ...parsed.warnings])],
        });
      } catch (err) {
        if (ctrl.signal.aborted) push({ role: 'assistant', text: 'Запрос отменён.' });
        else
          push({
            role: 'assistant',
            text: err instanceof Error ? err.message : 'Ошибка Roomer.',
            error: true,
            retryPrompt: text,
          });
      } finally {
        abortRef.current = null;
        setBusy(false);
      }
    },
    [busy, baseSpec],
  );

  const sendRef = useRef(send);
  sendRef.current = send;

  const toggleVoice = async () => {
    setVoiceError(null);
    if (voiceState === 'recording') {
      recordingRef.current?.stop();
      return;
    }
    if (voiceState !== 'idle' || busy) return;
    let recording: VoiceRecording;
    try {
      recording = await startVoiceRecording({
        onLevel: (level, seconds) => {
          setVoiceLevel(level);
          setVoiceSeconds(seconds);
        },
      });
    } catch (err) {
      setVoiceError(microphoneErrorRu(err));
      return;
    }
    recordingRef.current = recording;
    setVoiceSeconds(0);
    setVoiceLevel(0);
    setVoiceState('recording');
    const result = await recording.finished;
    recordingRef.current = null;
    if (!result.wav) {
      setVoiceState('idle');
      if (result.reason === 'no-speech') setVoiceError('Речь не услышана. Нажмите на микрофон и говорите.');
      return;
    }
    setVoiceState('transcribing');
    const ctrl = new AbortController();
    voiceAbortRef.current = ctrl;
    try {
      const text = await transcribeVoice(result.wav, ctrl.signal);
      setVoiceState('idle');
      // Один голосовой запрос — сразу отправляем; план всё равно применяется только по кнопке
      void sendRef.current(text);
    } catch (err) {
      setVoiceState('idle');
      if (!ctrl.signal.aborted) setVoiceError(err instanceof Error ? err.message : 'Не удалось распознать речь.');
    } finally {
      voiceAbortRef.current = null;
    }
  };

  const apply = async (msg: ChatMessage) => {
    if (!msg.plan) return;
    const ok = await onApply(msg.plan);
    if (ok) setMessages((prev) => prev.map((m) => (m.id === msg.id ? { ...m, applied: true } : m)));
  };

  // В production без ключа кнопку не показываем; в `npm run dev` — показываем с подсказкой по настройке
  const notConfigured = enabled === false;
  if (enabled === null || (notConfigured && !import.meta.env.DEV)) return null;

  const glass: React.CSSProperties = softwareGl
    ? { background: 'rgba(255,255,255,0.95)' }
    : {
        background: 'rgba(255,255,255,0.62)',
        backdropFilter: 'blur(22px) saturate(160%)',
        WebkitBackdropFilter: 'blur(22px) saturate(160%)',
      };

  // Тёмное стекло цвета сообщений пользователя (#102033)
  const glassButton: React.CSSProperties = softwareGl
    ? { background: '#102033' }
    : {
        background: 'linear-gradient(145deg, rgba(16,32,51,0.92), rgba(16,32,51,0.74))',
        backdropFilter: 'blur(16px) saturate(170%)',
        WebkitBackdropFilter: 'blur(16px) saturate(170%)',
      };

  return (
    <>
      {open && (
        <div
          role="dialog"
          aria-label="Roomer — ассистент RoomForge"
          data-testid="assistant-panel"
          className="fixed right-8 bottom-[104px] z-40 w-[380px] max-w-[calc(100vw-40px)] h-[min(620px,calc(100vh-136px))] flex flex-col rounded-[18px] border border-white/70 shadow-[0_24px_60px_-12px_rgba(16,32,51,0.38)] ring-1 ring-[#102033]/[0.08] overflow-hidden text-[#102033]"
          style={glass}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
          }}
        >
          <div className="flex items-center gap-2 px-4 pt-3.5 pb-2">
            <div className="w-7 h-7 rounded-full bg-[#102033] text-white flex items-center justify-center">
              <Sparkles className="w-3.5 h-3.5" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[14px] font-bold leading-tight">Roomer</div>
              <div className="text-[11px] text-[#102033]/55 leading-tight">ИИ-ассистент · строит 2D-план и 3D-модель</div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="w-7 h-7 rounded-full hover:bg-[#102033]/[0.07] flex items-center justify-center"
              aria-label="Закрыть чат"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="mx-4 mb-2 rounded-[10px] bg-white/55 border border-white/70 px-3 py-2 text-[11.5px] leading-snug text-[#102033]/75">
            Опишите помещения, их размеры и мебель — например,{' '}
            <button
              type="button"
              className="underline decoration-dotted underline-offset-2 text-[#1D4ED8] hover:text-[#1E40AF] text-left"
              onClick={() => {
                setInput(EXAMPLE_PROMPT);
                inputRef.current?.focus();
              }}
            >
              «квартира 9×7 м: кухня-гостиная, спальня и санузел»
            </button>
            .
          </div>

          <div ref={listRef} className="flex-1 overflow-y-auto px-4 py-2 space-y-2.5" aria-live="polite">
            {notConfigured && (
              <div
                data-testid="assistant-setup-hint"
                className="rounded-[12px] border border-[#FDE68A] bg-[#FFFBEB]/90 px-3 py-2.5 text-[12px] leading-snug text-[#92400E] space-y-1.5"
              >
                <div className="font-semibold">Roomer не настроен: на сервере не задан ключ API.</div>
                <div>
                  Создайте в корне проекта файл <code className="font-mono">.env</code> по образцу{' '}
                  <code className="font-mono">.env.example</code> и впишите{' '}
                  <code className="font-mono">DEEPSEEK_API_KEY=…</code>, затем перезапустите{' '}
                  <code className="font-mono">npm run dev</code>.
                </div>
                <div className="text-[#92400E]/70">Эта подсказка видна только в режиме разработки.</div>
              </div>
            )}
            {!notConfigured && messages.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-center text-[12px] text-[#102033]/50 px-6 gap-2">
                <MessageSquare className="w-7 h-7 opacity-40" />
                План появится здесь для предпросмотра. Проект изменится только после «Применить».
              </div>
            )}
            {messages.map((m) =>
              m.role === 'user' ? (
                <div key={m.id} className="flex justify-end">
                  <div className="max-w-[85%] rounded-[14px] rounded-br-[4px] bg-[#102033] text-white px-3 py-2 text-[13px] leading-snug whitespace-pre-wrap">
                    {m.text}
                  </div>
                </div>
              ) : (
                <div key={m.id} className="flex">
                  <div
                    className={`max-w-[100%] rounded-[14px] rounded-bl-[4px] px-3 py-2 text-[13px] leading-snug border ${
                      m.error ? 'bg-[#FEF2F2]/90 border-[#FECACA] text-[#991B1B]' : 'bg-white/75 border-white/80'
                    }`}
                  >
                    {m.plan ? (
                      <AssistantPlanCard message={m} onApply={() => apply(m)} />
                    ) : (
                      <span className="whitespace-pre-wrap">{m.text}</span>
                    )}
                    {m.error && m.retryPrompt && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          // Убираем сообщение об ошибке и исходный запрос — send() добавит его заново
                          setMessages((prev) => {
                            const i = prev.findIndex((x) => x.id === m.id);
                            return i > 0 && prev[i - 1].role === 'user' ? [...prev.slice(0, i - 1), ...prev.slice(i + 1)] : prev.filter((x) => x.id !== m.id);
                          });
                          void send(m.retryPrompt!);
                        }}
                        className="mt-2 block h-7 px-3 rounded-full bg-[#102033] text-white text-[12px] font-semibold disabled:opacity-40"
                      >
                        Повторить
                      </button>
                    )}
                  </div>
                </div>
              ),
            )}
            {busy && (
              <div className="flex items-center gap-2 text-[12px] text-[#102033]/60">
                <LoaderCircle className="w-4 h-4 animate-spin" />
                Строю план…
                <button
                  type="button"
                  className="ml-auto text-[11.5px] underline underline-offset-2 hover:text-[#102033]"
                  onClick={() => abortRef.current?.abort()}
                >
                  Отменить
                </button>
              </div>
            )}
          </div>

          <div className="px-3 pb-3 pt-1">
            {baseSpec && (
              <div className="flex items-center gap-1.5 mb-1.5 px-1 text-[11px] text-[#102033]/60">
                <span className="truncate">Следующий запрос изменит план «{baseSpec.name}»</span>
                <button
                  type="button"
                  className="shrink-0 underline underline-offset-2 hover:text-[#102033]"
                  onClick={() => setBaseSpec(null)}
                >
                  новый план
                </button>
              </div>
            )}
            {voiceError && <div className="mb-1.5 px-1 text-[11px] text-[#B91C1C]">{voiceError}</div>}
            {voiceState === 'recording' && (
              <div className="mb-1.5 flex items-center gap-2 px-1 text-[11.5px] text-[#102033]/75" aria-live="polite">
                <span className="relative flex w-2.5 h-2.5">
                  <span className="absolute inset-0 rounded-full bg-[#DC2626] animate-ping opacity-60" />
                  <span className="relative w-2.5 h-2.5 rounded-full bg-[#DC2626]" />
                </span>
                <span className="font-mono tabular-nums">
                  {Math.floor(voiceSeconds / 60)}:{String(Math.floor(voiceSeconds % 60)).padStart(2, '0')}
                </span>
                <span className="flex-1 h-1.5 rounded-full bg-[#102033]/10 overflow-hidden">
                  <span
                    className="block h-full rounded-full bg-[#DC2626] transition-[width] duration-75"
                    style={{ width: `${Math.round(Math.min(1, voiceLevel * 1.6) * 100)}%` }}
                  />
                </span>
                <span className="shrink-0">Говорите — запись остановится после паузы</span>
              </div>
            )}
            {voiceState === 'transcribing' && (
              <div className="mb-1.5 flex items-center gap-2 px-1 text-[11.5px] text-[#102033]/70">
                <LoaderCircle className="w-3.5 h-3.5 animate-spin" />
                Распознаю речь…
              </div>
            )}
            <form
              className="flex items-end gap-1.5 rounded-[14px] bg-white/80 border border-[#102033]/10 p-1.5 focus-within:border-[#2563EB]/50 focus-within:ring-2 focus-within:ring-[#2563EB]/15"
              onSubmit={(e) => {
                e.preventDefault();
                void send(input);
              }}
            >
              <textarea
                ref={inputRef}
                data-testid="assistant-input"
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void send(input);
                  }
                }}
                placeholder="Опишите чертёж"
                rows={1}
                maxLength={1500}
                disabled={busy || notConfigured}
                className="flex-1 resize-none bg-transparent px-2 py-1.5 text-[13px] leading-snug outline-none placeholder:text-[#102033]/40 max-h-28 field-sizing-content"
              />
              {(voiceAvailable || notConfigured) && (
                <button
                  type="button"
                  onClick={() => void toggleVoice()}
                  disabled={busy || notConfigured || voiceState === 'transcribing'}
                  data-testid="assistant-voice"
                  title="Голосовой ввод на русском: говорите, запись остановится после паузы"
                  aria-label={voiceState === 'recording' ? 'Остановить запись' : 'Голосовой ввод'}
                  aria-pressed={voiceState === 'recording'}
                  className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center transition-colors disabled:opacity-40 ${
                    voiceState === 'recording'
                      ? 'bg-[#DC2626] text-white'
                      : 'hover:bg-[#102033]/[0.07] text-[#102033]/70'
                  }`}
                >
                  {voiceState === 'recording' ? (
                    <Square className="w-3.5 h-3.5" />
                  ) : voiceState === 'transcribing' ? (
                    <LoaderCircle className="w-4 h-4 animate-spin" />
                  ) : (
                    <Mic className="w-4 h-4" />
                  )}
                </button>
              )}
              <button
                type="submit"
                disabled={busy || notConfigured || !input.trim()}
                aria-label="Отправить"
                data-testid="assistant-send"
                className="w-8 h-8 shrink-0 rounded-full bg-[#102033] text-white flex items-center justify-center disabled:opacity-30"
              >
                <SendHorizontal className="w-4 h-4" />
              </button>
            </form>
            <div className="mt-1.5 px-1 text-[10.5px] leading-tight text-[#102033]/45">
              Roomer передаёт текст запроса и голосовые записи внешней ИИ-модели через сервер RoomForge. PDF-чертежи не отправляются.
            </div>
          </div>
        </div>
      )}

      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        data-testid="assistant-toggle"
        aria-label={open ? 'Закрыть Roomer' : 'Открыть Roomer'}
        aria-expanded={open}
        className="fixed right-8 bottom-8 z-40 w-[56px] h-[56px] rounded-full border border-white/20 ring-1 ring-[#102033]/20 text-white shadow-[0_12px_32px_-8px_rgba(16,32,51,0.55)] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
        style={glassButton}
      >
        {open ? <X className="w-5 h-5" /> : <MessageSquare className="w-5 h-5" />}
      </button>
    </>
  );
};

const AssistantPlanCard: React.FC<{ message: ChatMessage; onApply: () => void }> = ({ message, onApply }) => {
  const plan = message.plan!;
  const blocked = plan.errors.length > 0;
  const notes = [...(message.warnings ?? []), ...plan.skipped];
  return (
    <div className="space-y-2">
      {message.text && <div className="whitespace-pre-wrap">{message.text}</div>}
      {blocked ? (
        <div className="text-[#991B1B] text-[12.5px]">
          План нельзя построить: {plan.errors.join(' ')} Уточните запрос.
        </div>
      ) : (
        <>
          <PlanPreview result={plan} />
          <div className="text-[11.5px] text-[#102033]/70 leading-snug">
            <span className="font-semibold text-[#102033]">{plan.name}</span> · стен {plan.counts.walls} · дверей{' '}
            {plan.counts.doors} · окон {plan.counts.windows} · предметов {plan.counts.objects}
          </div>
          <ul className="text-[11.5px] leading-snug grid grid-cols-2 gap-x-3">
            {plan.rooms.map((r) => (
              <li key={r.id} className="flex justify-between gap-2">
                <span className="truncate">{r.name}</span>
                <span className="font-mono text-[#102033]/70 shrink-0">{formatArea(r.areaM2)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {notes.length > 0 && (
        <details className="text-[11.5px] text-[#92400E] bg-[#FFFBEB]/80 border border-[#FDE68A] rounded-[8px] px-2 py-1">
          <summary className="cursor-pointer select-none">Не учтено: {notes.length}</summary>
          <ul className="mt-1 space-y-0.5 list-disc pl-4">
            {notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </details>
      )}
      {!blocked &&
        (message.applied ? (
          <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#047857]">
            <Check className="w-4 h-4" /> Применено · «Отменить» (Ctrl+Z) вернёт прежний план
          </div>
        ) : (
          <button
            type="button"
            onClick={onApply}
            data-testid="assistant-apply"
            className="w-full h-8 rounded-[8px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-[12.5px] font-semibold"
          >
            Применить к проекту
          </button>
        ))}
    </div>
  );
};
