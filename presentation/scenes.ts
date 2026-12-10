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
  /** Время с момента активации слайда, с */
  elapsed: number;
  active: boolean;
  onActivate(): void;
  update(dt: number, t: number): void;
  resize(): void;
}

function createRenderer(canvas: HTMLCanvasElement): THREE.WebGLRenderer {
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

function addStudioLights(scene: THREE.Scene, span: number): THREE.DirectionalLight {
  scene.add(new THREE.HemisphereLight(0xe6f0ff, 0x0b1f44, 1.15));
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
  const rim = new THREE.DirectionalLight(0x7fb2ff, 0.9);
  rim.position.set(-span, span * 0.5, -span * 0.8);
  scene.add(rim);
  return key;
}

/** Стеклянная подставка под модель: тёмно-синий диск со светящимся кантом */
function createGlassPlinth(radius: number): THREE.Group {
  const g = new THREE.Group();
  const disc = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius * 1.02, 0.18, 96),
    new THREE.MeshPhysicalMaterial({
      color: 0x0b2a5b,
      roughness: 0.25,
      metalness: 0.1,
      transparent: true,
      opacity: 0.55,
      clearcoat: 1,
      clearcoatRoughness: 0.2,
    }),
  );
  disc.position.y = -0.11;
  disc.receiveShadow = true;
  g.add(disc);
  const top = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.995, 96),
    new THREE.MeshStandardMaterial({ color: 0x14386f, roughness: 0.55, metalness: 0.05 }),
  );
  top.rotation.x = -Math.PI / 2;
  top.position.y = -0.018;
  top.receiveShadow = true;
  g.add(top);
  const ring = new THREE.Mesh(
    new THREE.TorusGeometry(radius * 1.01, 0.035, 12, 160),
    new THREE.MeshBasicMaterial({ color: 0x9cc8ff, transparent: true, opacity: 0.85 }),
  );
  ring.rotation.x = Math.PI / 2;
  ring.position.y = -0.02;
  g.add(ring);
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(radius * 1.04, radius * 1.22, 96),
    new THREE.MeshBasicMaterial({
      color: 0x5b8fd9,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = -0.2;
  g.add(halo);
  return g;
}

/** Убирает служебную плиту «земли» из группы этажа: в презентации фон — стекло */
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
    active: false,
    onActivate() {
      stage.elapsed = REDUCED_MOTION ? 99 : 0;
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
      const radius = span * (1.75 - 0.32 * intro);
      const height = span * (1.35 - 0.55 * intro);
      camera.position.set(Math.sin(az) * radius, height, Math.cos(az) * radius);
      camera.lookAt(0, 0.6, 0);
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

const APT_W = 10;
const APT_D = 7;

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

/** Двухкомнатная квартира 10 × 7 м: гостиная, спальня, кухня, санузел */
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
    // Гостиная
    item('sofa', 3.0, 0.62),
    item('coffee-table', 3.0, 1.85),
    item('armchair', 1.0, 2.0),
    item('tv-stand', 3.0, 4.18, P),
    item('bookcase', 5.76, 1.6, P / 2),
    // Кухня
    item('kitchen-counter', 0.75, 6.57, P),
    item('stove', 1.65, 6.57, P),
    item('kitchen-sink', 2.35, 6.57, P),
    item('home-fridge', 3.05, 6.55, P),
    item('table', 1.7, 5.35, 0, { w: 1.2, d: 0.7 }),
    item('chair', 1.4, 4.85),
    item('chair', 2.0, 4.85),
    // Санузел
    item('bathtub', 4.5, 6.5, P),
    item('toilet', 5.6, 5.5, P / 2),
    item('washbasin', 3.95, 4.85),
    item('washing-machine', 4.6, 4.86),
    // Спальня
    item('bed-double', 8.0, 1.2),
    item('nightstand', 6.75, 0.33),
    item('nightstand', 9.25, 0.33),
    item('wardrobe', 8.6, 6.57, P),
    item('desk', 9.57, 4.0, P / 2),
    item('chair', 9.0, 4.0, -P / 2),
    item('dresser', 6.31, 4.6, -P / 2),
  ];
  return { background: null, calibration: { metersPerUnit: 1 }, walls, openings, objects };
}

/** Рисует 2D-план квартиры (стены и условные обозначения проекта) в canvas-текстуру */
function createPlanTexture(floor: FloorData, pxPerM: number, margin: number): THREE.CanvasTexture {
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
  scene.add(group);
  addStudioLights(scene, 9);
  const plinth = createGlassPlinth(7.4);
  scene.add(plinth);

  // Плоскость с 2D-планом (подложка PDF), лежит на полу
  const margin = 0.9;
  const planTex = createPlanTexture(floor, 120, margin);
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
  const proposalMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6, transparent: true, opacity: 0 });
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
  const furnX = floor.objects.map((o) => o.position.x);

  let azimuthOffset = 0;
  attachDragRotate(canvas, (dx) => (azimuthOffset += dx * 0.006));
  let lastPhase = -1;

  const stage: Stage = {
    slideIndex,
    renderer,
    scene,
    camera,
    elapsed: 0,
    active: false,
    onActivate() {
      stage.elapsed = REDUCED_MOTION ? 99 : 0;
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
      // План бледнеет, когда появляется 3D
      planMat.opacity = 1 - clamp01((t - 6.4) / 1.2) * 0.82;

      // Камера: сверху (план) → наклон в перспективу → облёт
      const tilt = easeInOut((t - 4.6) / 2.6);
      const az = 0.0 + tilt * -0.65 + Math.max(0, t - 7.2) * 0.1 + azimuthOffset;
      const radius = 9.5 + tilt * 5.5;
      const height = 15.5 - tilt * 6.2;
      // При tilt = 0 камера смотрит строго сверху; малый сдвиг по Z держит «север» плана наверху
      camera.position.set(Math.sin(az) * radius * tilt, height, Math.cos(az) * radius * tilt + 0.01);
      camera.lookAt(0, tilt * 0.5, 0);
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
    active: false,
    onActivate() {
      stage.elapsed = REDUCED_MOTION ? 99 : 0;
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
      const intro = easeInOut(t / 2.2);
      const dist = R + 7.5 - intro * 1.6;
      camera.position.set(0, 2.6 + (1 - intro) * 3, dist);
      camera.lookAt(0, 0.9, R - 2.2);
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
  document.querySelectorAll<HTMLCanvasElement>('canvas[data-scene]').forEach((canvas) => {
    const slide = canvas.closest<HTMLElement>('[data-slide]');
    const slideIndex = Number(slide?.dataset.slide ?? -1);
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

  const activate = (index: number) => {
    for (const s of stages) {
      const on = s.slideIndex === index;
      if (on && !s.active) s.onActivate();
      s.active = on;
    }
  };
  window.addEventListener('slidechange', (e) => activate((e as CustomEvent).detail.index));
  window.addEventListener('stage-resize', () => stages.forEach((s) => s.resize()));
  window.addEventListener('scene-replay', (e) => {
    const idx = (e as CustomEvent).detail?.index;
    for (const s of stages) if (s.slideIndex === idx) s.onActivate();
  });
  activate(Number(document.body.dataset.activeSlide ?? 0));

  let last = performance.now();
  const loop = (now: number) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    for (const s of stages) {
      if (!s.active) continue;
      s.elapsed += dt;
      s.update(dt, s.elapsed);
      s.renderer.render(s.scene, s.camera);
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
