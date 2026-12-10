import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Ruler,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  distance2D,
  findEndpointSnap,
  formatArea,
  formatMeters,
  isPointInRotatedRect,
  metersToScene,
  projectPointOnSegment,
  snapAngleFromAnchor,
  snapToGrid,
  wallAngleRadians,
  wallLengthMeters,
  wallLengthScene,
} from '../geometry/math';
import {
  computeOpeningWallOffsets,
  computeRulerMeasurement,
  findRulerWallSnap,
  snapOpeningRatioToStep,
  type OpeningWallOffsets,
  type RulerMeasurement,
} from '../geometry/measurements';
import { getOpeningSpanMeters, validateOpening } from '../geometry/validation';
import { reanchorPositionRatio } from '../geometry/recognitionImport';
import { getCatalogItem } from '../model/catalog';
import { drawPlanSymbol } from './planSymbols';
import { computeWheelPanDelta } from '../three/sceneCoords';
import {
  DEFAULT_DOOR_HEIGHT_METERS,
  DEFAULT_DOOR_SILL_METERS,
  DEFAULT_DOOR_WIDTH_METERS,
  DEFAULT_WINDOW_HEIGHT_METERS,
  DEFAULT_WINDOW_SILL_METERS,
  DEFAULT_WINDOW_WIDTH_METERS,
} from '../model/defaults';
import type {
  DetectedWallSegment,
  FloorData,
  FurnitureKind,
  OpeningType,
  Point2D,
  RecognitionProposal,
  RoomPolygon,
  SelectionTarget,
  ToolMode,
  ValidationResult,
  Wall,
} from '../model/types';

const RULER_BAR_SIZE = 22;

interface Editor2DProps {
  floor: FloorData;
  /** Счётчик запросов «вписать план в окно» (например, после применения плана ассистента) */
  fitRequest?: number;
  rooms: RoomPolygon[];
  selection: SelectionTarget;
  tool: ToolMode;
  activeCatalogKind: FurnitureKind;
  snapEnabled: boolean;
  showBackground: boolean;
  backgroundOpacity: number;
  recognitionProposal: RecognitionProposal | null;
  activeProposalSegments: Array<DetectedWallSegment & { isManual: boolean }>;
  selectedProposalId: string | null;
  onSelect: (sel: SelectionTarget) => void;
  onSelectProposalSegment: (segmentId: string | null) => void;
  onAddWall: (start: Point2D, end: Point2D) => { ok: boolean; error?: string };
  onUpdateWall: (wallId: string, patch: Partial<Omit<Wall, 'id'>>) => ValidationResult;
  onAddOpening: (
    wallId: string,
    type: OpeningType,
    positionRatio: number,
  ) => { ok: boolean; error?: string };
  onAddObject: (kind: FurnitureKind, position: Point2D) => { ok: boolean; error?: string };
  onUpdateObjectPosition: (objectId: string, position: Point2D) => ValidationResult;
  onRequestCalibration: (
    pointA: Point2D,
    pointB: Point2D,
    distanceMeters: number,
  ) => ValidationResult | 'confirm_needed';
  onAddManualRecognitionSegment: (start: Point2D, end: Point2D) => void;
  onUpdateRecognitionSegment: (segmentId: string, start: Point2D, end: Point2D) => void;
  onNotifyError: (msg: string) => void;
  onClearError: () => void;
}

interface Camera2D {
  /** Смещение центра мира в пикселях экрана */
  offsetX: number;
  offsetY: number;
  /** Пикселей экрана на 1 единицу координат сцены */
  scale: number;
}

type HoveredEndpoint = {
  target: 'proposal' | 'wall';
  id: string;
  end: 'start' | 'end';
} | null;

type DragState =
  | { kind: 'pan'; startScreenX: number; startScreenY: number; origOffsetX: number; origOffsetY: number }
  | { kind: 'wall-endpoint'; wallId: string; end: 'start' | 'end'; origPoint: Point2D; currentPoint: Point2D }
  | {
      kind: 'proposal-endpoint';
      segmentId: string;
      end: 'start' | 'end';
      origPoint: Point2D;
      currentPoint: Point2D;
    }
  | {
      kind: 'wall-move';
      wallId: string;
      startScene: Point2D;
      origStart: Point2D;
      origEnd: Point2D;
      delta: Point2D;
    }
  | { kind: 'object-move'; objectId: string; offset: Point2D; currentPos: Point2D }
  | {
      kind: 'proposal-interact';
      startScreen: Point2D;
      startScene: Point2D;
      currentScene: Point2D;
      hitSegmentId: string | null;
      isDraggingDraw: boolean;
    }
  | {
      kind: 'normal-wall-edit';
      startScreen: Point2D;
      startScene: Point2D;
      currentScene: Point2D;
      hitEntity: SelectionTarget;
      isDraggingDraw: boolean;
    }
  | null;

export const Editor2D: React.FC<Editor2DProps> = ({
  floor,
  fitRequest = 0,
  rooms,
  selection,
  tool,
  activeCatalogKind,
  snapEnabled,
  showBackground,
  backgroundOpacity,
  recognitionProposal,
  activeProposalSegments,
  selectedProposalId,
  onSelect,
  onSelectProposalSegment,
  onAddWall,
  onUpdateWall,
  onAddOpening,
  onAddObject,
  onUpdateObjectPosition,
  onRequestCalibration,
  onAddManualRecognitionSegment,
  onUpdateRecognitionSegment,
  onNotifyError,
  onClearError,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const bgUrlRef = useRef<string | null>(null);

  const [canvasSize, setCanvasSize] = useState({ width: 800, height: 600 });
  const [camera, setCamera] = useState<Camera2D>({ offsetX: 160, offsetY: 120, scale: 48 });
  const [wallDraftStart, setWallDraftStart] = useState<Point2D | null>(null);
  const [proposalDraftStart, setProposalDraftStart] = useState<Point2D | null>(null);
  const [cursorScene, setCursorScene] = useState<Point2D | null>(null);
  const [snapIndicator, setSnapIndicator] = useState<Point2D | null>(null);
  const [shiftHeld, setShiftHeld] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [dragState, setDragState] = useState<DragState>(null);

  // Точки калибровки
  const [calPointA, setCalPointA] = useState<Point2D | null>(null);
  const [calPointB, setCalPointB] = useState<Point2D | null>(null);
  const [calDistanceInput, setCalDistanceInput] = useState('5.0');
  const [calInlineError, setCalInlineError] = useState<string | null>(null);

  // Инструмент «Линейка» (точка начала и закреплённые замеры)
  const [measureStart, setMeasureStart] = useState<Point2D | null>(null);
  const [pinnedMeasurements, setPinnedMeasurements] = useState<RulerMeasurement[]>([]);

  // Подсветка элемента и точек концов под универсальным инструментом «Правка стен»
  const [hoveredProposalId, setHoveredProposalId] = useState<string | null>(null);
  const [hoveredEditEntity, setHoveredEditEntity] = useState<SelectionTarget>(null);
  const [hoveredEndpoint, setHoveredEndpoint] = useState<HoveredEndpoint>(null);

  // Преобразования экран <-> сцена
  const screenToScene = useCallback(
    (sx: number, sy: number, cam = camera): Point2D => ({
      x: (sx - cam.offsetX) / cam.scale,
      y: (sy - cam.offsetY) / cam.scale,
    }),
    [camera],
  );

  const sceneToScreen = useCallback(
    (pt: Point2D, cam = camera): Point2D => ({
      x: pt.x * cam.scale + cam.offsetX,
      y: pt.y * cam.scale + cam.offsetY,
    }),
    [camera],
  );

  // Центрирование и подгонка вида под содержимое проекта
  const fitToView = useCallback(
    (w = canvasSize.width, h = canvasSize.height) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;

      if (floor.background) {
        minX = 0;
        minY = 0;
        maxX = floor.background.widthPx;
        maxY = floor.background.heightPx;
      }
      for (const wall of floor.walls) {
        minX = Math.min(minX, wall.start.x, wall.end.x);
        maxX = Math.max(maxX, wall.start.x, wall.end.x);
        minY = Math.min(minY, wall.start.y, wall.end.y);
        maxY = Math.max(maxY, wall.start.y, wall.end.y);
      }
      for (const obj of floor.objects) {
        minX = Math.min(minX, obj.position.x);
        maxX = Math.max(maxX, obj.position.x);
        minY = Math.min(minY, obj.position.y);
        maxY = Math.max(maxY, obj.position.y);
      }

      if (!Number.isFinite(minX)) {
        // Пустой метрический проект: показываем рабочее поле ~16 x 12 м
        const defaultScale = Math.max(24, Math.min(w / 16, h / 12));
        setCamera({
          scale: defaultScale,
          offsetX: w * 0.18,
          offsetY: h * 0.18,
        });
        return;
      }

      const contentW = Math.max(1, maxX - minX);
      const contentH = Math.max(1, maxY - minY);
      const usableW = Math.max(120, w - RULER_BAR_SIZE);
      const usableH = Math.max(120, h - RULER_BAR_SIZE);
      const pad = 48;
      const availW = Math.max(120, usableW - pad * 2);
      const availH = Math.max(120, usableH - pad * 2);
      const nextScale = Math.min(availW / contentW, availH / contentH);
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;

      setCamera({
        scale: nextScale,
        offsetX: RULER_BAR_SIZE + usableW / 2 - cx * nextScale,
        offsetY: RULER_BAR_SIZE + usableH / 2 - cy * nextScale,
      });
    },
    [floor.background, floor.walls, floor.objects, canvasSize.width, canvasSize.height],
  );

  // Отслеживание размера контейнера и первичная подгонка после реального замера
  const didInitialFitRef = useRef(false);
  const lastBgIdRef = useRef<string | null>(null);
  const fitToViewRef = useRef(fitToView);
  fitToViewRef.current = fitToView;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(100, Math.round(entry.contentRect.width));
        const h = Math.max(100, Math.round(entry.contentRect.height));
        setCanvasSize({ width: w, height: h });
        if (!didInitialFitRef.current && w > 120 && h > 120) {
          didInitialFitRef.current = true;
          lastBgIdRef.current = floor.background
            ? `${floor.background.widthPx}x${floor.background.heightPx}:${floor.background.sourcePage}`
            : 'none';
          fitToViewRef.current(w, h);
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [floor.background]);

  // Явный запрос подгонки вида (после замены всего плана)
  useEffect(() => {
    if (fitRequest > 0) fitToViewRef.current(canvasSize.width, canvasSize.height);
  }, [fitRequest]);

  // Загрузка растровой подложки при смене проекта
  const [bgLoadedTick, setBgLoadedTick] = useState(0);
  useEffect(() => {
    const url = floor.background?.imageDataUrl ?? null;
    if (url === bgUrlRef.current) return;
    bgUrlRef.current = url;
    if (!url) {
      bgImgRef.current = null;
      setBgLoadedTick((t) => t + 1);
      return;
    }
    const img = new Image();
    img.onload = () => {
      bgImgRef.current = img;
      setBgLoadedTick((t) => t + 1);
    };
    img.src = url;
  }, [floor.background?.imageDataUrl]);

  // Автоподгонка вида при загрузке новой подложки
  useEffect(() => {
    const bgSig = floor.background
      ? `${floor.background.widthPx}x${floor.background.heightPx}:${floor.background.sourcePage}`
      : 'none';
    if (didInitialFitRef.current && lastBgIdRef.current !== bgSig) {
      lastBgIdRef.current = bgSig;
      const el = containerRef.current;
      const w = el ? Math.max(100, el.clientWidth) : canvasSize.width;
      const h = el ? Math.max(100, el.clientHeight) : canvasSize.height;
      fitToView(w, h);
    }
  }, [floor.background, fitToView, canvasSize.width, canvasSize.height]);

  // Сброс незавершённых чертежей при смене инструмента или закрытии распознавания
  useEffect(() => {
    if (tool !== 'wall' && tool !== 'wall-edit') {
      setWallDraftStart(null);
    }
    if (tool !== 'measure') {
      setMeasureStart(null);
    }
    if (tool !== 'wall-edit') {
      setProposalDraftStart(null);
      setHoveredProposalId(null);
      setHoveredEditEntity(null);
      setHoveredEndpoint(null);
    }
    if (tool !== 'calibrate') {
      setCalPointA(null);
      setCalPointB(null);
      setCalInlineError(null);
    }
  }, [tool]);

  useEffect(() => {
    if (!recognitionProposal) {
      setProposalDraftStart(null);
      setHoveredProposalId(null);
      setHoveredEndpoint(null);
    }
  }, [recognitionProposal]);

  // Клавиатурные модификаторы (Shift / Space / Escape)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(true);
      if (e.code === 'Space' && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) {
        setSpaceHeld(true);
      }
      if (e.key === 'Escape') {
        setWallDraftStart(null);
        setProposalDraftStart(null);
        setMeasureStart(null);
        setCalPointA(null);
        setCalPointB(null);
        setCalInlineError(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Shift') setShiftHeld(false);
      if (e.code === 'Space') setSpaceHeld(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  // Вспомогательная привязка точки
  const applySnapping = useCallback(
    (rawScene: Point2D, anchor?: Point2D | null, excludeWallId?: string): { point: Point2D; snappedEnd: Point2D | null } => {
      let pt = rawScene;
      if (anchor && shiftHeld) {
        pt = snapAngleFromAnchor(anchor, pt, 15);
      }
      if (!snapEnabled) {
        return { point: pt, snappedEnd: null };
      }
      // 1. Привязка к концам существующих стен (порог 12 экранных px)
      const endSnap = findEndpointSnap(pt, floor.walls, 12 / camera.scale, excludeWallId);
      if (endSnap.didSnap) {
        return { point: endSnap.snapped, snappedEnd: endSnap.snapped };
      }
      // 2. Привязка к сетке (0.25 м для калиброванного пустого проекта без PDF)
      if (!floor.background && floor.calibration) {
        const gridStepScene = 0.25 / floor.calibration.metersPerUnit;
        return { point: snapToGrid(pt, gridStepScene), snappedEnd: null };
      }
      return { point: pt, snappedEnd: null };
    },
    [floor.walls, floor.background, floor.calibration, camera.scale, snapEnabled, shiftHeld],
  );

  // Поиск стены под курсором (для проёмов и выбора)
  const findWallHit = useCallback(
    (pt: Point2D, extraScreenPx = 8): { wall: Wall; t: number; distance: number } | null => {
      let best: { wall: Wall; t: number; distance: number } | null = null;
      const fallbackM = floor.calibration?.metersPerUnit ?? 0.01;
      for (const wall of floor.walls) {
        const halfThickScene = (wall.thicknessMeters / fallbackM) * 0.5;
        const hitThreshold = Math.max(halfThickScene, extraScreenPx / camera.scale);
        const proj = projectPointOnSegment(pt, wall.start, wall.end);
        if (proj.distance <= hitThreshold && (!best || proj.distance < best.distance)) {
          best = { wall, t: proj.t, distance: proj.distance };
        }
      }
      return best;
    },
    [floor.walls, floor.calibration, camera.scale],
  );

  // Поиск проёма под курсором
  const findOpeningHit = useCallback(
    (pt: Point2D): string | null => {
      const mPerUnit = floor.calibration?.metersPerUnit ?? 0.01;
      for (const op of floor.openings) {
        const wall = floor.walls.find((w) => w.id === op.wallId);
        if (!wall) continue;
        const proj = projectPointOnSegment(pt, wall.start, wall.end);
        const maxDist = Math.max((wall.thicknessMeters / mPerUnit) * 0.85, 10 / camera.scale);
        if (proj.distance > maxDist) continue;
        const span = getOpeningSpanMeters(op, wall, floor.calibration);
        const posM = proj.t * span.wallLenM;
        if (posM >= span.startM - 0.05 && posM <= span.endM + 0.05) {
          return op.id;
        }
      }
      return null;
    },
    [floor.openings, floor.walls, floor.calibration, camera.scale],
  );

  // Поиск мебели под курсором
  const findObjectHit = useCallback(
    (pt: Point2D): string | null => {
      for (let i = floor.objects.length - 1; i >= 0; i--) {
        const obj = floor.objects[i];
        const wScene = metersToScene(obj.widthMeters, floor.calibration);
        const dScene = metersToScene(obj.depthMeters, floor.calibration);
        if (isPointInRotatedRect(pt, obj.position, wScene, dScene, obj.rotationRadians, 4 / camera.scale)) {
          return obj.id;
        }
      }
      return null;
    },
    [floor.objects, floor.calibration, camera.scale],
  );

  // Поиск точки начала/конца среди сегментов предварительного распознавания
  const findProposalEndpointHit = useCallback(
    (pt: Point2D, thresholdPx = 12): { segmentId: string; end: 'start' | 'end'; point: Point2D } | null => {
      if (!recognitionProposal) return null;
      const maxDistScene = thresholdPx / camera.scale;
      // Сначала проверяем выделенный сегмент, чтобы его ручки имели приоритет
      const ordered = selectedProposalId
        ? [
            ...activeProposalSegments.filter((s) => s.id === selectedProposalId),
            ...activeProposalSegments.filter((s) => s.id !== selectedProposalId),
          ]
        : activeProposalSegments;
      let best: { segmentId: string; end: 'start' | 'end'; point: Point2D } | null = null;
      let bestDist = maxDistScene;
      for (const seg of ordered) {
        const dStart = distance2D(pt, seg.start);
        if (dStart <= bestDist) {
          bestDist = dStart;
          best = { segmentId: seg.id, end: 'start', point: seg.start };
        }
        const dEnd = distance2D(pt, seg.end);
        if (dEnd <= bestDist) {
          bestDist = dEnd;
          best = { segmentId: seg.id, end: 'end', point: seg.end };
        }
      }
      return best;
    },
    [recognitionProposal, activeProposalSegments, selectedProposalId, camera.scale],
  );

  // Поиск точки начала/конца любой стены проекта (для режима «Правка стен»)
  const findAnyWallEndpointHit = useCallback(
    (pt: Point2D, thresholdPx = 12): { wallId: string; end: 'start' | 'end'; point: Point2D } | null => {
      const maxDistScene = thresholdPx / camera.scale;
      const selectedWallId = selection?.type === 'wall' ? selection.id : null;
      const ordered = selectedWallId
        ? [
            ...floor.walls.filter((w) => w.id === selectedWallId),
            ...floor.walls.filter((w) => w.id !== selectedWallId),
          ]
        : floor.walls;
      let best: { wallId: string; end: 'start' | 'end'; point: Point2D } | null = null;
      let bestDist = maxDistScene;
      for (const wall of ordered) {
        const dStart = distance2D(pt, wall.start);
        if (dStart <= bestDist) {
          bestDist = dStart;
          best = { wallId: wall.id, end: 'start', point: wall.start };
        }
        const dEnd = distance2D(pt, wall.end);
        if (dEnd <= bestDist) {
          bestDist = dEnd;
          best = { wallId: wall.id, end: 'end', point: wall.end };
        }
      }
      return best;
    },
    [floor.walls, selection, camera.scale],
  );

  // Поиск сегмента предварительного распознавания (авто или ручного) под курсором
  const findProposalHit = useCallback(
    (pt: Point2D, thresholdPx = 12): string | null => {
      if (!recognitionProposal) return null;
      const maxDistScene = thresholdPx / camera.scale;
      let bestId: string | null = null;
      let bestDist = maxDistScene;
      for (const seg of activeProposalSegments) {
        const proj = projectPointOnSegment(pt, seg.start, seg.end);
        if (proj.distance <= bestDist) {
          bestDist = proj.distance;
          bestId = seg.id;
        }
      }
      return bestId;
    },
    [recognitionProposal, activeProposalSegments, camera.scale],
  );

  // Привязка к углам, рёбрам и ортогонали при ручной разметке или сдвиге концов стен
  const applyProposalSnapping = useCallback(
    (
      rawScene: Point2D,
      anchor?: Point2D | null,
      excludeSegmentId?: string,
    ): { point: Point2D; snappedIndicator: Point2D | null } => {
      let pt = rawScene;
      if (anchor) {
        if (shiftHeld) {
          pt = snapAngleFromAnchor(anchor, pt, 15);
        } else if (snapEnabled) {
          // Мягкое выравнивание к горизонтали/вертикали в пределах 6°
          const dx = pt.x - anchor.x;
          const dy = pt.y - anchor.y;
          const dist = Math.hypot(dx, dy);
          if (dist > 1e-4) {
            const angleDeg = Math.abs((Math.atan2(dy, dx) * 180) / Math.PI);
            if (angleDeg <= 6 || Math.abs(angleDeg - 180) <= 6) {
              pt = { x: pt.x, y: anchor.y };
            } else if (Math.abs(angleDeg - 90) <= 6) {
              pt = { x: anchor.x, y: pt.y };
            }
          }
        }
      }
      if (!snapEnabled) {
        return { point: pt, snappedIndicator: null };
      }
      const activeSegments: Array<{ start: Point2D; end: Point2D }> = [
        ...activeProposalSegments.filter((s) => s.id !== excludeSegmentId),
        ...floor.walls,
      ];
      const endpointThresh = 12 / camera.scale;
      let bestEnd: Point2D | null = null;
      let bestEndDist = endpointThresh;
      for (const seg of activeSegments) {
        for (const ep of [seg.start, seg.end]) {
          const d = distance2D(pt, ep);
          if (d <= bestEndDist) {
            bestEndDist = d;
            bestEnd = ep;
          }
        }
      }
      if (bestEnd) {
        return { point: bestEnd, snappedIndicator: bestEnd };
      }
      const edgeThresh = 9 / camera.scale;
      let bestProj: Point2D | null = null;
      let bestProjDist = edgeThresh;
      for (const seg of activeSegments) {
        const proj = projectPointOnSegment(pt, seg.start, seg.end);
        if (proj.distance <= bestProjDist) {
          bestProjDist = proj.distance;
          bestProj = proj.closest;
        }
      }
      if (bestProj) {
        return { point: bestProj, snappedIndicator: bestProj };
      }
      return { point: pt, snappedIndicator: null };
    },
    [activeProposalSegments, floor.walls, camera.scale, snapEnabled, shiftHeld],
  );

  // Привязка точки для инструмента «Линейка»
  const applyRulerSnapping = useCallback(
    (rawScene: Point2D, anchor?: Point2D | null): { point: Point2D; snappedIndicator: Point2D | null } => {
      let pt = rawScene;
      if (anchor && shiftHeld) {
        pt = snapAngleFromAnchor(anchor, pt, 15);
      }
      if (!snapEnabled) {
        return { point: pt, snappedIndicator: null };
      }
      const wallSnap = findRulerWallSnap(pt, floor.walls, 12 / camera.scale, 10 / camera.scale);
      if (wallSnap.kind !== 'none') {
        return { point: wallSnap.snapped, snappedIndicator: wallSnap.snapped };
      }
      if (!floor.background && floor.calibration) {
        const gridStepScene = 0.25 / floor.calibration.metersPerUnit;
        return { point: snapToGrid(pt, gridStepScene), snappedIndicator: null };
      }
      return { point: pt, snappedIndicator: null };
    },
    [floor.walls, floor.background, floor.calibration, camera.scale, snapEnabled, shiftHeld],
  );

  // --- Обработчики указателя ---
  const getPointerScreen = (e: React.PointerEvent<HTMLCanvasElement>): Point2D => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const scr = getPointerScreen(e);
    const rawScene = screenToScene(scr.x, scr.y);
    onClearError();

    // Панорамирование средней кнопкой, пробелом или инструментом «Перемещение»
    if (e.button === 1 || tool === 'pan' || spaceHeld) {
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragState({
        kind: 'pan',
        startScreenX: scr.x,
        startScreenY: scr.y,
        origOffsetX: camera.offsetX,
        origOffsetY: camera.offsetY,
      });
      return;
    }

    if (e.button !== 0) return;

    // Универсальный инструмент «Правка стен»:
    // - захват конца отрезка перетаскивает начало/конец
    // - клик по стене выделяет её и открывает свойства (удаление — по красной кнопке «Удалить» в свойствах)
    // - протяжка или 2 клика на пустом месте добавляют недостающую стену
    if (tool === 'wall-edit') {
      if (recognitionProposal) {
        if (proposalDraftStart) {
          const { point } = applyProposalSnapping(rawScene, proposalDraftStart);
          if (distance2D(proposalDraftStart, point) >= Math.max(4 / camera.scale, 0.05)) {
            onAddManualRecognitionSegment(proposalDraftStart, point);
          }
          setProposalDraftStart(null);
          setSnapIndicator(null);
          return;
        }

        // Приоритет 1: точка начала/конца отрезка -> перетаскивание
        const epHit = findProposalEndpointHit(rawScene, 12);
        if (epHit) {
          onSelectProposalSegment(epHit.segmentId);
          setHoveredProposalId(null);
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragState({
            kind: 'proposal-endpoint',
            segmentId: epHit.segmentId,
            end: epHit.end,
            origPoint: { ...epHit.point },
            currentPoint: { ...epHit.point },
          });
          return;
        }

        const hitSegmentId = findProposalHit(rawScene, 14);
        const { point: snappedStart } = applyProposalSnapping(rawScene, null);
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragState({
          kind: 'proposal-interact',
          startScreen: scr,
          startScene: snappedStart,
          currentScene: snappedStart,
          hitSegmentId,
          isDraggingDraw: false,
        });
        return;
      }

      // Обычный режим редактирования (вне предварительного распознавания)
      if (wallDraftStart) {
        const { point } = applySnapping(rawScene, wallDraftStart);
        if (distance2D(wallDraftStart, point) >= Math.max(4 / camera.scale, 0.05)) {
          const res = onAddWall(wallDraftStart, point);
          if (!res.ok && res.error) onNotifyError(res.error);
        }
        setWallDraftStart(null);
        return;
      }

      // Приоритет 1: точка начала/конца существующей стены -> перетаскивание
      const wallEpHit = findAnyWallEndpointHit(rawScene, 12);
      if (wallEpHit) {
        onSelect({ type: 'wall', id: wallEpHit.wallId });
        setHoveredEditEntity(null);
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragState({
          kind: 'wall-endpoint',
          wallId: wallEpHit.wallId,
          end: wallEpHit.end,
          origPoint: { ...wallEpHit.point },
          currentPoint: { ...wallEpHit.point },
        });
        return;
      }

      const objId = findObjectHit(rawScene);
      const opId = !objId ? findOpeningHit(rawScene) : null;
      const wallHit = !objId && !opId ? findWallHit(rawScene, 12) : null;
      const hitEntity: SelectionTarget = objId
        ? { type: 'object', id: objId }
        : opId
          ? { type: 'opening', id: opId }
          : wallHit
            ? { type: 'wall', id: wallHit.wall.id }
            : null;
      const { point: snappedStart } = applySnapping(rawScene, null);
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragState({
        kind: 'normal-wall-edit',
        startScreen: scr,
        startScene: snappedStart,
        currentScene: snappedStart,
        hitEntity,
        isDraggingDraw: false,
      });
      return;
    }

    // Блокируем все остальные инструменты, пока не подтверждено предварительное распознавание
    if (recognitionProposal) {
      onNotifyError(
        'Подтвердите или отмените предварительное распознавание в правой панели, чтобы использовать другие инструменты.',
      );
      return;
    }

    if (tool === 'measure') {
      const { point } = applyRulerSnapping(rawScene, measureStart);
      if (!measureStart) {
        setMeasureStart(point);
      } else {
        if (distance2D(measureStart, point) > 1e-4) {
          const next = computeRulerMeasurement(
            `m-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            measureStart,
            point,
            floor.calibration,
          );
          setPinnedMeasurements((prev) => [...prev.slice(-11), next]);
        }
        setMeasureStart(null);
      }
      return;
    }

    if (tool === 'calibrate') {
      if (!calPointA || (calPointA && calPointB)) {
        setCalPointA(rawScene);
        setCalPointB(null);
        setCalInlineError(null);
      } else {
        if (distance2D(calPointA, rawScene) < 1e-3) {
          setCalInlineError('Выберите вторую точку, отличную от первой.');
          return;
        }
        setCalPointB(rawScene);
        setCalInlineError(null);
      }
      return;
    }

    if (tool === 'wall') {
      const { point } = applySnapping(rawScene, wallDraftStart);
      if (!wallDraftStart) {
        setWallDraftStart(point);
      } else {
        const res = onAddWall(wallDraftStart, point);
        if (!res.ok) {
          onNotifyError(res.error ?? 'Не удалось создать стену.');
          return;
        }
        // Продолжаем цепочку стен от новой конечной точки (если не замкнули в существующий узел)
        const closedLoop = floor.walls.some(
          (w) =>
            distance2D(w.start, point) < 6 / camera.scale ||
            distance2D(w.end, point) < 6 / camera.scale,
        );
        setWallDraftStart(closedLoop ? null : point);
      }
      return;
    }

    if (tool === 'door' || tool === 'window') {
      const hit = findWallHit(rawScene, 14);
      if (!hit) {
        onNotifyError('Нажмите на существующую стену, чтобы разместить проём.');
        return;
      }
      const opWidth = tool === 'door' ? DEFAULT_DOOR_WIDTH_METERS : DEFAULT_WINDOW_WIDTH_METERS;
      const placedT =
        snapEnabled && floor.calibration
          ? snapOpeningRatioToStep(
              hit.wall,
              hit.t,
              opWidth,
              floor.walls,
              floor.openings,
              floor.calibration,
              0.05,
            )
          : hit.t;
      const res = onAddOpening(hit.wall.id, tool, placedT);
      if (!res.ok) {
        onNotifyError(res.error ?? 'Не удалось добавить проём.');
      }
      return;
    }

    if (tool === 'object') {
      const { point } = applySnapping(rawScene);
      const res = onAddObject(activeCatalogKind, point);
      if (!res.ok) {
        onNotifyError(res.error ?? 'Не удалось добавить объект.');
      }
      return;
    }

    // Инструмент «Выбор»
    // 1. Проверка ручек концов выделенной стены
    if (selection?.type === 'wall') {
      const selWall = floor.walls.find((w) => w.id === selection.id);
      if (selWall) {
        const sScr = sceneToScreen(selWall.start);
        const eScr = sceneToScreen(selWall.end);
        if (distance2D(scr, sScr) <= 11) {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragState({
            kind: 'wall-endpoint',
            wallId: selWall.id,
            end: 'start',
            origPoint: { ...selWall.start },
            currentPoint: selWall.start,
          });
          return;
        }
        if (distance2D(scr, eScr) <= 11) {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragState({
            kind: 'wall-endpoint',
            wallId: selWall.id,
            end: 'end',
            origPoint: { ...selWall.end },
            currentPoint: selWall.end,
          });
          return;
        }
      }
    }

    // 2. Попадание в мебель
    const objId = findObjectHit(rawScene);
    if (objId) {
      const obj = floor.objects.find((o) => o.id === objId)!;
      onSelect({ type: 'object', id: objId });
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragState({
        kind: 'object-move',
        objectId: objId,
        offset: { x: obj.position.x - rawScene.x, y: obj.position.y - rawScene.y },
        currentPos: obj.position,
      });
      return;
    }

    // 3. Попадание в проём
    const opId = findOpeningHit(rawScene);
    if (opId) {
      onSelect({ type: 'opening', id: opId });
      return;
    }

    // 4. Попадание в стену
    const wallHit = findWallHit(rawScene, 10);
    if (wallHit) {
      onSelect({ type: 'wall', id: wallHit.wall.id });
      e.currentTarget.setPointerCapture(e.pointerId);
      setDragState({
        kind: 'wall-move',
        wallId: wallHit.wall.id,
        startScene: rawScene,
        origStart: { ...wallHit.wall.start },
        origEnd: { ...wallHit.wall.end },
        delta: { x: 0, y: 0 },
      });
      return;
    }

    // Пустое место -> снятие выделения
    onSelect(null);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const scr = getPointerScreen(e);
    const rawScene = screenToScene(scr.x, scr.y);

    if (dragState) {
      if (dragState.kind === 'pan') {
        setCamera((prev) => ({
          ...prev,
          offsetX: dragState.origOffsetX + (scr.x - dragState.startScreenX),
          offsetY: dragState.origOffsetY + (scr.y - dragState.startScreenY),
        }));
        return;
      }
      if (dragState.kind === 'wall-endpoint') {
        const wall = floor.walls.find((w) => w.id === dragState.wallId);
        const anchor = wall ? (dragState.end === 'start' ? wall.end : wall.start) : null;
        const { point, snappedEnd } = applySnapping(rawScene, anchor, dragState.wallId);
        setSnapIndicator(snappedEnd);
        setDragState({ ...dragState, currentPoint: point });
        return;
      }
      if (dragState.kind === 'proposal-endpoint' && recognitionProposal) {
        const seg = activeProposalSegments.find((s) => s.id === dragState.segmentId);
        const anchor = seg ? (dragState.end === 'start' ? seg.end : seg.start) : null;
        const { point, snappedIndicator } = applyProposalSnapping(rawScene, anchor, dragState.segmentId);
        setCursorScene(point);
        setSnapIndicator(snappedIndicator);
        setDragState({ ...dragState, currentPoint: point });
        return;
      }
      if (dragState.kind === 'wall-move') {
        setDragState({
          ...dragState,
          delta: {
            x: rawScene.x - dragState.startScene.x,
            y: rawScene.y - dragState.startScene.y,
          },
        });
        return;
      }
      if (dragState.kind === 'object-move') {
        const nextPos = {
          x: rawScene.x + dragState.offset.x,
          y: rawScene.y + dragState.offset.y,
        };
        setDragState({ ...dragState, currentPos: nextPos });
        return;
      }
      if (dragState.kind === 'proposal-interact' && recognitionProposal) {
        const movedPx = Math.hypot(scr.x - dragState.startScreen.x, scr.y - dragState.startScreen.y);
        const isDraggingDraw = dragState.isDraggingDraw || movedPx >= 8;
        if (isDraggingDraw) {
          const { point, snappedIndicator } = applyProposalSnapping(rawScene, dragState.startScene);
          setCursorScene(point);
          setSnapIndicator(snappedIndicator);
          setHoveredProposalId(null);
          setHoveredEndpoint(null);
          setDragState({ ...dragState, currentScene: point, isDraggingDraw: true });
        }
        return;
      }
      if (dragState.kind === 'normal-wall-edit') {
        const movedPx = Math.hypot(scr.x - dragState.startScreen.x, scr.y - dragState.startScreen.y);
        const isDraggingDraw = dragState.isDraggingDraw || movedPx >= 8;
        if (isDraggingDraw) {
          const { point, snappedEnd } = applySnapping(rawScene, dragState.startScene);
          setCursorScene(point);
          setSnapIndicator(snappedEnd);
          setHoveredEditEntity(null);
          setHoveredEndpoint(null);
          setDragState({ ...dragState, currentScene: point, isDraggingDraw: true });
        }
        return;
      }
    }

    if (tool === 'wall') {
      const { point, snappedEnd } = applySnapping(rawScene, wallDraftStart);
      setCursorScene(point);
      setSnapIndicator(snappedEnd);
      setHoveredEndpoint(null);
    } else if (tool === 'measure') {
      const { point, snappedIndicator } = applyRulerSnapping(rawScene, measureStart);
      setCursorScene(point);
      setSnapIndicator(snappedIndicator);
      setHoveredEndpoint(null);
    } else if (tool === 'wall-edit') {
      if (recognitionProposal) {
        if (proposalDraftStart) {
          const { point, snappedIndicator } = applyProposalSnapping(rawScene, proposalDraftStart);
          setCursorScene(point);
          setSnapIndicator(snappedIndicator);
          setHoveredProposalId(null);
          setHoveredEditEntity(null);
          setHoveredEndpoint(null);
        } else {
          // Сначала проверяем наведение на точку конца/начала отрезка
          const epHit = findProposalEndpointHit(rawScene, 12);
          if (epHit) {
            setHoveredEndpoint({ target: 'proposal', id: epHit.segmentId, end: epHit.end });
            setHoveredProposalId(null);
            setHoveredEditEntity(null);
            setCursorScene(epHit.point);
            setSnapIndicator(null);
          } else {
            setHoveredEndpoint(null);
            const hitId = findProposalHit(rawScene, 14);
            setHoveredProposalId(hitId);
            setHoveredEditEntity(null);
            const { point, snappedIndicator } = applyProposalSnapping(rawScene, null);
            setCursorScene(point);
            setSnapIndicator(hitId ? null : snappedIndicator);
          }
        }
      } else {
        setHoveredProposalId(null);
        if (wallDraftStart) {
          const { point, snappedEnd } = applySnapping(rawScene, wallDraftStart);
          setCursorScene(point);
          setSnapIndicator(snappedEnd);
          setHoveredEditEntity(null);
          setHoveredEndpoint(null);
        } else {
          const wallEpHit = findAnyWallEndpointHit(rawScene, 12);
          if (wallEpHit) {
            setHoveredEndpoint({ target: 'wall', id: wallEpHit.wallId, end: wallEpHit.end });
            setHoveredEditEntity(null);
            setCursorScene(wallEpHit.point);
            setSnapIndicator(null);
          } else {
            setHoveredEndpoint(null);
            setCursorScene(rawScene);
            setSnapIndicator(null);
            const objId = findObjectHit(rawScene);
            if (objId) {
              setHoveredEditEntity({ type: 'object', id: objId });
            } else {
              const opId = findOpeningHit(rawScene);
              if (opId) {
                setHoveredEditEntity({ type: 'opening', id: opId });
              } else {
                const wallHit = findWallHit(rawScene, 12);
                setHoveredEditEntity(wallHit ? { type: 'wall', id: wallHit.wall.id } : null);
              }
            }
          }
        }
      }
    } else {
      setCursorScene(rawScene);
      setSnapIndicator(null);
      setHoveredProposalId(null);
      setHoveredEditEntity(null);
      setHoveredEndpoint(null);
    }
  };

  const handlePointerUp = () => {
    if (!dragState) return;
    const state = dragState;
    setDragState(null);
    setSnapIndicator(null);

    if (state.kind === 'proposal-endpoint') {
      if (distance2D(state.origPoint, state.currentPoint) > 1e-3) {
        const seg = activeProposalSegments.find((s) => s.id === state.segmentId);
        if (seg) {
          const nextStart = state.end === 'start' ? state.currentPoint : seg.start;
          const nextEnd = state.end === 'end' ? state.currentPoint : seg.end;
          if (distance2D(nextStart, nextEnd) >= Math.max(4 / camera.scale, 0.05)) {
            onUpdateRecognitionSegment(seg.id, nextStart, nextEnd);
          }
        }
      }
      return;
    }

    if (state.kind === 'proposal-interact') {
      if (state.isDraggingDraw) {
        if (distance2D(state.startScene, state.currentScene) >= Math.max(4 / camera.scale, 0.05)) {
          onAddManualRecognitionSegment(state.startScene, state.currentScene);
        }
      } else if (state.hitSegmentId) {
        // Клик по распознанной стене открывает её свойства (длина и т.д.); удаление — только кнопкой «Удалить» в свойствах
        onSelectProposalSegment(state.hitSegmentId);
      } else {
        onSelectProposalSegment(null);
        setProposalDraftStart(state.startScene);
      }
      return;
    }

    if (state.kind === 'normal-wall-edit') {
      if (state.isDraggingDraw) {
        if (distance2D(state.startScene, state.currentScene) >= Math.max(4 / camera.scale, 0.05)) {
          const res = onAddWall(state.startScene, state.currentScene);
          if (!res.ok && res.error) onNotifyError(res.error);
        }
      } else if (state.hitEntity) {
        // Клик по стене/объекту/проёму сначала показывает его свойства; удаление — только кнопкой «Удалить» в свойствах
        onSelect(state.hitEntity);
      } else {
        setWallDraftStart(state.startScene);
      }
      return;
    }

    if (state.kind === 'wall-endpoint') {
      if (distance2D(state.origPoint, state.currentPoint) > 1e-3) {
        const res = onUpdateWall(
          state.wallId,
          state.end === 'start' ? { start: state.currentPoint } : { end: state.currentPoint },
        );
        if (!res.valid && res.error) {
          onNotifyError(res.error);
        }
      }
    } else if (state.kind === 'wall-move') {
      if (Math.hypot(state.delta.x, state.delta.y) > 1e-4) {
        const res = onUpdateWall(state.wallId, {
          start: { x: state.origStart.x + state.delta.x, y: state.origStart.y + state.delta.y },
          end: { x: state.origEnd.x + state.delta.x, y: state.origEnd.y + state.delta.y },
        });
        if (!res.valid && res.error) {
          onNotifyError(res.error);
        }
      }
    } else if (state.kind === 'object-move') {
      const res = onUpdateObjectPosition(state.objectId, state.currentPos);
      if (!res.valid && res.error) {
        onNotifyError(res.error);
      }
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    setWallDraftStart(null);
    setProposalDraftStart(null);

    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return;
    const rawScene = screenToScene(e.clientX - rect.left, e.clientY - rect.top);

    if (recognitionProposal) {
      const segId = findProposalHit(rawScene, 16);
      if (segId) {
        onSelectProposalSegment(segId);
        setHoveredProposalId(null);
      } else {
        onSelectProposalSegment(null);
      }
      return;
    }

    // Двойной клик по стене (или проёму/объекту) выделяет элемент в любом режиме
    const wallHit = findWallHit(rawScene, 14);
    if (wallHit) {
      onSelect({ type: 'wall', id: wallHit.wall.id });
      setHoveredEditEntity(null);
      return;
    }
    const opId = findOpeningHit(rawScene);
    if (opId) {
      onSelect({ type: 'opening', id: opId });
      return;
    }
    const objId = findObjectHit(rawScene);
    if (objId) {
      onSelect({ type: 'object', id: objId });
    }
  };

  // Панорамирование по тачпаду (wheel) с non-passive preventDefault; масштабирование — только кнопками
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const delta = computeWheelPanDelta(e);
      if (!delta) return;
      setCamera((prev) => ({
        ...prev,
        offsetX: prev.offsetX - delta.dx,
        offsetY: prev.offsetY - delta.dy,
      }));
    };
    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const zoomBy = (factor: number) => {
    const cx = canvasSize.width / 2;
    const cy = canvasSize.height / 2;
    setCamera((prev) => {
      const nextScale = Math.max(0.15, Math.min(400, prev.scale * factor));
      const worldX = (cx - prev.offsetX) / prev.scale;
      const worldY = (cy - prev.offsetY) / prev.scale;
      return {
        scale: nextScale,
        offsetX: cx - worldX * nextScale,
        offsetY: cy - worldY * nextScale,
      };
    });
  };

  const handleSubmitCalibration = (e: React.FormEvent) => {
    e.preventDefault();
    if (!calPointA || !calPointB) return;
    const parsed = Number(calDistanceInput.replace(',', '.'));
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCalInlineError('Введите положительное расстояние в метрах (например, 6.0).');
      return;
    }
    const result = onRequestCalibration(calPointA, calPointB, parsed);
    if (result === 'confirm_needed') {
      setCalInlineError(null);
      return;
    }
    if (!result.valid) {
      setCalInlineError(result.error ?? 'Не удалось применить калибровку.');
    } else {
      setCalInlineError(null);
      setCalPointA(null);
      setCalPointB(null);
    }
  };

  // --- Отрисовка 2D-холста ---
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvasSize.width * dpr);
    canvas.height = Math.round(canvasSize.height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    // 1. Фон чертёжного листа
    ctx.fillStyle = '#F8F9FA';
    ctx.fillRect(0, 0, canvasSize.width, canvasSize.height);

    // 2. Адаптивная сетка
    const mPerUnit = floor.calibration?.metersPerUnit ?? 0.01;
    const stepScene = floor.calibration ? 1 / floor.calibration.metersPerUnit : 100;
    let stepPx = stepScene * camera.scale;
    let multiplier = 1;
    while (stepPx < 24) {
      stepPx *= 2;
      multiplier *= 2;
    }
    while (stepPx > 140) {
      stepPx /= 2;
      multiplier /= 2;
    }
    const effectiveSceneStep = stepScene * multiplier;
    const startX = Math.floor(-camera.offsetX / camera.scale / effectiveSceneStep) * effectiveSceneStep;
    const endX = ((canvasSize.width - camera.offsetX) / camera.scale) + effectiveSceneStep;
    const startY = Math.floor(-camera.offsetY / camera.scale / effectiveSceneStep) * effectiveSceneStep;
    const endY = ((canvasSize.height - camera.offsetY) / camera.scale) + effectiveSceneStep;

    ctx.strokeStyle = '#E6EBF1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = startX; x <= endX; x += effectiveSceneStep) {
      const sx = Math.round(x * camera.scale + camera.offsetX) + 0.5;
      ctx.moveTo(sx, 0);
      ctx.lineTo(sx, canvasSize.height);
    }
    for (let y = startY; y <= endY; y += effectiveSceneStep) {
      const sy = Math.round(y * camera.scale + camera.offsetY) + 0.5;
      ctx.moveTo(0, sy);
      ctx.lineTo(canvasSize.width, sy);
    }
    ctx.stroke();

    // 3. PDF-подложка (неинтерактивный нижний слой)
    if (floor.background && showBackground && bgImgRef.current) {
      ctx.save();
      ctx.globalAlpha = backgroundOpacity;
      const topLeft = sceneToScreen({ x: 0, y: 0 });
      ctx.drawImage(
        bgImgRef.current,
        topLeft.x,
        topLeft.y,
        floor.background.widthPx * camera.scale,
        floor.background.heightPx * camera.scale,
      );
      ctx.strokeStyle = '#CBD5E1';
      ctx.lineWidth = 1;
      ctx.strokeRect(
        topLeft.x,
        topLeft.y,
        floor.background.widthPx * camera.scale,
        floor.background.heightPx * camera.scale,
      );
      ctx.restore();
    }

    // 4. Замкнутые помещения и подписи площадей
    for (const room of rooms) {
      if (room.vertices.length < 3) continue;
      ctx.save();
      ctx.beginPath();
      room.vertices.forEach((v, idx) => {
        const s = sceneToScreen(v);
        if (idx === 0) ctx.moveTo(s.x, s.y);
        else ctx.lineTo(s.x, s.y);
      });
      ctx.closePath();
      ctx.fillStyle = floor.background ? 'rgba(37, 99, 235, 0.08)' : 'rgba(226, 232, 240, 0.45)';
      ctx.fill();

      if (room.areaMetersSq !== null) {
        const lp = sceneToScreen(room.labelPoint);
        const label = formatArea(room.areaMetersSq);
        ctx.font = '600 12px "JetBrains Mono", monospace';
        const tw = ctx.measureText(label).width;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
        ctx.fillRect(lp.x - tw / 2 - 6, lp.y - 10, tw + 12, 20);
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1;
        ctx.strokeRect(lp.x - tw / 2 - 6, lp.y - 10, tw + 12, 20);
        ctx.fillStyle = '#1E3A8A';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, lp.x, lp.y);
      }
      ctx.restore();
    }

    // Вспомогательная функция получения координат стены с учётом активного перетаскивания
    const getLiveWall = (wall: Wall): Wall => {
      if (dragState?.kind === 'wall-endpoint' && dragState.wallId === wall.id) {
        return dragState.end === 'start'
          ? { ...wall, start: dragState.currentPoint }
          : { ...wall, end: dragState.currentPoint };
      }
      if (dragState?.kind === 'wall-move' && dragState.wallId === wall.id) {
        return {
          ...wall,
          start: {
            x: dragState.origStart.x + dragState.delta.x,
            y: dragState.origStart.y + dragState.delta.y,
          },
          end: {
            x: dragState.origEnd.x + dragState.delta.x,
            y: dragState.origEnd.y + dragState.delta.y,
          },
        };
      }
      return wall;
    };

    // 5. Стены
    for (const rawWall of floor.walls) {
      const wall = getLiveWall(rawWall);
      const a = sceneToScreen(wall.start);
      const b = sceneToScreen(wall.end);
      const thickPx = Math.max(4, (wall.thicknessMeters / mPerUnit) * camera.scale);
      const isSelected = selection?.type === 'wall' && selection.id === wall.id;

      ctx.save();
      ctx.lineCap = 'square';
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.lineWidth = thickPx;
      ctx.strokeStyle = isSelected ? '#2563EB' : '#1E293B';
      ctx.stroke();

      // Внутренняя осевая линия на выделенной стене
      if (isSelected) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = '#FFFFFF';
        ctx.setLineDash([4, 3]);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      ctx.restore();
    }

    // 6. Двери и окна на стенах
    for (const op of floor.openings) {
      const rawWall = floor.walls.find((w) => w.id === op.wallId);
      if (!rawWall) continue;
      const wall = getLiveWall(rawWall);
      const a = sceneToScreen(wall.start);
      const b = sceneToScreen(wall.end);
      const lenPx = Math.hypot(b.x - a.x, b.y - a.y);
      if (lenPx < 4) continue;

      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const wallLenM = wallLengthScene(wall) * mPerUnit;
      const opWidthPx = (op.widthMeters / Math.max(0.01, wallLenM)) * lenPx;
      const centerPx = op.positionRatio * lenPx;
      const thickPx = Math.max(6, (wall.thicknessMeters / mPerUnit) * camera.scale);
      const isSelected = selection?.type === 'opening' && selection.id === op.id;

      ctx.save();
      ctx.translate(a.x, a.y);
      ctx.rotate(angle);

      // Разрыв в стене (белый вырез)
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(centerPx - opWidthPx / 2, -thickPx / 2 - 1, opWidthPx, thickPx + 2);

      if (op.type === 'door') {
        const strokeColor = isSelected ? '#2563EB' : '#0F766E';
        // Полотно двери (открыто на 90°)
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = isSelected ? 2.5 : 2;
        ctx.beginPath();
        ctx.moveTo(centerPx - opWidthPx / 2, 0);
        ctx.lineTo(centerPx - opWidthPx / 2, opWidthPx);
        ctx.stroke();
        // Дуга открывания двери
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.arc(centerPx - opWidthPx / 2, 0, opWidthPx, 0, Math.PI / 2);
        ctx.stroke();
        ctx.setLineDash([]);
        // Косяки
        ctx.fillStyle = strokeColor;
        ctx.fillRect(centerPx - opWidthPx / 2 - 2, -thickPx / 2, 3, thickPx);
        ctx.fillRect(centerPx + opWidthPx / 2 - 1, -thickPx / 2, 3, thickPx);
      } else {
        const strokeColor = isSelected ? '#2563EB' : '#0284C7';
        // Двойная линия остекления окна
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = isSelected ? 2 : 1.5;
        ctx.strokeRect(centerPx - opWidthPx / 2, -thickPx / 2, opWidthPx, thickPx);
        ctx.beginPath();
        ctx.moveTo(centerPx - opWidthPx / 2, -1.5);
        ctx.lineTo(centerPx + opWidthPx / 2, -1.5);
        ctx.moveTo(centerPx - opWidthPx / 2, 1.5);
        ctx.lineTo(centerPx + opWidthPx / 2, 1.5);
        ctx.stroke();
      }

      ctx.restore();
    }

    // 7. Подписи длин стен (только при калиброванном проекте)
    if (floor.calibration) {
      ctx.save();
      ctx.font = '500 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      for (const rawWall of floor.walls) {
        const wall = getLiveWall(rawWall);
        const lenM = wallLengthMeters(wall, floor.calibration);
        if (lenM === null) continue;
        const a = sceneToScreen(wall.start);
        const b = sceneToScreen(wall.end);
        const segPx = Math.hypot(b.x - a.x, b.y - a.y);
        if (segPx < 42) continue;

        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        let angle = Math.atan2(b.y - a.y, b.x - a.x);
        if (angle > Math.PI / 2 || angle < -Math.PI / 2) {
          angle += Math.PI;
        }
        const thickPx = Math.max(6, (wall.thicknessMeters / mPerUnit) * camera.scale);
        const text = formatMeters(lenM);
        const tw = ctx.measureText(text).width;

        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(angle);
        ctx.translate(0, -thickPx / 2 - 11);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(-tw / 2 - 4, -8, tw + 8, 16);
        ctx.fillStyle = '#334155';
        ctx.fillText(text, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // 8. Мебель и торговое оборудование
    for (const obj of floor.objects) {
      const livePos =
        dragState?.kind === 'object-move' && dragState.objectId === obj.id
          ? dragState.currentPos
          : obj.position;
      const spec = getCatalogItem(obj.kind);
      const center = sceneToScreen(livePos);
      const wPx = metersToScene(obj.widthMeters, floor.calibration) * camera.scale;
      const dPx = metersToScene(obj.depthMeters, floor.calibration) * camera.scale;
      const isSelected = selection?.type === 'object' && selection.id === obj.id;

      ctx.save();
      ctx.translate(center.x, center.y);
      ctx.rotate(obj.rotationRadians);

      const symbolStroke = isSelected ? '#2563EB' : spec.planStroke;
      const symbolShowsFront = drawPlanSymbol(ctx, obj.kind, wPx, dPx, {
        fill: isSelected ? '#DBEAFE' : spec.planFill,
        stroke: symbolStroke,
        accent: isSelected ? '#1D4ED8' : spec.modelColor,
        lineWidth: isSelected ? 2.2 : 1.4,
      });

      // Метка передней стороны (+Y в 2D = +Z в 3D), если обозначение её не показывает
      if (!symbolShowsFront) {
        ctx.strokeStyle = symbolStroke;
        ctx.lineWidth = isSelected ? 1.6 : 1.2;
        ctx.beginPath();
        ctx.moveTo(-Math.min(8, wPx * 0.25), dPx / 2 - 4);
        ctx.lineTo(0, dPx / 2 - 1);
        ctx.lineTo(Math.min(8, wPx * 0.25), dPx / 2 - 4);
        ctx.stroke();
      }

      if (wPx >= 34 && dPx >= 18) {
        ctx.font = '500 10px "Plus Jakarta Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const maxLabelWidth = Math.max(20, wPx - 6);
        const labelWidth = Math.min(ctx.measureText(spec.nameRu).width, maxLabelWidth);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(-labelWidth / 2 - 3, -6.5, labelWidth + 6, 13, 3);
        } else {
          ctx.rect(-labelWidth / 2 - 3, -6.5, labelWidth + 6, 13);
        }
        ctx.fill();
        ctx.fillStyle = '#0F172A';
        ctx.fillText(spec.nameRu, 0, 0, maxLabelWidth);
      }

      ctx.restore();
    }

    // 9. Слой предварительного распознавания стен (авто + вручную выделенные недостающие)
    if (recognitionProposal) {
      const isDrawingDraft =
        (dragState?.kind === 'proposal-interact' && dragState.isDraggingDraw) ||
        Boolean(proposalDraftStart);

      ctx.save();
      ctx.lineCap = 'round';

      const getLiveProposalEndpoints = (seg: DetectedWallSegment): { start: Point2D; end: Point2D } => {
        if (dragState?.kind === 'proposal-endpoint' && dragState.segmentId === seg.id) {
          return {
            start: dragState.end === 'start' ? dragState.currentPoint : seg.start,
            end: dragState.end === 'end' ? dragState.currentPoint : seg.end,
          };
        }
        return { start: seg.start, end: seg.end };
      };

      for (const seg of activeProposalSegments) {
        const live = getLiveProposalEndpoints(seg);
        const a = sceneToScreen(live.start);
        const b = sceneToScreen(live.end);
        const isSelected = selectedProposalId === seg.id;
        const isDraggingThis =
          dragState?.kind === 'proposal-endpoint' && dragState.segmentId === seg.id;
        const isHoveredProposal =
          tool === 'wall-edit' &&
          !isDrawingDraft &&
          !hoveredEndpoint &&
          !isDraggingThis &&
          hoveredProposalId === seg.id;

        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        if (isSelected || isDraggingThis) {
          // Выделенная или изменяемая стена — синяя с яркими точками концов
          ctx.strokeStyle = '#2563EB';
          ctx.lineWidth = 5.5;
          ctx.setLineDash([]);
          ctx.stroke();
        } else if (isHoveredProposal) {
          // Наведение на стену — подсветка выбора (клик покажет свойства стены)
          ctx.strokeStyle = '#3B82F6';
          ctx.lineWidth = 5;
          ctx.setLineDash([]);
          ctx.stroke();
        } else if (seg.isManual) {
          // Вручную добавленная недостающая стена — изумрудно-зелёная сплошная
          ctx.strokeStyle = '#059669';
          ctx.lineWidth = 4.5;
          ctx.setLineDash([]);
          ctx.stroke();
        } else {
          ctx.strokeStyle = '#EA580C';
          ctx.lineWidth = 4;
          ctx.setLineDash([8, 5]);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Показываем точки концов отрезка в режиме «Правка стен» или для выделенной стены
        if (tool === 'wall-edit' || isSelected || isDraggingThis) {
          const endpoints: Array<{ end: 'start' | 'end'; pt: Point2D }> = [
            { end: 'start', pt: a },
            { end: 'end', pt: b },
          ];
          for (const ep of endpoints) {
            const isEpHovered =
              (hoveredEndpoint?.target === 'proposal' &&
                hoveredEndpoint.id === seg.id &&
                hoveredEndpoint.end === ep.end) ||
              (isDraggingThis && dragState.end === ep.end);

            if (isEpHovered) {
              ctx.beginPath();
              ctx.arc(ep.pt.x, ep.pt.y, 10, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(37, 99, 235, 0.2)';
              ctx.fill();
            }

            ctx.beginPath();
            ctx.arc(ep.pt.x, ep.pt.y, isEpHovered ? 6.5 : isSelected ? 5.5 : 4, 0, Math.PI * 2);
            ctx.fillStyle = '#FFFFFF';
            ctx.fill();
            ctx.lineWidth = isEpHovered ? 2.5 : 2;
            ctx.strokeStyle =
              isEpHovered || isSelected || isDraggingThis
                ? '#2563EB'
                : seg.isManual
                  ? '#059669'
                  : '#EA580C';
            ctx.stroke();
          }
        }

        // Живая подпись длины при перетаскивании точки конца отрезка
        if (isDraggingThis) {
          const segLenScene = distance2D(live.start, live.end);
          if (segLenScene > 1e-3) {
            const label = floor.calibration
              ? formatMeters(segLenScene * floor.calibration.metersPerUnit)
              : `${Math.round(segLenScene)} px`;
            const mx = (a.x + b.x) / 2;
            const my = (a.y + b.y) / 2 - 14;
            ctx.font = '600 11px "JetBrains Mono", monospace';
            const tw = ctx.measureText(label).width + 10;
            ctx.fillStyle = '#2563EB';
            ctx.fillRect(mx - tw / 2, my - 9, tw, 18);
            ctx.fillStyle = '#FFFFFF';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(label, mx, my);
          }
        }
      }

      // Распознанные проёмы: участок стены, где найден проём (дверь — бирюзовый, окно — голубой)
      const proposalOpenings = recognitionProposal.openings ?? [];
      if (proposalOpenings.length > 0) {
        const segById = new Map(activeProposalSegments.map((s) => [s.id, s]));
        const originalById = new Map(recognitionProposal.segments.map((s) => [s.id, s]));
        for (const op of proposalOpenings) {
          const seg = segById.get(op.segmentId);
          if (!seg) continue;
          const live = getLiveProposalEndpoints(seg);
          const lenScene = distance2D(live.start, live.end);
          if (lenScene <= 1e-6) continue;
          // Проём остаётся на своём месте подложки, даже если концы стены сдвинуты
          const ratio = reanchorPositionRatio(originalById.get(op.segmentId) ?? live, live, op.positionRatio);
          if (!(ratio > 0 && ratio < 1)) continue;
          const halfRatio = op.widthPx / 2 / lenScene;
          const t0 = Math.max(0, ratio - halfRatio);
          const t1 = Math.min(1, ratio + halfRatio);
          const p0 = sceneToScreen({
            x: live.start.x + (live.end.x - live.start.x) * t0,
            y: live.start.y + (live.end.y - live.start.y) * t0,
          });
          const p1 = sceneToScreen({
            x: live.start.x + (live.end.x - live.start.x) * t1,
            y: live.start.y + (live.end.y - live.start.y) * t1,
          });
          const color = op.type === 'door' ? '#0E7490' : '#0284C7';
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 7;
          ctx.stroke();
          ctx.strokeStyle = color;
          ctx.lineWidth = 3;
          ctx.setLineDash(op.type === 'window' ? [3, 3] : []);
          ctx.stroke();
          ctx.setLineDash([]);
          for (const p of [p0, p1]) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
            ctx.fillStyle = color;
            ctx.fill();
          }
        }
      }

      // Превью вручную выделяемой недостающей стены (протяжка или 2-й клик)
      const draftStart =
        dragState?.kind === 'proposal-interact' && dragState.isDraggingDraw
          ? dragState.startScene
          : proposalDraftStart;
      const draftEnd =
        dragState?.kind === 'proposal-interact' && dragState.isDraggingDraw
          ? dragState.currentScene
          : proposalDraftStart && cursorScene
            ? cursorScene
            : null;

      if (draftStart && draftEnd) {
        const a = sceneToScreen(draftStart);
        const b = sceneToScreen(draftEnd);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = '#059669';
        ctx.lineWidth = 4;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        for (const ep of [a, b]) {
          ctx.beginPath();
          ctx.arc(ep.x, ep.y, 4.5, 0, Math.PI * 2);
          ctx.fillStyle = '#059669';
          ctx.fill();
          ctx.strokeStyle = '#FFFFFF';
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }

        const segLenScene = distance2D(draftStart, draftEnd);
        if (segLenScene > 1e-3) {
          const label = floor.calibration
            ? formatMeters(segLenScene * floor.calibration.metersPerUnit)
            : `${Math.round(segLenScene)} px`;
          const mx = (a.x + b.x) / 2;
          const my = (a.y + b.y) / 2 - 14;
          ctx.font = '600 11px "JetBrains Mono", monospace';
          const tw = ctx.measureText(label).width + 10;
          ctx.fillStyle = '#059669';
          ctx.fillRect(mx - tw / 2, my - 9, tw, 18);
          ctx.fillStyle = '#FFFFFF';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, mx, my);
        }
      }

      ctx.setLineDash([]);
      ctx.restore();
    }

    // 9b. Подсветка удаляемого элемента или рисуемой стены в обычном режиме «Правка стен»
    if (tool === 'wall-edit' && !recognitionProposal) {
      if (dragState?.kind === 'normal-wall-edit' && dragState.isDraggingDraw) {
        const a = sceneToScreen(dragState.startScene);
        const b = sceneToScreen(dragState.currentScene);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 4;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.restore();
      } else if (wallDraftStart && cursorScene) {
        const a = sceneToScreen(wallDraftStart);
        const b = sceneToScreen(cursorScene);
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = '#2563EB';
        ctx.lineWidth = 4;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.restore();
      } else if (hoveredEditEntity) {
        ctx.save();
        if (hoveredEditEntity.type === 'wall') {
          const w = floor.walls.find((item) => item.id === hoveredEditEntity.id);
          if (w) {
            const a = sceneToScreen(w.start);
            const b = sceneToScreen(w.end);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            ctx.strokeStyle = 'rgba(37, 99, 235, 0.55)';
            ctx.lineWidth = Math.max(8, (w.thicknessMeters / mPerUnit) * camera.scale + 4);
            ctx.stroke();
          }
        } else if (hoveredEditEntity.type === 'object') {
          const obj = floor.objects.find((item) => item.id === hoveredEditEntity.id);
          if (obj) {
            const center = sceneToScreen(obj.position);
            const wPx = metersToScene(obj.widthMeters, floor.calibration) * camera.scale;
            const dPx = metersToScene(obj.depthMeters, floor.calibration) * camera.scale;
            ctx.translate(center.x, center.y);
            ctx.rotate(obj.rotationRadians);
            ctx.strokeStyle = '#2563EB';
            ctx.fillStyle = 'rgba(37, 99, 235, 0.14)';
            ctx.lineWidth = 2.5;
            ctx.fillRect(-wPx / 2 - 2, -dPx / 2 - 2, wPx + 4, dPx + 4);
            ctx.strokeRect(-wPx / 2 - 2, -dPx / 2 - 2, wPx + 4, dPx + 4);
          }
        }
        ctx.restore();
      }
      // Точки концов всех стен в обычном режиме «Правка стен», чтобы их можно было сдвигать
      ctx.save();
      for (const rawWall of floor.walls) {
        const wall = getLiveWall(rawWall);
        const endpoints: Array<{ end: 'start' | 'end'; pt: Point2D }> = [
          { end: 'start', pt: sceneToScreen(wall.start) },
          { end: 'end', pt: sceneToScreen(wall.end) },
        ];
        for (const ep of endpoints) {
          const isEpHovered =
            (hoveredEndpoint?.target === 'wall' &&
              hoveredEndpoint.id === wall.id &&
              hoveredEndpoint.end === ep.end) ||
            (dragState?.kind === 'wall-endpoint' &&
              dragState.wallId === wall.id &&
              dragState.end === ep.end);
          if (isEpHovered) {
            ctx.beginPath();
            ctx.arc(ep.pt.x, ep.pt.y, 10, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(37, 99, 235, 0.2)';
            ctx.fill();
          }
          ctx.beginPath();
          ctx.arc(ep.pt.x, ep.pt.y, isEpHovered ? 6.5 : 4, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.lineWidth = isEpHovered ? 2.5 : 1.8;
          ctx.strokeStyle = isEpHovered ? '#2563EB' : '#475569';
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 10. Ручки редактирования выделенной стены
    if (selection?.type === 'wall') {
      const rawWall = floor.walls.find((w) => w.id === selection.id);
      if (rawWall) {
        const wall = getLiveWall(rawWall);
        for (const pt of [wall.start, wall.end]) {
          const s = sceneToScreen(pt);
          ctx.beginPath();
          ctx.arc(s.x, s.y, 6, 0, Math.PI * 2);
          ctx.fillStyle = '#FFFFFF';
          ctx.fill();
          ctx.lineWidth = 2.2;
          ctx.strokeStyle = '#2563EB';
          ctx.stroke();
        }
      }
    }

    // Вспомогательная отрисовка CAD-разметки отступов окна/двери от стен и стыков
    const drawOpeningOffsetGuides = (
      offsets: OpeningWallOffsets,
      wall: Wall,
      openingWidthMeters: number,
      isValid: boolean,
    ) => {
      const a = sceneToScreen(wall.start);
      const b = sceneToScreen(wall.end);
      const segLenPx = Math.hypot(b.x - a.x, b.y - a.y);
      if (segLenPx < 24) return;

      const ux = (b.x - a.x) / segLenPx;
      const uy = (b.y - a.y) / segLenPx;
      // Перпендикуляр наружу (вверх/влево в зависимости от ориентации стены)
      let nx = -uy;
      let ny = ux;
      if (ny > 0.15) {
        nx = -nx;
        ny = -ny;
      }

      const thickPx = Math.max(8, (wall.thicknessMeters / mPerUnit) * camera.scale);
      const dimOffset = thickPx / 2 + 28;

      const pLeftAnchor = sceneToScreen(offsets.leftAnchorPoint);
      const pOpStart = sceneToScreen(offsets.openingStartPoint);
      const pOpEnd = sceneToScreen(offsets.openingEndPoint);
      const pRightAnchor = sceneToScreen(offsets.rightAnchorPoint);

      const dLeftAnchor = { x: pLeftAnchor.x + nx * dimOffset, y: pLeftAnchor.y + ny * dimOffset };
      const dOpStart = { x: pOpStart.x + nx * dimOffset, y: pOpStart.y + ny * dimOffset };
      const dOpEnd = { x: pOpEnd.x + nx * dimOffset, y: pOpEnd.y + ny * dimOffset };
      const dRightAnchor = { x: pRightAnchor.x + nx * dimOffset, y: pRightAnchor.y + ny * dimOffset };

      const lineColor = isValid ? '#1D4ED8' : '#DC2626';
      const pillBorder = isValid ? '#93C5FD' : '#FCA5A5';
      const pillText = isValid ? '#1E3A8A' : '#991B1B';

      ctx.save();

      // Выносные перпендикулярные линии (witness lines)
      ctx.strokeStyle = isValid ? 'rgba(37, 99, 235, 0.45)' : 'rgba(220, 38, 38, 0.45)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 2]);
      for (const [base, ext] of [
        [pLeftAnchor, dLeftAnchor],
        [pOpStart, dOpStart],
        [pOpEnd, dOpEnd],
        [pRightAnchor, dRightAnchor],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(base.x, base.y);
        ctx.lineTo(ext.x + nx * 4, ext.y + ny * 4);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Точки-ориентиры на стене (углы / T-стыки / соседние проёмы)
      for (const anchorPt of [pLeftAnchor, pRightAnchor]) {
        ctx.beginPath();
        ctx.arc(anchorPt.x, anchorPt.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = lineColor;
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Основная размерная линия
      ctx.strokeStyle = lineColor;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(dLeftAnchor.x, dLeftAnchor.y);
      ctx.lineTo(dRightAnchor.x, dRightAnchor.y);
      ctx.stroke();

      // Архитектурные засечки на размерной линии
      for (const pt of [dLeftAnchor, dOpStart, dOpEnd, dRightAnchor]) {
        ctx.beginPath();
        ctx.moveTo(pt.x - nx * 4 - ux * 3, pt.y - ny * 4 - uy * 3);
        ctx.lineTo(pt.x + nx * 4 + ux * 3, pt.y + ny * 4 + uy * 3);
        ctx.stroke();
      }

      let textAngle = Math.atan2(uy, ux);
      if (textAngle > Math.PI / 2 || textAngle < -Math.PI / 2) {
        textAngle += Math.PI;
      }

      const drawDimBadge = (
        p1: Point2D,
        p2: Point2D,
        label: string,
        emphasized: boolean,
        extraShift = 0,
      ) => {
        const spanPx = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        if (spanPx < 10 && !emphasized) return;
        const mx = (p1.x + p2.x) / 2 + nx * extraShift;
        const my = (p1.y + p2.y) / 2 + ny * extraShift;

        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(textAngle);
        ctx.font = emphasized
          ? '600 11px "JetBrains Mono", monospace'
          : '600 11px "JetBrains Mono", monospace';
        const tw = ctx.measureText(label).width;
        const bw = tw + 10;
        const bh = 18;
        ctx.fillStyle = emphasized ? lineColor : '#FFFFFF';
        ctx.fillRect(-bw / 2, -bh / 2, bw, bh);
        ctx.strokeStyle = emphasized ? lineColor : pillBorder;
        ctx.lineWidth = 1;
        ctx.strokeRect(-bw / 2, -bh / 2, bw, bh);
        ctx.fillStyle = emphasized ? '#FFFFFF' : pillText;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, 0, 0.5);
        ctx.restore();
      };

      const fmtVal = (valM: number) =>
        offsets.isCalibrated ? formatMeters(valM) : `${Math.round(valM / mPerUnit)} px`;

      drawDimBadge(dLeftAnchor, dOpStart, fmtVal(offsets.leftClearanceMeters), false, 11);
      drawDimBadge(dOpStart, dOpEnd, fmtVal(openingWidthMeters), true, 11);
      drawDimBadge(dOpEnd, dRightAnchor, fmtVal(offsets.rightClearanceMeters), false, 11);

      ctx.restore();
    };

    // 10b. Разметка отступов для выделенного окна/двери
    if (selection?.type === 'opening' && !recognitionProposal) {
      const selOp = floor.openings.find((o) => o.id === selection.id);
      const rawWall = selOp ? floor.walls.find((w) => w.id === selOp.wallId) : undefined;
      if (selOp && rawWall) {
        const liveWall = getLiveWall(rawWall);
        const offsets = computeOpeningWallOffsets(
          liveWall,
          selOp.positionRatio,
          selOp.widthMeters,
          floor.walls,
          floor.openings,
          floor.calibration,
          selOp.id,
        );
        if (offsets) {
          drawOpeningOffsetGuides(offsets, liveWall, selOp.widthMeters, true);
        }
      }
    }

    // 11. Предпросмотр рисования новой стены
    if (tool === 'wall' && wallDraftStart && cursorScene) {
      const a = sceneToScreen(wallDraftStart);
      const b = sceneToScreen(cursorScene);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      const lenM = wallLengthMeters({ start: wallDraftStart, end: cursorScene }, floor.calibration);
      const lenLabel =
        lenM !== null
          ? formatMeters(lenM)
          : `${distance2D(wallDraftStart, cursorScene).toFixed(0)} px`;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2 - 14;
      ctx.font = '600 12px "JetBrains Mono", monospace';
      const tw = ctx.measureText(lenLabel).width;
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(mx - tw / 2 - 6, my - 9, tw + 12, 18);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(lenLabel, mx, my);
      ctx.restore();
    }

    // 12. Предпросмотр добавления двери / окна при наведении на стену + живые разметки от стен
    if ((tool === 'door' || tool === 'window') && cursorScene && !recognitionProposal) {
      const hit = findWallHit(cursorScene, 14);
      if (hit) {
        const opWidth = tool === 'door' ? DEFAULT_DOOR_WIDTH_METERS : DEFAULT_WINDOW_WIDTH_METERS;
        const previewT =
          snapEnabled && floor.calibration
            ? snapOpeningRatioToStep(
                hit.wall,
                hit.t,
                opWidth,
                floor.walls,
                floor.openings,
                floor.calibration,
                0.05,
              )
            : hit.t;
        const candidateOp = {
          id: 'preview',
          wallId: hit.wall.id,
          type: tool,
          positionRatio: previewT,
          widthMeters: opWidth,
          heightMeters: tool === 'door' ? DEFAULT_DOOR_HEIGHT_METERS : DEFAULT_WINDOW_HEIGHT_METERS,
          sillHeightMeters: tool === 'door' ? DEFAULT_DOOR_SILL_METERS : DEFAULT_WINDOW_SILL_METERS,
        };
        const check = validateOpening(
          candidateOp,
          hit.wall,
          floor.openings,
          floor.calibration,
        );
        const a = sceneToScreen(hit.wall.start);
        const b = sceneToScreen(hit.wall.end);
        const lenPx = Math.hypot(b.x - a.x, b.y - a.y);
        const wallLenM = wallLengthScene(hit.wall) * mPerUnit;
        const opWidthPx = Math.min(lenPx, (candidateOp.widthMeters / Math.max(0.01, wallLenM)) * lenPx);
        const angle = wallAngleRadians(hit.wall);
        const centerPx = previewT * lenPx;
        const thickPx = Math.max(8, (hit.wall.thicknessMeters / mPerUnit) * camera.scale);

        ctx.save();
        ctx.translate(a.x, a.y);
        ctx.rotate(angle);
        ctx.fillStyle = check.valid ? 'rgba(22, 163, 74, 0.35)' : 'rgba(220, 38, 38, 0.35)';
        ctx.strokeStyle = check.valid ? '#15803D' : '#DC2626';
        ctx.lineWidth = 2;
        ctx.fillRect(centerPx - opWidthPx / 2, -thickPx / 2 - 2, opWidthPx, thickPx + 4);
        ctx.strokeRect(centerPx - opWidthPx / 2, -thickPx / 2 - 2, opWidthPx, thickPx + 4);
        ctx.restore();

        // Отрисовка живых размеров отступов от ближайших углов, перегородок и проёмов
        const offsets = computeOpeningWallOffsets(
          hit.wall,
          previewT,
          opWidth,
          floor.walls,
          floor.openings,
          floor.calibration,
        );
        if (offsets) {
          drawOpeningOffsetGuides(offsets, hit.wall, opWidth, check.valid);
        }
      }
    }

    // 12b. Закреплённые и активный замеры инструмента «Линейка»
    const drawRulerLine = (m: RulerMeasurement, isLive: boolean) => {
      const a = sceneToScreen(m.start);
      const b = sceneToScreen(m.end);
      const dxPx = b.x - a.x;
      const dyPx = b.y - a.y;
      const lenPx = Math.hypot(dxPx, dyPx);
      if (lenPx < 2) return;

      ctx.save();
      const stroke = isLive ? '#0284C7' : '#0F766E';

      // Ортогональные проекции ΔX / ΔY при диагональном замере
      if (Math.abs(dxPx) > 18 && Math.abs(dyPx) > 18) {
        const corner = { x: b.x, y: a.y };
        ctx.strokeStyle = isLive ? 'rgba(2, 132, 199, 0.45)' : 'rgba(15, 118, 110, 0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(corner.x, corner.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.font = '500 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const dxLabel =
          m.dxMeters !== null ? `ΔX ${formatMeters(m.dxMeters)}` : `ΔX ${Math.round(m.dxScene)} px`;
        const dyLabel =
          m.dyMeters !== null ? `ΔY ${formatMeters(m.dyMeters)}` : `ΔY ${Math.round(m.dyScene)} px`;

        const mxX = (a.x + corner.x) / 2;
        const myX = a.y + (dyPx > 0 ? -10 : 10);
        const twX = ctx.measureText(dxLabel).width;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(mxX - twX / 2 - 4, myX - 7, twX + 8, 14);
        ctx.fillStyle = '#475569';
        ctx.fillText(dxLabel, mxX, myX);

        const mxY = b.x + (dxPx > 0 ? 28 : -28);
        const myY = (corner.y + b.y) / 2;
        const twY = ctx.measureText(dyLabel).width;
        ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.fillRect(mxY - twY / 2 - 4, myY - 7, twY + 8, 14);
        ctx.fillStyle = '#475569';
        ctx.fillText(dyLabel, mxY, myY);
      }

      // Главный отрезок линейки
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2;
      ctx.setLineDash(isLive ? [6, 3] : []);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);

      // Концевые маркеры
      for (const pt of [a, b]) {
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = stroke;
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      // Значение длины по центру отрезка
      const label =
        m.distanceMeters !== null
          ? formatMeters(m.distanceMeters)
          : `${Math.round(m.distanceScene)} px`;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      ctx.font = '600 12px "JetBrains Mono", monospace';
      const tw = ctx.measureText(label).width;
      ctx.fillStyle = stroke;
      ctx.fillRect(mx - tw / 2 - 7, my - 10, tw + 14, 20);
      ctx.fillStyle = '#FFFFFF';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, mx, my + 0.5);
      ctx.restore();
    };

    for (const pinned of pinnedMeasurements) {
      // Пересчитываем метрики с актуальной калибровкой (если пользователь перекалибровал план)
      const liveM = computeRulerMeasurement(pinned.id, pinned.start, pinned.end, floor.calibration);
      drawRulerLine(liveM, false);
    }
    if (tool === 'measure' && measureStart && cursorScene) {
      const draftM = computeRulerMeasurement('draft', measureStart, cursorScene, floor.calibration);
      drawRulerLine(draftM, true);
    }

    // 13. Отрезок калибровки
    if (tool === 'calibrate' && calPointA) {
      const a = sceneToScreen(calPointA);
      const second = calPointB ?? cursorScene;
      ctx.save();
      if (second) {
        const b = sceneToScreen(second);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.strokeStyle = '#D97706';
        ctx.lineWidth = 2.5;
        ctx.setLineDash([6, 4]);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.arc(b.x, b.y, 6, 0, Math.PI * 2);
        ctx.fillStyle = '#D97706';
        ctx.fill();
        ctx.strokeStyle = '#FFFFFF';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(a.x, a.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = '#D97706';
      ctx.fill();
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    // 14. Индикатор привязки к конечной точке или оси стены
    if (snapIndicator) {
      const sp = sceneToScreen(snapIndicator);
      ctx.save();
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 8, 0, Math.PI * 2);
      ctx.strokeStyle = tool === 'measure' ? '#0284C7' : '#2563EB';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 3, 0, Math.PI * 2);
      ctx.fillStyle = tool === 'measure' ? '#0284C7' : '#2563EB';
      ctx.fill();
      ctx.restore();
    }

    // 15. Архитектурные координатные линейки по верхнему и левому краям 2D-холста
    ctx.save();
    // Подложка полос линеек
    ctx.fillStyle = '#F1F5F9';
    ctx.fillRect(0, 0, canvasSize.width, RULER_BAR_SIZE);
    ctx.fillRect(0, 0, RULER_BAR_SIZE, canvasSize.height);

    // Границы линеек
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(RULER_BAR_SIZE, RULER_BAR_SIZE + 0.5);
    ctx.lineTo(canvasSize.width, RULER_BAR_SIZE + 0.5);
    ctx.moveTo(RULER_BAR_SIZE + 0.5, RULER_BAR_SIZE);
    ctx.lineTo(RULER_BAR_SIZE + 0.5, canvasSize.height);
    ctx.stroke();

    // Подбираем комфортный шаг делений линейки (в метрах или px)
    const majorStepScene = effectiveSceneStep;
    const minorStepScene = majorStepScene / 5;
    const isCalibrated = Boolean(floor.calibration);

    const fmtRulerTick = (sceneVal: number) => {
      if (isCalibrated) {
        const meters = sceneVal * floor.calibration!.metersPerUnit;
        return Math.abs(meters) < 1e-4 ? '0' : Number(meters.toFixed(1)).toString();
      }
      return Math.round(sceneVal).toString();
    };

    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.fillStyle = '#475569';

    // Верхняя горизонтальная линейка
    ctx.save();
    ctx.beginPath();
    ctx.rect(RULER_BAR_SIZE, 0, canvasSize.width - RULER_BAR_SIZE, RULER_BAR_SIZE);
    ctx.clip();
    const rulerStartX = Math.floor(-camera.offsetX / camera.scale / majorStepScene) * majorStepScene;
    const rulerEndX = (canvasSize.width - camera.offsetX) / camera.scale + majorStepScene;
    ctx.strokeStyle = '#94A3B8';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    for (let x = rulerStartX; x <= rulerEndX; x += majorStepScene) {
      const sx = Math.round(x * camera.scale + camera.offsetX) + 0.5;
      ctx.beginPath();
      ctx.moveTo(sx, RULER_BAR_SIZE);
      ctx.lineTo(sx, RULER_BAR_SIZE - 9);
      ctx.stroke();
      ctx.fillText(fmtRulerTick(x), sx + 3, 2);

      // Мелкие деления
      if (majorStepScene * camera.scale >= 40) {
        for (let k = 1; k < 5; k++) {
          const mx = Math.round((x + k * minorStepScene) * camera.scale + camera.offsetX) + 0.5;
          ctx.beginPath();
          ctx.moveTo(mx, RULER_BAR_SIZE);
          ctx.lineTo(mx, RULER_BAR_SIZE - 4);
          ctx.stroke();
        }
      }
    }
    // Маркер положения курсора на верхней линейке
    if (cursorScene) {
      const cx = cursorScene.x * camera.scale + camera.offsetX;
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, 0);
      ctx.lineTo(cx, RULER_BAR_SIZE);
      ctx.stroke();
    }
    ctx.restore();

    // Левая вертикальная линейка
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER_BAR_SIZE, RULER_BAR_SIZE, canvasSize.height - RULER_BAR_SIZE);
    ctx.clip();
    const rulerStartY = Math.floor(-camera.offsetY / camera.scale / majorStepScene) * majorStepScene;
    const rulerEndY = (canvasSize.height - camera.offsetY) / camera.scale + majorStepScene;
    ctx.strokeStyle = '#94A3B8';
    for (let y = rulerStartY; y <= rulerEndY; y += majorStepScene) {
      const sy = Math.round(y * camera.scale + camera.offsetY) + 0.5;
      ctx.beginPath();
      ctx.moveTo(RULER_BAR_SIZE, sy);
      ctx.lineTo(RULER_BAR_SIZE - 9, sy);
      ctx.stroke();

      ctx.save();
      ctx.translate(3, sy + 3);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(fmtRulerTick(y), 0, 0);
      ctx.restore();

      if (majorStepScene * camera.scale >= 40) {
        for (let k = 1; k < 5; k++) {
          const my = Math.round((y + k * minorStepScene) * camera.scale + camera.offsetY) + 0.5;
          ctx.beginPath();
          ctx.moveTo(RULER_BAR_SIZE, my);
          ctx.lineTo(RULER_BAR_SIZE - 4, my);
          ctx.stroke();
        }
      }
    }
    // Маркер положения курсора на левой линейке
    if (cursorScene) {
      const cy = cursorScene.y * camera.scale + camera.offsetY;
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, cy);
      ctx.lineTo(RULER_BAR_SIZE, cy);
      ctx.stroke();
    }
    ctx.restore();

    // Угловой квадрат единицы измерения (м / px)
    ctx.fillStyle = '#E2E8F0';
    ctx.fillRect(0, 0, RULER_BAR_SIZE, RULER_BAR_SIZE);
    ctx.strokeStyle = '#CBD5E1';
    ctx.strokeRect(0.5, 0.5, RULER_BAR_SIZE - 1, RULER_BAR_SIZE - 1);
    ctx.fillStyle = '#334155';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(isCalibrated ? 'м' : 'px', RULER_BAR_SIZE / 2, RULER_BAR_SIZE / 2 + 0.5);
    ctx.restore();

    ctx.restore();
  }, [
    canvasSize,
    camera,
    floor,
    rooms,
    selection,
    tool,
    snapEnabled,
    showBackground,
    backgroundOpacity,
    bgLoadedTick,
    recognitionProposal,
    activeProposalSegments,
    selectedProposalId,
    hoveredProposalId,
    hoveredEditEntity,
    hoveredEndpoint,
    wallDraftStart,
    proposalDraftStart,
    measureStart,
    pinnedMeasurements,
    cursorScene,
    snapIndicator,
    calPointA,
    calPointB,
    dragState,
    sceneToScreen,
    findWallHit,
  ]);

  const cursorClass =
    tool === 'pan' || spaceHeld
      ? dragState?.kind === 'pan'
        ? 'cursor-grabbing'
        : 'cursor-grab'
      : dragState?.kind === 'proposal-endpoint' || dragState?.kind === 'wall-endpoint'
        ? 'cursor-move'
        : tool === 'wall-edit' && hoveredEndpoint
          ? 'cursor-move'
          : tool === 'select'
            ? 'cursor-default'
            : tool === 'wall-edit' &&
                ((hoveredProposalId && !proposalDraftStart) || (hoveredEditEntity && !wallDraftStart))
              ? 'cursor-pointer'
              : 'cursor-crosshair';

  return (
    <div
      ref={containerRef}
      className="relative flex-1 h-full w-full overflow-hidden bg-[#F8F9FA] select-none"
      data-testid="editor-2d-container"
      data-camera-x={Math.round(camera.offsetX)}
      data-camera-y={Math.round(camera.offsetY)}
      data-camera-scale={camera.scale.toFixed(4)}
    >
      <canvas
        ref={canvasRef}
        data-testid="editor-2d-canvas"
        style={{ width: canvasSize.width, height: canvasSize.height }}
        className={`block ${cursorClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onContextMenu={(e) => {
          if (proposalDraftStart || wallDraftStart) {
            e.preventDefault();
            setProposalDraftStart(null);
            setWallDraftStart(null);
          }
        }}
      />

      {/* Контекстная панель калибровки и линейки (распознавание вынесено в правую панель, чтобы не загораживать чертёж) */}
      <div className="absolute top-8 left-1/2 -translate-x-1/2 z-20 flex flex-col items-center gap-2 max-w-[88%] pointer-events-none">
        {tool === 'calibrate' && !recognitionProposal && (
          <div className="pointer-events-auto bg-white border border-[#FCD34D] shadow-md rounded-lg px-4 py-2.5 flex flex-wrap items-center gap-3">
            <Ruler className="w-4 h-4 text-[#D97706] shrink-0" />
            {!calPointA ? (
              <span className="text-xs text-[#0F172A]">
                Калибровка (шаг 1 из 2): нажмите на первую точку известного отрезка на чертеже.
              </span>
            ) : !calPointB ? (
              <span className="text-xs text-[#0F172A]">
                Калибровка (шаг 2 из 2): нажмите на вторую точку известного отрезка.
              </span>
            ) : (
              <form onSubmit={handleSubmitCalibration} className="flex flex-wrap items-center gap-2.5">
                <label htmlFor="calibrate-distance-input" className="text-xs font-medium text-[#0F172A]">
                  Длина отрезка (м):
                </label>
                <input
                  id="calibrate-distance-input"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={calDistanceInput}
                  onChange={(e) => setCalDistanceInput(e.target.value)}
                  autoFocus
                  className="w-24 px-2 py-1 text-xs font-mono tabular-nums border border-[#CBD5E1] rounded bg-white text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
                />
                <button
                  type="submit"
                  className="px-3 py-1 text-xs font-medium rounded bg-[#D97706] text-white hover:bg-[#B45309] whitespace-nowrap"
                >
                  Применить масштаб
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCalPointA(null);
                    setCalPointB(null);
                    setCalInlineError(null);
                  }}
                  aria-label="Сбросить точки калибровки"
                  className="p-1 text-[#64748B] hover:text-[#0F172A]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
            {calInlineError && (
              <span role="alert" className="w-full text-xs text-[#DC2626] font-medium">
                {calInlineError}
              </span>
            )}
          </div>
        )}

        {(tool === 'measure' || pinnedMeasurements.length > 0) &&
          tool !== 'calibrate' &&
          !recognitionProposal && (
            <div className="pointer-events-auto bg-white border border-[#BAE6FD] shadow-sm rounded-lg px-3.5 py-2 flex items-center gap-3 text-xs text-[#0F172A]">
              <Ruler className="w-3.5 h-3.5 text-[#0284C7] shrink-0" />
              <span>
                {tool === 'measure'
                  ? measureStart
                    ? 'Линейка: укажите вторую точку замера · Shift — выравнивание угла'
                    : 'Линейка: укажите первую точку на стене или углу'
                  : `Закреплено замеров: ${pinnedMeasurements.length}`}
              </span>
              {pinnedMeasurements.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setPinnedMeasurements([]);
                    setMeasureStart(null);
                  }}
                  className="px-2 py-1 text-[11px] font-medium rounded border border-[#CBD5E1] text-[#334155] hover:text-[#DC2626] hover:border-[#FECACA] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Trash2 className="w-3 h-3" />
                  Очистить ({pinnedMeasurements.length})
                </button>
              )}
            </div>
          )}
      </div>

      {/* Подсказка режима рисования стены */}
      {tool === 'wall' && wallDraftStart && (
        <div className="absolute top-8 left-8 z-10 bg-white/95 border border-[#E2E8F0] rounded-md px-3 py-1.5 text-xs text-[#334155]">
          Нажмите для завершения стены · <strong>Shift</strong> — выравнивание угла · <strong>Esc</strong> — завершить цепочку
        </div>
      )}

      {/* Компактная панель управления масштабом просмотра 2D */}
      <div className="absolute bottom-3 right-3 z-10 bg-white border border-[#E2E8F0] rounded-md shadow-sm flex items-center divide-x divide-[#E2E8F0]">
        <button
          type="button"
          onClick={() => zoomBy(1 / 1.25)}
          aria-label="Уменьшить масштаб 2D"
          title="Уменьшить"
          className="p-2 text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <span className="px-2.5 text-xs font-mono tabular-nums text-[#334155] min-w-[54px] text-center">
          {Math.round((camera.scale / (floor.background ? 0.5 : 48)) * 100)}%
        </span>
        <button
          type="button"
          onClick={() => zoomBy(1.25)}
          aria-label="Увеличить масштаб 2D"
          title="Увеличить"
          className="p-2 text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={() => fitToView()}
          aria-label="Показать весь план"
          title="Показать весь план"
          className="p-2 text-[#475569] hover:text-[#0F172A] hover:bg-[#F8FAFC]"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
};
