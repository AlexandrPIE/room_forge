import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  FilePlus2,
  FileUp,
  FolderOpen,
  Redo2,
  Save,
  Undo2,
} from 'lucide-react';
import { AssistantChat } from './components/AssistantChat';
import { ConfirmDialog } from './components/ConfirmDialog';
import { Editor2D } from './components/Editor2D';
import { PdfImportModal } from './components/PdfImportModal';
import { PropertiesPanel } from './components/PropertiesPanel';
import { StartScreen } from './components/StartScreen';
import { ToolbarSidebar } from './components/ToolbarSidebar';
import { detectSoftwareWebGL, Viewer3D, type Viewer3DHandle } from './components/Viewer3D';
import type { PlanBuildResult } from './assistant/planBuilder';
import { reanchorDetectedOpenings } from './geometry/recognitionImport';
import { createBlankProject, createDemoMallProject } from './model/defaults';
import {
  calibrationFromResult,
  runAutoCalibration,
} from './calibration/autoCalibrationService';
import type {
  AutoCalibrationResult,
  DetectedOpening,
  DetectedWallSegment,
  FloorBackground,
  PdfCalibrationContext,
  Point2D,
  RecognitionMode,
  RecognitionProposal,
  ToolMode,
  ValidationResult,
  ViewMode,
} from './model/types';
import { useProjectStore } from './model/useProjectStore';
import {
  loadPdfFromBuffer,
  loadPdfFromFile,
  type LoadedPdfSession,
} from './pdf/pdfImporter';
import { runWallRecognition } from './recognition/recognitionService';
import {
  sanitizeProjectFilename,
  serializeProject,
  triggerFileDownload,
  validateAndParseProject,
} from './storage/serializer';
import {
  computeSidebarDragOutcome,
  computeSplitRatio,
} from './utils/workspaceLayout';

type PendingConfirm =
  | { kind: 'replace-project'; title: string; message: string; onProceed: () => void }
  | { kind: 'delete-wall'; wallId: string; openingCount: number }
  | { kind: 'recalibrate'; pointA: Point2D; pointB: Point2D; distanceMeters: number }
  | { kind: 'auto-calibrate'; result: AutoCalibrationResult; needsRecalibrationWarning: boolean }
  | { kind: 'assistant-plan'; result: PlanBuildResult; onProceed: () => void; onCancel: () => void }
  | null;

type RecognitionEditAction =
  | { kind: 'erase-auto'; segmentId: string }
  | { kind: 'add-manual'; segment: DetectedWallSegment }
  | { kind: 'remove-manual'; segment: DetectedWallSegment }
  | {
      kind: 'move-auto';
      segmentId: string;
      prevOverride: { start: Point2D; end: Point2D } | undefined;
    }
  | {
      kind: 'move-manual';
      segmentId: string;
      prevStart: Point2D;
      prevEnd: Point2D;
    };

const TOOL_LABELS_RU: Record<ToolMode, string> = {
  select: 'Выбор',
  wall: 'Стена',
  door: 'Дверь',
  window: 'Окно',
  'wall-edit': 'Правка стен',
  measure: 'Линейка',
  object: 'Размещение объекта',
  calibrate: 'Калибровка масштаба',
  pan: 'Перемещение вида',
};

function getInitialScreen(): { screen: 'start' | 'workspace'; initialProject: 'blank' | 'demo' } {
  if (typeof window === 'undefined') {
    return { screen: 'start', initialProject: 'blank' };
  }
  const params = new URLSearchParams(window.location.search);
  const autostart = params.get('autostart');
  if (autostart === '1' || autostart === 'demo') {
    return { screen: 'workspace', initialProject: 'demo' };
  }
  if (autostart === 'blank') {
    return { screen: 'workspace', initialProject: 'blank' };
  }
  return { screen: 'start', initialProject: 'blank' };
}


/** Краткая сводка найденных проёмов по признакам для уведомления (без «процентов уверенности»). */
function describeDetectedOpenings(openings: DetectedOpening[]): string {
  if (openings.length === 0) return '';
  const doors = openings.filter((o) => o.type === 'door').length;
  const windows = openings.length - doors;
  const byArc = openings.filter((o) => o.evidence === 'door-arc').length;
  const byGlass = openings.filter((o) => o.evidence === 'window-lines').length;
  const byGap = openings.filter((o) => o.evidence === 'gap').length;
  return `, проёмов: ${doors} дв. и ${windows} окон (по дуге — ${byArc}, по остеклению — ${byGlass}, по разрыву — ${byGap})`;
}

/** Масштаб в читаемом виде: «0.0141 м» или «1.41 см» на пиксель подложки */
function formatMetersPerPx(metersPerUnit: number): string {
  if (metersPerUnit >= 0.1) return `${metersPerUnit.toFixed(3)} м`;
  if (metersPerUnit >= 0.001) return `${(metersPerUnit * 100).toFixed(2)} см`;
  return `${(metersPerUnit * 1000).toFixed(3)} мм`;
}

export default function App() {
  const initialCfg = useRef(getInitialScreen()).current;
  const [screen, setScreen] = useState<'start' | 'workspace'>(initialCfg.screen);
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [showBackground, setShowBackground] = useState(true);
  const [backgroundOpacity, setBackgroundOpacity] = useState(0.7);

  // Состояние сворачиваемых/изменяемых боковых сайдбаров и ширины 2D+3D видов
  const [leftSidebarWidth, setLeftSidebarWidth] = useState(248);
  const [rightSidebarWidth, setRightSidebarWidth] = useState(280);
  const [leftPinned, setLeftPinned] = useState(true);
  const [rightPinned, setRightPinned] = useState(true);
  // Актуальные значения для горячей клавиши Ctrl/Cmd+B без пересоздания обработчика
  const leftPinnedRef = useRef(leftPinned);
  const rightPinnedRef = useRef(rightPinned);
  leftPinnedRef.current = leftPinned;
  rightPinnedRef.current = rightPinned;
  const [leftHovered, setLeftHovered] = useState(false);
  const [rightHovered, setRightHovered] = useState(false);
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [sidebarDrag, setSidebarDrag] = useState<{
    side: 'left' | 'right';
    wasPinned: boolean;
    previewWidth: number;
    willCollapse: boolean;
  } | null>(null);

  const workspaceAreaRef = useRef<HTMLDivElement>(null);
  const mainViewportRef = useRef<HTMLElement>(null);
  const leftHoverTimerRef = useRef<number | null>(null);
  const rightHoverTimerRef = useRef<number | null>(null);

  const clearHoverTimer = useCallback((side: 'left' | 'right') => {
    const ref = side === 'left' ? leftHoverTimerRef : rightHoverTimerRef;
    if (ref.current !== null) {
      window.clearTimeout(ref.current);
      ref.current = null;
    }
  }, []);

  const openHoverSidebar = useCallback(
    (side: 'left' | 'right') => {
      clearHoverTimer(side);
      if (side === 'left') setLeftHovered(true);
      else setRightHovered(true);
    },
    [clearHoverTimer],
  );

  const scheduleCloseHoverSidebar = useCallback(
    (side: 'left' | 'right') => {
      clearHoverTimer(side);
      const ref = side === 'left' ? leftHoverTimerRef : rightHoverTimerRef;
      ref.current = window.setTimeout(() => {
        ref.current = null;
        if (side === 'left') setLeftHovered(false);
        else setRightHovered(false);
      }, 180);
    },
    [clearHoverTimer],
  );

  useEffect(() => {
    return () => {
      if (leftHoverTimerRef.current !== null) window.clearTimeout(leftHoverTimerRef.current);
      if (rightHoverTimerRef.current !== null) window.clearTimeout(rightHoverTimerRef.current);
    };
  }, []);

  const startSidebarDrag = useCallback(
    (side: 'left' | 'right', e: React.PointerEvent, startedFromEdgeStrip: boolean) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const areaEl = workspaceAreaRef.current;
      if (!areaEl) return;

      clearHoverTimer(side);
      const wasPinned = side === 'left' ? leftPinned : rightPinned;
      const currentWidth = side === 'left' ? leftSidebarWidth : rightSidebarWidth;
      const startX = e.clientX;
      const rect = areaEl.getBoundingClientRect();

      const initialOutcome = computeSidebarDragOutcome({
        side,
        wasPinned,
        startX,
        currentX: e.clientX,
        containerLeft: rect.left,
        containerWidth: rect.width,
        currentWidth,
        startedFromEdgeStrip,
      });

      setSidebarDrag({
        side,
        wasPinned,
        previewWidth: wasPinned ? currentWidth : initialOutcome.previewWidth,
        willCollapse: false,
      });
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';

      const onMove = (ev: PointerEvent) => {
        const liveRect = areaEl.getBoundingClientRect();
        const outcome = computeSidebarDragOutcome({
          side,
          wasPinned,
          startX,
          currentX: ev.clientX,
          containerLeft: liveRect.left,
          containerWidth: liveRect.width,
          currentWidth,
          startedFromEdgeStrip,
        });
        setSidebarDrag({
          side,
          wasPinned,
          previewWidth: outcome.previewWidth,
          willCollapse: outcome.willCollapse,
        });
        if (wasPinned && outcome.pinned) {
          if (side === 'left') setLeftSidebarWidth(outcome.width);
          else setRightSidebarWidth(outcome.width);
        }
      };

      const onUp = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        document.body.style.cursor = '';
        document.body.style.userSelect = '';

        const finalRect = areaEl.getBoundingClientRect();
        const outcome = computeSidebarDragOutcome({
          side,
          wasPinned,
          startX,
          currentX: ev.clientX,
          containerLeft: finalRect.left,
          containerWidth: finalRect.width,
          currentWidth,
          startedFromEdgeStrip,
        });

        setSidebarDrag(null);
        if (side === 'left') {
          setLeftPinned(outcome.pinned);
          if (outcome.pinned) {
            setLeftSidebarWidth(outcome.width);
          }
          setLeftHovered(false);
        } else {
          setRightPinned(outcome.pinned);
          if (outcome.pinned) {
            setRightSidebarWidth(outcome.width);
          }
          setRightHovered(false);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [clearHoverTimer, leftPinned, rightPinned, leftSidebarWidth, rightSidebarWidth],
  );

  const startSplitDrag = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const mainEl = mainViewportRef.current;
    if (!mainEl) return;

    setIsDraggingSplit(true);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      const rect = mainEl.getBoundingClientRect();
      setSplitRatio(computeSplitRatio(ev.clientX, rect.left, rect.width));
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      setIsDraggingSplit(false);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }, []);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [busyMessage, setBusyMessage] = useState<string | null>(null);

  const [pdfSession, setPdfSession] = useState<LoadedPdfSession | null>(null);
  const [isRasterizingPdf, setIsRasterizingPdf] = useState(false);

  const [isRecognizing, setIsRecognizing] = useState(false);
  // Текстовый слой страницы PDF для автокалибровки: живёт только в этом сеансе и привязан
  // к конкретной подложке (в файл проекта не сохраняется)
  const [pdfTextLayer, setPdfTextLayer] = useState<{
    background: FloorBackground;
    context: PdfCalibrationContext;
  } | null>(null);
  const [isAutoCalibrating, setIsAutoCalibrating] = useState(false);
  const [recognitionMode, setRecognitionMode] = useState<RecognitionMode>('balanced');
  const [recognitionProposal, setRecognitionProposal] = useState<RecognitionProposal | null>(null);
  const [erasedRecognitionIds, setErasedRecognitionIds] = useState<string[]>([]);
  const [manualRecognitionSegments, setManualRecognitionSegments] = useState<DetectedWallSegment[]>(
    [],
  );
  const [proposalOverrides, setProposalOverrides] = useState<
    Record<string, { start: Point2D; end: Point2D }>
  >({});
  const [selectedProposalId, setSelectedProposalId] = useState<string | null>(null);
  const [recognitionHistory, setRecognitionHistory] = useState<RecognitionEditAction[]>([]);
  const recognitionAbortRef = useRef<AbortController | null>(null);

  const clearRecognitionState = useCallback(() => {
    setRecognitionProposal(null);
    setErasedRecognitionIds([]);
    setManualRecognitionSegments([]);
    setProposalOverrides({});
    setSelectedProposalId(null);
    setRecognitionHistory([]);
  }, []);

  const activeProposalSegments = useMemo<Array<DetectedWallSegment & { isManual: boolean }>>(() => {
    if (!recognitionProposal) return [];
    const erasedSet = new Set(erasedRecognitionIds);
    const autoSegs = recognitionProposal.segments
      .filter((s) => !erasedSet.has(s.id))
      .map((s) => {
        const ov = proposalOverrides[s.id];
        return {
          ...s,
          start: ov ? ov.start : s.start,
          end: ov ? ov.end : s.end,
          isManual: false,
        };
      });
    const manualSegs = manualRecognitionSegments.map((s) => ({ ...s, isManual: true }));
    return [...autoSegs, ...manualSegs];
  }, [recognitionProposal, erasedRecognitionIds, proposalOverrides, manualRecognitionSegments]);

  const selectedProposalSegment = useMemo<
    (DetectedWallSegment & { isManual: boolean }) | null
  >(() => {
    if (!selectedProposalId) return null;
    return activeProposalSegments.find((s) => s.id === selectedProposalId) ?? null;
  }, [activeProposalSegments, selectedProposalId]);

  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm>(null);
  // Программный WebGL: окно ассистента без backdrop-filter (AGENTS.md §2, п. 7)
  const softwareGl = useMemo(() => detectSoftwareWebGL(), []);
  // Счётчик «вписать 2D и 3D в окно» после применения плана ассистента
  const [viewFitRequest, setViewFitRequest] = useState(0);
  const [pendingPngExport, setPendingPngExport] = useState(false);

  const pdfInputRef = useRef<HTMLInputElement>(null);
  const jsonInputRef = useRef<HTMLInputElement>(null);
  const viewer3DRef = useRef<Viewer3DHandle>(null);

  const store = useProjectStore(
    initialCfg.initialProject === 'demo'
      ? createDemoMallProject()
      : createBlankProject('Новый проект'),
  );

  // Предупреждение браузера при закрытии вкладки с несохранёнными изменениями
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (screen === 'workspace' && store.isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [screen, store.isDirty]);

  const showNotice = useCallback((msg: string) => {
    setStatusNotice(msg);
    setErrorBanner(null);
  }, []);

  useEffect(() => {
    if (!statusNotice) return;
    const t = window.setTimeout(() => setStatusNotice(null), 5000);
    return () => clearTimeout(t);
  }, [statusNotice]);

  // Освобождение PDF-сессии при закрытии модального окна
  const closePdfSession = useCallback(async () => {
    if (pdfSession) {
      try {
        await pdfSession.dispose();
      } catch {
        // Игнорируем повторное освобождение
      }
      setPdfSession(null);
    }
  }, [pdfSession]);

  // Защита от потери несохранённых изменений перед заменой проекта
  const guardUnsavedChanges = useCallback(
    (title: string, message: string, onProceed: () => void) => {
      if (screen === 'workspace' && store.isDirty) {
        setPendingConfirm({ kind: 'replace-project', title, message, onProceed });
      } else {
        onProceed();
      }
    },
    [screen, store.isDirty],
  );

  // --- ИИ-ассистент: применение плана, построенного по текстовому/голосовому запросу ---
  const handleApplyAssistantPlan = useCallback(
    (result: PlanBuildResult) =>
      new Promise<boolean>((resolve) => {
        const proceed = () => {
          clearRecognitionState();
          const res = store.applyGeneratedFloor(result.name, result.floor);
          if (!res.valid) {
            setErrorBanner(res.error ?? 'Не удалось применить план ассистента.');
            resolve(false);
            return;
          }
          setScreen('workspace');
          setViewMode('split');
          // Вписываем вид после того, как новые размеры окна 2D/3D применятся
          requestAnimationFrame(() => setViewFitRequest((n) => n + 1));
          const { walls, doors, windows, objects } = result.counts;
          showNotice(
            `План ассистента применён: стен ${walls}, дверей ${doors}, окон ${windows}, предметов ${objects}. Вернуть прежний план — «Отменить» (Ctrl+Z).`,
          );
          resolve(true);
        };
        const floor = store.project.floor;
        const hasContent =
          screen === 'workspace' &&
          (floor.walls.length > 0 || floor.objects.length > 0 || floor.background !== null);
        if (hasContent) {
          setPendingConfirm({ kind: 'assistant-plan', result, onProceed: proceed, onCancel: () => resolve(false) });
        } else {
          proceed();
        }
      }),
    [clearRecognitionState, store, screen, showNotice],
  );

  // --- Операции с проектом ---
  const handleNewProject = useCallback(() => {
    guardUnsavedChanges(
      'Создать новый пустой проект?',
      'В текущем проекте есть несохранённые изменения. Они будут потеряны, если не сохранить файл заранее.',
      () => {
        clearRecognitionState();
        store.createNewBlank('Новый проект');
        setScreen('workspace');
        setViewMode('2d');
        showNotice('Создан пустой проект в метрической системе координат (1 ед. = 1 м).');
      },
    );
  }, [guardUnsavedChanges, clearRecognitionState, store, showNotice]);

  const handleLoadDemoProject = useCallback(() => {
    guardUnsavedChanges(
      'Открыть демонстрационный проект?',
      'Текущие несохранённые изменения будут заменены демонстрационным проектом секции торгового центра.',
      () => {
        clearRecognitionState();
        store.loadDemoProject();
        setScreen('workspace');
        setViewMode('split');
        showNotice('Загружен демонстрационный проект: секция торгового центра.');
      },
    );
  }, [guardUnsavedChanges, clearRecognitionState, store, showNotice]);

  const handleTriggerPdfUpload = useCallback(() => {
    setErrorBanner(null);
    if (pdfInputRef.current) {
      pdfInputRef.current.value = '';
      pdfInputRef.current.click();
    }
  }, []);

  const handlePdfFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorBanner(null);
    setBusyMessage(`Чтение PDF «${file.name}»...`);
    try {
      const session = await loadPdfFromFile(file);
      setPdfSession(session);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Не удалось открыть PDF-файл.';
      setErrorBanner(msg);
    } finally {
      setBusyMessage(null);
    }
  };

  const handleLoadDemoPdf = async () => {
    setErrorBanner(null);
    setBusyMessage('Загрузка демонстрационного PDF-чертежа (2 страницы)...');
    try {
      const resp = await fetch('/demo/roomforge-demo-plan.pdf');
      if (!resp.ok) {
        throw new Error('Демонстрационный PDF-файл недоступен.');
      }
      const buf = await resp.arrayBuffer();
      const session = await loadPdfFromBuffer(buf, 'roomforge-demo-plan.pdf');
      setPdfSession(session);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Не удалось загрузить демо-PDF.';
      setErrorBanner(msg);
    } finally {
      setBusyMessage(null);
    }
  };

  const handleConfirmPdfPage = async (pageNumber: number) => {
    if (!pdfSession) return;
    const applyRasterized = async () => {
      setIsRasterizingPdf(true);
      try {
        const background = await pdfSession.rasterizePage(pageNumber, 1800);
        const baseName = pdfSession.fileName.replace(/\.pdf$/i, '') || 'План по PDF';
        // Текстовый слой и автокалибровка: масштаб применяется сразу только если он подтверждён
        let textContext: PdfCalibrationContext | null = null;
        let autoResult: AutoCalibrationResult | null = null;
        try {
          textContext = await pdfSession.extractCalibrationContext(
            pageNumber,
            background.widthPx,
            background.heightPx,
          );
          autoResult = await runAutoCalibration(background, textContext);
        } catch {
          // Без текстового слоя импорт продолжается: масштаб задаётся вручную
          textContext = null;
          autoResult = null;
        }
        const autoCalibration =
          autoResult && autoResult.confident ? calibrationFromResult(autoResult) : null;
        clearRecognitionState();
        store.loadPdfAsNewProject(baseName, background, autoCalibration);
        setPdfTextLayer(textContext ? { background, context: textContext } : null);
        setShowBackground(true);
        setBackgroundOpacity(0.75);
        setScreen('workspace');
        setViewMode('2d');
        await closePdfSession();
        if (autoCalibration && autoResult) {
          showNotice(
            `Загружена страница ${pageNumber} PDF. Масштаб задан автоматически: ${autoResult.summaryRu} Проверьте его линейкой (M); при необходимости откалибруйте по двум точкам.`,
          );
        } else if (autoResult?.best) {
          showNotice(
            `Загружена страница ${pageNumber} PDF. ${autoResult.summaryRu} Нажмите «Автокалибровка», чтобы просмотреть и применить масштаб, или откалибруйте по двум точкам.`,
          );
        } else {
          showNotice(
            `Загружена страница ${pageNumber} PDF. Выполните калибровку по двум точкам или запустите распознавание стен.`,
          );
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Ошибка растеризации страницы PDF.';
        setErrorBanner(msg);
      } finally {
        setIsRasterizingPdf(false);
      }
    };

    if (screen === 'workspace' && store.isDirty) {
      setPendingConfirm({
        kind: 'replace-project',
        title: 'Заменить текущий проект подложкой PDF?',
        message:
          'В текущем проекте есть несохранённые изменения. Загрузка нового PDF создаст новый проект и заменит текущую сцену.',
        onProceed: () => {
          void applyRasterized();
        },
      });
    } else {
      await applyRasterized();
    }
  };

  const handleTriggerOpenProject = useCallback(() => {
    setErrorBanner(null);
    if (jsonInputRef.current) {
      jsonInputRef.current.value = '';
      jsonInputRef.current.click();
    }
  }, []);

  const handleProjectFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorBanner(null);
    setBusyMessage(`Проверка файла «${file.name}»...`);
    try {
      const text = await file.text();
      const parsed = validateAndParseProject(text, file.size);
      if (!parsed.ok) {
        setErrorBanner(parsed.error);
        return;
      }
      const openParsed = () => {
        clearRecognitionState();
        store.replaceProject(parsed.project, false);
        setShowBackground(true);
        setScreen('workspace');
        setViewMode(parsed.project.floor.walls.length > 0 ? 'split' : '2d');
        showNotice(`Проект «${parsed.project.name}» успешно открыт.`);
      };
      guardUnsavedChanges(
        'Открыть выбранный проект?',
        'В текущем проекте есть несохранённые изменения. Открытие другого файла заменит текущую работу.',
        openParsed,
      );
    } catch {
      setErrorBanner('Не удалось прочитать файл проекта. Проверьте права доступа и формат файла.');
    } finally {
      setBusyMessage(null);
    }
  };

  const handleSaveProject = useCallback(() => {
    try {
      const json = serializeProject(store.project);
      const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
      const filename = sanitizeProjectFilename(store.project.name, '.roomforge.json');
      triggerFileDownload(blob, filename);
      store.markSaved();
      showNotice(`Проект сохранён в файл ${filename}`);
    } catch {
      setErrorBanner('Не удалось сохранить файл проекта. Попробуйте ещё раз.');
    }
  }, [store, showNotice]);

  // --- Экспорт PNG текущего 3D-вида ---
  const executePngExport = useCallback(() => {
    const handle = viewer3DRef.current;
    if (!handle) {
      setErrorBanner('3D-вид не готов для экспорта. Переключитесь на вкладку «3D Вид» и повторите.');
      return;
    }
    try {
      const dataUrl = handle.exportPngDataUrl();
      if (!dataUrl || !dataUrl.startsWith('data:image/png')) {
        setErrorBanner('Не удалось сформировать PNG-изображение 3D-сцены.');
        return;
      }
      const byteString = atob(dataUrl.split(',')[1]);
      const bytes = new Uint8Array(byteString.length);
      for (let i = 0; i < byteString.length; i++) {
        bytes[i] = byteString.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: 'image/png' });
      const filename = sanitizeProjectFilename(store.project.name, '_3d.png');
      triggerFileDownload(blob, filename);
      showNotice(`3D-вид экспортирован в ${filename}`);
    } catch {
      setErrorBanner('Ошибка при экспорте PNG из WebGL-холста.');
    }
  }, [store.project.name, showNotice]);

  const handleExportPng = useCallback(() => {
    if (viewMode === '2d') {
      // Переключаемся в раздельный режим, чтобы смонтировать 3D-вид, и экспортируем кадр
      setViewMode('split');
      setPendingPngExport(true);
    } else {
      executePngExport();
    }
  }, [viewMode, executePngExport]);

  useEffect(() => {
    if (!pendingPngExport || viewMode === '2d') return;
    const timer = window.setTimeout(() => {
      setPendingPngExport(false);
      executePngExport();
    }, 350);
    return () => clearTimeout(timer);
  }, [pendingPngExport, viewMode, executePngExport]);

  // --- Распознавание стен ---
  const handleRunRecognition = useCallback(
    async (overrideMode?: RecognitionMode) => {
      const bg = store.project.floor.background;
      if (!bg) {
        setErrorBanner('Для распознавания стен сначала загрузите PDF-подложку.');
        return;
      }
      const activeMode = overrideMode ?? recognitionMode;
      setErrorBanner(null);
      clearRecognitionState();
      setIsRecognizing(true);
      const controller = new AbortController();
      recognitionAbortRef.current = controller;

      try {
        const proposal = await runWallRecognition(bg, controller.signal, activeMode);
        if (proposal.segments.length === 0) {
          setErrorBanner(
            proposal.message ??
              'Подходящих прямолинейных стен не найдено. Попробуйте режим «Подробно» или обведите план вручную инструментом «Стена».',
          );
        } else {
          setRecognitionProposal(proposal);
          setErasedRecognitionIds([]);
          setManualRecognitionSegments([]);
          setProposalOverrides({});
          setSelectedProposalId(null);
          setRecognitionHistory([]);
          // По умолчанию после распознавания включаем универсальный инструмент «Правка стен»
          store.setTool('wall-edit');
          setRightPinned(true);
          if (viewMode === '3d') {
            setViewMode('split');
          }
          const filteredNote =
            proposal.filteredOutCount && proposal.filteredOutCount > 0
              ? ` (отсечено ${proposal.filteredOutCount} лишних линий)`
              : '';
          const deskewNote =
            proposal.deskewDegrees && proposal.deskewDegrees !== 0
              ? ` Перекос скана ${proposal.deskewDegrees.toFixed(1)}° выровнен.`
              : '';
          showNotice(
            `Найдено ${proposal.segments.length} стен${filteredNote}${describeDetectedOpenings(proposal.openings ?? [])}.${deskewNote} Включена «Правка стен» — нажмите на стену, чтобы увидеть свойства или удалить её, двигайте концы и подтвердите справа.`,
          );
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Ошибка при распознавании стен.';
        setErrorBanner(msg);
      } finally {
        setIsRecognizing(false);
        recognitionAbortRef.current = null;
      }
    },
    [store, recognitionMode, viewMode, clearRecognitionState, showNotice],
  );

  const handleCancelRecognitionJob = () => {
    recognitionAbortRef.current?.abort();
  };

  const handleRemoveRecognitionSegment = useCallback(
    (segmentId: string) => {
      if (selectedProposalId === segmentId) {
        setSelectedProposalId(null);
      }
      const manualSeg = manualRecognitionSegments.find((s) => s.id === segmentId);
      if (manualSeg) {
        setManualRecognitionSegments((prev) => prev.filter((s) => s.id !== segmentId));
        setRecognitionHistory((prev) => [...prev, { kind: 'remove-manual', segment: manualSeg }]);
        return;
      }
      if (!erasedRecognitionIds.includes(segmentId)) {
        setErasedRecognitionIds((prev) => [...prev, segmentId]);
        setRecognitionHistory((prev) => [...prev, { kind: 'erase-auto', segmentId }]);
      }
    },
    [selectedProposalId, manualRecognitionSegments, erasedRecognitionIds],
  );

  const handleAddManualRecognitionSegment = useCallback((start: Point2D, end: Point2D) => {
    const newSeg: DetectedWallSegment = {
      id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      start,
      end,
      estimatedThicknessPx: 6,
    };
    setManualRecognitionSegments((prev) => [...prev, newSeg]);
    setRecognitionHistory((prev) => [...prev, { kind: 'add-manual', segment: newSeg }]);
  }, []);

  const handleUpdateRecognitionSegment = useCallback(
    (segmentId: string, start: Point2D, end: Point2D) => {
      const manualSeg = manualRecognitionSegments.find((s) => s.id === segmentId);
      if (manualSeg) {
        setManualRecognitionSegments((prev) =>
          prev.map((s) => (s.id === segmentId ? { ...s, start, end } : s)),
        );
        setRecognitionHistory((prev) => [
          ...prev,
          { kind: 'move-manual', segmentId, prevStart: manualSeg.start, prevEnd: manualSeg.end },
        ]);
        return;
      }
      const prevOverride = proposalOverrides[segmentId];
      setProposalOverrides((prev) => ({ ...prev, [segmentId]: { start, end } }));
      setRecognitionHistory((prev) => [
        ...prev,
        { kind: 'move-auto', segmentId, prevOverride },
      ]);
    },
    [manualRecognitionSegments, proposalOverrides],
  );

  const handleUndoRecognitionEdit = useCallback(() => {
    setRecognitionHistory((prev) => {
      if (prev.length === 0) return prev;
      const last = prev[prev.length - 1];
      if (last.kind === 'erase-auto') {
        setErasedRecognitionIds((ids) => ids.filter((id) => id !== last.segmentId));
      } else if (last.kind === 'add-manual') {
        setManualRecognitionSegments((segs) => segs.filter((s) => s.id !== last.segment.id));
      } else if (last.kind === 'remove-manual') {
        setManualRecognitionSegments((segs) => [...segs, last.segment]);
      } else if (last.kind === 'move-manual') {
        setManualRecognitionSegments((segs) =>
          segs.map((s) =>
            s.id === last.segmentId ? { ...s, start: last.prevStart, end: last.prevEnd } : s,
          ),
        );
      } else if (last.kind === 'move-auto') {
        setProposalOverrides((ov) => {
          const next = { ...ov };
          if (last.prevOverride) next[last.segmentId] = last.prevOverride;
          else delete next[last.segmentId];
          return next;
        });
      }
      return prev.slice(0, -1);
    });
  }, []);

  const handleResetRecognitionEdits = useCallback(() => {
    setErasedRecognitionIds([]);
    setManualRecognitionSegments([]);
    setProposalOverrides({});
    setSelectedProposalId(null);
    setRecognitionHistory([]);
  }, []);

  const handleChangeRecognitionModeAndRerun = useCallback(
    (nextMode: RecognitionMode) => {
      setRecognitionMode(nextMode);
      void handleRunRecognition(nextMode);
    },
    [handleRunRecognition],
  );

  const handleApplyRecognition = useCallback(() => {
    if (!recognitionProposal) return;
    const finalSegments: DetectedWallSegment[] = activeProposalSegments.map(
      ({ id, start, end, estimatedThicknessPx }) => ({ id, start, end, estimatedThicknessPx }),
    );
    // Проёмы оставленных стен, привязанные к месту на подложке (концы стен могли быть сдвинуты)
    const finalOpenings = reanchorDetectedOpenings(
      recognitionProposal.openings ?? [],
      recognitionProposal.segments,
      finalSegments,
    );
    const additions =
      finalSegments.length > 0 ? store.applyRecognizedWalls(finalSegments, finalOpenings) : null;
    clearRecognitionState();
    store.setTool('select');
    setViewMode('split');
    if (!additions || additions.walls.length === 0) {
      showNotice('Стены не добавлены. Включён режим 2D + 3D, все инструменты разблокированы.');
      return;
    }
    const doors = additions.openings.filter((o) => o.type === 'door').length;
    const windows = additions.openings.length - doors;
    const parts = [`Подтверждено и добавлено стен: ${additions.walls.length}`];
    if (additions.openings.length > 0) {
      const ev = additions.evidenceCounts;
      parts.push(
        `проёмов: ${doors} дв. и ${windows} окон (по дуге — ${ev['door-arc']}, по остеклению — ${ev['window-lines']}, по разрыву — ${ev.gap})`,
      );
    }
    if (additions.doorGapsKept > 0) {
      parts.push(`дверные разрывы сохранены в стенах: ${additions.doorGapsKept} (откалибруйте масштаб, чтобы двери и окна переносились как проёмы)`);
    }
    if (additions.openingsSkipped > 0) {
      parts.push(`пропущено проёмов: ${additions.openingsSkipped}`);
    }
    showNotice(`${parts.join('; ')}. Включён режим 2D + 3D, все инструменты разблокированы.`);
  }, [recognitionProposal, activeProposalSegments, clearRecognitionState, store, showNotice]);

  const handleCancelRecognition = useCallback(() => {
    clearRecognitionState();
    store.setTool('select');
    showNotice('Предварительное распознавание отменено. Все инструменты разблокированы.');
  }, [clearRecognitionState, store, showNotice]);

  // --- Удаление стены (с предупреждением при наличии проёмов) ---
  const handleRequestDeleteWall = useCallback(
    (wallId: string) => {
      const openingCount = store.project.floor.openings.filter((o) => o.wallId === wallId).length;
      if (openingCount > 0) {
        setPendingConfirm({ kind: 'delete-wall', wallId, openingCount });
      } else {
        store.deleteWall(wallId);
      }
    },
    [store],
  );

  // --- Калибровка и повторная калибровка ---
  const handleRequestCalibration = useCallback(
    (
      pointA: Point2D,
      pointB: Point2D,
      distanceMeters: number,
    ): ValidationResult | 'confirm_needed' => {
      const alreadyCalibrated = store.project.floor.calibration !== null;
      const hasExistingGeometry =
        store.project.floor.walls.length > 0 || store.project.floor.objects.length > 0;

      if (alreadyCalibrated && hasExistingGeometry) {
        setPendingConfirm({ kind: 'recalibrate', pointA, pointB, distanceMeters });
        return 'confirm_needed';
      }
      const res = store.applyCalibration(pointA, pointB, distanceMeters);
      if (res.valid) {
        store.setTool('select');
        showNotice(`Масштаб откалиброван: опорный отрезок ${distanceMeters.toFixed(2)} м.`);
      }
      return res;
    },
    [store, showNotice],
  );

  // --- Автокалибровка по текстовому слою PDF ---
  const autoCalibrationAvailable =
    pdfTextLayer !== null && pdfTextLayer.background === store.project.floor.background;
  // Текущая подложка для проверки после асинхронного поиска: проект мог смениться за это время
  const currentFloorRef = useRef(store.project.floor);
  currentFloorRef.current = store.project.floor;

  const handleRunAutoCalibration = useCallback(async () => {
    const background = store.project.floor.background;
    if (!pdfTextLayer || !background || pdfTextLayer.background !== background) {
      setErrorBanner(
        'Текстовый слой этой подложки недоступен: загрузите PDF заново или откалибруйте масштаб по двум точкам.',
      );
      return;
    }
    if (recognitionProposal) {
      setErrorBanner('Сначала подтвердите или отмените предварительное распознавание в правой панели.');
      return;
    }
    setIsAutoCalibrating(true);
    try {
      const result = await runAutoCalibration(background, pdfTextLayer.context);
      const floor = currentFloorRef.current;
      if (floor.background !== background) {
        // Пока искался масштаб, открыт другой проект — результат к нему не относится
        return;
      }
      if (!result.best) {
        showNotice(result.summaryRu);
        return;
      }
      const hasGeometry = floor.walls.length > 0 || floor.objects.length > 0;
      const alreadyCalibrated = floor.calibration !== null;
      // Без подтверждения — только подтверждённый масштаб на пустом некалиброванном плане
      if (result.confident && !alreadyCalibrated && !hasGeometry) {
        const calibration = calibrationFromResult(result);
        const res = calibration ? store.applyCalibrationValue(calibration) : { valid: false };
        if (res.valid) {
          store.setTool('select');
          showNotice(`Масштаб задан автоматически: ${result.summaryRu}`);
        } else {
          setErrorBanner(res.error ?? 'Не удалось применить найденный масштаб.');
        }
        return;
      }
      setPendingConfirm({
        kind: 'auto-calibrate',
        result,
        needsRecalibrationWarning: alreadyCalibrated && hasGeometry,
      });
    } catch (err: unknown) {
      setErrorBanner(err instanceof Error ? err.message : 'Не удалось выполнить автокалибровку.');
    } finally {
      setIsAutoCalibrating(false);
    }
  }, [pdfTextLayer, recognitionProposal, store, showNotice]);

  // --- Горячие клавиши рабочей области ---
  useEffect(() => {
    if (screen !== 'workspace') return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      // Delete/Backspace в поле ввода правят текст; в выпадающем списке, флажке или ползунке
      // они ничего не делают — там клавиша удаляет выделенный элемент плана
      const isTextEntry =
        target &&
        ((target.tagName === 'INPUT' &&
          !['checkbox', 'radio', 'range', 'button', 'submit', 'color'].includes(
            (target as HTMLInputElement).type,
          )) ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);
      const isDeleteKey = e.key === 'Delete' || e.key === 'Backspace';
      // Буква физической клавиши (KeyZ → 'z'): сочетания работают на любой раскладке,
      // в том числе на русской, где Cmd+Z даёт e.key = 'я'
      const key = e.code.startsWith('Key') ? e.code.slice(3).toLowerCase() : e.key.toLowerCase();

      if ((e.ctrlKey || e.metaKey) && key === 's') {
        e.preventDefault();
        handleSaveProject();
        return;
      }
      // Ctrl/Cmd+B: скрыть обе боковые панели или вернуть их (работает и из полей ввода)
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && key === 'b') {
        e.preventDefault();
        const anyPinned = leftPinnedRef.current || rightPinnedRef.current;
        setLeftPinned(!anyPinned);
        setRightPinned(!anyPinned);
        setLeftHovered(false);
        setRightHovered(false);
        return;
      }

      if (isTextEntry || (isEditable && !isDeleteKey)) return;
      // Пока открыт диалог подтверждения, правка проекта горячими клавишами недоступна:
      // иначе Undo/Redo изменят проект, к которому относится текст диалога
      if (pendingConfirm) return;

      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (recognitionProposal) {
          if (!e.shiftKey) handleUndoRecognitionEdit();
          return;
        }
        if (e.shiftKey) store.redo();
        else store.undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        if (recognitionProposal) return;
        store.redo();
        return;
      }

      // Прочие сочетания с Ctrl/Cmd (копирование, обновление страницы…) — браузеру
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (recognitionProposal) {
        if (isDeleteKey) {
          // Выделенный отрезок предварительного распознавания удаляется из предложения
          if (selectedProposalId) {
            e.preventDefault();
            handleRemoveRecognitionSegment(selectedProposalId);
          }
          return;
        }
        if (key === 'e') {
          store.setTool('wall-edit');
        } else if (key === 'h') {
          store.setTool('pan');
        } else if (['v', 'w', 'd', 'n', 'm', 'c'].includes(key)) {
          setErrorBanner(
            'Пока активно предварительное распознавание, доступны «Правка стен» (E) и «Перемещение» (H). Подтвердите или отмените распознавание в правой панели.',
          );
        }
        return;
      }

      if (key === 'v') store.setTool('select');
      else if (key === 'w') store.setTool('wall');
      else if (key === 'd') store.setTool('door');
      else if (key === 'n') store.setTool('window');
      else if (key === 'e') store.setTool('wall-edit');
      else if (key === 'm') store.setTool('measure');
      else if (key === 'c') store.setTool('calibrate');
      else if (key === 'h') store.setTool('pan');
      else if (isDeleteKey) {
        if (!store.selection) return;
        // Delete/Backspace удаляют любой выделенный элемент. Стена — как кнопкой «Удалить»:
        // при наличии проёмов сначала подтверждение (ConfirmDialog)
        if (store.selection.type === 'wall') {
          e.preventDefault();
          handleRequestDeleteWall(store.selection.id);
        } else if (store.selection.type === 'opening') {
          e.preventDefault();
          store.deleteOpening(store.selection.id);
        } else if (store.selection.type === 'object') {
          e.preventDefault();
          store.deleteObject(store.selection.id);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    screen,
    store,
    recognitionProposal,
    pendingConfirm,
    selectedProposalId,
    handleSaveProject,
    handleUndoRecognitionEdit,
    handleRemoveRecognitionSegment,
    handleRequestDeleteWall,
  ]);

  // Скрытые файловые инпуты, общие для обоих экранов
  const hiddenInputs = (
    <>
      <input
        ref={pdfInputRef}
        type="file"
        accept=".pdf,application/pdf"
        onChange={handlePdfFileSelected}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
      <input
        ref={jsonInputRef}
        type="file"
        accept=".json,.roomforge.json,application/json"
        onChange={handleProjectFileSelected}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
    </>
  );

  return (
    <div
      className="h-screen w-screen overflow-hidden flex flex-col bg-[#EEF2F5] text-[#102033]"
      data-screen={screen}
      data-view={viewMode}
      data-calibrated={store.project.floor.calibration ? 'true' : 'false'}
      data-left-pinned={leftPinned ? 'true' : 'false'}
      data-right-pinned={rightPinned ? 'true' : 'false'}
      data-left-hovered={leftHovered ? 'true' : 'false'}
      data-right-hovered={rightHovered ? 'true' : 'false'}
      data-split-ratio={splitRatio.toFixed(3)}
    >
      {hiddenInputs}

      {screen === 'start' ? (
        <div className="flex-1 overflow-y-auto">
          <StartScreen
            onNewProject={handleNewProject}
            onUploadPdfClick={handleTriggerPdfUpload}
            onOpenProjectClick={handleTriggerOpenProject}
            onLoadDemoProject={handleLoadDemoProject}
            onLoadDemoPdf={handleLoadDemoPdf}
            busyMessage={busyMessage}
            errorMessage={errorBanner}
            onDismissError={() => setErrorBanner(null)}
          />
        </div>
      ) : (
        <>
          {/* Верхняя панель рабочего пространства */}
          <header className="h-13 shrink-0 bg-white border-b border-[#D1DCE5] px-4 flex items-center justify-between gap-4">
            {/* Левая группа: бренд + название проекта + статус сохранения */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() =>
                  guardUnsavedChanges(
                    'Вернуться на стартовый экран?',
                    'В текущем проекте есть несохранённые изменения. Сохраните проект перед выходом, чтобы не потерять работу.',
                    () => setScreen('start'),
                  )
                }
                title="На стартовый экран RoomForge"
                className="flex items-center gap-2 text-[#102033] hover:text-[#0E4D92] transition-colors shrink-0 whitespace-nowrap"
              >
                <svg viewBox="0 0 28 28" fill="none" className="w-6 h-6 shrink-0" aria-hidden="true">
                  <rect width="28" height="28" rx="4" fill="#102033" />
                  <path
                    d="M6.5 21.5V6.5H21.5V15.5M6.5 14H14.5V21.5H11"
                    stroke="#FFFFFF"
                    strokeWidth="2"
                    strokeLinecap="square"
                  />
                  <path
                    d="M15.5 21.5A5.5 5.5 0 0 1 21 16"
                    stroke="#67C3E0"
                    strokeWidth="1.6"
                    strokeDasharray="2 2"
                  />
                </svg>
                <span className="font-bold text-sm tracking-[-0.02em]">RoomForge</span>
              </button>

              <span className="text-[#BCCAD6]" aria-hidden="true">
                /
              </span>

              {editingTitle ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    store.renameProject(titleDraft);
                    setEditingTitle(false);
                  }}
                  className="flex items-center gap-1"
                >
                  <input
                    aria-label="Название проекта"
                    type="text"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onBlur={() => {
                      store.renameProject(titleDraft);
                      setEditingTitle(false);
                    }}
                    autoFocus
                    className="px-2 py-1 text-sm font-medium border border-[#0E4D92] rounded-[4px] bg-white text-[#102033] focus:outline-none w-52"
                  />
                </form>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setTitleDraft(store.project.name);
                    setEditingTitle(true);
                  }}
                  title="Нажмите, чтобы переименовать проект"
                  className="text-sm font-semibold text-[#102033] hover:text-[#0E4D92] truncate max-w-[220px]"
                >
                  {store.project.name}
                </button>
              )}

              <span
                data-testid="unsaved-status"
                className={`text-xs whitespace-nowrap shrink-0 pl-2 border-l border-[#D1DCE5] ${
                  store.isDirty ? 'text-[#B45309] font-semibold' : 'text-[#5A6F84]'
                }`}
              >
                {store.isDirty ? 'Есть несохранённые правки' : 'Сохранено'}
              </span>
            </div>

            {/* Центральная группа: переключатель видов 2D / Раздельный / 3D */}
            <div
              role="tablist"
              aria-label="Режим отображения"
              className="flex items-center p-0.5 bg-[#EEF2F5] border border-[#D1DCE5] rounded-[5px] shrink-0"
            >
              {(
                [
                  ['2d', '2D План'],
                  ['split', '2D + 3D'],
                  ['3d', '3D Вид'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  role="tab"
                  aria-selected={viewMode === mode}
                  onClick={() => setViewMode(mode)}
                  className={`px-3 py-1 text-xs font-semibold rounded-[4px] transition-colors whitespace-nowrap ${
                    viewMode === mode
                      ? 'bg-[#102033] text-white'
                      : 'text-[#465B70] hover:text-[#102033]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Правая группа: история и файловые операции */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={store.undo}
                disabled={!store.canUndo || Boolean(recognitionProposal)}
                aria-label="Отменить действие"
                title="Отменить (Ctrl+Z)"
                className="p-2 rounded-[4px] text-[#465B70] hover:bg-[#EEF2F5] hover:text-[#102033] disabled:opacity-35"
              >
                <Undo2 className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={store.redo}
                disabled={!store.canRedo || Boolean(recognitionProposal)}
                aria-label="Повторить действие"
                title="Повторить (Ctrl+Y)"
                className="p-2 rounded-[4px] text-[#465B70] hover:bg-[#EEF2F5] hover:text-[#102033] disabled:opacity-35"
              >
                <Redo2 className="w-4 h-4" />
              </button>

              <div className="w-px h-5 bg-[#D1DCE5] mx-1" aria-hidden="true" />

              <button
                type="button"
                onClick={handleNewProject}
                className="px-2.5 py-1.5 text-xs font-medium rounded-[4px] text-[#32465A] hover:bg-[#EEF2F5] hover:text-[#102033] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <FilePlus2 className="w-3.5 h-3.5" />
                Новый
              </button>
              <button
                type="button"
                onClick={handleTriggerPdfUpload}
                className="px-2.5 py-1.5 text-xs font-medium rounded-[4px] text-[#32465A] hover:bg-[#EEF2F5] hover:text-[#102033] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <FileUp className="w-3.5 h-3.5" />
                PDF
              </button>
              <button
                type="button"
                onClick={handleTriggerOpenProject}
                className="px-2.5 py-1.5 text-xs font-medium rounded-[4px] text-[#32465A] hover:bg-[#EEF2F5] hover:text-[#102033] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                Открыть
              </button>
              <button
                type="button"
                onClick={handleExportPng}
                className="px-2.5 py-1.5 text-xs font-semibold rounded-[4px] border border-[#C4D3DF] bg-white text-[#102033] hover:border-[#0E4D92] hover:text-[#0E4D92] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Camera className="w-3.5 h-3.5" />
                PNG 3D
              </button>
              <button
                type="button"
                onClick={handleSaveProject}
                className="px-3 py-1.5 text-xs font-semibold rounded-[4px] bg-[#0E4D92] text-white hover:bg-[#0B3D75] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5" />
                Сохранить
              </button>
            </div>
          </header>

          {/* Баннер ошибок или уведомлений */}
          {(errorBanner || statusNotice || busyMessage) && (
            <div
              role={errorBanner ? 'alert' : 'status'}
              className={`px-4 py-2 text-xs flex items-center justify-between gap-4 border-b shrink-0 ${
                errorBanner
                  ? 'bg-[#FEF2F2] border-[#F5B8B8] text-[#991B1B]'
                  : busyMessage
                    ? 'bg-[#E8F1FA] border-[#B5CEE8] text-[#0E4D92]'
                    : 'bg-[#EBF7F5] border-[#B8DFDA] text-[#0F524C]'
              }`}
            >
              <span>{errorBanner ?? busyMessage ?? statusNotice}</span>
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setStatusNotice(null);
                }}
                className="font-semibold underline whitespace-nowrap shrink-0"
              >
                Закрыть
              </button>
            </div>
          )}

          {/* Основная рабочая область: сворачиваемые/изменяемые боковые сайдбары + изменяемый 2D/3D центр */}
          <div
            ref={workspaceAreaRef}
            className="relative flex-1 min-h-0 flex overflow-hidden"
          >
            {/* Краевой триггер скрытого левого сайдбара (наведение — показать, протяжка вправо — закрепить) */}
            {!leftPinned && !leftHovered && sidebarDrag?.side !== 'left' && (
              <div
                data-testid="left-sidebar-edge-trigger"
                onMouseEnter={() => openHoverSidebar('left')}
                onPointerDown={(e) => startSidebarDrag('left', e, true)}
                title="Наведите, чтобы открыть левую панель, или потяните вправо для закрепления"
                className="absolute left-0 top-0 bottom-0 w-3.5 z-30 cursor-col-resize group flex items-center justify-start"
              >
                <span className="w-1 h-14 rounded-r bg-[#BCCAD6] group-hover:bg-[#0E4D92] transition-colors" />
              </div>
            )}

            {/* Левый сайдбар (закреплённый или всплывающий по наведению на край) */}
            {(leftPinned || leftHovered || sidebarDrag?.side === 'left') && (() => {
              const isDraggingLeft = sidebarDrag?.side === 'left';
              const renderAsFloating = !leftPinned;
              const widthPx = isDraggingLeft
                ? Math.max(120, Math.min(380, sidebarDrag.previewWidth))
                : leftSidebarWidth;
              const willCollapse = isDraggingLeft && sidebarDrag.willCollapse;
              return (
                <div
                  data-testid="left-sidebar-wrapper"
                  style={{ width: widthPx }}
                  onMouseEnter={() => {
                    if (renderAsFloating) openHoverSidebar('left');
                  }}
                  onMouseLeave={() => {
                    if (renderAsFloating && !isDraggingLeft) scheduleCloseHoverSidebar('left');
                  }}
                  className={
                    renderAsFloating
                      ? `absolute left-0 top-0 bottom-0 z-40 h-full bg-white shadow-xl transition-opacity ${
                          willCollapse ? 'opacity-65' : 'opacity-100'
                        }`
                      : `relative shrink-0 h-full ${willCollapse ? 'opacity-65' : 'opacity-100'}`
                  }
                >
                  <ToolbarSidebar
                    tool={store.tool}
                    activeCatalogKind={store.activeCatalogKind}
                    snapEnabled={snapEnabled}
                    background={store.project.floor.background}
                    showBackground={showBackground}
                    backgroundOpacity={backgroundOpacity}
                    isRecognizing={isRecognizing}
                    recognitionMode={recognitionMode}
                    recognitionLocked={Boolean(recognitionProposal)}
                    autoCalibrationAvailable={autoCalibrationAvailable}
                    isAutoCalibrating={isAutoCalibrating}
                    onRunAutoCalibration={() => {
                      void handleRunAutoCalibration();
                    }}
                    onSelectTool={(t) => {
                      if (recognitionProposal && t !== 'wall-edit' && t !== 'pan') {
                        setErrorBanner(
                          'Сначала подтвердите или отмените предварительное распознавание в правой панели.',
                        );
                        return;
                      }
                      store.setTool(t);
                      // Инструменты «Выбор», «Перемещение» и размещение объектов работают прямо в 3D-виде
                      if (viewMode === '3d' && t !== 'select' && t !== 'pan' && t !== 'object') {
                        setViewMode('split');
                      }
                    }}
                    onSelectCatalogKind={(kind) => {
                      if (recognitionProposal) {
                        setErrorBanner(
                          'Сначала подтвердите или отмените предварительное распознавание в правой панели.',
                        );
                        return;
                      }
                      store.setActiveCatalogKind(kind);
                      store.setTool('object');
                    }}
                    onToggleSnap={() => setSnapEnabled((v) => !v)}
                    onToggleBackground={() => setShowBackground((v) => !v)}
                    onChangeBackgroundOpacity={setBackgroundOpacity}
                    onChangeRecognitionMode={(mode) => {
                      setRecognitionMode(mode);
                      if (recognitionProposal) {
                        void handleRunRecognition(mode);
                      }
                    }}
                    onRunRecognition={() => void handleRunRecognition()}
                    onCancelRecognitionJob={handleCancelRecognitionJob}
                  />

                  {/* Ручка края левого сайдбара: потяните влево, чтобы скрыть; вправо — чтобы закрепить/расширить */}
                  <div
                    data-testid="left-sidebar-resize-handle"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Изменить ширину или скрыть левую панель"
                    title={
                      leftPinned
                        ? 'Потяните влево до края, чтобы скрыть панель, или измените ширину'
                        : 'Потяните вправо, чтобы вернуть панель в фиксированное состояние'
                    }
                    onPointerDown={(e) => startSidebarDrag('left', e, false)}
                    className="absolute top-0 right-0 bottom-0 w-2.5 translate-x-1/2 z-50 cursor-col-resize group flex items-center justify-center"
                  >
                    <span
                      className={`w-[3px] h-12 rounded-full transition-colors ${
                        willCollapse
                          ? 'bg-[#C2410C]'
                          : isDraggingLeft
                            ? 'bg-[#0E4D92]'
                            : 'bg-transparent group-hover:bg-[#0E4D92]'
                      }`}
                    />
                  </div>
                </div>
              );
            })()}

            <main ref={mainViewportRef} className="relative flex-1 min-w-0 flex overflow-hidden">
              {(viewMode === '2d' || viewMode === 'split') && (
                <div
                  data-testid="pane-2d"
                  style={viewMode === 'split' ? { width: `${splitRatio * 100}%` } : undefined}
                  className={
                    viewMode === 'split'
                      ? 'shrink-0 min-w-0 h-full overflow-hidden'
                      : 'flex-1 min-w-0 h-full overflow-hidden'
                  }
                >
                  <Editor2D
                    floor={store.project.floor}
                    fitRequest={viewFitRequest}
                    rooms={store.rooms}
                    selection={store.selection}
                    tool={store.tool}
                    activeCatalogKind={store.activeCatalogKind}
                    snapEnabled={snapEnabled}
                    showBackground={showBackground}
                    backgroundOpacity={backgroundOpacity}
                    recognitionProposal={recognitionProposal}
                    activeProposalSegments={activeProposalSegments}
                    selectedProposalId={selectedProposalId}
                    onSelect={store.setSelection}
                    onSelectProposalSegment={setSelectedProposalId}
                    onAddWall={store.addWall}
                    onUpdateWall={store.updateWall}
                    onAddOpening={store.addOpening}
                    onAddObject={store.addObject}
                    onUpdateObjectPosition={(id, pos) =>
                      store.updateObject(id, { position: pos })
                    }
                    onRequestCalibration={handleRequestCalibration}
                    onAddManualRecognitionSegment={handleAddManualRecognitionSegment}
                    onUpdateRecognitionSegment={handleUpdateRecognitionSegment}
                    onNotifyError={setErrorBanner}
                    onClearError={() => setErrorBanner(null)}
                  />
                </div>
              )}

              {/* Перетаскиваемый разделитель ширины 2D и 3D видов */}
              {viewMode === 'split' && (
                <div
                  data-testid="split-view-resizer"
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Изменить ширину 2D и 3D видов"
                  title="Потяните, чтобы изменить ширину 2D и 3D видов (двойной клик — 50 / 50)"
                  onPointerDown={startSplitDrag}
                  onDoubleClick={() => setSplitRatio(0.5)}
                  className={`relative w-1.5 shrink-0 z-20 cursor-col-resize flex items-center justify-center transition-colors group ${
                    isDraggingSplit ? 'bg-[#B5CEE8]' : 'bg-[#D1DCE5] hover:bg-[#B5CEE8]'
                  }`}
                >
                  <span
                    className={`w-[3px] h-12 rounded-full transition-colors ${
                      isDraggingSplit
                        ? 'bg-[#0E4D92]'
                        : 'bg-[#8EA3B5] group-hover:bg-[#0E4D92]'
                    }`}
                  />
                </div>
              )}

              {(viewMode === '3d' || viewMode === 'split') && (
                <div data-testid="pane-3d" className="flex-1 min-w-0 h-full overflow-hidden">
                  <Viewer3D
                    ref={viewer3DRef}
                    floor={store.project.floor}
                    fitRequest={viewFitRequest}
                    rooms={store.rooms}
                    selection={store.selection}
                    tool={store.tool}
                    activeCatalogKind={store.activeCatalogKind}
                    snapEnabled={snapEnabled}
                    recognitionLocked={Boolean(recognitionProposal)}
                    onSelect={store.setSelection}
                    onAddObject={store.addObject}
                    onUpdateObjectPosition={(id, pos) =>
                      store.updateObject(id, { position: pos })
                    }
                    onExitPlacement={() => store.setTool('select')}
                    onStartCalibrate={() => {
                      if (recognitionProposal) {
                        setErrorBanner(
                          'Сначала подтвердите или отмените предварительное распознавание в правой панели.',
                        );
                        return;
                      }
                      store.setTool('calibrate');
                      if (viewMode === '3d') setViewMode('2d');
                    }}
                    onRequestExportPng={handleExportPng}
                    onNotifyError={setErrorBanner}
                  />
                </div>
              )}
            </main>

            {/* Краевой триггер скрытого правого сайдбара (наведение — показать, протяжка влево — закрепить) */}
            {!rightPinned && !rightHovered && sidebarDrag?.side !== 'right' && (
              <div
                data-testid="right-sidebar-edge-trigger"
                onMouseEnter={() => openHoverSidebar('right')}
                onPointerDown={(e) => startSidebarDrag('right', e, true)}
                title="Наведите, чтобы открыть правую панель, или потяните влево для закрепления"
                className="absolute right-0 top-0 bottom-0 w-3.5 z-30 cursor-col-resize group flex items-center justify-end"
              >
                <span className="w-1 h-14 rounded-l bg-[#BCCAD6] group-hover:bg-[#0E4D92] transition-colors" />
              </div>
            )}

            {/* Правый сайдбар (закреплённый или всплывающий по наведению на край) */}
            {(rightPinned || rightHovered || sidebarDrag?.side === 'right') && (() => {
              const isDraggingRight = sidebarDrag?.side === 'right';
              const renderAsFloating = !rightPinned;
              const widthPx = isDraggingRight
                ? Math.max(120, Math.min(380, sidebarDrag.previewWidth))
                : rightSidebarWidth;
              const willCollapse = isDraggingRight && sidebarDrag.willCollapse;
              return (
                <div
                  data-testid="right-sidebar-wrapper"
                  style={{ width: widthPx }}
                  onMouseEnter={() => {
                    if (renderAsFloating) openHoverSidebar('right');
                  }}
                  onMouseLeave={() => {
                    if (renderAsFloating && !isDraggingRight) scheduleCloseHoverSidebar('right');
                  }}
                  className={
                    renderAsFloating
                      ? `absolute right-0 top-0 bottom-0 z-40 h-full bg-white shadow-xl transition-opacity ${
                          willCollapse ? 'opacity-65' : 'opacity-100'
                        }`
                      : `relative shrink-0 h-full ${willCollapse ? 'opacity-65' : 'opacity-100'}`
                  }
                >
                  {/* Ручка края правого сайдбара: потяните вправо, чтобы скрыть; влево — чтобы закрепить/расширить */}
                  <div
                    data-testid="right-sidebar-resize-handle"
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="Изменить ширину или скрыть правую панель"
                    title={
                      rightPinned
                        ? 'Потяните вправо до края, чтобы скрыть панель, или измените ширину'
                        : 'Потяните влево, чтобы вернуть панель в фиксированное состояние'
                    }
                    onPointerDown={(e) => startSidebarDrag('right', e, false)}
                    className="absolute top-0 left-0 bottom-0 w-2.5 -translate-x-1/2 z-50 cursor-col-resize group flex items-center justify-center"
                  >
                    <span
                      className={`w-[3px] h-12 rounded-full transition-colors ${
                        willCollapse
                          ? 'bg-[#C2410C]'
                          : isDraggingRight
                            ? 'bg-[#0E4D92]'
                            : 'bg-transparent group-hover:bg-[#0E4D92]'
                      }`}
                    />
                  </div>

                  <PropertiesPanel
                    floor={store.project.floor}
                    rooms={store.rooms}
                    roomWarnings={store.roomWarnings}
                    selection={store.selection}
                    onUpdateWall={store.updateWall}
                    onSetWallLength={store.setWallLengthMeters}
                    onRequestDeleteWall={handleRequestDeleteWall}
                    onUpdateOpening={store.updateOpening}
                    onDeleteOpening={store.deleteOpening}
                    onUpdateObject={store.updateObject}
                    onDeleteObject={store.deleteObject}
                    onSelectEntity={store.setSelection}
                    onStartCalibrate={() => {
                      if (recognitionProposal) {
                        setErrorBanner(
                          'Сначала подтвердите или отмените предварительное распознавание в правой панели.',
                        );
                        return;
                      }
                      store.setTool('calibrate');
                      if (viewMode === '3d') setViewMode('2d');
                    }}
                    tool={store.tool}
                    onSelectTool={(t) => {
                      store.setTool(t);
                      if (viewMode === '3d') setViewMode('split');
                    }}
                    recognitionProposal={recognitionProposal}
                    erasedRecognitionIds={erasedRecognitionIds}
                    manualRecognitionSegments={manualRecognitionSegments}
                    selectedProposalSegment={selectedProposalSegment}
                    canUndoRecognitionEdit={recognitionHistory.length > 0}
                    hasRecognitionEdits={
                      erasedRecognitionIds.length > 0 ||
                      manualRecognitionSegments.length > 0 ||
                      Object.keys(proposalOverrides).length > 0
                    }
                    recognitionMode={recognitionMode}
                    isRecognizing={isRecognizing}
                    onChangeRecognitionModeAndRerun={handleChangeRecognitionModeAndRerun}
                    onUndoRecognitionEdit={handleUndoRecognitionEdit}
                    onResetRecognitionEdits={handleResetRecognitionEdits}
                    onDeleteSelectedProposal={() => {
                      if (selectedProposalId) handleRemoveRecognitionSegment(selectedProposalId);
                    }}
                    onApplyRecognition={handleApplyRecognition}
                    onCancelRecognition={handleCancelRecognition}
                  />
                </div>
              );
            })()}
          </div>

          {/* Нижняя информационная строка (только реальное состояние инструмента и калибровки) */}
          <footer className="h-7 shrink-0 bg-white border-t border-[#D1DCE5] px-4 text-[11px] text-[#465B70] flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <span className="font-semibold text-[#102033] whitespace-nowrap">
                Инструмент: {TOOL_LABELS_RU[store.tool]}
              </span>
              <span className="w-px h-3 bg-[#D1DCE5]" aria-hidden="true" />
              <span className="whitespace-nowrap">
                Калибровка:{' '}
                {store.project.floor.calibration ? (
                  <strong className="text-[#0E7490] font-semibold">
                    задана (метрические размеры)
                  </strong>
                ) : (
                  <strong className="text-[#B45309] font-semibold">
                    требуется калибровка масштаба
                  </strong>
                )}
              </span>
            </div>
            <span className="text-[#5A6F84] truncate">
              Площади рассчитываются по осевым линиям стен
            </span>
          </footer>
        </>
      )}

      {/* Модальное окно выбора страницы PDF */}
      {pdfSession && (
        <PdfImportModal
          session={pdfSession}
          onConfirmPage={(pageNum) => void handleConfirmPdfPage(pageNum)}
          onCancel={() => void closePdfSession()}
          isRasterizing={isRasterizingPdf}
        />
      )}

      <AssistantChat onApply={handleApplyAssistantPlan} softwareGl={softwareGl} />

      {/* Диалоги подтверждения опасных действий */}
      {pendingConfirm?.kind === 'replace-project' && (
        <ConfirmDialog
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          confirmLabel="Продолжить без сохранения"
          destructive
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const fn = pendingConfirm.onProceed;
            setPendingConfirm(null);
            fn();
          }}
        />
      )}

      {pendingConfirm?.kind === 'assistant-plan' && (
        <ConfirmDialog
          title="Заменить текущий план?"
          message={`План ассистента «${pendingConfirm.result.name}» заменит стены, проёмы, мебель${
            store.project.floor.background ? ' и PDF-подложку' : ''
          } текущего проекта. Вернуть прежний план можно кнопкой «Отменить» (Ctrl+Z).`}
          confirmLabel="Заменить план"
          onCancel={() => {
            const fn = pendingConfirm.onCancel;
            setPendingConfirm(null);
            fn();
          }}
          onConfirm={() => {
            const fn = pendingConfirm.onProceed;
            setPendingConfirm(null);
            fn();
          }}
        />
      )}

      {pendingConfirm?.kind === 'delete-wall' && (
        <ConfirmDialog
          title="Удалить стену вместе с проёмами?"
          message={`На выбранной стене размещено проёмов: ${pendingConfirm.openingCount}. При удалении стены все привязанные двери и окна также будут удалены.`}
          confirmLabel="Удалить стену"
          destructive
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const id = pendingConfirm.wallId;
            setPendingConfirm(null);
            store.deleteWall(id);
          }}
        />
      )}

      {pendingConfirm?.kind === 'auto-calibrate' && pendingConfirm.result.best && (
        <ConfirmDialog
          title={
            pendingConfirm.needsRecalibrationWarning
              ? 'Повторная калибровка по тексту PDF'
              : 'Применить найденный масштаб?'
          }
          message={[
            pendingConfirm.result.summaryRu,
            `Масштаб: 1 px подложки = ${formatMetersPerPx(pendingConfirm.result.best.metersPerUnit)}.`,
            `Найденные признаки: ${pendingConfirm.result.candidates.map((c) => c.descriptionRu).join('; ')}.`,
            pendingConfirm.needsRecalibrationWarning
              ? 'Повторная калибровка изменит реальные размеры стен, помещений и 3D-модели; габариты мебели сохранятся в метрах.'
              : 'Проверьте масштаб линейкой (M) по известному размеру.',
          ].join(' ')}
          confirmLabel="Применить масштаб"
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const calibration = calibrationFromResult(pendingConfirm.result);
            setPendingConfirm(null);
            const res = calibration ? store.applyCalibrationValue(calibration) : { valid: false };
            if (!res.valid) {
              setErrorBanner(
                ('error' in res && res.error) || 'Не удалось применить найденный масштаб.',
              );
            } else {
              store.setTool('select');
              showNotice('Масштаб по тексту PDF применён. Размеры стен и площадей пересчитаны.');
            }
          }}
        />
      )}

      {pendingConfirm?.kind === 'recalibrate' && (
        <ConfirmDialog
          title="Повторная калибровка масштаба"
          message="Повторная калибровка изменит реальные размеры стен, помещений и 3D-модели. Координаты существующей мебели останутся привязаны к геометрии плана, а её физические габариты (ширина, глубина, высота) сохранятся в метрах."
          confirmLabel="Применить новый масштаб"
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const { pointA, pointB, distanceMeters } = pendingConfirm;
            setPendingConfirm(null);
            const res = store.applyCalibration(pointA, pointB, distanceMeters);
            if (!res.valid) {
              setErrorBanner(res.error ?? 'Не удалось выполнить повторную калибровку.');
            } else {
              store.setTool('select');
              showNotice(
                `Масштаб обновлён (${distanceMeters.toFixed(2)} м). Размеры стен и площадей пересчитаны, габариты мебели сохранены в метрах.`,
              );
            }
          }}
        />
      )}
    </div>
  );
}
