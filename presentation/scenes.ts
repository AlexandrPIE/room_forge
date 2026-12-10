/**
 * 3D-сцены презентации RoomForge. Используют настоящие модули проекта:
 * сборку этажа (`sceneBuilder`), процедурные модели мебели (`furnitureMesh`),
 * каталог, поиск помещений и 2D-обозначения (`planSymbols`).
 *
 * Сборка: `npm run presentation` (esbuild → один HTML-файл).
 * Каждая сцена рисуется только пока её слайд активен.
 */
import * as THREE from 'three';
import {
  buildFloorSceneGroup,
  createArchitecturalMaterials,
  createFloorTileTexture,
} from '../src/three/sceneBuilder';
import { buildFurnitureGroup, createFurnitureMaterials } from '../src/three/furnitureMesh';
import { createDemoMallProject } from '../src/model/defaults';
import { detectRooms } from '../src/geometry/rooms';
import { FURNITURE_CATALOG, getCatalogItem } from '../src/model/catalog';
import { drawPlanSymbol } from '../src/components/planSymbols';
import type { FloorData, FloorObject, FurnitureKind, Opening, Wall } from '../src/model/types';

const REDUCED_MOTION =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const easeOutCubic = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
const easeInOut = (t: number) => {
  const x = Math.min(1, Math.max(0, t));
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const clamp01 = (t: number) => Math.min(1, Math.max(0, t));

// ---------------------------------------------------------------------------
// Общая обвязка: рендерер, свет, размер, цикл
// ---------------------------------------------------------------------------

interface Stage {
  slideIndex: number;
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  /** Время с момента активации слайда, с (по часам, а не по кадрам) */
  elapsed: number;
  startedAt: number;
  active: boolean;
  /** Сцена скрыта под роликом «Наше решение» и не рисуется */
  paused?: boolean;
  onActivate(): void;
  update(dt: number, t: number): void;
  resize(): void;
}

export function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  return renderer;
}

export function addStudioLights(scene: THREE.Scene, span: number): THREE.DirectionalLight {
  scene.add(new THREE.HemisphereLight(0xf4f8ff, 0x9aa9bc, 1.2));
  const key = new THREE.DirectionalLight(0xfff6e8, 2.1);
  key.position.set(span * 0.6, span * 1.1, span * 0.45);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  const c = key.shadow.camera as THREE.OrthographicCamera;
  c.left = -span;
  c.right = span;
  c.top = span;
  c.bottom = -span;
  c.near = 0.5;
  c.far = span * 4;
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xdbe8ff, 0.7);
  rim.position.set(-span, span * 0.5, -span * 0.8);
  scene.add(rim);
  return key;
}

/** Расстояние, на котором сфера радиуса r целиком помещается в кадр с учётом пропорций */
export function fitDistance(camera: THREE.PerspectiveCamera, r: number): number {
  const vHalf = THREE.MathUtils.degToRad(camera.fov) / 2;
  const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
  return r / Math.sin(Math.min(vHalf, hHalf));
}

/** Подставка под модель: светлый матовый диск с тонким акцентным кантом (светлая тема презентации) */
function createGlassPlinth(radius: number): THREE.Group {
  const g = new THREE.Group();
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius * 1.01, 0.18, 96),
    new THREE.MeshStandardMaterial({ color: 0xd9e3ee, roughness: 0.85, metalness: 0 }),
  );
  disc.position.y = -0.11;
  disc.receiveShadow = true;
  g.add(disc);
  const top = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.995, 96),
    new THREE.MeshStandardMaterial({ color: 0xeef3f8, roughness: 0.9, metalness: 0 }),
  );
  top.rotation.x = -Math.PI / 2;
  top.position.y = -0.018;
  top.receiveShadow = true;
  g.add(top);
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 1.005, 0.025, 12, 160),
    new THREE.MeshBasicMaterial({ color: 0x0b6ea8 }),
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.02;
  g.add(ring);
  return g;
}

/** Убирает служебную плиту «земли» из группы этажа: в презентации модель стоит на подставке */
function stripGround(group: THREE.Group, groundMaterial: THREE.Material): void {
  for (const child of [...group.children]) {
    if (child instanceof THREE.Mesh && child.material === groundMaterial) group.remove(child);
  }
}

/** Перетаскивание мышью/пальцем поворачивает модель вокруг вертикали */
function attachDragRotate(canvas: HTMLCanvasElement, onDelta: (dx: number) => void): void {
  let dragging = false;
  let lastX = 0;
  canvas.addEventListener('pointerdown', (e) => {
    dragging = true;
    lastX = e.clientX;
    canvas.setPointerCapture(e.pointerId);
    canvas.style.cursor = 'grabbing';
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    onDelta(e.clientX - lastX);
    lastX = e.clientX;
  });
  const stop = () => {
    dragging = false;
    canvas.style.cursor = 'grab';
  };
  canvas.addEventListener('pointerup', stop);
  canvas.addEventListener('pointercancel', stop);
  canvas.style.cursor = 'grab';
}

/**
 * Размер буфера считается по раскладке (clientWidth), а не по getBoundingClientRect:
 * неактивные слайды повёрнуты в 3D, их прямоугольник искажён. Масштаб сцены 1920×1080
 * под окно публикует навигация презентации в `window.__stageScale`.
 */
function sizeRenderer(stage: Stage, canvas: HTMLCanvasElement): void {
  const w = Math.max(1, canvas.clientWidth);
  const h = Math.max(1, canvas.clientHeight);
  const stageScale = (window as unknown as { __stageScale?: number }).__stageScale ?? 1;
  stage.renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * stageScale, 2));
  stage.renderer.setSize(w, h, false);
  stage.camera.aspect = w / h;
  stage.camera.updateProjectionMatrix();
}

// ---------------------------------------------------------------------------
// Сцена 1. Демо-этаж торгового центра: стены «вырастают», затем облёт
// ---------------------------------------------------------------------------

function createMallStage(canvas: HTMLCanvasElement, slideIndex: number): Stage {
  const renderer = createRenderer(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(34, 1, 0.1, 400);

  const project = createDemoMallProject();
  const floor = project.floor;
  const rooms = detectRooms(floor.walls, floor.calibration).rooms;
  const archMats = createArchitecturalMaterials(false, createFloorTileTexture(8));
  const furnMats = createFurnitureMaterials(false);
  const { group, bounds, wallGroups, furnitureGroups } = buildFloorSceneGroup(
    floor,
    rooms,
    null,
    archMats,
    furnMats,
    true,
  );
  stripGround(group, archMats.baseGround);
  const span = Math.max(bounds.width, bounds.depth);
  scene.add(group);
  const plinth = createGlassPlinth(span * 0.66);
  scene.add(plinth);
  addStudioLights(scene, span);

  let azimuthOffset = 0;
  attachDragRotate(canvas, (dx) => (azimuthOffset += dx * 0.006));

  const stage: Stage = {
    slideIndex,
    renderer,
    scene,
    camera,
    elapsed: 0,
    startedAt: 0,
    active: false,
    onActivate() {
      stage.startedAt = performance.now() - (REDUCED_MOTION ? 99_000 : 0);
    },
    update(_dt, t) {
      // Стены поднимаются волной, затем «приземляется» оборудование
      wallGroups.forEach((wg, i) => {
        const k = easeOutCubic((t - 0.25 - i * 0.12) / 0.9);
        wg.scale.y = Math.max(0.001, k);
      });
      furnitureGroups.forEach((fg, i) => {
        const k = easeOutCubic((t - 1.3 - i * 0.08) / 0.6);
        fg.scale.setScalar(Math.max(0.001, k));
        fg.position.y = (1 - k) * 1.2;
      });
      const az = -0.75 + t * 0.12 + azimuthOffset;
      const intro = easeInOut(t / 2.4);
      const dist = fitDistance(camera, span * 0.6) * (1.3 - 0.3 * intro);
      const elev = 1.05 - 0.45 * intro;
      camera.position.set(
        Math.sin(az) * Math.cos(elev) * dist,
        Math.sin(elev) * dist,
        Math.cos(az) * Math.cos(elev) * dist,
      );
      camera.lookAt(0, 0.2, 0);
      plinth.rotation.y = -t * 0.05;
    },
    resize() {
      sizeRenderer(stage, canvas);
    },
  };
  return stage;
}

// ---------------------------------------------------------------------------
// Сцена 2. Квартира: план → распознавание (скан) → стены → 3D
// ---------------------------------------------------------------------------

export const APT_W = 10;
export const APT_D = 7;

function wall(id: string, x1: number, y1: number, x2: number, y2: number, t = 0.12): Wall {
  return { id, start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thicknessMeters: t, heightMeters: 2.8 };
}

function opening(
  id: string,
  wallId: string,
  type: 'door' | 'window',
  positionRatio: number,
  widthMeters: number,
): Opening {
  return type === 'door'
    ? { id, wallId, type, positionRatio, widthMeters, heightMeters: 2.1, sillHeightMeters: 0 }
    : { id, wallId, type, positionRatio, widthMeters, heightMeters: 1.4, sillHeightMeters: 0.9 };
}

function item(
  kind: FurnitureKind,
  x: number,
  y: number,
  rotationRadians = 0,
  size?: { w?: number; d?: number },
): FloorObject {
  const spec = getCatalogItem(kind);
  return {
    id: `apt-${kind}-${x}-${y}`,
    kind,
    position: { x, y },
    rotationRadians,
    widthMeters: size?.w ?? spec.defaultWidthMeters,
    depthMeters: size?.d ?? spec.defaultDepthMeters,
    heightMeters: spec.defaultHeightMeters,
  };
}

/** Офис с производством 10 × 7 м: опен-спейс, переговорная, серверная и цех */
export function createApartmentFloor(): FloorData {
  const P = Math.PI;
  const walls: Wall[] = [
    wall('north', 0, 0, APT_W, 0, 0.25),
    wall('east', APT_W, 0, APT_W, APT_D, 0.25),
    wall('south', APT_W, APT_D, 0, APT_D, 0.25),
    wall('west', 0, APT_D, 0, 0, 0.25),
    wall('bedroom', 6, 0, 6, APT_D),
    wall('living', 0, 4.5, 6, 4.5),
    wall('bath', 3.5, 4.5, 3.5, APT_D),
  ];
  const openings: Opening[] = [
    opening('d-entry', 'west', 'door', 0.57, 0.9),
    opening('d-bed', 'bedroom', 'door', 0.3, 0.9),
    opening('d-kitchen', 'living', 'door', 0.48, 0.9),
    opening('d-bath', 'living', 'door', 0.89, 0.7),
    opening('w-living-1', 'north', 'window', 0.18, 1.4),
    opening('w-living-2', 'north', 'window', 0.45, 1.4),
    opening('w-bed', 'east', 'window', 0.25, 1.4),
    opening('w-kitchen', 'south', 'window', 0.9, 1.0),
  ];
  const objects: FloorObject[] = [
    // Опен-спейс: два ряда рабочих мест и шкаф с документами
    ...[1.3, 2.6, 3.9].flatMap((x) => [item('desk', x, 0.8), item('desk', x, 2.4)]),
    item('bookcase', 5.76, 3.5, P / 2),
    // Переговорная: стол и экран на стене
    item('table', 1.75, 5.8, 0, { w: 1.6, d: 0.9 }),
    item('tv-stand', 0.35, 5.8, -P / 2),
    // Цех: паллетный стеллаж у южной стены
    item('pallet-rack', 7.6, 6.45, P, { d: 0.8 }),
  ];
  return { background: null, calibration: { metersPerUnit: 1 }, walls, openings, objects };
}


// ---------------------------------------------------------------------------
// Офисное и производственное оборудование, которого нет в каталоге приложения:
// серверные стойки, станки, верстак, офисные кресла и мониторы. Модели собраны
// здесь, только для презентации, и не попадают в формат проекта.
// ---------------------------------------------------------------------------

export type OfficeKind = 'server-rack' | 'cnc' | 'lathe' | 'drill-press' | 'workbench' | 'office-chair' | 'monitor';

export interface OfficeItem {
  kind: OfficeKind;
  x: number;
  y: number;
  rot: number;
  w: number;
  d: number;
}

const OFFICE_SIZE: Record<OfficeKind, { w: number; d: number; fill: string; stroke: string }> = {
  'server-rack': { w: 0.58, d: 1.0, fill: '#CBD5E1', stroke: '#1F2937' },
  cnc: { w: 2.0, d: 1.3, fill: '#DBEAFE', stroke: '#1E3A8A' },
  lathe: { w: 2.4, d: 0.8, fill: '#D1E7DD', stroke: '#2F5D4E' },
  'drill-press': { w: 0.6, d: 0.6, fill: '#D1E7DD', stroke: '#2F5D4E' },
  workbench: { w: 1.6, d: 0.7, fill: '#F1E4D3', stroke: '#7C5A3A' },
  'office-chair': { w: 0.58, d: 0.58, fill: '#E2E8F0', stroke: '#1F2937' },
  monitor: { w: 0.6, d: 0.5, fill: '#1F2937', stroke: '#0F172A' },
};

function office(kind: OfficeKind, x: number, y: number, rot = 0): OfficeItem {
  const s = OFFICE_SIZE[kind];
  return { kind, x, y, rot, w: s.w, d: s.d };
}

export function createOfficeEquipment(): OfficeItem[] {
  const P = Math.PI;
  return [
    // Опен-спейс: мониторы и кресла у шести рабочих мест
    ...[1.3, 2.6, 3.9].flatMap((x) => [
      office('monitor', x, 0.8),
      office('office-chair', x, 1.45, P),
      office('monitor', x, 2.4),
      office('office-chair', x, 3.05, P),
    ]),
    // Переговорная: кресла вокруг стола
    office('office-chair', 1.3, 4.95),
    office('office-chair', 2.1, 4.95),
    office('office-chair', 1.3, 6.55, P),
    office('office-chair', 2.1, 6.55, P),
    office('office-chair', 2.95, 5.8, P / 2),
    // Серверная: ряд стоек вдоль южной стены, лицом к двери
    ...[3.88, 4.47, 5.06, 5.65].map((x) => office('server-rack', x, 6.35, P)),
    // Цех: фрезерный станок с ЧПУ, токарный, сверлильный и верстак
    office('cnc', 8.3, 1.05),
    office('lathe', 8.2, 3.2),
    office('drill-press', 6.6, 4.6, -P / 2),
    office('workbench', 9.5, 5.0, P / 2),
    office('office-chair', 8.95, 5.0, -P / 2),
  ];
}

export interface OfficeMaterials {
  rackBody: THREE.MeshStandardMaterial;
  rackUnit: THREE.MeshStandardMaterial;
  ledGreen: THREE.MeshStandardMaterial;
  ledBlue: THREE.MeshStandardMaterial;
  machineGrey: THREE.MeshStandardMaterial;
  machineBlue: THREE.MeshStandardMaterial;
  machineGreen: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  dark: THREE.MeshStandardMaterial;
  wood: THREE.MeshStandardMaterial;
  fabric: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  screen: THREE.MeshStandardMaterial;
  red: THREE.MeshStandardMaterial;
  amber: THREE.MeshStandardMaterial;
}

export function createOfficeMaterials(): OfficeMaterials {
  const std = (color: number, roughness = 0.55, metalness = 0.1) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness });
  const glow = (color: number) =>
    new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.4, roughness: 0.4 });
  return {
    rackBody: std(0x1f2937, 0.42, 0.55),
    rackUnit: std(0x374151, 0.5, 0.4),
    ledGreen: glow(0x22c55e),
    ledBlue: glow(0x3b82f6),
    machineGrey: std(0x9ca3af, 0.45, 0.35),
    machineBlue: std(0x1e3a8a, 0.5, 0.2),
    machineGreen: std(0x3f6f5e, 0.55, 0.2),
    steel: std(0x64748b, 0.3, 0.8),
    dark: std(0x1f2937, 0.6, 0.2),
    wood: std(0xa67c52, 0.68, 0.05),
    fabric: std(0x334155, 0.9, 0),
    glass: new THREE.MeshStandardMaterial({
      color: 0xbfdbfe,
      roughness: 0.1,
      metalness: 0.1,
      transparent: true,
      opacity: 0.45,
    }),
    screen: new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      emissive: 0x1e40af,
      emissiveIntensity: 0.55,
      roughness: 0.25,
    }),
    red: glow(0xef4444),
    amber: glow(0xf59e0b),
  };
}

/** Собирает модель оборудования: опора на y = 0, «лицо» смотрит в +Z (как у моделей каталога) */
export function buildOfficeGroup(it: OfficeItem, m: OfficeMaterials, shadowMat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const box = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = !(mat as THREE.MeshStandardMaterial).transparent;
    mesh.receiveShadow = true;
    g.add(mesh);
    return mesh;
  };
  const cyl = (r: number, len: number, x: number, y: number, z: number, mat: THREE.Material, axis: 'x' | 'y' = 'y') => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 20), mat);
    mesh.position.set(x, y, z);
    if (axis === 'x') mesh.rotation.z = Math.PI / 2;
    mesh.castShadow = true;
    g.add(mesh);
    return mesh;
  };
  const { w: W, d: D } = it;
  if (it.kind !== 'monitor') {
    const shadow = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.06, D * 1.06), shadowMat);
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.012;
    g.add(shadow);
  }

  switch (it.kind) {
    case 'server-rack': {
      const H = 2.0;
      box(W, H, D, 0, H / 2, 0, m.rackBody);
      box(W - 0.06, 0.05, D - 0.06, 0, H + 0.025, 0, m.rackUnit);
      for (let i = 0; i < 9; i++) {
        const y = 0.22 + i * 0.19;
        box(W - 0.1, 0.13, 0.012, 0, y, D / 2 + 0.006, m.rackUnit);
        box(0.03, 0.02, 0.01, W / 2 - 0.1, y + 0.03, D / 2 + 0.014, i % 3 === 1 ? m.ledBlue : m.ledGreen);
        box(0.03, 0.02, 0.01, W / 2 - 0.15, y + 0.03, D / 2 + 0.014, m.ledGreen);
      }
      break;
    }
    case 'cnc': {
      const baseH = 0.35;
      const bodyH = 1.45;
      box(W, baseH, D, 0, baseH / 2, 0, m.dark);
      box(W * 0.96, bodyH, D * 0.9, 0, baseH + bodyH / 2, 0, m.machineGrey);
      const fz = (D * 0.9) / 2 + 0.008;
      box(W * 0.3, bodyH * 0.8, 0.016, -W * 0.3, baseH + bodyH * 0.45, fz, m.machineBlue);
      box(W * 0.3, bodyH * 0.8, 0.016, W * 0.02, baseH + bodyH * 0.45, fz, m.machineBlue);
      box(W * 0.2, bodyH * 0.38, 0.02, -W * 0.3, baseH + bodyH * 0.55, fz + 0.004, m.glass);
      box(W * 0.2, bodyH * 0.38, 0.02, W * 0.02, baseH + bodyH * 0.55, fz + 0.004, m.glass);
      // Пульт управления с экраном
      box(0.36, 0.52, 0.12, W * 0.36, baseH + bodyH * 0.62, fz + 0.06, m.dark);
      box(0.28, 0.2, 0.01, W * 0.36, baseH + bodyH * 0.7, fz + 0.125, m.screen);
      // Сигнальная колонна
      const tx = W * 0.4;
      const tz = -D * 0.3;
      cyl(0.02, 0.2, tx, baseH + bodyH + 0.1, tz, m.steel);
      cyl(0.045, 0.07, tx, baseH + bodyH + 0.24, tz, m.ledGreen);
      cyl(0.045, 0.07, tx, baseH + bodyH + 0.31, tz, m.amber);
      cyl(0.045, 0.07, tx, baseH + bodyH + 0.38, tz, m.red);
      break;
    }
    case 'lathe': {
      // Две тумбы, станина, передняя и задняя бабки, суппорт, патрон
      for (const sx of [-1, 1]) box(0.55, 0.8, D * 0.85, sx * (W / 2 - 0.32), 0.4, 0, m.machineGreen);
      box(W, 0.12, D * 0.55, 0, 0.86, 0, m.dark);
      box(W * 0.9, 0.06, 0.18, 0.05, 0.95, 0.02, m.steel);
      box(0.6, 0.5, D * 0.8, -W / 2 + 0.32, 1.17, 0, m.machineGreen);
      cyl(0.16, 0.12, -W / 2 + 0.68, 1.15, 0, m.steel, 'x');
      cyl(0.03, 0.9, -W / 2 + 1.15, 1.15, 0, m.steel, 'x');
      box(0.3, 0.3, 0.34, W / 2 - 0.4, 1.13, 0, m.machineGreen);
      box(0.36, 0.14, D * 0.62, 0.05, 1.05, 0.05, m.machineGreen);
      box(0.12, 0.1, 0.12, 0.05, 1.17, 0.12, m.dark);
      box(W, 0.45, 0.025, 0, 1.15, -D / 2 + 0.02, m.machineGrey);
      break;
    }
    case 'drill-press': {
      box(W * 0.9, 0.08, D * 0.9, 0, 0.04, 0, m.machineGreen);
      cyl(0.05, 1.55, 0, 0.85, -D * 0.25, m.steel);
      box(W * 0.6, 0.04, D * 0.5, 0, 0.75, D * 0.05, m.steel);
      box(0.3, 0.32, 0.45, 0, 1.45, -D * 0.05, m.machineGreen);
      cyl(0.11, 0.22, 0, 1.68, -D * 0.25, m.machineGreen);
      cyl(0.015, 0.2, 0, 1.2, D * 0.08, m.steel);
      box(0.3, 0.02, 0.02, 0.18, 1.4, D * 0.2, m.steel);
      break;
    }
    case 'workbench': {
      const H = 0.9;
      box(W, 0.05, D, 0, H - 0.025, 0, m.wood);
      for (const sx of [-1, 1])
        for (const sz of [-1, 1]) box(0.05, H - 0.05, 0.05, sx * (W / 2 - 0.05), (H - 0.05) / 2, sz * (D / 2 - 0.05), m.steel);
      box(W - 0.1, 0.03, D - 0.1, 0, 0.2, 0, m.steel);
      // Перфопанель с инструментом и тиски
      box(W, 0.7, 0.03, 0, H + 0.4, -D / 2 + 0.015, m.machineGrey);
      for (let i = 0; i < 6; i++) box(0.05, 0.22, 0.03, -W / 2 + 0.25 + i * 0.22, H + 0.42, -D / 2 + 0.045, i % 2 ? m.red : m.dark);
      box(0.22, 0.12, 0.18, W / 2 - 0.2, H + 0.06, D / 2 - 0.12, m.machineBlue);
      break;
    }
    case 'office-chair': {
      for (let i = 0; i < 5; i++) {
        const leg = new THREE.Mesh(new THREE.BoxGeometry(0.27, 0.035, 0.05), m.dark);
        const a = (i / 5) * Math.PI * 2;
        leg.position.set(Math.cos(a) * 0.13, 0.05, Math.sin(a) * 0.13);
        leg.rotation.y = -a;
        leg.castShadow = true;
        g.add(leg);
      }
      cyl(0.025, 0.32, 0, 0.25, 0, m.steel);
      box(0.5, 0.08, 0.48, 0, 0.46, 0.02, m.fabric);
      box(0.46, 0.55, 0.07, 0, 0.8, -0.22, m.fabric);
      box(0.06, 0.24, 0.05, 0, 0.56, -0.22, m.dark);
      for (const sx of [-1, 1]) box(0.05, 0.03, 0.28, sx * 0.25, 0.66, 0.02, m.dark);
      break;
    }
    case 'monitor': {
      const top = 0.75; // высота столешницы письменного стола
      box(0.22, 0.012, 0.16, 0, top + 0.006, -0.1, m.dark);
      box(0.04, 0.24, 0.03, 0, top + 0.13, -0.12, m.dark);
      box(0.6, 0.36, 0.025, 0, top + 0.42, -0.09, m.dark);
      box(0.56, 0.32, 0.005, 0, top + 0.42, -0.075, m.screen);
      box(0.44, 0.015, 0.14, 0, top + 0.008, 0.12, m.machineGrey);
      break;
    }
  }
  return g;
}

/** Условное обозначение оборудования на 2D-плане (вид сверху) */
export function drawOfficeSymbol(ctx: CanvasRenderingContext2D, it: OfficeItem, pxPerM: number): void {
  const s = OFFICE_SIZE[it.kind];
  const w = it.w * pxPerM;
  const d = it.d * pxPerM;
  ctx.fillStyle = s.fill;
  ctx.strokeStyle = s.stroke;
  ctx.lineWidth = 2;
  if (it.kind === 'monitor') {
    ctx.fillRect(-w / 2, -d * 0.3, w, d * 0.12);
    return;
  }
  if (it.kind === 'office-chair') {
    ctx.beginPath();
    ctx.arc(0, 0, w * 0.42, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = s.stroke;
    ctx.fillRect(-w * 0.36, -d * 0.48, w * 0.72, d * 0.14);
    return;
  }
  ctx.fillRect(-w / 2, -d / 2, w, d);
  ctx.strokeRect(-w / 2, -d / 2, w, d);
  ctx.beginPath();
  if (it.kind === 'server-rack') {
    for (let i = 1; i < 5; i++) {
      ctx.moveTo(-w / 2 + 4, -d / 2 + (d * i) / 5);
      ctx.lineTo(w / 2 - 4, -d / 2 + (d * i) / 5);
    }
  } else if (it.kind === 'cnc') {
    ctx.rect(-w * 0.36, -d * 0.3, w * 0.5, d * 0.6);
    ctx.moveTo(w * 0.28, -d * 0.2);
    ctx.lineTo(w * 0.28, d * 0.2);
  } else if (it.kind === 'lathe') {
    ctx.moveTo(-w / 2 + 0.6 * pxPerM, 0);
    ctx.lineTo(w / 2 - 0.25 * pxPerM, 0);
    ctx.moveTo(-w / 2 + 0.75 * pxPerM, 0);
    ctx.arc(-w / 2 + 0.68 * pxPerM, 0, 0.08 * pxPerM, 0, Math.PI * 2);
  } else if (it.kind === 'drill-press') {
    ctx.moveTo(w * 0.2, 0);
    ctx.arc(0, 0, w * 0.2, 0, Math.PI * 2);
  } else if (it.kind === 'workbench') {
    ctx.moveTo(-w / 2, -d / 2 + 6);
    ctx.lineTo(w / 2, -d / 2 + 6);
  }
  ctx.stroke();
}

/** Рисует 2D-план квартиры (стены и условные обозначения проекта) в canvas-текстуру */
function createPlanTexture(
  floor: FloorData,
  equipment: OfficeItem[],
  pxPerM: number,
  margin: number,
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((APT_W + margin * 2) * pxPerM);
  canvas.height = Math.round((APT_D + margin * 2) * pxPerM);
  const ctx = canvas.getContext('2d')!;
  const toPx = (m: number) => (m + margin) * pxPerM;
  ctx.fillStyle = '#F7FAFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  // Сетка «миллиметровки»
  ctx.strokeStyle = 'rgba(14,77,146,0.10)';
  ctx.lineWidth = 1;
  for (let x = 0; x <= canvas.width; x += pxPerM / 2) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }
  for (let y = 0; y <= canvas.height; y += pxPerM / 2) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
  // Мебель — теми же обозначениями, что в 2D-редакторе
  for (const obj of floor.objects) {
    const spec = getCatalogItem(obj.kind);
    ctx.save();
    ctx.translate(toPx(obj.position.x), toPx(obj.position.y));
    ctx.rotate(obj.rotationRadians);
    drawPlanSymbol(ctx, obj.kind, obj.widthMeters * pxPerM, obj.depthMeters * pxPerM, {
      fill: spec.planFill,
      stroke: spec.planStroke,
      accent: spec.modelColor,
      lineWidth: 2,
    });
    ctx.restore();
  }
  for (const it of equipment) {
    ctx.save();
    ctx.translate(toPx(it.x), toPx(it.y));
    ctx.rotate(it.rot);
    drawOfficeSymbol(ctx, it, pxPerM);
    ctx.restore();
  }
  // Стены
  ctx.strokeStyle = '#102033';
  ctx.lineCap = 'square';
  for (const w of floor.walls) {
    ctx.lineWidth = w.thicknessMeters * pxPerM;
    ctx.beginPath();
    ctx.moveTo(toPx(w.start.x), toPx(w.start.y));
    ctx.lineTo(toPx(w.end.x), toPx(w.end.y));
    ctx.stroke();
  }
  // Проёмы: «вырезаем» белым и рисуем дугу двери / линию окна
  for (const op of floor.openings) {
    const w = floor.walls.find((x) => x.id === op.wallId)!;
    const dx = w.end.x - w.start.x;
    const dy = w.end.y - w.start.y;
    const len = Math.hypot(dx, dy);
    const ux = dx / len;
    const uy = dy / len;
    const cx = w.start.x + dx * op.positionRatio;
    const cy = w.start.y + dy * op.positionRatio;
    const half = op.widthMeters / 2;
    ctx.strokeStyle = '#F7FAFF';
    ctx.lineWidth = w.thicknessMeters * pxPerM + 2;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(toPx(cx - ux * half), toPx(cy - uy * half));
    ctx.lineTo(toPx(cx + ux * half), toPx(cy + uy * half));
    ctx.stroke();
    ctx.lineWidth = 2;
    ctx.strokeStyle = op.type === 'door' ? '#0E4D92' : '#3B82F6';
    if (op.type === 'door') {
      const hx = toPx(cx - ux * half);
      const hy = toPx(cy - uy * half);
      const r = op.widthMeters * pxPerM;
      const a0 = Math.atan2(uy, ux);
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.arc(hx, hy, r, a0, a0 + Math.PI / 2);
      ctx.stroke();
    } else {
      ctx.beginPath();
      ctx.moveTo(toPx(cx - ux * half), toPx(cy - uy * half));
      ctx.lineTo(toPx(cx + ux * half), toPx(cy + uy * half));
      ctx.stroke();
    }
  }
  // Масштабная линейка «2 m» — её находит автокалибровка
  ctx.strokeStyle = '#102033';
  ctx.lineWidth = 2;
  const sx = toPx(0);
  const sy = toPx(APT_D) + margin * pxPerM * 0.55;
  ctx.beginPath();
  ctx.moveTo(sx, sy);
  ctx.lineTo(sx + 2 * pxPerM, sy);
  ctx.moveTo(sx, sy - 6);
  ctx.lineTo(sx, sy + 6);
  ctx.moveTo(sx + 2 * pxPerM, sy - 6);
  ctx.lineTo(sx + 2 * pxPerM, sy + 6);
  ctx.stroke();
  ctx.fillStyle = '#102033';
  ctx.font = `600 ${Math.round(pxPerM * 0.28)}px "Manrope", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('2.00 m', sx + pxPerM, sy - 10);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Фазы анимации квартиры — синхронизируются со списком шагов на слайде */
const APARTMENT_PHASES = [
  { until: 1.6 }, // 0: PDF-план
  { until: 2.8 }, // 1: автокалибровка по «2.00 m»
  { until: 5.4 }, // 2: распознавание (скан, стены растут)
  { until: 6.8 }, // 3: проверка человеком (подсветка стен)
  { until: Infinity }, // 4: 2D + 3D
];

function createApartmentStage(canvas: HTMLCanvasElement, slideIndex: number): Stage {
  const renderer = createRenderer(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 200);

  const floor = createApartmentFloor();
  const rooms = detectRooms(floor.walls, floor.calibration).rooms;
  const archMats = createArchitecturalMaterials(false, createFloorTileTexture(8));
  const furnMats = createFurnitureMaterials(false);
  const { group, bounds, wallGroups, furnitureGroups } = buildFloorSceneGroup(
    floor,
    rooms,
    null,
    archMats,
    furnMats,
    true,
  );
  stripGround(group, archMats.baseGround);
  // Оборудование вне каталога: стойки, станки, кресла, мониторы
  const equipment = createOfficeEquipment();
  const officeMats = createOfficeMaterials();
  for (const it of equipment) {
    const g = buildOfficeGroup(it, officeMats, furnMats.shadowDisc);
    g.position.set(it.x - bounds.centerX, 0, it.y - bounds.centerZ);
    g.rotation.y = -it.rot;
    group.add(g);
    furnitureGroups.push(g);
  }
  scene.add(group);
  addStudioLights(scene, 9);
  const plinth = createGlassPlinth(7.4);
  scene.add(plinth);

  // Плоскость с 2D-планом (подложка PDF), лежит на полу
  const margin = 0.9;
  const planTex = createPlanTexture(floor, equipment, 120, margin);
  const planMat = new THREE.MeshBasicMaterial({ map: planTex, transparent: true, opacity: 1, depthWrite: false });
  const plan = new THREE.Mesh(new THREE.PlaneGeometry(APT_W + margin * 2, APT_D + margin * 2), planMat);
  plan.rotation.x = -Math.PI / 2;
  plan.position.set(APT_W / 2 - bounds.centerX, 0.012, APT_D / 2 - bounds.centerZ);
  plan.renderOrder = 1;
  scene.add(plan);

  // Луч сканирования: светящаяся полоса, идущая слева направо
  const scanMat = new THREE.MeshBasicMaterial({
    color: 0x7fb6ff,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const scan = new THREE.Mesh(new THREE.PlaneGeometry(0.16, APT_D + margin * 2, 1, 1), scanMat);
  scan.rotation.x = -Math.PI / 2;
  scan.position.y = 0.05;
  scene.add(scan);
  const scanWallMat = scanMat.clone();
  const scanWall = new THREE.Mesh(new THREE.PlaneGeometry(APT_D + margin * 2, 3.2), scanWallMat);
  scanWall.rotation.y = Math.PI / 2;
  scanWall.position.y = 1.6;
  scene.add(scanWall);

  // Подсветка «предварительного распознавания»: синие линии по осям стен
  const proposal = new THREE.Group();
  const proposalMat = new THREE.MeshBasicMaterial({
    color: 0x3b82f6,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  for (const w of floor.walls) {
    const dx = w.end.x - w.start.x;
    const dy = w.end.y - w.start.y;
    const len = Math.hypot(dx, dy);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(len, 0.06, 0.06), proposalMat);
    bar.position.set((w.start.x + w.end.x) / 2 - bounds.centerX, 2.86, (w.start.y + w.end.y) / 2 - bounds.centerZ);
    bar.rotation.y = -Math.atan2(dy, dx);
    proposal.add(bar);
    for (const p of [w.start, w.end]) {
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), proposalMat);
      dot.position.set(p.x - bounds.centerX, 2.86, p.y - bounds.centerZ);
      proposal.add(dot);
    }
  }
  scene.add(proposal);

  // Порядок появления стен — по мере прохода луча (по левому краю стены)
  const wallMinX = floor.walls.map((w) => Math.min(w.start.x, w.end.x));
  const furnX = [...floor.objects.map((o) => o.position.x), ...equipment.map((o) => o.x)];

  let azimuthOffset = 0;
  attachDragRotate(canvas, (dx) => (azimuthOffset += dx * 0.006));
  let lastPhase = -1;

  const stage: Stage = {
    slideIndex,
    renderer,
    scene,
    camera,
    elapsed: 0,
    startedAt: 0,
    active: false,
    onActivate() {
      stage.startedAt = performance.now() - (REDUCED_MOTION ? 99_000 : 0);
      lastPhase = -1;
    },
    update(_dt, t) {
      const phase = APARTMENT_PHASES.findIndex((p) => t < p.until);
      if (phase !== lastPhase) {
        lastPhase = phase;
        window.dispatchEvent(new CustomEvent('apartment-phase', { detail: { phase } }));
      }
      // Положение луча: 2.8 с → 5.4 с проходит от -margin до APT_W + margin
      const scanT = clamp01((t - 2.8) / 2.6);
      const scanX = -margin + scanT * (APT_W + margin * 2);
      const scanOn = t > 2.8 && t < 5.6;
      scan.visible = scanWall.visible = scanOn || scanMat.opacity > 0.01;
      scanMat.opacity = scanOn ? 0.75 : Math.max(0, scanMat.opacity - 0.05);
      scanWallMat.opacity = scanOn ? 0.18 : Math.max(0, scanWallMat.opacity - 0.02);
      scan.position.x = scanX - bounds.centerX;
      scanWall.position.x = scanX - bounds.centerX;
      scanWall.position.z = APT_D / 2 - bounds.centerZ;

      wallGroups.forEach((wg, i) => {
        const passed = t > 2.8 && scanX >= wallMinX[i];
        const startAt = 2.8 + (clamp01((wallMinX[i] + margin) / (APT_W + margin * 2)) * 2.6);
        const k = passed || t > 5.4 ? easeOutCubic((t - startAt) / 0.9) : 0;
        wg.scale.y = Math.max(0.001, k);
      });
      furnitureGroups.forEach((fg, i) => {
        const startAt = 6.6 + (furnX[i] / APT_W) * 0.9;
        const k = easeOutCubic((t - startAt) / 0.55);
        fg.scale.setScalar(Math.max(0.001, k));
        fg.position.y = (1 - k) * 0.9;
      });
      // Проверка человеком: синие оси стен вспыхивают и гаснут
      const reviewK = t < 5.0 ? 0 : t < 5.6 ? (t - 5.0) / 0.6 : t < 6.6 ? 1 : 1 - (t - 6.6) / 0.8;
      proposalMat.opacity = clamp01(reviewK) * 0.95;
      proposal.visible = proposalMat.opacity > 0.01;
      // План бледнеет, когда появляется 3D
      planMat.opacity = 1 - clamp01((t - 6.4) / 1.2) * 0.82;

      // Камера: строго сверху (весь лист в кадре) → наклон в перспективу → облёт
      const tilt = easeInOut((t - 4.6) / 2.6);
      const vHalf = THREE.MathUtils.degToRad(camera.fov) / 2;
      const tanV = Math.tan(vHalf);
      const tanH = tanV * camera.aspect;
      const topDist = Math.max((APT_D / 2 + margin) / tanV, (APT_W / 2 + margin) / tanH) * 1.14;
      const orbitDist = fitDistance(camera, 6.4);
      const dist = topDist + (orbitDist - topDist) * tilt;
      const elev = Math.PI / 2 - 0.0005 - tilt * (Math.PI / 2 - 0.86);
      const az = tilt * -0.6 + Math.max(0, t - 7.2) * 0.1 + azimuthOffset * tilt;
      camera.position.set(
        Math.sin(az) * Math.cos(elev) * dist,
        Math.sin(elev) * dist,
        Math.cos(az) * Math.cos(elev) * dist,
      );
      camera.lookAt(0, tilt * 0.4, 0);
      plinth.visible = t > 4.6;
      plinth.scale.setScalar(Math.max(0.001, easeOutCubic((t - 4.6) / 1.4)));
    },
    resize() {
      sizeRenderer(stage, canvas);
    },
  };
  return stage;
}

// ---------------------------------------------------------------------------
// Сцена 3. Карусель каталога: все 37 предметов на вращающемся кольце
// ---------------------------------------------------------------------------

function createCatalogStage(canvas: HTMLCanvasElement, slideIndex: number, caption: HTMLElement | null): Stage {
  const renderer = createRenderer(canvas);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 200);
  const furnMats = createFurnitureMaterials(false);

  const gap = 0.55;
  const widths = FURNITURE_CATALOG.map((c) => c.defaultWidthMeters);
  const circumference = widths.reduce((a, b) => a + b + gap, 0);
  const R = circumference / (Math.PI * 2);
  const ring = new THREE.Group();
  const angles: number[] = [];
  let acc = 0;
  FURNITURE_CATALOG.forEach((spec, i) => {
    const a = ((acc + widths[i] / 2) / circumference) * Math.PI * 2;
    acc += widths[i] + gap;
    angles.push(a);
    const obj: FloorObject = {
      id: `cat-${spec.kind}`,
      kind: spec.kind,
      position: { x: 0, y: 0 },
      rotationRadians: 0,
      widthMeters: spec.defaultWidthMeters,
      depthMeters: spec.defaultDepthMeters,
      heightMeters: spec.defaultHeightMeters,
    };
    const g = buildFurnitureGroup(obj, furnMats, false, true);
    // Лицом наружу: локальная +Z смотрит от центра кольца
    g.position.set(Math.sin(a) * R, 0, Math.cos(a) * R);
    g.rotation.y = a;
    ring.add(g);
  });
  scene.add(ring);
  const plinth = createGlassPlinth(R + 1.6);
  scene.add(plinth);
  addStudioLights(scene, R + 3);

  let spin = 0;
  let dragVel = 0;
  attachDragRotate(canvas, (dx) => {
    spin += dx * 0.004;
    dragVel = dx * 0.004;
  });
  let lastKind = '';

  const stage: Stage = {
    slideIndex,
    renderer,
    scene,
    camera,
    elapsed: 0,
    startedAt: 0,
    active: false,
    onActivate() {
      stage.startedAt = performance.now() - (REDUCED_MOTION ? 99_000 : 0);
    },
    update(dt, t) {
      spin += dt * (REDUCED_MOTION ? 0 : 0.085) + dragVel;
      dragVel *= 0.9;
      ring.rotation.y = -spin;
      // Предмет, стоящий ближе всех к камере (угол a - spin ≈ 0)
      let best = 0;
      let bestCos = -2;
      angles.forEach((a, i) => {
        const c = Math.cos(a - spin);
        if (c > bestCos) {
          bestCos = c;
          best = i;
        }
      });
      const spec = FURNITURE_CATALOG[best];
      if (caption && spec.kind !== lastKind) {
        lastKind = spec.kind;
        caption.dataset.kind = spec.kind;
        caption.querySelector('[data-cap-name]')!.textContent = spec.nameRu;
        caption.querySelector('[data-cap-cat]')!.textContent = spec.category;
        caption.querySelector('[data-cap-size]')!.textContent =
          `${spec.defaultWidthMeters} × ${spec.defaultDepthMeters} × ${spec.defaultHeightMeters} м`;
        caption.querySelector<HTMLElement>('[data-cap-dot]')!.style.background = spec.modelColor;
        caption.classList.remove('cap-swap');
        void caption.offsetWidth;
        caption.classList.add('cap-swap');
      }
      // Вид на всё кольцо сверху-спереди; ближний сектор крупнее
      const intro = easeInOut(t / 2.2);
      const dist = fitDistance(camera, R + 1.8) * (0.64 + (1 - intro) * 0.3);
      const elev = 0.44 - intro * 0.1;
      camera.position.set(0, Math.sin(elev) * dist, Math.cos(elev) * dist);
      camera.lookAt(0, 0.5, R * 0.42);
      plinth.rotation.y = -spin * 0.3;
    },
    resize() {
      sizeRenderer(stage, canvas);
    },
  };
  return stage;
}

// ---------------------------------------------------------------------------
// Инициализация и цикл
// ---------------------------------------------------------------------------

function init(): void {
  const stages: Stage[] = [];
  const pending = new Map<number, () => void>();

  // Сцены строятся лениво: сначала — для активного слайда, остальные — в фоне по одной,
  // чтобы первый кадр презентации не ждал сборки всех моделей
  document.querySelectorAll<HTMLCanvasElement>('canvas[data-scene]').forEach((canvas) => {
    const slide = canvas.closest<HTMLElement>('[data-slide]');
    const slideIndex = Number(slide?.dataset.slide ?? -1);
    pending.set(slideIndex, () => {
      try {
        const kind = canvas.dataset.scene;
        const stage =
          kind === 'mall'
            ? createMallStage(canvas, slideIndex)
            : kind === 'apartment'
              ? createApartmentStage(canvas, slideIndex)
              : createCatalogStage(canvas, slideIndex, document.querySelector('[data-catalog-caption]'));
        stage.resize();
        stages.push(stage);
        new ResizeObserver(() => stage.resize()).observe(canvas);
      } catch (err) {
        console.warn('RoomForge: 3D-сцена недоступна', err);
        canvas.closest('.scene-frame')?.classList.add('no-webgl');
      }
    });
  });
  const ensure = (index: number) => {
    const build = pending.get(index);
    if (!build) return;
    pending.delete(index);
    build();
  };

  let activeIndex = Number(document.body.dataset.activeSlide ?? 0);
  const applyActive = (index: number) => {
    for (const s of stages) {
      const on = s.slideIndex === index;
      if (on && !s.active) s.onActivate();
      s.active = on;
    }
  };
  const activate = (index: number) => {
    activeIndex = index;
    applyActive(index);
    if (pending.has(index)) {
      // Сборку откладываем на пару кадров: сначала браузер покажет слайд и начнёт анимацию
      window.setTimeout(() => {
        ensure(index);
        if (activeIndex === index) applyActive(index);
      }, 90);
    }
  };
  window.addEventListener('slidechange', (e) => activate((e as CustomEvent).detail.index));
  window.addEventListener('stage-resize', () => stages.forEach((s) => s.resize()));
  // «Наше решение»: пока идёт ролик шага, 3D-заставка не рисуется; при возврате к описанию — проигрывается заново
  window.addEventListener('solution-step', (e) => {
    const step = (e as CustomEvent).detail?.step ?? 0;
    const frame = document.querySelector('canvas[data-scene="apartment"]');
    const idx = Number(frame?.closest<HTMLElement>('[data-slide]')?.dataset.slide ?? -1);
    for (const s of stages) {
      if (s.slideIndex !== idx) continue;
      const wasPaused = !!s.paused;
      s.paused = step > 0;
      if (wasPaused && !s.paused) s.onActivate();
    }
  });
  window.addEventListener('scene-replay', (e) => {
    const idx = (e as CustomEvent).detail?.index;
    for (const s of stages) if (s.slideIndex === idx) s.onActivate();
  });
  activate(activeIndex);

  // Прогрев остальных сцен после первых кадров
  const warmNext = () => {
    const next = [...pending.keys()].sort((a, b) => Math.abs(a - activeIndex) - Math.abs(b - activeIndex))[0];
    if (next === undefined) return;
    ensure(next);
    const s = stages.find((x) => x.slideIndex === next);
    if (s) s.renderer.compile(s.scene, s.camera);
    window.setTimeout(warmNext, 600);
  };
  window.setTimeout(warmNext, 1500);

  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    for (const s of stages) {
      if (!s.active || s.paused) continue;
      s.elapsed = (now - s.startedAt) / 1000;
      s.update(dt, s.elapsed);
      s.renderer.render(s.scene, s.camera);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
