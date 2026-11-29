import * as THREE from 'three';
import { getOpeningSpanMeters } from '../geometry/validation';
import type {
  FloorData,
  Opening,
  RoomPolygon,
  SelectionTarget,
  Wall,
} from '../model/types';
import {
  buildFurnitureGroup,
  type FurnitureMaterials,
} from './furnitureMesh';

export interface ArchitecturalMaterials {
  wallBody: THREE.MeshStandardMaterial;
  wallSelected: THREE.MeshStandardMaterial;
  wallCap: THREE.MeshStandardMaterial;
  doorFrame: THREE.MeshStandardMaterial;
  windowFrame: THREE.MeshStandardMaterial;
  windowGlass: THREE.MeshPhysicalMaterial;
  roomFloor: THREE.MeshStandardMaterial;
  baseGround: THREE.MeshStandardMaterial;
  openingHighlight: THREE.MeshStandardMaterial;
}

export interface FloorBounds3D {
  centerX: number;
  centerZ: number;
  width: number;
  depth: number;
  maxHeight: number;
}

/**
 * Создаёт процедурный студийный градиентный фон для 3D-сцены в SRGBColorSpace.
 * Глубокий графитово-синий фон обеспечивает чёткий контраст со светлыми стенами.
 */
export function createStudioSkyTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 4;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;

  const grad = ctx.createLinearGradient(0, 0, 0, canvas.height);
  grad.addColorStop(0.0, '#1B2537');
  grad.addColorStop(0.45, '#273549');
  grad.addColorStop(0.75, '#37475E');
  grad.addColorStop(1.0, '#44556E');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  return tex;
}

/**
 * Создаёт процедурную текстуру архитектурной опорной сетки (тёмно-графитовый макетный стол)
 * в SRGBColorSpace для отчётливого контраста со стенами и внутренним полом помещений.
 */
export function createFloorTileTexture(maxAnisotropy: number): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Глубокая матовая подложка макета
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, size, size);

  // Мягкие 1-метровые ячейки и акцентированные линии сетки
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 2;
  ctx.strokeRect(1, 1, size - 2, size - 2);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(size / 2, 0);
  ctx.lineTo(size / 2, size);
  ctx.moveTo(0, size / 2);
  ctx.lineTo(size, size / 2);
  ctx.stroke();

  // Деликатная микро-фактура графитового основания
  ctx.fillStyle = 'rgba(226, 232, 240, 0.04)';
  for (let i = 0; i < 120; i++) {
    const px = (i * 73) % size;
    const py = (i * 137) % size;
    ctx.fillRect(px, py, 2, 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(36, 36);
  tex.anisotropy = Math.min(8, Math.max(1, maxAnisotropy));
  return tex;
}

export function createArchitecturalMaterials(
  isSoftwareGl: boolean,
  floorTexture: THREE.CanvasTexture,
): ArchitecturalMaterials {
  return {
    wallBody: new THREE.MeshStandardMaterial({
      color: 0xf4f1ea,
      roughness: 0.82,
      metalness: 0.02,
    }),
    wallSelected: new THREE.MeshStandardMaterial({
      color: 0x60a5fa,
      roughness: 0.48,
      metalness: 0.06,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.24,
    }),
    wallCap: new THREE.MeshStandardMaterial({
      color: 0xcbd5e1,
      roughness: 0.78,
      metalness: 0.04,
    }),
    doorFrame: new THREE.MeshStandardMaterial({
      color: 0x7c5333,
      roughness: 0.62,
      metalness: 0.06,
    }),
    windowFrame: new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.36,
      metalness: 0.65,
    }),
    windowGlass: new THREE.MeshPhysicalMaterial({
      color: 0x93c5fd,
      roughness: 0.08,
      metalness: 0.05,
      transparent: true,
      opacity: isSoftwareGl ? 0.36 : 0.42,
      transmission: 0,
      depthWrite: false,
    }),
    roomFloor: new THREE.MeshStandardMaterial({
      color: 0xddd4c7,
      roughness: 0.84,
      metalness: 0.02,
    }),
    baseGround: new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: floorTexture,
      roughness: 0.9,
      metalness: 0.04,
    }),
    openingHighlight: new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.35,
      metalness: 0.25,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.22,
    }),
  };
}

export function disposeArchitecturalMaterials(mats: ArchitecturalMaterials): void {
  Object.values(mats).forEach((m) => m.dispose());
}

/**
 * Вычисляет ограничивающий прямоугольник этажа в метрах для центрирования сцены и камеры.
 */
export function computeFloorBoundsMeters(
  floor: FloorData,
  mPerUnit: number,
): FloorBounds3D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let maxH = 3.0;

  for (const w of floor.walls) {
    minX = Math.min(minX, w.start.x * mPerUnit, w.end.x * mPerUnit);
    maxX = Math.max(maxX, w.start.x * mPerUnit, w.end.x * mPerUnit);
    minZ = Math.min(minZ, w.start.y * mPerUnit, w.end.y * mPerUnit);
    maxZ = Math.max(maxZ, w.start.y * mPerUnit, w.end.y * mPerUnit);
    maxH = Math.max(maxH, w.heightMeters);
  }
  for (const obj of floor.objects) {
    const ox = obj.position.x * mPerUnit;
    const oz = obj.position.y * mPerUnit;
    const r = Math.max(obj.widthMeters, obj.depthMeters) * 0.5;
    minX = Math.min(minX, ox - r);
    maxX = Math.max(maxX, ox + r);
    minZ = Math.min(minZ, oz - r);
    maxZ = Math.max(maxZ, oz + r);
    maxH = Math.max(maxH, obj.heightMeters);
  }

  if (!Number.isFinite(minX)) {
    return { centerX: 0, centerZ: 0, width: 10, depth: 10, maxHeight: 3 };
  }

  return {
    centerX: (minX + maxX) / 2,
    centerZ: (minZ + maxZ) / 2,
    width: Math.max(4, maxX - minX),
    depth: Math.max(4, maxZ - minZ),
    maxHeight: maxH,
  };
}

const WALL_EDGE_LINE_MAT = new THREE.LineBasicMaterial({
  color: 0x334155,
  transparent: true,
  opacity: 0.62,
});

/**
 * Строит геометрию стены с РЕАЛЬНЫМИ сквозными проёмами для дверей и окон.
 * Двери (sill <= 0.005) вырезаются непосредственно в нижнем контуре THREE.Shape,
 * а окна (sill > 0.005) — как замкнутые отверстия (THREE.Path) внутри Shape.
 * Затем Shape экструдируется на толщину стены (центрированную по ±thickness/2).
 */
function buildWallWithOpeningsGroup(
  wall: Wall,
  wallOpenings: Opening[],
  mPerUnit: number,
  offsetX: number,
  offsetZ: number,
  archMats: ArchitecturalMaterials,
  selection: SelectionTarget,
  enableShadows: boolean,
): THREE.Group {
  const group = new THREE.Group();
  const x1 = wall.start.x * mPerUnit - offsetX;
  const z1 = wall.start.y * mPerUnit - offsetZ;
  const x2 = wall.end.x * mPerUnit - offsetX;
  const z2 = wall.end.y * mPerUnit - offsetZ;

  const dx = x2 - x1;
  const dz = z2 - z1;
  const lengthM = Math.hypot(dx, dz);
  if (lengthM < 0.02) return group;

  const angleY = -Math.atan2(dz, dx);
  const H = wall.heightMeters;
  const T = wall.thicknessMeters;

  // Сортируем проёмы слева направо вдоль стены
  const spans = wallOpenings
    .map((op) => {
      const span = getOpeningSpanMeters(op, wall, { metersPerUnit: mPerUnit });
      const s = Math.max(0.01, Math.min(lengthM - 0.01, span.startM));
      const e = Math.max(s + 0.02, Math.min(lengthM - 0.01, span.endM));
      const sill = Math.max(0, Math.min(H - 0.05, op.sillHeightMeters));
      const top = Math.max(sill + 0.05, Math.min(H - 0.01, sill + op.heightMeters));
      return { opening: op, startM: s, endM: e, sillM: sill, topM: top };
    })
    .sort((a, b) => a.startM - b.startM);

  const floorTouching = spans.filter((s) => s.sillM <= 0.01);
  const raisedHoles = spans.filter((s) => s.sillM > 0.01);

  // Внешний контур фасада стены в плоскости XY (X: 0..lengthM, Y: 0..H)
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);

  for (const d of floorTouching) {
    shape.lineTo(d.startM, 0);
    shape.lineTo(d.startM, d.topM);
    shape.lineTo(d.endM, d.topM);
    shape.lineTo(d.endM, 0);
  }

  shape.lineTo(lengthM, 0);
  shape.lineTo(lengthM, H);
  shape.lineTo(0, H);
  shape.closePath();

  // Вырезы для окон (не касающиеся нижней границы)
  for (const win of raisedHoles) {
    const hole = new THREE.Path();
    hole.moveTo(win.startM, win.sillM);
    hole.lineTo(win.endM, win.sillM);
    hole.lineTo(win.endM, win.topM);
    hole.lineTo(win.startM, win.topM);
    hole.closePath();
    shape.holes.push(hole);
  }

  const extrudeGeo = new THREE.ExtrudeGeometry(shape, {
    depth: T,
    bevelEnabled: false,
    curveSegments: 1,
  });
  // Центрируем толщину стены по оси Z ([-T/2, +T/2])
  extrudeGeo.translate(0, 0, -T / 2);

  const isWallSelected = selection?.type === 'wall' && selection.id === wall.id;
  const wallMesh = new THREE.Mesh(
    extrudeGeo,
    isWallSelected ? archMats.wallSelected : archMats.wallBody,
  );
  wallMesh.castShadow = enableShadows;
  wallMesh.receiveShadow = true;
  group.add(wallMesh);

  // Тонкая архитектурная прорисовка рёбер стен для высокой читаемости объёма
  const edgesGeo = new THREE.EdgesGeometry(extrudeGeo, 25);
  const edgeLines = new THREE.LineSegments(edgesGeo, WALL_EDGE_LINE_MAT);
  group.add(edgeLines);

  // Добавляем аккуратные архитектурные рамы для дверей и окон
  for (const s of spans) {
    const isOpSelected = selection?.type === 'opening' && selection.id === s.opening.id;
    const frameW = 0.045;
    const frameDepth = T + 0.024;
    const spanW = s.endM - s.startM;
    const spanH = s.topM - s.sillM;
    const midX = (s.startM + s.endM) / 2;

    if (s.opening.type === 'door') {
      const fMat = isOpSelected ? archMats.openingHighlight : archMats.doorFrame;
      // Левый и правый косяки + верхняя перемычка
      const leftJamb = new THREE.Mesh(new THREE.BoxGeometry(frameW, spanH, frameDepth), fMat);
      leftJamb.position.set(s.startM + frameW / 2, s.sillM + spanH / 2, 0);
      leftJamb.castShadow = enableShadows;
      group.add(leftJamb);

      const rightJamb = new THREE.Mesh(new THREE.BoxGeometry(frameW, spanH, frameDepth), fMat);
      rightJamb.position.set(s.endM - frameW / 2, s.sillM + spanH / 2, 0);
      rightJamb.castShadow = enableShadows;
      group.add(rightJamb);

      const header = new THREE.Mesh(new THREE.BoxGeometry(spanW, frameW, frameDepth), fMat);
      header.position.set(midX, s.topM - frameW / 2, 0);
      header.castShadow = enableShadows;
      group.add(header);
    } else {
      const fMat = isOpSelected ? archMats.openingHighlight : archMats.windowFrame;
      // Рама окна (4 стороны) + подоконник + остекление
      const sill = new THREE.Mesh(new THREE.BoxGeometry(spanW + 0.06, frameW, frameDepth + 0.06), fMat);
      sill.position.set(midX, s.sillM + frameW / 2, 0);
      group.add(sill);

      const head = new THREE.Mesh(new THREE.BoxGeometry(spanW, frameW, frameDepth), fMat);
      head.position.set(midX, s.topM - frameW / 2, 0);
      group.add(head);

      const leftSide = new THREE.Mesh(new THREE.BoxGeometry(frameW, spanH, frameDepth), fMat);
      leftSide.position.set(s.startM + frameW / 2, s.sillM + spanH / 2, 0);
      group.add(leftSide);

      const rightSide = new THREE.Mesh(new THREE.BoxGeometry(frameW, spanH, frameDepth), fMat);
      rightSide.position.set(s.endM - frameW / 2, s.sillM + spanH / 2, 0);
      group.add(rightSide);

      // Тонкий центральный импост для широких окон
      if (spanW >= 1.4) {
        const mullion = new THREE.Mesh(new THREE.BoxGeometry(0.03, spanH - frameW * 2, frameDepth * 0.6), fMat);
        mullion.position.set(midX, s.sillM + spanH / 2, 0);
        group.add(mullion);
      }

      // Стеклянное полотно
      const glass = new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(0.05, spanW - frameW * 2), Math.max(0.05, spanH - frameW * 2), 0.018),
        archMats.windowGlass,
      );
      glass.position.set(midX, s.sillM + spanH / 2, 0);
      glass.renderOrder = 2;
      group.add(glass);
    }
  }

  group.position.set(x1, 0, z1);
  group.rotation.y = angleY;
  return group;
}

/**
 * Собирает полную 3D-группу этажа из канонической модели проекта.
 */
export function buildFloorSceneGroup(
  floor: FloorData,
  rooms: RoomPolygon[],
  selection: SelectionTarget,
  archMats: ArchitecturalMaterials,
  furnMats: FurnitureMaterials,
  enableShadows: boolean,
): {
  group: THREE.Group;
  bounds: FloorBounds3D;
  furnitureGroups: THREE.Group[];
  wallGroups: THREE.Group[];
} {
  const mPerUnit = floor.calibration?.metersPerUnit ?? 0.01;
  const bounds = computeFloorBoundsMeters(floor, mPerUnit);
  const group = new THREE.Group();
  group.name = 'roomforge-floor-root';

  // Опорная плита пола (на уровне y = -0.02 чтобы комнаты на y = 0.005 не конфликтовали по Z)
  const groundSize = Math.max(48, Math.max(bounds.width, bounds.depth) * 3.2);
  const groundGeo = new THREE.PlaneGeometry(groundSize, groundSize);
  const groundMesh = new THREE.Mesh(groundGeo, archMats.baseGround);
  groundMesh.rotation.x = -Math.PI / 2;
  groundMesh.position.y = -0.015;
  groundMesh.receiveShadow = true;
  group.add(groundMesh);

  // Мягкое покрытие пола внутри распознанных замкнутых помещений
  for (const room of rooms) {
    if (room.vertices.length < 3) continue;
    const roomShape = new THREE.Shape();
    room.vertices.forEach((v, idx) => {
      const rx = v.x * mPerUnit - bounds.centerX;
      // Shape в XY затем поворачивается на +PI/2 по X, поэтому yShape = -z
      const ry = -(v.y * mPerUnit - bounds.centerZ);
      if (idx === 0) roomShape.moveTo(rx, ry);
      else roomShape.lineTo(rx, ry);
    });
    roomShape.closePath();

    const roomGeo = new THREE.ShapeGeometry(roomShape);
    const roomMesh = new THREE.Mesh(roomGeo, archMats.roomFloor);
    roomMesh.rotation.x = -Math.PI / 2;
    roomMesh.position.y = 0.004;
    roomMesh.receiveShadow = true;
    group.add(roomMesh);
  }

  // Группируем проёмы по стенам
  const openingsByWall = new Map<string, Opening[]>();
  for (const op of floor.openings) {
    if (!openingsByWall.has(op.wallId)) openingsByWall.set(op.wallId, []);
    openingsByWall.get(op.wallId)!.push(op);
  }

  // Стены с реальными вырезами
  const wallGroups: THREE.Group[] = [];
  for (const wall of floor.walls) {
    const wallGroup = buildWallWithOpeningsGroup(
      wall,
      openingsByWall.get(wall.id) ?? [],
      mPerUnit,
      bounds.centerX,
      bounds.centerZ,
      archMats,
      selection,
      enableShadows,
    );
    wallGroup.userData = { entityType: 'wall', entityId: wall.id };
    group.add(wallGroup);
    wallGroups.push(wallGroup);
  }

  // Мебель и торговое оборудование
  const furnitureGroups: THREE.Group[] = [];
  for (const obj of floor.objects) {
    const isSelected = selection?.type === 'object' && selection.id === obj.id;
    const furnGroup = buildFurnitureGroup(obj, furnMats, isSelected, enableShadows);
    furnGroup.position.set(
      obj.position.x * mPerUnit - bounds.centerX,
      0,
      obj.position.y * mPerUnit - bounds.centerZ,
    );
    // В 2D поворот по часовой стрелке от +X (в экранных X-вправо, Y-вниз) соответствует -rotationRadians вокруг +Y в Three.js
    furnGroup.rotation.y = -obj.rotationRadians;
    furnGroup.userData = { entityType: 'object', entityId: obj.id };
    group.add(furnGroup);
    furnitureGroups.push(furnGroup);
  }

  return { group, bounds, furnitureGroups, wallGroups };
}

/**
 * Освобождает все геометрии внутри динамически собранной группы этажа (материалы общие и живут отдельно).
 */
export function disposeGroupGeometries(group: THREE.Object3D): void {
  group.traverse((child) => {
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
      child.geometry.dispose();
    }
  });
}
