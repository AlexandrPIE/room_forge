import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BrickWall,
  Camera,
  Check,
  ChevronUp,
  Compass,
  CornerUpLeft,
  CornerUpRight,
  Footprints,
  LogOut,
  Map as MapIcon,
  PackagePlus,
  RotateCcw,
  RotateCw,
  Ruler,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { formatMeters } from '../geometry/math';
import { getCatalogItem } from '../model/catalog';
import type {
  FloorData,
  FloorObject,
  FurnitureKind,
  Point2D,
  RoomPolygon,
  SelectionTarget,
  ToolMode,
  ValidationResult,
} from '../model/types';
import {
  buildFurnitureGroup,
  createFurnitureMaterials,
  disposeFurnitureMaterials,
  type FurnitureMaterials,
} from '../three/furnitureMesh';
import {
  buildFloorSceneGroup,
  createArchitecturalMaterials,
  createFloorTileTexture,
  createStudioSkyTexture,
  disposeArchitecturalMaterials,
  disposeGroupGeometries,
  type ArchitecturalMaterials,
  type FloorBounds3D,
} from '../three/sceneBuilder';
import {
  computeWheelPanDelta,
  floor2DToWorld3D,
  resolveMetersPerUnit,
  snapWorld3DPoint,
  world3DToFloor2D,
} from '../three/sceneCoords';
import {
  WALK_EYE_HEIGHT_METERS,
  WALK_KEY_CODES,
  WALK_MAX_PITCH_RAD,
  buildWalkDoors,
  buildWalkObstacles,
  computeWalkArrows,
  computeWalkAxisAngle,
  computeWalkCeiling,
  computeWalkMinimapSize,
  computeWalkMinimapTransform,
  findWalkRoomIndex,
  glideWalk,
  isWalkInputActive,
  measureWalkRuler,
  minimapToWorld,
  moveWithCollisions,
  pickWalkScaleBar,
  resolveWalkCollisions,
  stepWalk,
  walkBoxCorners,
  walkDirection,
  walkInputFromKeys,
  worldToMinimap,
  yawFromDirection,
  type WalkArrow,
  type WalkBox,
  type WalkDoor,
  type WalkPose,
  type WalkRulerResult,
} from '../three/walkNavigation';

export interface Viewer3DHandle {
  exportPngDataUrl: () => string | null;
  resetCamera: () => void;
}

interface Viewer3DProps {
  floor: FloorData;
  /** Счётчик запросов «показать весь этаж» (после замены всего плана) */
  fitRequest?: number;
  rooms: RoomPolygon[];
  selection: SelectionTarget;
  tool: ToolMode;
  activeCatalogKind: FurnitureKind;
  snapEnabled: boolean;
  recognitionLocked: boolean;
  onSelect: (target: SelectionTarget) => void;
  onAddObject: (
    kind: FurnitureKind,
    position: Point2D,
    rotationRadians?: number,
  ) => { ok: boolean; error?: string };
  onUpdateObjectPosition: (objectId: string, position: Point2D) => ValidationResult;
  onExitPlacement: () => void;
  onStartCalibrate: () => void;
  onRequestExportPng: () => void;
  onNotifyError: (msg: string) => void;
}

type CameraPreset = 'overview' | 'top';

/** Вертикальный угол обзора орбитальной камеры и камеры режима «Прогулка» */
const ORBIT_FOV_DEG = 46;
const WALK_FOV_DEG = 70;
/** Чувствительность осмотра мышью в «Прогулке», рад/px */
const WALK_LOOK_RAD_PER_PX = 0.0045;
/** Шаг от прокрутки колесом/тачпадом в «Прогулке», м/px */
const WALK_WHEEL_METERS_PER_PX = 0.004;
/** Короткое нажатие клавиши или кнопки-стрелки длится не меньше этого времени (заметный шаг), мс */
const WALK_MIN_KEY_HOLD_MS = 130;
/** Наклон диска со стрелками направлений (вид «на полу»), градусы */
const WALK_COMPASS_TILT_DEG = 56;
/** Точка ниже этой высоты считается полом: клик по ней — перейти туда, м */
const WALK_FLOOR_CLICK_MAX_Y = 0.06;
/** Мини-карта «Прогулки»: предельные размеры (по пропорциям плана) и отступ, CSS px */
const WALK_MINIMAP_MAX_WIDTH_PX = 184;
const WALK_MINIMAP_MAX_HEIGHT_PX = 148;
const WALK_MINIMAP_MIN_SIDE_PX = 96;
const WALK_MINIMAP_PADDING_PX = 12;

/** Помещение на мини-карте: контур в мировых метрах и подпись как в сводке этажа */
interface WalkMinimapRoom {
  pts: { x: number; z: number }[];
  label: string;
  areaMetersSq: number | null;
}

/** Состояние режима «Прогулка»: живёт только в просмотрщике, в проект не сохраняется */
interface WalkRuntime {
  active: boolean;
  pose: WalkPose;
  /** Зажатые клавиши движения (физические коды) и кнопки-стрелки панели */
  keys: Set<string>;
  /** Момент нажатия и отложенное отпускание — для минимальной длительности шага */
  keyDownAt: Map<string, number>;
  releaseTimers: Map<string, number>;
  collide: boolean;
  lastTs: number;
  /** Плавный переход по точкам (клик по стрелке или по полу); stalled — кадры без продвижения */
  glide: { points: { x: number; z: number }[]; stalled: number } | null;
  /** Для каких условий посчитаны стрелки направлений и когда */
  arrowsSig: string;
  arrowsTs: number;
  /** Линейка: точки замера и точка под курсором в мировых координатах */
  ruler: {
    active: boolean;
    a: THREE.Vector3 | null;
    b: THREE.Vector3 | null;
    hover: THREE.Vector3 | null;
  };
  /** Орбитальная камера до входа в прогулку — возвращается при выходе */
  savedPosition: THREE.Vector3 | null;
  savedTarget: THREE.Vector3 | null;
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable ||
    Boolean(el.closest?.('[role="dialog"]'))
  );
}

// Предварительно выделенные математические объекты (исключаем GC при pointer/wheel событиях)
const _raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2();
const _groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
const _hitPt = new THREE.Vector3();
const _right = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _panDelta = new THREE.Vector3();
const _camOffset = new THREE.Vector3();
const _projPt = new THREE.Vector3();

/** Текстура потолка «Прогулки»: светлые плиты 0.6 × 0.6 м с тонкими швами */
function createCeilingTileTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ECE9E2';
    ctx.fillRect(0, 0, 64, 64);
    ctx.strokeStyle = '#D3CEC4';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Программный WebGL (SwiftShader, llvmpipe): без бесконечного рендера и backdrop-filter поверх холста */
export function detectSoftwareWebGL(): boolean {
  try {
    const probeCanvas = document.createElement('canvas');
    const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function findEntityByType(
  obj: THREE.Object3D | null,
  entityType: 'object' | 'wall',
): string | null {
  let curr: THREE.Object3D | null = obj;
  while (curr) {
    if (curr.userData?.entityType === entityType && typeof curr.userData.entityId === 'string') {
      return curr.userData.entityId;
    }
    curr = curr.parent;
  }
  return null;
}

export const Viewer3D = forwardRef<Viewer3DHandle, Viewer3DProps>(
  (
    {
      floor,
      fitRequest = 0,
      rooms,
      selection,
      tool,
      activeCatalogKind,
      snapEnabled,
      recognitionLocked,
      onSelect,
      onAddObject,
      onUpdateObjectPosition,
      onExitPlacement,
      onStartCalibrate,
      onRequestExportPng,
      onNotifyError,
    },
    ref,
  ) => {
    const containerRef = useRef<HTMLDivElement>(null);
    const mountRef = useRef<HTMLDivElement>(null);
    const [webglError, setWebglError] = useState<string | null>(null);
    const [activePreset, setActivePreset] = useState<CameraPreset>('overview');
    const [placementRotation, setPlacementRotation] = useState<number>(0);
    const [walkMode, setWalkMode] = useState<boolean>(false);
    const [walkCollide, setWalkCollide] = useState<boolean>(true);
    const [walkArrows, setWalkArrows] = useState<WalkArrow[]>([]);
    const [walkRulerOn, setWalkRulerOn] = useState<boolean>(false);
    const [walkRulerInfo, setWalkRulerInfo] = useState<{
      stage: 'a' | 'b' | 'done';
      result: WalkRulerResult | null;
    }>({ stage: 'a', result: null });

    const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
    const sceneRef = useRef<THREE.Scene | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const controlsRef = useRef<OrbitControls | null>(null);
    const archMatsRef = useRef<ArchitecturalMaterials | null>(null);
    const furnMatsRef = useRef<FurnitureMaterials | null>(null);
    const floorGroupRef = useRef<THREE.Group | null>(null);
    const furnitureGroupsRef = useRef<THREE.Group[]>([]);
    const wallGroupsRef = useRef<THREE.Group[]>([]);
    const ghostGroupRef = useRef<THREE.Group | null>(null);
    const ghostMatRef = useRef<THREE.MeshStandardMaterial | null>(null);
    const ghostRingMatRef = useRef<THREE.MeshBasicMaterial | null>(null);

    const boundsRef = useRef<FloorBounds3D>({
      centerX: 0,
      centerZ: 0,
      width: 12,
      depth: 10,
      maxHeight: 3,
    });
    const isSoftwareGlRef = useRef<boolean>(false);
    const requestRenderRef = useRef<() => void>(() => {});
    const initializedCameraRef = useRef<boolean>(false);
    const userInteractedRef = useRef<boolean>(false);
    const activePresetRef = useRef<CameraPreset>('overview');
    const placementRotationRef = useRef<number>(0);

    // Режим «Прогулка» (вид от первого лица)
    const walkRef = useRef<WalkRuntime>({
      active: false,
      pose: { x: 0, z: 0, yaw: 0, pitch: 0 },
      keys: new Set<string>(),
      keyDownAt: new Map<string, number>(),
      releaseTimers: new Map<string, number>(),
      collide: true,
      lastTs: 0,
      glide: null,
      arrowsSig: '',
      arrowsTs: 0,
      ruler: { active: false, a: null, b: null, hover: null },
      savedPosition: null,
      savedTarget: null,
    });
    const walkBoxesRef = useRef<WalkBox[]>([]);
    const walkDoorsRef = useRef<WalkDoor[]>([]);
    const walkAxisRef = useRef<number>(0);
    const walkSceneVersionRef = useRef<number>(0);
    const sceneScaleRef = useRef<number>(1);
    const prevFloorRef = useRef<FloorData | null>(null);
    const minimapRef = useRef<HTMLCanvasElement>(null);
    const minimapRoomLabelRef = useRef<HTMLSpanElement>(null);
    const minimapRoomAreaRef = useRef<HTMLSpanElement>(null);
    const minimapRoomIdxRef = useRef<number | null>(null);
    const walkRoomsRef = useRef<WalkMinimapRoom[]>([]);
    const floorCalibratedRef = useRef<boolean>(true);
    const compassDiscRef = useRef<HTMLDivElement>(null);
    const rulerLabelRef = useRef<HTMLDivElement>(null);
    // Объекты сцены «Прогулки»: потолок, метка на полу под курсором, линейка
    const ceilingRef = useRef<THREE.Mesh | null>(null);
    const ceilingMatRef = useRef<THREE.MeshBasicMaterial | null>(null);
    const floorCursorRef = useRef<THREE.Mesh | null>(null);
    const rulerPartsRef = useRef<{
      group: THREE.Group;
      line: THREE.Line;
      dotA: THREE.Mesh;
      dotB: THREE.Mesh;
      dotHover: THREE.Mesh;
    } | null>(null);

    // Актуальные пропсы в ref, чтобы DOM-слушатели внутри mount-эффекта не пересоздавали WebGL
    const latestPropsRef = useRef({
      floor,
      selection,
      tool,
      activeCatalogKind,
      snapEnabled,
      recognitionLocked,
      onSelect,
      onAddObject,
      onUpdateObjectPosition,
      onExitPlacement,
      onNotifyError,
    });
    latestPropsRef.current = {
      floor,
      selection,
      tool,
      activeCatalogKind,
      snapEnabled,
      recognitionLocked,
      onSelect,
      onAddObject,
      onUpdateObjectPosition,
      onExitPlacement,
      onNotifyError,
    };

    const isPlacingIn3D = tool === 'object' && !recognitionLocked;

    /** Ставит камеру в положение наблюдателя «Прогулки» (высота глаз, поворот и наклон взгляда) */
    const applyWalkCamera = useCallback(() => {
      const camera = cameraRef.current;
      if (!camera) return;
      const { pose } = walkRef.current;
      camera.rotation.order = 'YXZ';
      camera.position.set(pose.x, WALK_EYE_HEIGHT_METERS, pose.z);
      camera.rotation.set(pose.pitch, pose.yaw, 0);
    }, []);

    /** Размер мини-карты под пропорции плана и преобразование мир -> пиксели карты */
    const getWalkMinimapLayout = useCallback(() => {
      const size = computeWalkMinimapSize(
        boundsRef.current,
        WALK_MINIMAP_MAX_WIDTH_PX,
        WALK_MINIMAP_MAX_HEIGHT_PX,
        WALK_MINIMAP_MIN_SIDE_PX,
      );
      return { ...size, t: computeWalkMinimapTransform(boundsRef.current, size, WALK_MINIMAP_PADDING_PX) };
    }, []);

    /** Мини-карта «Прогулки»: помещения, стены, двери, предметы, положение и направление взгляда */
    const drawWalkMinimap = useCallback(() => {
      const canvas = minimapRef.current;
      if (!canvas) return;
      const { width: w, height: h, t } = getWalkMinimapLayout();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pw = Math.round(w * dpr);
      const ph = Math.round(h * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
        canvas.style.width = `${w}px`;
        canvas.style.height = `${h}px`;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      // Фон: мягкий градиент и точечная сетка с шагом 0.5–10 м
      const bg = ctx.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#1A2840');
      bg.addColorStop(1, '#111C30');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);
      const gridStep = [0.5, 1, 2, 5, 10].find((m) => m * t.scale >= 9) ?? 10;
      const gridPx = gridStep * t.scale;
      const gx0 = ((t.originX % gridPx) + gridPx) % gridPx;
      const gy0 = ((t.originY % gridPx) + gridPx) % gridPx;
      ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
      for (let gx = gx0; gx < w; gx += gridPx) {
        for (let gy = gy0; gy < h; gy += gridPx) {
          ctx.fillRect(gx - 0.5, gy - 0.5, 1, 1);
        }
      }

      const tracePoly = (pts: { x: number; z: number }[]) => {
        ctx.beginPath();
        pts.forEach((c, i) => {
          const p = worldToMinimap(t, c.x, c.z);
          if (i === 0) ctx.moveTo(p.px, p.py);
          else ctx.lineTo(p.px, p.py);
        });
        ctx.closePath();
      };

      // Помещения: текущее подсвечено
      const { pose } = walkRef.current;
      const rooms = walkRoomsRef.current;
      const roomIdx = findWalkRoomIndex(
        rooms.map((r) => r.pts),
        pose.x,
        pose.z,
      );
      rooms.forEach((room, i) => {
        tracePoly(room.pts);
        ctx.fillStyle = i === roomIdx ? 'rgba(59, 130, 246, 0.26)' : 'rgba(148, 163, 184, 0.09)';
        ctx.fill();
      });

      // Предметы и стены
      ctx.lineJoin = 'round';
      for (const box of walkBoxesRef.current) {
        if (box.kind !== 'object') continue;
        tracePoly(walkBoxCorners(box));
        ctx.fillStyle = 'rgba(148, 163, 184, 0.42)';
        ctx.fill();
      }
      ctx.fillStyle = '#E2E8F0';
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      for (const box of walkBoxesRef.current) {
        if (box.kind !== 'wall') continue;
        tracePoly(walkBoxCorners(box));
        ctx.fill();
        // Обводка, чтобы тонкие стены большого плана не исчезали
        ctx.stroke();
      }

      // Двери — жёлтые, как стрелки-переходы в прогулке
      ctx.strokeStyle = '#FBBF24';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      for (const door of walkDoorsRef.current) {
        const half = door.width / 2;
        const a = worldToMinimap(t, door.x - door.nz * half, door.z + door.nx * half);
        const b = worldToMinimap(t, door.x + door.nz * half, door.z - door.nx * half);
        ctx.beginPath();
        ctx.moveTo(a.px, a.py);
        ctx.lineTo(b.px, b.py);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';

      // Наблюдатель: конус взгляда с градиентом и точка с белой обводкой
      const me = worldToMinimap(t, pose.x, pose.z);
      const cx = Math.max(6, Math.min(w - 6, me.px));
      const cy = Math.max(6, Math.min(h - 6, me.py));
      const dir = walkDirection(pose.yaw);
      const heading = Math.atan2(dir.z, dir.x);
      const coneR = 34;
      const cone = ctx.createRadialGradient(cx, cy, 2, cx, cy, coneR);
      cone.addColorStop(0, 'rgba(96, 165, 250, 0.62)');
      cone.addColorStop(1, 'rgba(96, 165, 250, 0)');
      ctx.fillStyle = cone;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, coneR, heading - 0.6, heading + 0.6);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(59, 130, 246, 0.28)';
      ctx.beginPath();
      ctx.arc(cx, cy, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#3B82F6';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Масштабная линейка; на некалиброванном плане размер условный
      const bar = pickWalkScaleBar(t.scale, 40);
      const bx = 8;
      const by = h - 8;
      ctx.strokeStyle = 'rgba(226, 232, 240, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(bx, by - 3);
      ctx.lineTo(bx, by);
      ctx.lineTo(bx + bar.px, by);
      ctx.lineTo(bx + bar.px, by - 3);
      ctx.stroke();
      ctx.font = '600 9px "IBM Plex Mono", ui-monospace, monospace';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(226, 232, 240, 0.9)';
      const barText = `${String(bar.meters).replace('.', ',')} м${floorCalibratedRef.current ? '' : ' (усл.)'}`;
      ctx.fillText(barText, bx + bar.px + 4, by - 1.5);

      // Подпись помещения в заголовке карточки — только при смене
      if (minimapRoomIdxRef.current !== roomIdx) {
        minimapRoomIdxRef.current = roomIdx;
        const room = roomIdx >= 0 ? rooms[roomIdx] : null;
        if (minimapRoomLabelRef.current) {
          minimapRoomLabelRef.current.textContent = room ? room.label : rooms.length ? 'Вне помещений' : 'План этажа';
        }
        if (minimapRoomAreaRef.current) {
          minimapRoomAreaRef.current.textContent =
            room && room.areaMetersSq !== null ? `≈ ${room.areaMetersSq.toFixed(1)} м²` : '';
        }
      }
    }, [getWalkMinimapLayout]);

    /** Стрелки направлений: пересчёт при смене места, препятствий или режима «Сквозь стены» */
    const refreshWalkArrows = useCallback((force: boolean) => {
      const walk = walkRef.current;
      if (!walk.active) return;
      const now = performance.now();
      if (!force && now - walk.arrowsTs < 120) return;
      const sig = `${walk.pose.x.toFixed(2)}:${walk.pose.z.toFixed(2)}:${walk.collide}:${walkSceneVersionRef.current}`;
      if (sig === walk.arrowsSig) return;
      walk.arrowsSig = sig;
      walk.arrowsTs = now;
      setWalkArrows(
        computeWalkArrows(
          walk.pose,
          walk.collide ? walkBoxesRef.current : null,
          walkDoorsRef.current,
          walkAxisRef.current,
        ),
      );
    }, []);

    /** Линия, точки и подпись линейки по текущему состоянию замера */
    const syncRulerMeshes = useCallback(() => {
      const parts = rulerPartsRef.current;
      if (!parts) return;
      const { a, b, hover, active } = walkRef.current.ruler;
      const end = b ?? (a ? hover : null);
      parts.group.visible = active;
      parts.dotA.visible = Boolean(a);
      if (a) parts.dotA.position.copy(a);
      parts.dotB.visible = Boolean(b);
      if (b) parts.dotB.position.copy(b);
      parts.dotHover.visible = Boolean(hover) && !b;
      if (hover) parts.dotHover.position.copy(hover);
      parts.line.visible = Boolean(a && end);
      if (a && end) {
        const pos = parts.line.geometry.getAttribute('position') as THREE.BufferAttribute;
        pos.setXYZ(0, a.x, a.y, a.z);
        pos.setXYZ(1, end.x, end.y, end.z);
        pos.needsUpdate = true;
        parts.line.geometry.computeBoundingSphere();
      }
    }, []);

    /** HTML-слой «Прогулки» на кадр: поворот диска стрелок и подпись линейки у середины отрезка */
    const syncWalkOverlays = useCallback(() => {
      const walk = walkRef.current;
      const disc = compassDiscRef.current;
      if (disc) {
        disc.style.transform = `rotateX(${WALK_COMPASS_TILT_DEG}deg) rotateZ(${walk.pose.yaw}rad)`;
      }
      const label = rulerLabelRef.current;
      const camera = cameraRef.current;
      const renderer = rendererRef.current;
      if (!label || !camera || !renderer) return;
      const { a, b, hover, active } = walk.ruler;
      const end = b ?? (a ? hover : null);
      if (!active || !a || !end) {
        label.style.display = 'none';
        return;
      }
      camera.updateMatrixWorld();
      _projPt.copy(a).add(end).multiplyScalar(0.5).project(camera);
      if (_projPt.z < -1 || _projPt.z > 1) {
        label.style.display = 'none';
        return;
      }
      const w = renderer.domElement.clientWidth;
      const h = renderer.domElement.clientHeight;
      label.style.display = 'block';
      label.style.left = `${((_projPt.x * 0.5 + 0.5) * w).toFixed(1)}px`;
      label.style.top = `${((-_projPt.y * 0.5 + 0.5) * h).toFixed(1)}px`;
      const text = formatMeters(a.distanceTo(end));
      // Без калибровки размеры сцены условные — помечаем это прямо в подписи
      label.textContent = latestPropsRef.current.floor.calibration ? text : `≈ ${text} (усл.)`;
    }, []);

    /** Включает или выключает линейку «Прогулки»; замер при этом сбрасывается */
    const setWalkRuler = useCallback(
      (on: boolean) => {
        const walk = walkRef.current;
        walk.ruler = { active: on && walk.active, a: null, b: null, hover: null };
        if (floorCursorRef.current) floorCursorRef.current.visible = false;
        syncRulerMeshes();
        setWalkRulerOn(walk.ruler.active);
        setWalkRulerInfo({ stage: 'a', result: null });
        requestRenderRef.current();
      },
      [syncRulerMeshes],
    );

    /** Клик линейкой по точке сцены: первая точка, затем вторая; третий клик начинает новый замер */
    const placeRulerPoint = useCallback(
      (point: THREE.Vector3) => {
        const ruler = walkRef.current.ruler;
        if (!ruler.active) return;
        if (!ruler.a || ruler.b) {
          ruler.a = point.clone();
          ruler.b = null;
          setWalkRulerInfo({ stage: 'b', result: null });
        } else {
          ruler.b = point.clone();
          setWalkRulerInfo({ stage: 'done', result: measureWalkRuler(ruler.a, ruler.b) });
        }
        syncRulerMeshes();
        requestRenderRef.current();
      },
      [syncRulerMeshes],
    );

    /** Плавный переход наблюдателя по точкам (клик по стрелке направления или по полу) */
    const startWalkGlide = useCallback((points: { x: number; z: number }[]) => {
      const walk = walkRef.current;
      if (!walk.active || points.length === 0) return;
      walk.glide = { points: points.map((p) => ({ x: p.x, z: p.z })), stalled: 0 };
      walk.lastTs = 0;
      if (floorCursorRef.current) floorCursorRef.current.visible = false;
      requestRenderRef.current();
    }, []);

    const clearWalkKeys = useCallback(() => {
      const walk = walkRef.current;
      for (const timer of walk.releaseTimers.values()) window.clearTimeout(timer);
      walk.releaseTimers.clear();
      walk.keyDownAt.clear();
      walk.keys.clear();
      walk.lastTs = 0;
    }, []);

    /** Выход из «Прогулки»: орбитальная камера снова активна, при restoreView — на прежнем месте */
    const exitWalk = useCallback((restoreView: boolean) => {
      const walk = walkRef.current;
      if (!walk.active) return;
      walk.active = false;
      clearWalkKeys();
      walk.glide = null;
      walk.arrowsSig = '';
      walk.ruler = { active: false, a: null, b: null, hover: null };
      syncRulerMeshes();
      // Потолок нужен только изнутри: в орбитальном виде он закрыл бы план
      if (ceilingRef.current) ceilingRef.current.visible = false;
      if (floorCursorRef.current) floorCursorRef.current.visible = false;
      setWalkArrows([]);
      setWalkRulerOn(false);
      setWalkRulerInfo({ stage: 'a', result: null });
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      if (camera && controls) {
        camera.fov = ORBIT_FOV_DEG;
        camera.updateProjectionMatrix();
        controls.enabled = true;
        if (restoreView && walk.savedPosition && walk.savedTarget) {
          camera.position.copy(walk.savedPosition);
          controls.target.copy(walk.savedTarget);
        }
        controls.update();
      }
      walk.savedPosition = null;
      walk.savedTarget = null;
      setWalkMode(false);
      requestRenderRef.current();
    }, [clearWalkKeys, syncRulerMeshes]);

    /** Вход в «Прогулку»: наблюдатель встаёт на пол в точке, на которую смотрит камера */
    const enterWalk = useCallback(() => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      const walk = walkRef.current;
      if (!camera || !controls || walk.active) return;

      walk.savedPosition = camera.position.clone();
      walk.savedTarget = controls.target.clone();

      camera.updateMatrixWorld();
      camera.getWorldDirection(_forward);
      _forward.y = 0;
      if (_forward.lengthSq() < 1e-4) {
        // Вид строго сверху: «вперёд» — это верх экрана
        _forward.setFromMatrixColumn(camera.matrixWorld, 1);
        _forward.y = 0;
      }
      const yaw = _forward.lengthSq() < 1e-6 ? 0 : yawFromDirection(_forward.x, _forward.z);

      // Камера уже опущена к уровню глаз — остаёмся на её месте
      const fromEyeLevel = camera.position.y <= 2.5;
      const startX = fromEyeLevel ? camera.position.x : controls.target.x;
      const startZ = fromEyeLevel ? camera.position.z : controls.target.z;
      const start = walk.collide
        ? resolveWalkCollisions(startX, startZ, walkBoxesRef.current)
        : { x: startX, z: startZ };

      walk.pose = { x: start.x, z: start.z, yaw, pitch: 0 };
      clearWalkKeys();
      walk.glide = null;
      walk.arrowsSig = '';
      walk.active = true;
      if (ceilingRef.current) ceilingRef.current.visible = true;
      controls.enabled = false;
      camera.fov = WALK_FOV_DEG;
      camera.updateProjectionMatrix();
      userInteractedRef.current = true;
      applyWalkCamera();
      refreshWalkArrows(true);
      setWalkMode(true);
      requestRenderRef.current();
    }, [applyWalkCamera, clearWalkKeys, refreshWalkArrows]);

    /** Мгновенный переход наблюдателя в точку плана (клик по мини-карте) */
    const teleportWalker = useCallback((x: number, z: number) => {
      const walk = walkRef.current;
      if (!walk.active) return;
      walk.glide = null;
      const p = walk.collide ? resolveWalkCollisions(x, z, walkBoxesRef.current) : { x, z };
      walk.pose = { ...walk.pose, x: p.x, z: p.z };
      requestRenderRef.current();
    }, []);

    /** Нажатие клавиши движения или кнопки-стрелки на панели: движение, пока она удерживается */
    const pressWalkKey = useCallback((code: string) => {
      const walk = walkRef.current;
      if (!walk.active) return;
      const pending = walk.releaseTimers.get(code);
      if (pending !== undefined) {
        window.clearTimeout(pending);
        walk.releaseTimers.delete(code);
      }
      if (walk.keys.has(code)) return;
      // Движение начинается с нуля: время простоя не превращается в рывок первого кадра
      if (!isWalkInputActive(walkInputFromKeys(walk.keys))) walk.lastTs = 0;
      walk.keys.add(code);
      walk.keyDownAt.set(code, performance.now());
      requestRenderRef.current();
    }, []);

    /** Отпускание: короткое нажатие дотягивается до WALK_MIN_KEY_HOLD_MS, чтобы шаг был заметен */
    const releaseWalkKey = useCallback((code: string) => {
      const walk = walkRef.current;
      if (!walk.keys.has(code) || walk.releaseTimers.has(code)) return;
      const held = performance.now() - (walk.keyDownAt.get(code) ?? 0);
      const finish = () => {
        walk.releaseTimers.delete(code);
        walk.keyDownAt.delete(code);
        walk.keys.delete(code);
      };
      if (held >= WALK_MIN_KEY_HOLD_MS) finish();
      else walk.releaseTimers.set(code, window.setTimeout(finish, WALK_MIN_KEY_HOLD_MS - held));
    }, []);

    const toggleWalkCollide = useCallback(() => {
      const walk = walkRef.current;
      walk.collide = !walk.collide;
      setWalkCollide(walk.collide);
      if (walk.active && walk.collide) {
        const p = resolveWalkCollisions(walk.pose.x, walk.pose.z, walkBoxesRef.current);
        walk.pose = { ...walk.pose, x: p.x, z: p.z };
      }
      requestRenderRef.current();
    }, []);

    const applyCameraPreset = useCallback((preset: CameraPreset) => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      if (!camera || !controls) return;
      // Пресет орбитальной камеры завершает «Прогулку» (например, после замены всего плана)
      exitWalk(false);
      const b = boundsRef.current;
      const span = Math.max(b.width, b.depth, 6);
      // Компенсация горизонтального FOV на узких вертикальных панелях (например, в режиме 2D + 3D)
      const aspectBoost = camera.aspect < 0.72 ? 1.5 : camera.aspect < 0.95 ? 1.25 : 1.0;

      if (preset === 'overview') {
        camera.position.set(
          span * 0.86 * aspectBoost,
          Math.max(8, span * 0.82 * aspectBoost),
          span * 1.02 * aspectBoost,
        );
        controls.target.set(0, Math.min(1.0, b.maxHeight * 0.3), 0);
      } else {
        camera.position.set(0, Math.max(12, span * 1.4 * aspectBoost), 0.01);
        controls.target.set(0, 0, 0);
      }
      controls.update();
      activePresetRef.current = preset;
      setActivePreset(preset);
      requestRenderRef.current();
    }, [exitWalk]);

    const zoomCameraBy = useCallback((distanceFactor: number) => {
      const camera = cameraRef.current;
      const controls = controlsRef.current;
      if (!camera || !controls) return;
      userInteractedRef.current = true;
      _camOffset.copy(camera.position).sub(controls.target);
      const currentDist = _camOffset.length();
      if (currentDist < 1e-4) return;
      const nextDist = THREE.MathUtils.clamp(
        currentDist * distanceFactor,
        controls.minDistance,
        controls.maxDistance,
      );
      _camOffset.setLength(nextDist);
      camera.position.copy(controls.target).add(_camOffset);
      controls.update();
      requestRenderRef.current();
    }, []);

    const rotatePlacementPreview = useCallback((deltaRad: number) => {
      setPlacementRotation((prev) => {
        const next = (prev + deltaRad + Math.PI * 2) % (Math.PI * 2);
        placementRotationRef.current = next;
        if (ghostGroupRef.current) {
          ghostGroupRef.current.rotation.y = -next;
          requestRenderRef.current();
        }
        return next;
      });
    }, []);

    // Инициализация WebGLRenderer и сцены один раз при монтировании
    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      const isSoftwareGl = detectSoftwareWebGL();
      isSoftwareGlRef.current = isSoftwareGl;

      let renderer: THREE.WebGLRenderer;
      try {
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: true,
        });
      } catch {
        setWebglError(
          'WebGL недоступен в текущем браузере. Проверьте аппаратное ускорение для 3D-просмотра.',
        );
        return;
      }

      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.02;
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
      renderer.shadowMap.enabled = !isSoftwareGl;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;

      let lastW = Math.max(100, Math.round(container.clientWidth));
      let lastH = Math.max(100, Math.round(container.clientHeight));
      renderer.setSize(lastW, lastH, false);
      renderer.domElement.style.display = 'block';
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      renderer.domElement.setAttribute('data-testid', 'viewer-3d-canvas');
      container.innerHTML = '';
      container.appendChild(renderer.domElement);

      const scene = new THREE.Scene();
      const skyTex = createStudioSkyTexture();
      scene.background = skyTex;
      scene.fog = new THREE.Fog(0x3a4a5e, 46, 138);

      // Студийное окружение для реалистичных PBR-отражений на металле и стекле
      const pmrem = new THREE.PMREMGenerator(renderer);
      const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
      scene.environment = envTarget.texture;
      pmrem.dispose();

      // Трёхточечная архитектурная схема света (тёплый ключевой + холодный небесный заполняющий)
      const hemiLight = new THREE.HemisphereLight(0xe2eeff, 0x334155, 0.78);
      scene.add(hemiLight);

      const keyLight = new THREE.DirectionalLight(0xfff4e0, 1.32);
      keyLight.position.set(16, 24, 14);
      keyLight.castShadow = !isSoftwareGl;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 2;
      keyLight.shadow.camera.far = 70;
      keyLight.shadow.camera.left = -22;
      keyLight.shadow.camera.right = 22;
      keyLight.shadow.camera.top = 22;
      keyLight.shadow.camera.bottom = -22;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.42);
      rimLight.position.set(-14, 10, -16);
      scene.add(rimLight);

      const camera = new THREE.PerspectiveCamera(ORBIT_FOV_DEG, lastW / lastH, 0.1, 240);
      camera.position.set(11, 10, 12);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.08;
      // Приближение — только с кнопок масштаба, тачпад управляет перемещением
      controls.enableZoom = false;
      controls.maxPolarAngle = Math.PI * 0.495;
      controls.minDistance = 1.2;
      controls.maxDistance = 95;
      controls.target.set(0, 1, 0);

      const floorTex = createFloorTileTexture(renderer.capabilities.getMaxAnisotropy());
      const archMats = createArchitecturalMaterials(isSoftwareGl, floorTex);
      const furnMats = createFurnitureMaterials(isSoftwareGl);

      const ghostMat = new THREE.MeshStandardMaterial({
        color: 0x2563eb,
        roughness: 0.45,
        metalness: 0.1,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      const ghostRingMat = new THREE.MeshBasicMaterial({
        color: 0x1d4ed8,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });

      rendererRef.current = renderer;
      sceneRef.current = scene;
      cameraRef.current = camera;
      controlsRef.current = controls;
      archMatsRef.current = archMats;
      furnMatsRef.current = furnMats;
      ghostMatRef.current = ghostMat;
      ghostRingMatRef.current = ghostRingMat;

      // «Прогулка»: потолок (сам меш пересобирается вместе с этажом), метка на полу, линейка
      const ceilingTex = createCeilingTileTexture();
      ceilingTex.anisotropy = Math.min(8, Math.max(1, renderer.capabilities.getMaxAnisotropy()));
      const ceilingMat = new THREE.MeshBasicMaterial({ color: 0xffffff, map: ceilingTex });
      ceilingMatRef.current = ceilingMat;

      // Синее кольцо заметно и на светлом покрытии, и на плитке пола
      const floorCursorMat = new THREE.MeshBasicMaterial({
        color: 0x2563eb,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
      });
      const floorCursor = new THREE.Mesh(new THREE.RingGeometry(0.17, 0.25, 40), floorCursorMat);
      floorCursor.rotation.x = -Math.PI / 2;
      floorCursor.position.y = 0.02;
      floorCursor.renderOrder = 4;
      floorCursor.visible = false;
      scene.add(floorCursor);
      floorCursorRef.current = floorCursor;

      // Линейка рисуется поверх сцены (depthTest: false), чтобы отрезок не прятался за стеной
      const rulerLineMat = new THREE.LineBasicMaterial({
        color: 0xf59e0b,
        depthTest: false,
        transparent: true,
      });
      const rulerDotMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        depthTest: false,
        transparent: true,
      });
      const rulerHoverMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        depthTest: false,
        transparent: true,
        opacity: 0.9,
      });
      const rulerDotGeo = new THREE.SphereGeometry(0.045, 16, 12);
      const rulerLineGeo = new THREE.BufferGeometry();
      rulerLineGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
      const rulerLine = new THREE.Line(rulerLineGeo, rulerLineMat);
      rulerLine.frustumCulled = false;
      const rulerDotA = new THREE.Mesh(rulerDotGeo, rulerDotMat);
      const rulerDotB = new THREE.Mesh(rulerDotGeo, rulerDotMat);
      const rulerDotHover = new THREE.Mesh(rulerDotGeo, rulerHoverMat);
      rulerDotHover.scale.setScalar(0.7);
      const rulerGroup = new THREE.Group();
      rulerGroup.add(rulerLine, rulerDotA, rulerDotB, rulerDotHover);
      rulerGroup.renderOrder = 10;
      rulerGroup.traverse((child) => {
        child.renderOrder = 10;
      });
      rulerGroup.visible = false;
      scene.add(rulerGroup);
      rulerPartsRef.current = {
        group: rulerGroup,
        line: rulerLine,
        dotA: rulerDotA,
        dotB: rulerDotB,
        dotHover: rulerDotHover,
      };

      // On-demand рендеринг с software-WebGL pacing (afterDraw)
      let rafId = 0;
      let timerId = 0;
      let renderBusy = false;
      let renderDirty = false;
      let disposed = false;

      function afterDraw(cb: () => void) {
        if (disposed) return;
        const gl = renderer.getContext() as WebGL2RenderingContext;
        if (typeof gl.fenceSync !== 'function') {
          timerId = window.setTimeout(cb, 60);
          return;
        }
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (!sync) {
          timerId = window.setTimeout(cb, 60);
          return;
        }
        gl.flush();
        let polls = 0;
        const poll = () => {
          if (disposed) {
            gl.deleteSync(sync);
            return;
          }
          polls += 1;
          const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED && polls < 30) {
            timerId = window.setTimeout(poll, 5);
          } else {
            gl.deleteSync(sync);
            timerId = window.setTimeout(cb, 45);
          }
        };
        timerId = window.setTimeout(poll, 5);
      }

      function syncCameraDataAttrs() {
        const host = containerRef.current;
        if (!host) return;
        const dist = camera.position.distanceTo(controls.target);
        host.dataset.cameraDist = dist.toFixed(2);
        host.dataset.targetX = controls.target.x.toFixed(2);
        host.dataset.targetZ = controls.target.z.toFixed(2);
        const walk = walkRef.current;
        if (walk.active) {
          host.dataset.walk = '1';
          host.dataset.walkX = walk.pose.x.toFixed(3);
          host.dataset.walkZ = walk.pose.z.toFixed(3);
          host.dataset.walkYaw = walk.pose.yaw.toFixed(3);
          host.dataset.walkGlide = walk.glide ? '1' : '0';
        } else if (host.dataset.walk) {
          delete host.dataset.walkGlide;
          delete host.dataset.walk;
          delete host.dataset.walkX;
          delete host.dataset.walkZ;
          delete host.dataset.walkYaw;
        }
      }

      /** Кадр «Прогулки»: шаг по зажатым клавишам, затем камера и мини-карта */
      function advanceWalk(now: number) {
        const walk = walkRef.current;
        const boxes = walk.collide ? walkBoxesRef.current : null;
        const input = walkInputFromKeys(walk.keys);
        const dt = walk.lastTs > 0 ? Math.min(0.25, (now - walk.lastTs) / 1000) : 1 / 60;
        if (isWalkInputActive(input)) {
          // Клавиши важнее перехода по стрелке: нажатие его отменяет
          walk.glide = null;
          walk.lastTs = now;
          walk.pose = stepWalk(walk.pose, input, dt, boxes);
        } else if (walk.glide) {
          walk.lastTs = now;
          const step = glideWalk(walk.pose.x, walk.pose.z, walk.glide.points[0], dt, boxes);
          walk.pose = { ...walk.pose, x: step.x, z: step.z };
          if (step.arrived) {
            walk.glide.points.shift();
            walk.glide.stalled = 0;
            if (walk.glide.points.length === 0) walk.glide = null;
          } else if (step.blocked) {
            // Упёрлись в препятствие — останавливаемся, а не толкаемся в него
            walk.glide.stalled += 1;
            if (walk.glide.stalled >= 4) walk.glide = null;
          } else {
            walk.glide.stalled = 0;
          }
        } else {
          walk.lastTs = 0;
        }
        applyWalkCamera();
        drawWalkMinimap();
        syncWalkOverlays();
        refreshWalkArrows(false);
      }

      function requestRender() {
        if (disposed) return;
        if (renderBusy) {
          renderDirty = true;
          return;
        }
        renderBusy = true;
        rafId = requestAnimationFrame(() => {
          if (disposed) return;
          renderDirty = false;
          const walk = walkRef.current;
          // В «Прогулке» камерой управляет наблюдатель, OrbitControls её не трогает
          if (walk.active) advanceWalk(performance.now());
          else controls.update();
          syncCameraDataAttrs();
          renderer.render(scene, camera);
          const done = () => {
            renderBusy = false;
            if (disposed) return;
            // Следующий кадр — только пока есть что рисовать: изменилась сцена или идёт движение
            // (постоянного цикла нет: отпустили клавиши — рендер останавливается)
            const walking =
              walk.active &&
              (walk.glide !== null || isWalkInputActive(walkInputFromKeys(walk.keys)));
            // Остановились — стрелки направлений пересчитываются для новой точки
            if (walk.active && !walking) refreshWalkArrows(true);
            if (renderDirty || walking) requestRender();
          };
          if (isSoftwareGl) afterDraw(done);
          else done();
        });
      }

      requestRenderRef.current = requestRender;

      const onControlStart = () => {
        userInteractedRef.current = true;
      };
      const onControlChange = () => requestRender();
      controls.addEventListener('start', onControlStart);
      controls.addEventListener('change', onControlChange);

      // Панорамирование по тачпаду (wheel) вдоль горизонтальной плоскости XZ; зум — только кнопками
      const onWheel = (e: WheelEvent) => {
        e.preventDefault();
        const delta = computeWheelPanDelta(e);
        if (!delta) return;
        const walk = walkRef.current;
        if (walk.active) {
          // В «Прогулке» прокрутка — шаг вперёд/назад и в стороны
          const dir = walkDirection(walk.pose.yaw);
          const fwd = -delta.dy * WALK_WHEEL_METERS_PER_PX;
          const side = delta.dx * WALK_WHEEL_METERS_PER_PX;
          const moved = moveWithCollisions(
            walk.pose.x,
            walk.pose.z,
            dir.x * fwd + Math.cos(walk.pose.yaw) * side,
            dir.z * fwd - Math.sin(walk.pose.yaw) * side,
            walk.collide ? walkBoxesRef.current : null,
          );
          walk.pose = { ...walk.pose, x: moved.x, z: moved.z };
          requestRender();
          return;
        }
        userInteractedRef.current = true;
        const dist = camera.position.distanceTo(controls.target);
        const h = Math.max(100, renderer.domElement.clientHeight);
        const worldPerPx =
          (2 * dist * Math.tan(THREE.MathUtils.degToRad(camera.fov * 0.5))) / h;

        camera.updateMatrixWorld();
        _right.setFromMatrixColumn(camera.matrixWorld, 0);
        _right.y = 0;
        if (_right.lengthSq() < 1e-6) _right.set(1, 0, 0);
        else _right.normalize();

        // Горизонтальное направление «вперёд от камеры» (или «вверх» на экране при виде строго сверху)
        camera.getWorldDirection(_forward);
        _forward.y = 0;
        if (_forward.lengthSq() < 1e-4) {
          _forward.setFromMatrixColumn(camera.matrixWorld, 1);
          _forward.y = 0;
        }
        if (_forward.lengthSq() < 1e-6) _forward.set(0, 0, -1);
        else _forward.normalize();

        _panDelta
          .set(0, 0, 0)
          .addScaledVector(_right, delta.dx * worldPerPx)
          .addScaledVector(_forward, -delta.dy * worldPerPx);

        camera.position.add(_panDelta);
        controls.target.add(_panDelta);
        controls.update();
        requestRender();
      };

      // Вспомогательная проекция курсора на плоскость пола y = 0
      const raycastFloorPlane = (clientX: number, clientY: number): THREE.Vector3 | null => {
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        _raycaster.setFromCamera(_ndc, camera);
        const hit = _raycaster.ray.intersectPlane(_groundPlane, _hitPt);
        if (!hit) return null;
        // Ограничиваем слишком далёкие точки у горизонта
        const maxSpan = Math.max(boundsRef.current.width, boundsRef.current.depth, 20) * 3;
        if (Math.abs(hit.x) > maxSpan || Math.abs(hit.z) > maxSpan) return null;
        return hit;
      };

      const raycastFurniture = (clientX: number, clientY: number): string | null => {
        const groups = furnitureGroupsRef.current;
        if (groups.length === 0) return null;
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        _raycaster.setFromCamera(_ndc, camera);
        const hits = _raycaster.intersectObjects(groups, true);
        if (hits.length === 0) return null;
        return findEntityByType(hits[0].object, 'object');
      };

      const raycastWall = (clientX: number, clientY: number): string | null => {
        const groups = wallGroupsRef.current;
        if (groups.length === 0) return null;
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        _raycaster.setFromCamera(_ndc, camera);
        const hits = _raycaster.intersectObjects(groups, true);
        if (hits.length === 0) return null;
        return findEntityByType(hits[0].object, 'wall');
      };

      /** Первая видимая поверхность под курсором: пол, стена, предмет или потолок */
      const raycastScene = (clientX: number, clientY: number): THREE.Vector3 | null => {
        const rect = renderer.domElement.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        _ndc.x = ((clientX - rect.left) / rect.width) * 2 - 1;
        _ndc.y = -((clientY - rect.top) / rect.height) * 2 + 1;
        _raycaster.setFromCamera(_ndc, camera);
        const targets: THREE.Object3D[] = [];
        if (floorGroupRef.current) targets.push(floorGroupRef.current);
        if (ceilingRef.current?.visible) targets.push(ceilingRef.current);
        // Контурные линии стен пропускаем: у них широкий порог попадания
        const hit = _raycaster
          .intersectObjects(targets, true)
          .find((h) => h.object instanceof THREE.Mesh && h.object.visible);
        return hit ? hit.point : null;
      };

      let pointerDownPos: { x: number; y: number; button: number } | null = null;
      let draggingObj: {
        id: string;
        group: THREE.Group;
        offsetX: number;
        offsetZ: number;
        moved: boolean;
      } | null = null;
      let lastHoverMoveTs = 0;
      // Осмотр мышью в «Прогулке»: протяжка поворачивает взгляд
      let lookDrag: { x: number; y: number; pointerId: number } | null = null;

      const endLookDrag = () => {
        if (!lookDrag) return;
        try {
          renderer.domElement.releasePointerCapture(lookDrag.pointerId);
        } catch {
          // захват мог быть уже снят браузером
        }
        lookDrag = null;
      };

      const onPointerDown = (e: PointerEvent) => {
        if (e.button !== 0) return;
        pointerDownPos = { x: e.clientX, y: e.clientY, button: e.button };
        const props = latestPropsRef.current;
        const walkActive = walkRef.current.active;
        if (walkActive) {
          // Клик по сцене возвращает клавиатуру прогулке, если фокус остался в поле ввода
          const focused = document.activeElement;
          if (focused instanceof HTMLElement && isTypingTarget(focused)) focused.blur();
        }

        // Если в режиме «Выбор» нажали на уже выделенный предмет мебели — перетаскиваем его по полу в 3D
        if (
          props.tool === 'select' &&
          !props.recognitionLocked &&
          props.selection?.type === 'object'
        ) {
          const hitId = raycastFurniture(e.clientX, e.clientY);
          if (hitId && hitId === props.selection.id) {
            const grp = furnitureGroupsRef.current.find(
              (g) => g.userData?.entityId === hitId,
            );
            const floorHit = raycastFloorPlane(e.clientX, e.clientY);
            if (grp && floorHit) {
              draggingObj = {
                id: hitId,
                group: grp,
                offsetX: grp.position.x - floorHit.x,
                offsetZ: grp.position.z - floorHit.z,
                moved: false,
              };
              controls.enabled = false;
              renderer.domElement.style.cursor = 'grabbing';
              e.stopPropagation();
            }
          }
        }

        if (walkActive && !draggingObj) {
          lookDrag = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
          try {
            renderer.domElement.setPointerCapture(e.pointerId);
          } catch {
            // без захвата осмотр работает, пока курсор над холстом
          }
        }
      };

      const onPointerMove = (e: PointerEvent) => {
        const props = latestPropsRef.current;

        // Активное перетаскивание выделенного объекта по полу в 3D
        if (draggingObj) {
          const hit = raycastFloorPlane(e.clientX, e.clientY);
          if (hit) {
            const rawX = hit.x + draggingObj.offsetX;
            const rawZ = hit.z + draggingObj.offsetZ;
            const snapped = snapWorld3DPoint(rawX, rawZ, props.snapEnabled, 0.25);
            draggingObj.group.position.x = snapped.x;
            draggingObj.group.position.z = snapped.z;
            draggingObj.moved = true;
            requestRender();
          }
          return;
        }

        if (lookDrag) {
          const walk = walkRef.current;
          if (!walk.active) {
            endLookDrag();
          } else {
            // Как в панорамах карт: сцена «тянется» за курсором
            const dx = e.clientX - lookDrag.x;
            const dy = e.clientY - lookDrag.y;
            lookDrag.x = e.clientX;
            lookDrag.y = e.clientY;
            walk.pose = {
              ...walk.pose,
              yaw: walk.pose.yaw + dx * WALK_LOOK_RAD_PER_PX,
              pitch: THREE.MathUtils.clamp(
                walk.pose.pitch + dy * WALK_LOOK_RAD_PER_PX,
                -WALK_MAX_PITCH_RAD,
                WALK_MAX_PITCH_RAD,
              ),
            };
            requestRender();
            return;
          }
        }

        // «Прогулка»: метка на полу под курсором (куда перейти) или точка линейки
        const walk = walkRef.current;
        if (walk.active && (walk.ruler.active || props.tool !== 'object')) {
          const now = performance.now();
          if (now - lastHoverMoveTs < 16) return;
          lastHoverMoveTs = now;
          const hit = raycastScene(e.clientX, e.clientY);
          const cursor = floorCursorRef.current;
          if (walk.ruler.active) {
            walk.ruler.hover = hit ? hit.clone() : null;
            syncRulerMeshes();
            requestRender();
          } else if (cursor) {
            const onFloor = Boolean(hit && hit.y < WALK_FLOOR_CLICK_MAX_Y && !walk.glide);
            if (onFloor && hit) cursor.position.set(hit.x, 0.02, hit.z);
            if (onFloor || cursor.visible) {
              cursor.visible = onFloor;
              requestRender();
            }
          }
          return;
        }

        // Предпросмотр размещаемой мебели/оборудования в 3D
        if (props.tool === 'object' && !props.recognitionLocked && ghostGroupRef.current) {
          const now = performance.now();
          if (now - lastHoverMoveTs < 16) return;
          lastHoverMoveTs = now;

          const hit = raycastFloorPlane(e.clientX, e.clientY);
          if (hit) {
            const snapped = snapWorld3DPoint(hit.x, hit.z, props.snapEnabled, 0.25);
            ghostGroupRef.current.position.set(snapped.x, 0, snapped.z);
            ghostGroupRef.current.rotation.y = -placementRotationRef.current;
            ghostGroupRef.current.visible = true;
            requestRender();
          } else if (ghostGroupRef.current.visible) {
            ghostGroupRef.current.visible = false;
            requestRender();
          }
        }
      };

      const onPointerUp = (e: PointerEvent) => {
        const props = latestPropsRef.current;
        endLookDrag();

        if (draggingObj) {
          const finished = draggingObj;
          draggingObj = null;
          controls.enabled = !walkRef.current.active;
          renderer.domElement.style.cursor = '';
          if (finished.moved) {
            const mPerUnit = resolveMetersPerUnit(props.floor.calibration);
            const next2D = world3DToFloor2D(
              finished.group.position.x,
              finished.group.position.z,
              boundsRef.current,
              mPerUnit,
            );
            const res = props.onUpdateObjectPosition(finished.id, next2D);
            if (!res.valid && res.error) {
              props.onNotifyError(res.error);
            }
          }
          pointerDownPos = null;
          return;
        }

        if (!pointerDownPos || e.button !== 0) {
          pointerDownPos = null;
          return;
        }

        const travel = Math.hypot(e.clientX - pointerDownPos.x, e.clientY - pointerDownPos.y);
        pointerDownPos = null;
        // Если пользователь крутил или перетаскивал камеру OrbitControls — не считаем это кликом
        if (travel >= 6) return;

        const walk = walkRef.current;
        if (walk.active && walk.ruler.active) {
          // Линейка: клик ставит точку замера на поверхности под курсором
          const hit = raycastScene(e.clientX, e.clientY);
          if (hit) placeRulerPoint(hit);
          return;
        }
        if (walk.active && props.tool !== 'object') {
          // Как в панорамах карт: клик по видимому участку пола — перейти туда
          const hit = raycastScene(e.clientX, e.clientY);
          if (hit && hit.y < WALK_FLOOR_CLICK_MAX_Y) {
            if (props.selection && !props.recognitionLocked) props.onSelect(null);
            const target = walk.collide
              ? resolveWalkCollisions(hit.x, hit.z, walkBoxesRef.current)
              : { x: hit.x, z: hit.z };
            startWalkGlide([target]);
            return;
          }
        }

        // Режим добавления мебели и торгового оборудования внутрь 3D-модели
        if (props.tool === 'object' && !props.recognitionLocked) {
          const hit = raycastFloorPlane(e.clientX, e.clientY);
          if (!hit) return;
          const snapped = snapWorld3DPoint(hit.x, hit.z, props.snapEnabled, 0.25);
          const mPerUnit = resolveMetersPerUnit(props.floor.calibration);
          const pos2D = world3DToFloor2D(snapped.x, snapped.z, boundsRef.current, mPerUnit);
          const res = props.onAddObject(
            props.activeCatalogKind,
            pos2D,
            placementRotationRef.current,
          );
          if (!res.ok && res.error) {
            props.onNotifyError(res.error);
          }
          return;
        }

        // Обычный клик в 3D: выделение предмета мебели или стены / снятие выделения
        if (!props.recognitionLocked) {
          const hitObjId = raycastFurniture(e.clientX, e.clientY);
          if (hitObjId) {
            props.onSelect({ type: 'object', id: hitObjId });
            return;
          }
          const hitWallId = raycastWall(e.clientX, e.clientY);
          if (hitWallId) {
            props.onSelect({ type: 'wall', id: hitWallId });
            return;
          }
          props.onSelect(null);
        }
      };

      const onPointerLeave = () => {
        if (ghostGroupRef.current && ghostGroupRef.current.visible) {
          ghostGroupRef.current.visible = false;
          requestRender();
        }
        const walk = walkRef.current;
        if (floorCursorRef.current?.visible || walk.ruler.hover) {
          if (floorCursorRef.current) floorCursorRef.current.visible = false;
          walk.ruler.hover = null;
          syncRulerMeshes();
          requestRender();
        }
      };

      const onContextLost = (e: Event) => {
        e.preventDefault();
        setWebglError('Контекст WebGL был потерян. Попробуйте обновить вкладку.');
      };
      const onContextRestored = () => {
        setWebglError(null);
        requestRender();
      };

      const domEl = renderer.domElement;
      domEl.addEventListener('wheel', onWheel, { passive: false });
      domEl.addEventListener('pointerdown', onPointerDown, true);
      domEl.addEventListener('pointermove', onPointerMove);
      domEl.addEventListener('pointerup', onPointerUp);
      domEl.addEventListener('pointerleave', onPointerLeave);
      domEl.addEventListener('pointercancel', endLookDrag);
      domEl.addEventListener('webglcontextlost', onContextLost);
      domEl.addEventListener('webglcontextrestored', onContextRestored);

      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = Math.max(100, Math.round(entry.contentRect.width));
          const h = Math.max(100, Math.round(entry.contentRect.height));
          if (w === lastW && h === lastH) continue;
          const prevAspect = lastW / lastH;
          lastW = w;
          lastH = h;
          camera.aspect = w / h;
          camera.updateProjectionMatrix();
          // Передаём updateStyle=false, чтобы не перезаписывать CSS 100% и не вызывать цикл resize
          renderer.setSize(w, h, false);
          if (
            !walkRef.current.active &&
            !userInteractedRef.current &&
            Math.abs(camera.aspect - prevAspect) > 0.08
          ) {
            applyCameraPreset(activePresetRef.current);
          } else {
            requestRender();
          }
        }
      });
      ro.observe(container);

      return () => {
        disposed = true;
        cancelAnimationFrame(rafId);
        clearTimeout(timerId);
        ro.disconnect();
        controls.removeEventListener('start', onControlStart);
        controls.removeEventListener('change', onControlChange);
        controls.dispose();
        domEl.removeEventListener('wheel', onWheel);
        domEl.removeEventListener('pointerdown', onPointerDown, true);
        domEl.removeEventListener('pointermove', onPointerMove);
        domEl.removeEventListener('pointerup', onPointerUp);
        domEl.removeEventListener('pointerleave', onPointerLeave);
        domEl.removeEventListener('pointercancel', endLookDrag);
        domEl.removeEventListener('webglcontextlost', onContextLost);
        domEl.removeEventListener('webglcontextrestored', onContextRestored);
        if (ghostGroupRef.current) {
          scene.remove(ghostGroupRef.current);
          disposeGroupGeometries(ghostGroupRef.current);
          ghostGroupRef.current = null;
        }
        if (floorGroupRef.current) {
          scene.remove(floorGroupRef.current);
          disposeGroupGeometries(floorGroupRef.current);
          floorGroupRef.current = null;
        }
        furnitureGroupsRef.current = [];
        wallGroupsRef.current = [];
        ghostMat.dispose();
        ghostRingMat.dispose();
        if (ceilingRef.current) {
          scene.remove(ceilingRef.current);
          ceilingRef.current.geometry.dispose();
          ceilingRef.current = null;
        }
        ceilingMat.dispose();
        ceilingTex.dispose();
        ceilingMatRef.current = null;
        scene.remove(floorCursor);
        floorCursor.geometry.dispose();
        floorCursorMat.dispose();
        floorCursorRef.current = null;
        scene.remove(rulerGroup);
        rulerLineGeo.dispose();
        rulerDotGeo.dispose();
        rulerLineMat.dispose();
        rulerDotMat.dispose();
        rulerHoverMat.dispose();
        rulerPartsRef.current = null;
        disposeArchitecturalMaterials(archMats);
        disposeFurnitureMaterials(furnMats);
        floorTex.dispose();
        skyTex.dispose();
        envTarget.dispose();
        renderer.dispose();
        container.innerHTML = '';
        rendererRef.current = null;
        sceneRef.current = null;
        cameraRef.current = null;
        controlsRef.current = null;
        initializedCameraRef.current = false;
        userInteractedRef.current = false;
        // Новая сцена начинается с орбитальной камеры: прогулка не переживает пересоздание WebGL
        walkRef.current.active = false;
        walkRef.current.glide = null;
        walkRef.current.ruler = { active: false, a: null, b: null, hover: null };
        clearWalkKeys();
        setWalkMode(false);
        setWalkArrows([]);
        setWalkRulerOn(false);
      };
    }, [
      applyCameraPreset,
      applyWalkCamera,
      clearWalkKeys,
      drawWalkMinimap,
      placeRulerPoint,
      refreshWalkArrows,
      startWalkGlide,
      syncRulerMeshes,
      syncWalkOverlays,
    ]);

    // Клавиатура «Прогулки»: стрелки и WASD — движение, Shift — быстрее, Esc — выход.
    // Слушатель на фазе перехвата: W и D не должны переключать инструменты «Стена» и «Дверь».
    // Он подключён всегда и проверяет walk.active, поэтому работает с первого же нажатия после входа
    useEffect(() => {
      const walk = walkRef.current;
      const onKeyDown = (e: KeyboardEvent) => {
        if (!walk.active) return;
        if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
          walk.keys.add(e.code);
          return;
        }
        if (isTypingTarget(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.key === 'Escape') {
          const props = latestPropsRef.current;
          // Сначала Esc завершает размещение предмета, следующим нажатием — прогулку
          if (props.tool === 'object' && !props.recognitionLocked) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          // Первое нажатие убирает линейку, следующее — завершает прогулку
          if (walk.ruler.active) setWalkRuler(false);
          else exitWalk(true);
          return;
        }
        if (!WALK_KEY_CODES.has(e.code)) return;
        e.preventDefault();
        // Клавиша не доходит до горячих клавиш приложения (W — «Стена», D — «Дверь»)
        e.stopImmediatePropagation();
        pressWalkKey(e.code);
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') walk.keys.delete(e.code);
        else if (WALK_KEY_CODES.has(e.code)) releaseWalkKey(e.code);
      };
      const onBlur = () => clearWalkKeys();
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('keyup', onKeyUp, true);
      window.addEventListener('blur', onBlur);
      return () => {
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('keyup', onKeyUp, true);
        window.removeEventListener('blur', onBlur);
        clearWalkKeys();
      };
    }, [exitWalk, pressWalkKey, releaseWalkKey, clearWalkKeys, setWalkRuler]);

    // Мини-карта появляется в разметке после входа в «Прогулку» — рисуем её сразу
    useEffect(() => {
      if (!walkMode) return;
      drawWalkMinimap();
      syncWalkOverlays();
    }, [walkMode, drawWalkMinimap, syncWalkOverlays]);

    // Синхронизация режима левой кнопки OrbitControls с кнопкой «Перемещение»
    useEffect(() => {
      const controls = controlsRef.current;
      if (!controls) return;
      controls.mouseButtons.LEFT = tool === 'pan' ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    }, [tool]);

    // Сборка и обновление полупрозрачного 3D-предпросмотра при выборе предмета из каталога
    useEffect(() => {
      const scene = sceneRef.current;
      const furnMats = furnMatsRef.current;
      const ghostMat = ghostMatRef.current;
      const ghostRingMat = ghostRingMatRef.current;
      if (!scene || !furnMats || !ghostMat || !ghostRingMat) return;

      if (ghostGroupRef.current) {
        scene.remove(ghostGroupRef.current);
        disposeGroupGeometries(ghostGroupRef.current);
        ghostGroupRef.current = null;
      }

      if (!isPlacingIn3D) {
        requestRenderRef.current();
        return;
      }

      const spec = getCatalogItem(activeCatalogKind);
      const mockObj: FloorObject = {
        id: 'ghost-preview',
        kind: activeCatalogKind,
        position: { x: 0, y: 0 },
        rotationRadians: 0,
        widthMeters: spec.defaultWidthMeters,
        depthMeters: spec.defaultDepthMeters,
        heightMeters: spec.defaultHeightMeters,
      };
      const preview = buildFurnitureGroup(mockObj, furnMats, false, false);
      preview.traverse((child) => {
        if (child instanceof THREE.Mesh) {
          child.material = ghostMat;
          child.castShadow = false;
          child.receiveShadow = false;
          child.renderOrder = 3;
        }
      });

      // Контур основания на полу для точного позиционирования в 3D
      const padGeo = new THREE.PlaneGeometry(
        spec.defaultWidthMeters + 0.08,
        spec.defaultDepthMeters + 0.08,
      );
      const padMesh = new THREE.Mesh(padGeo, ghostRingMat);
      padMesh.rotation.x = -Math.PI / 2;
      padMesh.position.y = 0.014;
      padMesh.renderOrder = 2;
      preview.add(padMesh);

      preview.visible = false;
      preview.rotation.y = -placementRotationRef.current;
      scene.add(preview);
      ghostGroupRef.current = preview;
      requestRenderRef.current();
    }, [isPlacingIn3D, activeCatalogKind]);

    // Горячие клавиши для режима размещения в 3D (R — поворот, Esc — завершить)
    useEffect(() => {
      if (!isPlacingIn3D) return;
      const onKeyDown = (e: KeyboardEvent) => {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === 'INPUT' ||
            target.tagName === 'TEXTAREA' ||
            target.tagName === 'SELECT' ||
            target.isContentEditable)
        ) {
          return;
        }
        if (e.code === 'KeyR' || e.key.toLowerCase() === 'r' || e.key.toLowerCase() === 'к') {
          e.preventDefault();
          rotatePlacementPreview(Math.PI / 4);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          onExitPlacement();
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [isPlacingIn3D, rotatePlacementPreview, onExitPlacement]);

    // Пересборка 3D-геометрии при изменении модели проекта или выделения
    useEffect(() => {
      const scene = sceneRef.current;
      const archMats = archMatsRef.current;
      const furnMats = furnMatsRef.current;
      if (!scene || !archMats || !furnMats) return;

      if (floorGroupRef.current) {
        scene.remove(floorGroupRef.current);
        disposeGroupGeometries(floorGroupRef.current);
        floorGroupRef.current = null;
      }

      // Положение наблюдателя «Прогулки» на плане (до пересборки: центр сцены может сместиться)
      const walk = walkRef.current;
      const walkAnchor2D = walk.active
        ? world3DToFloor2D(walk.pose.x, walk.pose.z, boundsRef.current, sceneScaleRef.current)
        : null;

      const { group, bounds, furnitureGroups, wallGroups } = buildFloorSceneGroup(
        floor,
        rooms,
        selection,
        archMats,
        furnMats,
        !isSoftwareGlRef.current,
      );
      scene.add(group);
      floorGroupRef.current = group;
      furnitureGroupsRef.current = furnitureGroups;
      wallGroupsRef.current = wallGroups;
      boundsRef.current = bounds;

      // Препятствия прогулки строятся из того же floor, что и сцена
      const mPerUnit = resolveMetersPerUnit(floor.calibration);
      walkBoxesRef.current = buildWalkObstacles(floor, bounds, mPerUnit);
      walkDoorsRef.current = buildWalkDoors(floor, bounds, mPerUnit);
      walkAxisRef.current = computeWalkAxisAngle(walkBoxesRef.current);
      walkSceneVersionRef.current += 1;
      sceneScaleRef.current = mPerUnit;
      floorCalibratedRef.current = floor.calibration !== null;
      walkRoomsRef.current = rooms.map((room, i) => ({
        pts: room.vertices.map((v) => {
          const p = floor2DToWorld3D(v, bounds, mPerUnit);
          return { x: p.x, z: p.z };
        }),
        label: `Помещение ${i + 1}`,
        areaMetersSq: room.areaMetersSq,
      }));
      minimapRoomIdxRef.current = null;

      // Потолок над всеми стенами; виден только в «Прогулке»
      if (ceilingRef.current) {
        scene.remove(ceilingRef.current);
        ceilingRef.current.geometry.dispose();
        ceilingRef.current = null;
      }
      const ceilingRect = computeWalkCeiling(floor, bounds, mPerUnit);
      const ceilingMat = ceilingMatRef.current;
      if (ceilingRect && ceilingMat) {
        const cw = ceilingRect.maxX - ceilingRect.minX;
        const cd = ceilingRect.maxZ - ceilingRect.minZ;
        ceilingMat.map?.repeat.set(cw / 0.6, cd / 0.6);
        const ceiling = new THREE.Mesh(new THREE.PlaneGeometry(cw, cd), ceilingMat);
        // Лицевая сторона смотрит вниз: потолок виден изнутри и не отбрасывает тень на пол
        ceiling.rotation.x = Math.PI / 2;
        ceiling.position.set(
          (ceilingRect.minX + ceilingRect.maxX) / 2,
          ceilingRect.y,
          (ceilingRect.minZ + ceilingRect.maxZ) / 2,
        );
        ceiling.visible = walk.active;
        scene.add(ceiling);
        ceilingRef.current = ceiling;
      }

      // Замер линейки относится к прежней геометрии — после правки плана он сбрасывается
      if (prevFloorRef.current !== floor && (walk.ruler.a || walk.ruler.b)) {
        walk.ruler.a = null;
        walk.ruler.b = null;
        syncRulerMeshes();
        setWalkRulerInfo({ stage: 'a', result: null });
      }
      prevFloorRef.current = floor;
      if (walkAnchor2D) {
        const w = floor2DToWorld3D(walkAnchor2D, bounds, mPerUnit);
        const p = walk.collide ? resolveWalkCollisions(w.x, w.z, walkBoxesRef.current) : w;
        walk.pose = { ...walk.pose, x: p.x, z: p.z };
      }

      if (!initializedCameraRef.current) {
        initializedCameraRef.current = true;
        applyCameraPreset('overview');
      } else {
        requestRenderRef.current();
      }
    }, [floor, rooms, selection, applyCameraPreset, syncRulerMeshes]);

    // Объявлен после пересборки этажа: границы (boundsRef) уже соответствуют новому плану
    useEffect(() => {
      if (fitRequest > 0) applyCameraPreset('overview');
    }, [fitRequest, applyCameraPreset]);

    // Императивный API для экспорта PNG и сброса камеры
    useImperativeHandle(
      ref,
      () => ({
        exportPngDataUrl() {
          const renderer = rendererRef.current;
          const scene = sceneRef.current;
          const camera = cameraRef.current;
          const controls = controlsRef.current;
          if (!renderer || !scene || !camera || !controls) return null;
          // Скрываем ghost-предпросмотр на момент экспорта PNG
          const prevGhostVis = ghostGroupRef.current?.visible ?? false;
          if (ghostGroupRef.current) ghostGroupRef.current.visible = false;
          // Метка под курсором в снимок не попадает; готовый замер линейки остаётся
          const cursor = floorCursorRef.current;
          const hoverDot = rulerPartsRef.current?.dotHover;
          const prevCursorVis = cursor?.visible ?? false;
          const prevHoverVis = hoverDot?.visible ?? false;
          if (cursor) cursor.visible = false;
          if (hoverDot) hoverDot.visible = false;
          if (walkRef.current.active) applyWalkCamera();
          else controls.update();
          renderer.render(scene, camera);
          const url = renderer.domElement.toDataURL('image/png');
          if (cursor) cursor.visible = prevCursorVis;
          if (hoverDot) hoverDot.visible = prevHoverVis;
          if (ghostGroupRef.current) ghostGroupRef.current.visible = prevGhostVis;
          return url;
        },
        resetCamera() {
          applyCameraPreset('overview');
        },
      }),
      [applyCameraPreset, applyWalkCamera],
    );

    const activeCatalogSpec = getCatalogItem(activeCatalogKind);
    const rotationDeg = Math.round(((placementRotation * 180) / Math.PI) % 360);

    return (
      <div
        ref={containerRef}
        className={`@container relative flex-1 h-full w-full overflow-hidden bg-[#273549] ${
          isPlacingIn3D || walkRulerOn
            ? 'cursor-crosshair'
            : tool === 'pan' || walkMode
              ? 'cursor-grab'
              : ''
        }`}
        data-testid="viewer-3d-container"
      >
        {/* Изолированный контейнер для WebGL canvas (absolute inset-0 исключает цикл resize) */}
        <div ref={mountRef} className="absolute inset-0" />

        {/* Ошибка WebGL */}
        {webglError && (
          <div
            role="alert"
            className="absolute inset-0 z-20 bg-[#F8FAFC] flex items-center justify-center p-8"
          >
            <div className="max-w-md bg-white border border-[#FECACA] rounded-lg p-6 text-center space-y-3">
              <AlertTriangle className="w-8 h-8 text-[#DC2626] mx-auto" />
              <h3 className="text-base font-semibold text-[#0F172A]">3D-просмотр недоступен</h3>
              <p className="text-sm text-[#475569]">{webglError}</p>
            </div>
          </div>
        )}

        {/* Верхняя стек-панель уведомлений 3D (без наложений и без backdrop-blur поверх WebGL) */}
        {!webglError && (!floor.calibration || isPlacingIn3D || walkMode) && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center gap-2 max-w-[94%] pointer-events-none">
            {!floor.calibration && (
              <div className="pointer-events-auto bg-white border border-[#FCD34D] rounded-lg px-4 py-2 shadow-sm flex items-center gap-3">
                <AlertTriangle className="w-4 h-4 text-[#D97706] shrink-0" />
                <span className="text-xs text-[#92400E]">
                  Масштаб не откалиброван — пропорции и размеры в 3D условные.
                </span>
                <button
                  type="button"
                  onClick={onStartCalibrate}
                  className="px-2.5 py-1 text-xs font-medium rounded bg-[#D97706] text-white hover:bg-[#B45309] whitespace-nowrap shrink-0"
                >
                  Откалибровать
                </button>
              </div>
            )}

            {walkMode && (
              <div
                data-testid="walk-hud"
                title="Клавиши: ←↑↓→ и WASD — идти и поворачиваться, Shift — быстрее. Жёлтая стрелка ведёт в дверь."
                className="pointer-events-auto bg-white border border-[#93C5FD] rounded-lg px-3.5 py-2 shadow-sm flex items-center gap-2.5 text-xs text-[#0F172A]"
              >
                <Footprints className="w-4 h-4 text-[#2563EB] shrink-0" />
                <span>
                  <strong>Прогулка.</strong> Стрелки на диске или клик по полу — идти, тяните мышью —
                  осмотреться, Esc — выйти.
                </span>
              </div>
            )}

            {walkMode && walkRulerOn && (
              <div
                data-testid="walk-ruler-readout"
                data-stage={walkRulerInfo.stage}
                data-distance={walkRulerInfo.result ? walkRulerInfo.result.distance.toFixed(3) : ''}
                role="status"
                className="pointer-events-auto bg-white border border-[#FCD34D] rounded-lg px-3.5 py-2 shadow-sm flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#0F172A]"
              >
                <Ruler className="w-4 h-4 text-[#D97706] shrink-0" />
                {walkRulerInfo.stage === 'a' && (
                  <span>Линейка: кликните первую точку — на стене, полу, потолке или предмете.</span>
                )}
                {walkRulerInfo.stage === 'b' && <span>Линейка: кликните вторую точку.</span>}
                {walkRulerInfo.stage === 'done' && walkRulerInfo.result && (
                  <span>
                    Расстояние:{' '}
                    <strong className="font-mono">
                      {floor.calibration ? '' : '≈ '}
                      {formatMeters(walkRulerInfo.result.distance)}
                    </strong>
                    {' · '}в плане {formatMeters(walkRulerInfo.result.horizontal)}
                    {' · '}по высоте {formatMeters(walkRulerInfo.result.vertical)}
                    {!floor.calibration && ' · масштаб не откалиброван, размеры условные'}
                    {' · '}следующий клик — новый замер
                  </span>
                )}
              </div>
            )}

            {isPlacingIn3D && (
              <div
                data-testid="viewer-3d-placement-hud"
                className="pointer-events-auto bg-white border border-[#93C5FD] rounded-lg px-3.5 py-2 shadow-sm flex flex-wrap items-center gap-2.5 text-xs text-[#0F172A]"
              >
                <PackagePlus className="w-4 h-4 text-[#2563EB] shrink-0" />
                <span>
                  Размещение в 3D: <strong>{activeCatalogSpec.nameRu}</strong> · клик по полу —
                  поставить
                </span>
                <button
                  type="button"
                  onClick={() => rotatePlacementPreview(Math.PI / 2)}
                  title="Повернуть предмет на 90° (клавиша R — 45°)"
                  className="px-2 py-1 text-[11px] font-medium rounded border border-[#CBD5E1] bg-[#F8FAFC] text-[#334155] hover:bg-[#EFF6FF] hover:text-[#1D4ED8] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <RotateCw className="w-3 h-3" />
                  Повернуть ({rotationDeg}°)
                </button>
                <button
                  type="button"
                  onClick={onExitPlacement}
                  className="px-2.5 py-1 text-[11px] font-medium rounded bg-[#2563EB] text-white hover:bg-[#1D4ED8] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Check className="w-3 h-3" />
                  Готово
                </button>
              </div>
            )}
          </div>
        )}

        {/* Стрелки направлений «Прогулки», как в панорамах карт: диск «лежит на полу» и
            поворачивается вместе со взглядом; клик по стрелке плавно переносит на шаг или в дверь.
            Только CSS-трансформации, без backdrop-filter поверх WebGL */}
        {!webglError && walkMode && (
          <div
            data-testid="walk-compass"
            data-arrows={walkArrows.length}
            className="absolute left-1/2 bottom-[50px] z-10 -ml-[108px] w-[216px] h-[136px] pointer-events-none"
            style={{ perspective: '560px' }}
          >
            <div
              ref={compassDiscRef}
              className="absolute left-1/2 top-1/2 -ml-[108px] -mt-[108px] w-[216px] h-[216px] rounded-full border-2 border-white/60"
              style={{ background: 'rgba(15, 23, 42, 0.36)' }}
            >
              {walkArrows.map((arrow) => (
                <button
                  key={arrow.id}
                  type="button"
                  data-testid={`walk-arrow-${arrow.id}`}
                  data-kind={arrow.kind}
                  onClick={() => startWalkGlide(arrow.waypoints)}
                  aria-label={arrow.kind === 'door' ? 'Пройти в дверь' : 'Перейти в этом направлении'}
                  title={arrow.kind === 'door' ? 'Пройти в дверь' : 'Перейти на шаг в этом направлении'}
                  className={`pointer-events-auto absolute left-1/2 top-1/2 -ml-[30px] -mt-[30px] w-[60px] h-[60px] flex items-center justify-center rounded-full transition-colors hover:bg-white/25 active:bg-white/40 ${
                    arrow.kind === 'door' ? 'text-[#FDE68A]' : 'text-white'
                  }`}
                  style={{
                    transform: `rotate(${arrow.bearing}rad) translateY(-70px)`,
                    filter: 'drop-shadow(0 1px 2px rgba(15, 23, 42, 0.85))',
                  }}
                >
                  <ChevronUp className="w-14 h-14" strokeWidth={3.5} />
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Подпись линейки у середины отрезка: положение и текст обновляются на каждом кадре */}
        {!webglError && walkMode && walkRulerOn && (
          <div
            ref={rulerLabelRef}
            data-testid="walk-ruler-label"
            className="absolute z-10 -translate-x-1/2 -translate-y-[140%] pointer-events-none px-2 py-0.5 rounded-md bg-[#0F172A] text-white text-xs font-mono font-semibold whitespace-nowrap shadow-sm"
            style={{ display: 'none' }}
          />
        )}

        {/* Мини-карта «Прогулки»: где стоит наблюдатель и куда смотрит; клик — перейти в точку.
            Сплошная тёмная карточка без backdrop-filter поверх WebGL */}
        {!webglError && walkMode && (
          <div
            data-testid="walk-minimap-card"
            className="absolute left-3 bottom-[196px] @[600px]:bottom-14 z-10 hidden @[340px]:block rounded-xl border border-white/10 bg-[#0F172A] p-1.5 shadow-lg shadow-black/25 select-none"
          >
            <div className="flex w-0 min-w-full items-center gap-1.5 px-1 pt-0.5 pb-1.5 leading-none">
              <MapIcon className="w-3 h-3 shrink-0 text-[#60A5FA]" aria-hidden="true" />
              <span
                ref={minimapRoomLabelRef}
                data-testid="walk-minimap-room"
                className="truncate text-[11px] font-semibold text-white"
              >
                План этажа
              </span>
              <span
                ref={minimapRoomAreaRef}
                className="ml-auto shrink-0 whitespace-nowrap font-mono text-[10px] text-[#94A3B8]"
              />
            </div>
            <canvas
              ref={minimapRef}
              data-testid="walk-minimap"
              role="img"
              aria-label="Мини-карта: положение на плане. Клик переносит в выбранную точку"
              title="Клик — перейти в эту точку плана"
              onPointerDown={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                if (rect.width <= 0) return;
                const { width, t } = getWalkMinimapLayout();
                const k = width / rect.width;
                const p = minimapToWorld(t, (e.clientX - rect.left) * k, (e.clientY - rect.top) * k);
                teleportWalker(p.x, p.z);
              }}
              className="block rounded-lg cursor-crosshair"
            />
          </div>
        )}

        {/* Компактная нижняя панель управления камерой и масштабом 3D (без backdrop-blur поверх WebGL) */}
        {!webglError && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 max-w-[calc(100%-16px)] bg-white border border-[#CBD5E1] rounded-lg shadow-sm px-1 @[340px]:px-1.5 py-1 flex flex-nowrap items-center justify-center gap-0.5 @[340px]:gap-1 whitespace-nowrap">
            {/* Разные key: кнопки двух наборов не переиспользуют DOM-узлы друг друга */}
            {walkMode ? (
              <React.Fragment key="walk-controls">
                <button
                  type="button"
                  data-testid="walk-key-ArrowLeft"
                  aria-label="Повернуть налево"
                  title="Повернуть налево (удерживайте)"
                  onPointerDown={(e) => {
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // без захвата кнопка отпустится по pointerup над ней
                    }
                    pressWalkKey('ArrowLeft');
                  }}
                  onPointerUp={() => releaseWalkKey('ArrowLeft')}
                  onPointerCancel={() => releaseWalkKey('ArrowLeft')}
                  onLostPointerCapture={() => releaseWalkKey('ArrowLeft')}
                  className="p-1 @[340px]:p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
                >
                  <CornerUpLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  data-testid="walk-key-ArrowUp"
                  aria-label="Идти вперёд"
                  title="Идти вперёд (удерживайте)"
                  onPointerDown={(e) => {
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // без захвата кнопка отпустится по pointerup над ней
                    }
                    pressWalkKey('ArrowUp');
                  }}
                  onPointerUp={() => releaseWalkKey('ArrowUp')}
                  onPointerCancel={() => releaseWalkKey('ArrowUp')}
                  onLostPointerCapture={() => releaseWalkKey('ArrowUp')}
                  className="p-1 @[340px]:p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
                >
                  <ArrowUp className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  data-testid="walk-key-ArrowDown"
                  aria-label="Идти назад"
                  title="Идти назад (удерживайте)"
                  onPointerDown={(e) => {
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // без захвата кнопка отпустится по pointerup над ней
                    }
                    pressWalkKey('ArrowDown');
                  }}
                  onPointerUp={() => releaseWalkKey('ArrowDown')}
                  onPointerCancel={() => releaseWalkKey('ArrowDown')}
                  onLostPointerCapture={() => releaseWalkKey('ArrowDown')}
                  className="p-1 @[340px]:p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  data-testid="walk-key-ArrowRight"
                  aria-label="Повернуть направо"
                  title="Повернуть направо (удерживайте)"
                  onPointerDown={(e) => {
                    try {
                      e.currentTarget.setPointerCapture(e.pointerId);
                    } catch {
                      // без захвата кнопка отпустится по pointerup над ней
                    }
                    pressWalkKey('ArrowRight');
                  }}
                  onPointerUp={() => releaseWalkKey('ArrowRight')}
                  onPointerCancel={() => releaseWalkKey('ArrowRight')}
                  onLostPointerCapture={() => releaseWalkKey('ArrowRight')}
                  className="p-1 @[340px]:p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
                >
                  <CornerUpRight className="w-4 h-4" />
                </button>
                <div className="w-px h-4 bg-[#E2E8F0] mx-0.5 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={toggleWalkCollide}
                  data-testid="walk-collision-toggle"
                  aria-pressed={!walkCollide}
                  aria-label="Проходить сквозь стены"
                  title={
                    walkCollide
                      ? 'Стены и мебель останавливают. Нажмите, чтобы проходить сквозь них'
                      : 'Проход сквозь стены и мебель включён. Нажмите, чтобы выключить'
                  }
                  className={`px-1.5 @[340px]:px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    walkCollide
                      ? 'text-[#334155] hover:bg-[#F1F5F9]'
                      : 'bg-[#0F172A] text-white'
                  }`}
                >
                  <BrickWall className="w-3.5 h-3.5" />
                  <span className="hidden @[560px]:inline">Сквозь стены</span>
                </button>
                <button
                  type="button"
                  onClick={() => setWalkRuler(!walkRulerOn)}
                  data-testid="walk-ruler-toggle"
                  aria-pressed={walkRulerOn}
                  aria-label="Линейка"
                  title={
                    walkRulerOn
                      ? 'Линейка включена: кликните две точки. Нажмите, чтобы выключить (Esc)'
                      : 'Линейка: измерить расстояние между двумя точками'
                  }
                  className={`px-1.5 @[340px]:px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    walkRulerOn ? 'bg-[#0F172A] text-white' : 'text-[#334155] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <Ruler className="w-3.5 h-3.5" />
                  <span className="hidden @[560px]:inline">Линейка</span>
                </button>
                <button
                  type="button"
                  onClick={() => exitWalk(true)}
                  data-testid="walk-mode-exit"
                  aria-label="Выйти из прогулки"
                  title="Выйти из прогулки (Esc)"
                  className="px-1.5 @[340px]:px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors bg-[#2563EB] text-white hover:bg-[#1D4ED8]"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden @[340px]:inline">Выйти</span>
                </button>
              </React.Fragment>
            ) : (
              <React.Fragment key="orbit-controls">
                <button
                  type="button"
                  onClick={() => applyCameraPreset('overview')}
                  aria-label="Общий вид"
                  title="Общий вид"
                  className={`px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    activePreset === 'overview'
                      ? 'bg-[#0F172A] text-white'
                      : 'text-[#334155] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span className="hidden @[470px]:inline">Общий вид</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyCameraPreset('top')}
                  aria-label="Сверху"
                  title="Сверху"
                  className={`px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    activePreset === 'top'
                      ? 'bg-[#0F172A] text-white'
                      : 'text-[#334155] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <Compass className="w-3.5 h-3.5" />
                  <span className="hidden @[470px]:inline">Сверху</span>
                </button>
                <button
                  type="button"
                  onClick={enterWalk}
                  data-testid="walk-mode-toggle"
                  aria-label="Прогулка"
                  title="Прогулка: пройтись по этажу от первого лица"
                  className="px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors text-[#334155] hover:bg-[#F1F5F9]"
                >
                  <Footprints className="w-3.5 h-3.5" />
                  <span className="hidden @[470px]:inline">Прогулка</span>
                </button>
                {/* На очень узком 3D-виде кнопки зума скрыты: зум остаётся на колёсике / щипке */}
                <div className="hidden @[300px]:block w-px h-4 bg-[#E2E8F0] mx-0.5 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => zoomCameraBy(1.25)}
                  aria-label="Уменьшить масштаб 3D"
                  title="Отдалить 3D-камеру"
                  className="hidden @[300px]:inline-flex p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => zoomCameraBy(0.8)}
                  aria-label="Увеличить масштаб 3D"
                  title="Приблизить 3D-камеру"
                  className="hidden @[300px]:inline-flex p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </React.Fragment>
            )}
            {/* На очень узком 3D-виде PNG доступен только кнопкой «PNG 3D» в верхней панели */}
            <div className="hidden @[300px]:block w-px h-4 bg-[#E2E8F0] mx-0.5 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={onRequestExportPng}
              aria-label="Сохранить PNG 3D-вида"
              title="Сохранить PNG 3D-вида"
              className="hidden @[300px]:inline-flex px-2 py-1.5 text-xs font-medium rounded-md text-[#2563EB] hover:bg-[#EFF6FF] items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Camera className="w-3.5 h-3.5" />
              <span className="hidden @[470px]:inline">PNG</span>
            </button>
          </div>
        )}
      </div>
    );
  },
);

Viewer3D.displayName = 'Viewer3D';
