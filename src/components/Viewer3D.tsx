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
  Compass,
  CornerUpLeft,
  CornerUpRight,
  Eye,
  Footprints,
  LogOut,
  PackagePlus,
  RotateCcw,
  RotateCw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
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
  buildWalkObstacles,
  computeWalkMinimapTransform,
  isWalkInputActive,
  minimapToWorld,
  moveWithCollisions,
  resolveWalkCollisions,
  stepWalk,
  walkBoxCorners,
  walkDirection,
  walkInputFromKeys,
  worldToMinimap,
  yawFromDirection,
  type WalkBox,
  type WalkPose,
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

type CameraPreset = 'overview' | 'top' | 'inside';

/** Вертикальный угол обзора орбитальной камеры и камеры режима «Прогулка» */
const ORBIT_FOV_DEG = 46;
const WALK_FOV_DEG = 70;
/** Чувствительность осмотра мышью в «Прогулке», рад/px */
const WALK_LOOK_RAD_PER_PX = 0.0045;
/** Шаг от прокрутки колесом/тачпадом в «Прогулке», м/px */
const WALK_WHEEL_METERS_PER_PX = 0.004;
/** Короткое нажатие клавиши или кнопки-стрелки длится не меньше этого времени (заметный шаг), мс */
const WALK_MIN_KEY_HOLD_MS = 130;
/** Размер мини-карты «Прогулки», CSS px */
const WALK_MINIMAP_SIZE_PX = 148;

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
      savedPosition: null,
      savedTarget: null,
    });
    const walkBoxesRef = useRef<WalkBox[]>([]);
    const sceneScaleRef = useRef<number>(1);
    const minimapRef = useRef<HTMLCanvasElement>(null);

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

    /** Мини-карта «Прогулки»: стены, предметы, положение и направление взгляда наблюдателя */
    const drawWalkMinimap = useCallback(() => {
      const canvas = minimapRef.current;
      if (!canvas) return;
      const size = WALK_MINIMAP_SIZE_PX;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const px = Math.round(size * dpr);
      if (canvas.width !== px || canvas.height !== px) {
        canvas.width = px;
        canvas.height = px;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = '#F8FAFC';
      ctx.fillRect(0, 0, size, size);

      const t = computeWalkMinimapTransform(boundsRef.current, size, 10);
      const drawBoxes = (kind: WalkBox['kind'], fill: string) => {
        ctx.fillStyle = fill;
        ctx.strokeStyle = fill;
        ctx.lineWidth = 1;
        for (const box of walkBoxesRef.current) {
          if (box.kind !== kind) continue;
          const corners = walkBoxCorners(box);
          ctx.beginPath();
          corners.forEach((c, i) => {
            const p = worldToMinimap(t, c.x, c.z);
            if (i === 0) ctx.moveTo(p.px, p.py);
            else ctx.lineTo(p.px, p.py);
          });
          ctx.closePath();
          ctx.fill();
          // Обводка, чтобы тонкие стены большого плана не исчезали
          ctx.stroke();
        }
      };
      drawBoxes('object', '#CBD5E1');
      drawBoxes('wall', '#334155');

      const { pose } = walkRef.current;
      const me = worldToMinimap(t, pose.x, pose.z);
      const cx = Math.max(5, Math.min(size - 5, me.px));
      const cy = Math.max(5, Math.min(size - 5, me.py));
      const dir = walkDirection(pose.yaw);
      const heading = Math.atan2(dir.z, dir.x);
      ctx.fillStyle = 'rgba(37, 99, 235, 0.26)';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, 26, heading - 0.55, heading + 0.55);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#2563EB';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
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
    }, [clearWalkKeys]);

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

      // Камера уже на уровне глаз (пресет «Внутри») — остаёмся на её месте
      const fromEyeLevel = camera.position.y <= 2.5;
      const startX = fromEyeLevel ? camera.position.x : controls.target.x;
      const startZ = fromEyeLevel ? camera.position.z : controls.target.z;
      const start = walk.collide
        ? resolveWalkCollisions(startX, startZ, walkBoxesRef.current)
        : { x: startX, z: startZ };

      walk.pose = { x: start.x, z: start.z, yaw, pitch: 0 };
      clearWalkKeys();
      walk.active = true;
      controls.enabled = false;
      camera.fov = WALK_FOV_DEG;
      camera.updateProjectionMatrix();
      userInteractedRef.current = true;
      applyWalkCamera();
      setWalkMode(true);
      requestRenderRef.current();
    }, [applyWalkCamera, clearWalkKeys]);

    /** Мгновенный переход наблюдателя в точку пола (двойной клик в 3D, клик по мини-карте) */
    const teleportWalker = useCallback((x: number, z: number) => {
      const walk = walkRef.current;
      if (!walk.active) return;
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
      } else if (preset === 'top') {
        camera.position.set(0, Math.max(12, span * 1.4 * aspectBoost), 0.01);
        controls.target.set(0, 0, 0);
      } else {
        // Внутренний осмотр на уровне глаз человека (~1.65 м)
        camera.position.set(-span * 0.18, 1.65, span * 0.24);
        controls.target.set(span * 0.15, 1.45, -span * 0.15);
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
        } else if (host.dataset.walk) {
          delete host.dataset.walk;
          delete host.dataset.walkX;
          delete host.dataset.walkZ;
          delete host.dataset.walkYaw;
        }
      }

      /** Кадр «Прогулки»: шаг по зажатым клавишам, затем камера и мини-карта */
      function advanceWalk(now: number) {
        const walk = walkRef.current;
        const input = walkInputFromKeys(walk.keys);
        if (isWalkInputActive(input)) {
          const dt = walk.lastTs > 0 ? Math.min(0.25, (now - walk.lastTs) / 1000) : 1 / 60;
          walk.lastTs = now;
          walk.pose = stepWalk(walk.pose, input, dt, walk.collide ? walkBoxesRef.current : null);
        } else {
          walk.lastTs = 0;
        }
        applyWalkCamera();
        drawWalkMinimap();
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
            const walking = walk.active && isWalkInputActive(walkInputFromKeys(walk.keys));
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
      };

      // Двойной клик по видимому участку пола в «Прогулке» — перейти в эту точку
      const onDblClick = (e: MouseEvent) => {
        if (!walkRef.current.active || latestPropsRef.current.tool === 'object') return;
        const hit = raycastFloorPlane(e.clientX, e.clientY);
        if (!hit) return;
        const floorDist = _raycaster.ray.origin.distanceTo(hit);
        const blockers = _raycaster.intersectObjects(
          [...wallGroupsRef.current, ...furnitureGroupsRef.current],
          true,
        );
        // Точка закрыта стеной или предметом — это клик по ним, а не по полу
        if (blockers.length > 0 && blockers[0].distance < floorDist) return;
        teleportWalker(hit.x, hit.z);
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
      domEl.addEventListener('dblclick', onDblClick);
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
        domEl.removeEventListener('dblclick', onDblClick);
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
        clearWalkKeys();
        setWalkMode(false);
      };
    }, [applyCameraPreset, applyWalkCamera, clearWalkKeys, drawWalkMinimap, teleportWalker]);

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
          exitWalk(true);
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
    }, [exitWalk, pressWalkKey, releaseWalkKey, clearWalkKeys]);

    // Мини-карта появляется в разметке после входа в «Прогулку» — рисуем её сразу
    useEffect(() => {
      if (walkMode) drawWalkMinimap();
    }, [walkMode, drawWalkMinimap]);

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
      sceneScaleRef.current = mPerUnit;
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
    }, [floor, rooms, selection, applyCameraPreset]);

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
          if (walkRef.current.active) applyWalkCamera();
          else controls.update();
          renderer.render(scene, camera);
          const url = renderer.domElement.toDataURL('image/png');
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
          isPlacingIn3D ? 'cursor-crosshair' : tool === 'pan' || walkMode ? 'cursor-grab' : ''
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
                className="pointer-events-auto bg-white border border-[#93C5FD] rounded-lg px-3.5 py-2 shadow-sm flex items-center gap-2.5 text-xs text-[#0F172A]"
              >
                <Footprints className="w-4 h-4 text-[#2563EB] shrink-0" />
                <span>
                  <strong>Прогулка.</strong> Стрелки или WASD — идти, Shift — быстрее, мышь —
                  осмотреться, двойной клик по полу — перейти, Esc — выйти.
                </span>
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

        {/* Мини-карта «Прогулки»: где стоит наблюдатель и куда смотрит; клик — перейти в точку */}
        {!webglError && walkMode && (
          <canvas
            ref={minimapRef}
            data-testid="walk-minimap"
            role="img"
            aria-label="Мини-карта: положение на плане. Клик переносит в выбранную точку"
            title="Клик — перейти в эту точку плана"
            onPointerDown={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              if (rect.width <= 0) return;
              const k = WALK_MINIMAP_SIZE_PX / rect.width;
              const t = computeWalkMinimapTransform(boundsRef.current, WALK_MINIMAP_SIZE_PX, 10);
              const p = minimapToWorld(t, (e.clientX - rect.left) * k, (e.clientY - rect.top) * k);
              teleportWalker(p.x, p.z);
            }}
            style={{ width: WALK_MINIMAP_SIZE_PX, height: WALK_MINIMAP_SIZE_PX }}
            className="absolute left-3 bottom-14 z-10 hidden @[340px]:block rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] shadow-sm cursor-pointer"
          />
        )}

        {/* Компактная нижняя панель управления камерой и масштабом 3D (без backdrop-blur поверх WebGL) */}
        {!webglError && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 max-w-[calc(100%-16px)] bg-white border border-[#CBD5E1] rounded-lg shadow-sm px-1.5 py-1 flex flex-nowrap items-center justify-center gap-1 whitespace-nowrap">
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
                  className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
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
                  className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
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
                  className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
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
                  className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] active:bg-[#DBEAFE] transition-colors touch-none select-none"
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
                  className={`px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    walkCollide
                      ? 'text-[#334155] hover:bg-[#F1F5F9]'
                      : 'bg-[#0F172A] text-white'
                  }`}
                >
                  <BrickWall className="w-3.5 h-3.5" />
                  <span className="hidden @[460px]:inline">Сквозь стены</span>
                </button>
                <button
                  type="button"
                  onClick={() => exitWalk(true)}
                  data-testid="walk-mode-exit"
                  aria-label="Выйти из прогулки"
                  title="Выйти из прогулки (Esc)"
                  className="px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors bg-[#2563EB] text-white hover:bg-[#1D4ED8]"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Выйти</span>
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
                  <span className="hidden @[460px]:inline">Общий вид</span>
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
                  <span className="hidden @[460px]:inline">Сверху</span>
                </button>
                <button
                  type="button"
                  onClick={() => applyCameraPreset('inside')}
                  aria-label="Внутри"
                  title="Внутри"
                  className={`px-2 py-1.5 text-xs font-medium rounded-md inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                    activePreset === 'inside'
                      ? 'bg-[#0F172A] text-white'
                      : 'text-[#334155] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span className="hidden @[460px]:inline">Внутри</span>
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
                  <span className="hidden @[460px]:inline">Прогулка</span>
                </button>
                <div className="w-px h-4 bg-[#E2E8F0] mx-0.5 shrink-0" aria-hidden="true" />
                <button
                  type="button"
                  onClick={() => zoomCameraBy(1.25)}
                  aria-label="Уменьшить масштаб 3D"
                  title="Отдалить 3D-камеру"
                  className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => zoomCameraBy(0.8)}
                  aria-label="Увеличить масштаб 3D"
                  title="Приблизить 3D-камеру"
                  className="p-1.5 rounded-md text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] transition-colors"
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </React.Fragment>
            )}
            <div className="w-px h-4 bg-[#E2E8F0] mx-0.5 shrink-0" aria-hidden="true" />
            <button
              type="button"
              onClick={onRequestExportPng}
              aria-label="Сохранить PNG 3D-вида"
              title="Сохранить PNG 3D-вида"
              className="px-2 py-1.5 text-xs font-medium rounded-md text-[#2563EB] hover:bg-[#EFF6FF] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Camera className="w-3.5 h-3.5" />
              <span className="hidden @[460px]:inline">PNG</span>
            </button>
          </div>
        )}
      </div>
    );
  },
);

Viewer3D.displayName = 'Viewer3D';
