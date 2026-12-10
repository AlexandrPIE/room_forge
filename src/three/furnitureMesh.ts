import * as THREE from 'three';
import { getCatalogItem } from '../model/catalog';
import type { FloorObject } from '../model/types';

export interface FurnitureMaterials {
  woodLight: THREE.MeshStandardMaterial;
  woodWarm: THREE.MeshStandardMaterial;
  metalDark: THREE.MeshStandardMaterial;
  metalSilver: THREE.MeshStandardMaterial;
  fabricBlue: THREE.MeshStandardMaterial;
  cushionLight: THREE.MeshStandardMaterial;
  cabinetWhite: THREE.MeshStandardMaterial;
  accentGreen: THREE.MeshStandardMaterial;
  glass: THREE.MeshPhysicalMaterial;
  screenDark: THREE.MeshStandardMaterial;
  shadowDisc: THREE.MeshBasicMaterial;
  highlight: THREE.MeshStandardMaterial;
  beamOrange: THREE.MeshStandardMaterial;
  curtain: THREE.MeshStandardMaterial;
  /** Полированный хром: смесители, ручки, рамы душа */
  chrome: THREE.MeshStandardMaterial;
  /** Тёмный кант: окантовка сантехники, цоколи, бортики */
  trimDark: THREE.MeshStandardMaterial;
  /** Резина: ножки, уплотнители, ролики */
  rubber: THREE.MeshStandardMaterial;
  /** Постельное бельё (матрас) */
  bedding: THREE.MeshStandardMaterial;
  /** Подушки и отвёрнутая простыня */
  pillow: THREE.MeshStandardMaterial;
  /** Горчичный текстиль: декоративные подушки, пледы */
  accentMustard: THREE.MeshStandardMaterial;
  /** Светящийся экран (ТВ, дисплеи, терминалы) */
  screenGlow: THREE.MeshStandardMaterial;
  /** Тёплое свечение: абажур, LED-подсветка */
  lampGlow: THREE.MeshStandardMaterial;
  /** Зеркало */
  mirror: THREE.MeshStandardMaterial;
  /** Пластик манекена */
  mannequinSkin: THREE.MeshStandardMaterial;
  /** Гофрокартон грузов на паллетах */
  cardboard: THREE.MeshStandardMaterial;
  /** Палитра товаров и книжных корешков (детерминированный выбор по индексу) */
  products: THREE.MeshStandardMaterial[];
  /**
   * Кэш материалов корпуса по цвету каталога (`modelColor`) и оттенку.
   * Ключ — `#rrggbb|shade`; заполняется лениво функцией `bodyMat`.
   */
  bodies: Map<string, THREE.MeshStandardMaterial>;
}

const PRODUCT_COLORS = [
  0xdc2626, 0xf59e0b, 0x16a34a, 0x2563eb, 0x7c3aed, 0xdb2777, 0x0d9488, 0xea580c, 0x1e3a8a,
  0xfacc15,
];

export function createFurnitureMaterials(isSoftwareGl: boolean): FurnitureMaterials {
  return {
    woodLight: new THREE.MeshStandardMaterial({ color: 0xd9c2a3, roughness: 0.72, metalness: 0.04 }),
    woodWarm: new THREE.MeshStandardMaterial({ color: 0xa67c52, roughness: 0.68, metalness: 0.05 }),
    metalDark: new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.34, metalness: 0.75 }),
    metalSilver: new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.28, metalness: 0.8 }),
    fabricBlue: new THREE.MeshStandardMaterial({ color: 0x476b99, roughness: 0.88, metalness: 0.0 }),
    cushionLight: new THREE.MeshStandardMaterial({ color: 0x6487b5, roughness: 0.9, metalness: 0.0 }),
    cabinetWhite: new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.48, metalness: 0.08 }),
    accentGreen: new THREE.MeshStandardMaterial({
      color: 0x1e6b4f,
      roughness: 0.55,
      metalness: 0.12,
      emissive: 0x16a34a,
      emissiveIntensity: 0.18,
    }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0xdbeafe,
      roughness: 0.08,
      metalness: 0.05,
      transparent: true,
      opacity: isSoftwareGl ? 0.32 : 0.38,
      transmission: 0,
      depthWrite: false,
    }),
    screenDark: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.18, metalness: 0.45 }),
    shadowDisc: new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
    }),
    highlight: new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.35,
      metalness: 0.2,
      emissive: 0x1d4ed8,
      emissiveIntensity: 0.25,
    }),
    beamOrange: new THREE.MeshStandardMaterial({ color: 0xea7a1e, roughness: 0.45, metalness: 0.35 }),
    curtain: new THREE.MeshStandardMaterial({
      color: 0x7c6aa8,
      roughness: 0.92,
      metalness: 0.0,
      side: THREE.DoubleSide,
    }),
    chrome: new THREE.MeshStandardMaterial({ color: 0xd1d5db, roughness: 0.16, metalness: 0.92 }),
    trimDark: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.2 }),
    rubber: new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.9, metalness: 0.0 }),
    bedding: new THREE.MeshStandardMaterial({ color: 0xe6ebf2, roughness: 0.95, metalness: 0.0 }),
    pillow: new THREE.MeshStandardMaterial({ color: 0xfafaf9, roughness: 0.95, metalness: 0.0 }),
    accentMustard: new THREE.MeshStandardMaterial({ color: 0xd4a017, roughness: 0.85, metalness: 0.0 }),
    screenGlow: new THREE.MeshStandardMaterial({
      color: 0x2563eb,
      roughness: 0.22,
      metalness: 0.1,
      emissive: 0x1e40af,
      emissiveIntensity: 0.45,
    }),
    lampGlow: new THREE.MeshStandardMaterial({
      color: 0xfde68a,
      roughness: 0.6,
      metalness: 0.0,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.5,
    }),
    mirror: new THREE.MeshStandardMaterial({ color: 0xdbe4ee, roughness: 0.05, metalness: 0.9 }),
    mannequinSkin: new THREE.MeshStandardMaterial({ color: 0xd6c6b4, roughness: 0.55, metalness: 0.05 }),
    cardboard: new THREE.MeshStandardMaterial({ color: 0xb7865a, roughness: 0.9, metalness: 0.0 }),
    products: PRODUCT_COLORS.map(
      (color) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.05 }),
    ),
    bodies: new Map(),
  };
}

export function disposeFurnitureMaterials(mats: FurnitureMaterials): void {
  for (const value of Object.values(mats)) {
    if (value instanceof Map) {
      value.forEach((m) => m.dispose());
      value.clear();
    } else if (Array.isArray(value)) {
      value.forEach((m) => m.dispose());
    } else {
      value.dispose();
    }
  }
}

/**
 * Материал корпуса цвета каталога (`modelColor`, '#RRGGBB') из кэша `mats.bodies`.
 * `shade` > 0 осветляет (доля смешения с белым), `shade` < 0 затемняет (доля яркости).
 */
export function bodyMat(
  mats: FurnitureMaterials,
  color: string,
  shade = 0,
): THREE.MeshStandardMaterial {
  const key = `${color.toLowerCase()}|${shade}`;
  let mat = mats.bodies.get(key);
  if (!mat) {
    const c = new THREE.Color(color);
    if (shade > 0) c.lerp(new THREE.Color(0xffffff), shade);
    else if (shade < 0) c.multiplyScalar(1 + shade);
    mat = new THREE.MeshStandardMaterial({ color: c, roughness: 0.58, metalness: 0.06 });
    mats.bodies.set(key, mat);
  }
  return mat;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function finishMesh(
  parent: THREE.Group,
  mesh: THREE.Mesh,
  mat: THREE.Material,
  castShadow: boolean,
): THREE.Mesh {
  // Прозрачные детали (стекло) не отбрасывают тень и рисуются после непрозрачных
  if (mat.transparent) {
    mesh.castShadow = false;
    mesh.renderOrder = 2;
  } else {
    mesh.castShadow = castShadow;
  }
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

function addBox(
  parent: THREE.Group,
  w: number,
  h: number,
  d: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  castShadow: boolean,
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(Math.max(0.005, w), Math.max(0.005, h), Math.max(0.005, d));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return finishMesh(parent, mesh, mat, castShadow);
}

type Axis = 'x' | 'y' | 'z';

/** Цилиндр (или усечённый конус) вдоль оси `axis`; для оси Y `rTop` — верхний радиус. */
function addCylinder(
  parent: THREE.Group,
  rTop: number,
  rBottom: number,
  length: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  castShadow: boolean,
  axis: Axis = 'y',
  segments = 12,
): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(
    Math.max(0.002, rTop),
    Math.max(0.002, rBottom),
    Math.max(0.004, length),
    segments,
  );
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  if (axis === 'x') mesh.rotation.z = Math.PI / 2;
  else if (axis === 'z') mesh.rotation.x = Math.PI / 2;
  return finishMesh(parent, mesh, mat, castShadow);
}

/** Эллипсоид с полуосями rx, ry, rz (подушки, головы, листва). */
function addEllipsoid(
  parent: THREE.Group,
  rx: number,
  ry: number,
  rz: number,
  x: number,
  y: number,
  z: number,
  mat: THREE.Material,
  castShadow: boolean,
): THREE.Mesh {
  const geo = new THREE.SphereGeometry(1, 12, 8);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.scale.set(Math.max(0.003, rx), Math.max(0.003, ry), Math.max(0.003, rz));
  mesh.position.set(x, y, z);
  return finishMesh(parent, mesh, mat, castShadow);
}

/** Контекст построения одной модели: габариты, материалы корпуса и помощники. */
interface Kit {
  W: number;
  D: number;
  H: number;
  mats: FurnitureMaterials;
  /** Основной корпус цвета `modelColor` (или подсветка выделения) */
  body: THREE.Material;
  /** Затемнённый оттенок корпуса: каркас, царги, цоколь */
  bodyDark: THREE.Material;
  /** Осветлённый оттенок корпуса: фасады, подушки, вставки */
  bodyLight: THREE.Material;
  box(w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh;
  cyl(
    rTop: number,
    rBottom: number,
    length: number,
    x: number,
    y: number,
    z: number,
    mat: THREE.Material,
    axis?: Axis,
    segments?: number,
  ): THREE.Mesh;
  ellipsoid(rx: number, ry: number, rz: number, x: number, y: number, z: number, mat: THREE.Material): THREE.Mesh;
  glass(w: number, h: number, d: number, x: number, y: number, z: number): THREE.Mesh;
  product(index: number): THREE.Material;
}

function createKit(
  group: THREE.Group,
  obj: FloorObject,
  mats: FurnitureMaterials,
  isSelected: boolean,
  enableShadows: boolean,
): Kit {
  const color = getCatalogItem(obj.kind).modelColor;
  const n = mats.products.length;
  return {
    W: obj.widthMeters,
    D: obj.depthMeters,
    H: obj.heightMeters,
    mats,
    body: isSelected ? mats.highlight : bodyMat(mats, color),
    bodyDark: isSelected ? mats.highlight : bodyMat(mats, color, -0.35),
    bodyLight: isSelected ? mats.highlight : bodyMat(mats, color, 0.3),
    box: (w, h, d, x, y, z, mat) => addBox(group, w, h, d, x, y, z, mat, enableShadows),
    cyl: (rTop, rBottom, length, x, y, z, mat, axis = 'y', segments = 12) =>
      addCylinder(group, rTop, rBottom, length, x, y, z, mat, enableShadows, axis, segments),
    ellipsoid: (rx, ry, rz, x, y, z, mat) => addEllipsoid(group, rx, ry, rz, x, y, z, mat, enableShadows),
    glass: (w, h, d, x, y, z) => addBox(group, w, h, d, x, y, z, mats.glass, false),
    product: (index) => mats.products[((index % n) + n) % n],
  };
}

// ---------------------------------------------------------------------------
// Мебель
// ---------------------------------------------------------------------------

function buildTable(k: Kit): void {
  const { W, D, H, mats } = k;
  const topT = clamp(H * 0.06, 0.025, 0.05);
  const legT = clamp(Math.min(W, D) * 0.07, 0.035, 0.07);
  const inset = Math.min(0.05, Math.min(W, D) * 0.06);
  const lx = W / 2 - legT / 2 - inset;
  const lz = D / 2 - legT / 2 - inset;
  const padH = 0.012;
  const legH = H - topT - padH;
  const apronH = clamp(H * 0.1, 0.04, 0.09);
  const apronY = H - topT - apronH / 2;
  // Столешница во всю ширину и глубину
  k.box(W, topT, D, 0, H - topT / 2, 0, k.body);
  // Царги по периметру
  for (const sz of [-1, 1]) k.box(2 * lx - legT, apronH, 0.022, 0, apronY, sz * lz, k.bodyDark);
  for (const sx of [-1, 1]) k.box(0.022, apronH, 2 * lz - legT, sx * lx, apronY, 0, k.bodyDark);
  // Ножки с резиновыми подпятниками
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.box(legT, legH, legT, sx * lx, padH + legH / 2, sz * lz, k.bodyDark);
      k.cyl(legT * 0.42, legT * 0.42, padH, sx * lx, padH / 2, sz * lz, mats.rubber, 'y', 8);
    }
  }
  // Н-образная царга внизу
  const strY = Math.max(0.08, legH * 0.2);
  for (const sx of [-1, 1]) k.box(0.025, 0.03, 2 * lz - legT, sx * lx, strY, 0, k.bodyDark);
  k.box(2 * lx - legT, 0.03, 0.025, 0, strY, 0, k.bodyDark);
}

function buildChair(k: Kit): void {
  const { W, D, H, mats } = k;
  const legT = clamp(Math.min(W, D) * 0.08, 0.025, 0.05);
  const glide = 0.01;
  const lx = W / 2 - legT / 2 - 0.01;
  const lz = D / 2 - legT / 2 - 0.01;
  const seatTop = H * 0.53;
  const cushT = clamp(H * 0.06, 0.03, 0.06);
  const frameT = 0.035;
  const frontLegH = seatTop - cushT - glide;
  for (const sx of [-1, 1]) {
    // Передняя ножка до сиденья, задняя — до верха спинки
    k.box(legT, frontLegH, legT, sx * lx, glide + frontLegH / 2, lz, mats.woodWarm);
    k.box(legT, H - glide, legT, sx * lx, glide + (H - glide) / 2, -lz, mats.woodWarm);
    for (const sz of [-1, 1]) {
      k.cyl(legT * 0.45, legT * 0.45, glide, sx * lx, glide / 2, sz * lz, mats.rubber, 'y', 8);
    }
  }
  // Царга сиденья и мягкая подушка
  k.box(W - 0.02, frameT, D - 0.02, 0, seatTop - cushT - frameT / 2, 0, mats.woodWarm);
  k.box(W * 0.92, cushT, D * 0.86, 0, seatTop - cushT / 2, D * 0.04, k.body);
  // Спинка: мягкая накладка, нижняя перекладина и две вертикальные рейки
  const backH = H - seatTop;
  const padH = backH * 0.42;
  const padZ = -lz + legT / 2 + 0.0175;
  k.box(W - 0.02, padH, 0.035, 0, H - padH / 2 - 0.01, padZ, k.body);
  const railY = seatTop + backH * 0.18;
  k.box(2 * lx - legT, 0.04, 0.025, 0, railY, -lz, mats.woodWarm);
  const slatH = H - padH - 0.01 - (railY + 0.02);
  for (const sx of [-1, 1]) {
    k.box(0.04, slatH, 0.02, sx * W * 0.15, railY + 0.02 + slatH / 2, -lz, k.bodyDark);
  }
  // Проножки
  for (const sx of [-1, 1]) k.box(0.02, 0.022, 2 * lz - legT, sx * lx, 0.16, 0, mats.woodWarm);
  k.box(2 * lx - legT, 0.022, 0.02, 0, 0.2, lz, mats.woodWarm);
}

function buildSofa(k: Kit): void {
  const { W, D, H, mats } = k;
  const legH = clamp(H * 0.12, 0.05, 0.12);
  const armW = Math.min(clamp(W * 0.1, 0.12, 0.24), W * 0.2);
  const backD = clamp(D * 0.22, 0.12, 0.26);
  const baseTop = legH + H * 0.22;
  const seatH = H * 0.14;
  const seatTop = baseTop + seatH;
  const armTop = H * 0.64;
  const capT = Math.min(0.04, H - armTop);
  const innerW = W - 2 * armW;
  const bcD = clamp(D * 0.16, 0.08, 0.18);
  // Основание, подлокотники с мягкими накладками, спинка
  k.box(innerW, baseTop - legH, D - backD, 0, legH + (baseTop - legH) / 2, backD / 2, k.body);
  for (const sx of [-1, 1]) {
    const ax = sx * (W / 2 - armW / 2);
    k.box(armW, armTop - legH, D, ax, legH + (armTop - legH) / 2, 0, k.body);
    k.box(armW, capT, D, ax, armTop + capT / 2, 0, k.bodyLight);
  }
  k.box(innerW, H - legH, backD, 0, legH + (H - legH) / 2, -D / 2 + backD / 2, k.body);
  // По 3 подушки сиденья и спинки
  const cw = innerW / 3 - 0.012;
  const seatD = D - backD - bcD - 0.01;
  const backCushH = H * 0.96 - seatTop;
  for (let i = -1; i <= 1; i++) {
    const x = (i * innerW) / 3;
    k.box(cw, seatH, seatD, x, baseTop + seatH / 2, (backD + bcD - 0.01) / 2, k.bodyLight);
    const bc = k.box(cw, backCushH, bcD, x, seatTop + backCushH / 2, -D / 2 + backD + bcD / 2, k.bodyLight);
    bc.rotation.x = -0.06;
  }
  // Декоративные подушки у подлокотников
  const ps = Math.min(innerW * 0.2, 0.4, (H - seatTop) * 0.8);
  for (const sx of [-1, 1]) {
    const p = k.box(ps, ps, 0.1, sx * (innerW / 2 - ps / 2 - 0.04), seatTop + ps / 2, -D / 2 + backD + bcD + 0.07, mats.accentMustard);
    p.rotation.set(-0.2, sx * 0.25, 0);
  }
  // Точёные ножки
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.cyl(0.022, 0.016, legH, sx * (W / 2 - 0.08), legH / 2, sz * (D / 2 - 0.08), mats.woodWarm, 'y', 8);
    }
  }
}

function buildBench(k: Kit): void {
  const { W, D, H, mats } = k;
  const seatT = clamp(H * 0.08, 0.025, 0.045);
  const gap = 0.012;
  const slatD = (D - 3 * gap) / 4;
  // 4 продольные рейки сиденья
  for (let i = 0; i < 4; i++) {
    k.box(W, seatT, slatD, 0, H - seatT / 2, -D / 2 + slatD / 2 + i * (slatD + gap), k.body);
  }
  // 2 П-образные металлические опоры
  const fx = W / 2 - Math.min(0.2, W * 0.12);
  const legW = 0.05;
  const supT = 0.04;
  const upH = H - seatT - supT - 0.03;
  for (const sx of [-1, 1]) {
    k.box(legW, supT, D * 0.92, sx * fx, H - seatT - supT / 2, 0, mats.metalDark);
    for (const sz of [-1, 1]) {
      k.box(legW, upH, 0.04, sx * fx, 0.03 + upH / 2, sz * (D * 0.46 - 0.02), mats.metalDark);
    }
    k.box(legW * 1.2, 0.03, D * 0.92, sx * fx, 0.015, 0, mats.metalDark);
  }
  // Продольная стяжка
  k.box(2 * fx - legW, 0.04, 0.04, 0, (H - seatT) * 0.4, 0, mats.metalDark);
}

function buildArmchair(k: Kit): void {
  const { W, D, H, mats } = k;
  const legH = clamp(H * 0.12, 0.05, 0.12);
  const armW = clamp(W * 0.15, 0.08, 0.18);
  const backD = clamp(D * 0.2, 0.1, 0.2);
  const baseTop = legH + H * 0.24;
  const cushT = H * 0.12;
  const seatTop = baseTop + cushT;
  const armTop = H * 0.66;
  const capT = Math.min(0.03, H - armTop);
  const iw = W - 2 * armW;
  const bcD = clamp(D * 0.13, 0.06, 0.12);
  k.box(iw, baseTop - legH, D - backD, 0, legH + (baseTop - legH) / 2, backD / 2, k.body);
  for (const sx of [-1, 1]) {
    const ax = sx * (W / 2 - armW / 2);
    k.box(armW, armTop - legH, D - backD, ax, legH + (armTop - legH) / 2, backD / 2, k.body);
    k.box(armW, capT, D - backD, ax, armTop + capT / 2, backD / 2, k.bodyLight);
  }
  k.box(W, H - legH, backD, 0, legH + (H - legH) / 2, -D / 2 + backD / 2, k.body);
  k.box(iw - 0.01, cushT, D - backD - bcD - 0.01, 0, baseTop + cushT / 2, (backD + bcD - 0.01) / 2, k.bodyLight);
  const bh = H * 0.95 - seatTop;
  const backCushion = k.box(iw - 0.02, bh, bcD, 0, seatTop + bh / 2, -D / 2 + backD + bcD / 2, k.bodyLight);
  backCushion.rotation.x = -0.08;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.cyl(0.022, 0.015, legH, sx * (W / 2 - 0.06), legH / 2, sz * (D / 2 - 0.06), mats.woodWarm, 'y', 8);
    }
  }
  const ps = Math.min(iw * 0.45, 0.36, (H - seatTop) * 0.8);
  const pillow = k.box(ps, ps, 0.1, 0, seatTop + ps / 2, -D / 2 + backD + bcD + 0.06, mats.accentMustard);
  pillow.rotation.set(-0.22, 0.12, 0);
}

function buildCoffeeTable(k: Kit): void {
  const { W, D, H, mats } = k;
  const topT = clamp(H * 0.08, 0.025, 0.04);
  const inset = Math.min(0.06, Math.min(W, D) * 0.12);
  const lx = W / 2 - inset;
  const lz = D / 2 - inset;
  const legH = H - topT;
  k.box(W, topT, D, 0, H - topT / 2, 0, k.body);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.cyl(0.022, 0.014, legH, sx * lx, legH / 2, sz * lz, k.bodyDark, 'y', 10);
    }
  }
  const apronH = Math.min(0.05, H * 0.12);
  const apronY = H - topT - apronH / 2;
  for (const sz of [-1, 1]) k.box(2 * lx, apronH, 0.02, 0, apronY, sz * lz, k.bodyDark);
  for (const sx of [-1, 1]) k.box(0.02, apronH, 2 * lz, sx * lx, apronY, 0, k.bodyDark);
  // Нижняя полка с журналами и плетёной корзинкой
  const sY = H * 0.22;
  k.box(2 * lx, 0.02, 2 * lz, 0, sY, 0, k.bodyDark);
  const magW = Math.min(0.3, W * 0.3);
  const magD = Math.min(0.22, D * 0.4);
  k.box(magW, 0.025, magD, -W * 0.18, sY + 0.01 + 0.0125, 0, k.product(3));
  const mag2 = k.box(magW * 0.9, 0.02, magD * 0.9, -W * 0.17, sY + 0.035 + 0.01, 0.01, k.product(8));
  mag2.rotation.y = 0.2;
  const br = Math.min(0.09, W * 0.12, lz * 0.8);
  const bh = Math.min(0.07, (H - topT - sY) * 0.5);
  k.cyl(br, br * 0.8, bh, W * 0.2, sY + 0.01 + bh / 2, 0, mats.woodWarm, 'y', 12);
}

function buildTvStand(k: Kit): void {
  const { W, D, H, mats } = k;
  const cabH = Math.min(0.5, H * 0.38);
  const legsH = 0.06;
  const topT = 0.025;
  const carcH = cabH - legsH - topT;
  k.box(W, carcH, D - 0.02, 0, legsH + carcH / 2, -0.01, k.body);
  k.box(W, topT, D, 0, cabH - topT / 2, 0, mats.woodWarm);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.box(0.03, legsH, 0.03, sx * (W / 2 - 0.05), legsH / 2, sz * (D / 2 - 0.05), mats.metalDark);
    }
  }
  // Три фасада с зазорами и ручками
  const fh = carcH - 0.02;
  const fw = (W - 0.02 * 4) / 3;
  for (let i = 0; i < 3; i++) {
    const x = -W / 2 + 0.02 + fw / 2 + i * (fw + 0.02);
    k.box(fw, fh, 0.016, x, legsH + 0.01 + fh / 2, D / 2 - 0.018, k.bodyLight);
    k.box(Math.min(0.14, fw * 0.4), 0.012, 0.01, x, legsH + 0.01 + fh - 0.04, D / 2 - 0.005, mats.chrome);
  }
  // Телевизор на подставке
  const standH = 0.06;
  const avail = H - cabH - standH;
  const tvH = Math.max(0.1, Math.min(avail, W * 0.85 * 0.5625 + 0.04));
  const tvW = Math.min(W * 0.88, (tvH - 0.04) / 0.5625 + 0.04);
  const tvZ = -D * 0.18;
  const tvY = cabH + standH + tvH / 2;
  k.box(Math.min(tvW * 0.35, 0.4), 0.015, Math.min(D * 0.45, 0.22), 0, cabH + 0.0075, tvZ + 0.02, mats.trimDark);
  k.box(0.05, standH, 0.03, 0, cabH + standH / 2, tvZ - 0.01, mats.trimDark);
  k.box(tvW, tvH, 0.04, 0, tvY, tvZ, mats.screenDark);
  k.box(tvW - 0.03, tvH - 0.03, 0.004, 0, tvY, tvZ + 0.021, mats.screenGlow);
  // Саундбар и растение в горшке
  k.box(Math.min(tvW * 0.6, 0.9), 0.06, 0.08, 0, cabH + 0.03, D / 2 - 0.08, mats.screenDark);
  const px = W / 2 - 0.1;
  const potH = Math.min(0.12, avail * 0.3);
  k.cyl(0.06, 0.045, potH, px, cabH + potH / 2, D * 0.2, mats.cabinetWhite, 'y', 12);
  const leafR = Math.min(0.1, avail * 0.25);
  k.ellipsoid(0.08, leafR, 0.08, px, cabH + potH + leafR * 0.8, D * 0.18, mats.accentGreen);
}

function buildBookcase(k: Kit): void {
  const { W, D, H } = k;
  const st = 0.025;
  const plinthH = Math.min(0.07, H * 0.05);
  const iw = W - 2 * st;
  for (const sx of [-1, 1]) k.box(st, H, D, sx * (W / 2 - st / 2), H / 2, 0, k.body);
  k.box(iw, st, D, 0, H - st / 2, 0, k.body);
  k.box(iw, plinthH, D - 0.02, 0, plinthH / 2, -0.01, k.bodyDark);
  k.box(iw, st, D, 0, plinthH + st / 2, 0, k.body);
  const backH = H - plinthH - 2 * st;
  k.box(iw, backH, 0.01, 0, plinthH + st + backH / 2, -D / 2 + 0.005, k.bodyDark);
  // 5 секций, 4 полки
  const y0 = plinthH + st;
  const y1 = H - st;
  const step = (y1 - y0) / 5;
  for (let i = 1; i <= 4; i++) k.box(iw, st * 0.8, D - 0.015, 0, y0 + step * i, 0.0075, k.body);
  // Книги разной ширины, высоты и цвета (детерминированный узор)
  const widths = [
    [0.2, 0.14, 0.24, 0.12],
    [0.16, 0.26, 0.12, 0.18],
    [0.24, 0.12, 0.18, 0.2],
    [0.14, 0.2, 0.26, 0.1],
    [0.22, 0.16, 0.12, 0.24],
  ];
  const heights = [0.82, 0.7, 0.9, 0.64];
  const ch = step - 0.03;
  for (let c = 0; c < 5; c++) {
    const base = y0 + step * c + (c > 0 ? st * 0.4 : 0);
    let cursor = -iw / 2 + 0.01;
    for (let j = 0; j < 4; j++) {
      const bw = iw * widths[c][j];
      const bh = ch * heights[(j + c) % 4];
      k.box(bw - 0.006, bh, D * 0.72, cursor + bw / 2, base + bh / 2, D * 0.06, k.product(c * 4 + j * 3));
      cursor += bw;
    }
  }
}

function buildDesk(k: Kit): void {
  const { W, D, H, mats } = k;
  const topT = 0.03;
  const pw = Math.min(clamp(W * 0.33, 0.3, 0.45), W * 0.45);
  const px = W / 2 - pw / 2 - 0.01;
  k.box(W, topT, D, 0, H - topT / 2, 0, k.body);
  // Тумба с тремя ящиками
  const pedH = H - topT - 0.03;
  k.box(pw - 0.04, 0.03, D - 0.1, px, 0.015, -0.02, mats.trimDark);
  k.box(pw, pedH, D - 0.06, px, 0.03 + pedH / 2, -0.01, k.bodyDark);
  const avail = pedH - 0.02;
  let y = 0.04;
  for (const fr of [0.4, 0.3, 0.3]) {
    const fh = avail * fr - 0.008;
    k.box(pw - 0.02, fh, 0.018, px, y + fh / 2, D / 2 - 0.031, k.bodyLight);
    k.box(pw * 0.4, 0.012, 0.014, px, y + fh - 0.035, D / 2 - 0.015, mats.chrome);
    y += avail * fr;
  }
  // Левая металлическая опора
  const lx = -W / 2 + 0.04;
  for (const sz of [-1, 1]) k.box(0.04, H - topT, 0.04, lx, (H - topT) / 2, sz * (D / 2 - 0.05), mats.metalDark);
  k.box(0.04, 0.04, D - 0.14, lx, H - topT - 0.02, 0, mats.metalDark);
  k.box(0.05, 0.025, D - 0.06, lx, 0.0125, 0, mats.metalDark);
  // Царга-экран и выдвижной ящик под столешницей
  const mx0 = lx + 0.02;
  const mx1 = px - pw / 2;
  const mw = Math.max(0.05, mx1 - mx0);
  const mx = (mx0 + mx1) / 2;
  k.box(mw, H * 0.38, 0.018, mx, H - topT - H * 0.19, -D / 2 + 0.08, k.bodyDark);
  const dw = Math.min(0.45, mw * 0.6);
  const drawerD = D * 0.55;
  k.box(dw + 0.02, 0.07, drawerD, mx, H - topT - 0.035, D / 2 - 0.07 - drawerD / 2, k.bodyDark);
  k.box(dw, 0.06, 0.018, mx, H - topT - 0.035, D / 2 - 0.06, k.bodyLight);
  k.box(dw * 0.35, 0.01, 0.012, mx, H - topT - 0.035, D / 2 - 0.045, mats.chrome);
}

// ---------------------------------------------------------------------------
// Спальня
// ---------------------------------------------------------------------------

function buildBed(k: Kit, isDouble: boolean): void {
  const { W, D, H, mats } = k;
  const headT = clamp(D * 0.04, 0.05, 0.1);
  const legH = clamp(H * 0.1, 0.06, 0.12);
  const railH = Math.min(0.22, H * 0.22);
  const frameTop = legH + railH;
  // Изголовье у задней стороны (-Z) с мягкой панелью
  k.box(W, H, headT, 0, H / 2, -D / 2 + headT / 2, k.body);
  k.box(W - 0.12, H * 0.42, 0.04, 0, H - 0.06 - H * 0.21, -D / 2 + headT + 0.02, k.bodyLight);
  // Царги кровати и ножки
  for (const sx of [-1, 1]) {
    k.box(0.05, railH, D - headT, sx * (W / 2 - 0.025), legH + railH / 2, headT / 2, k.body);
  }
  k.box(W - 0.1, railH, 0.05, 0, legH + railH / 2, D / 2 - 0.025, k.body);
  for (const sx of [-1, 1]) {
    for (const z of [-D / 2 + headT + 0.03, D / 2 - 0.03]) {
      k.box(0.06, legH, 0.06, sx * (W / 2 - 0.03), legH / 2, z, mats.woodWarm);
    }
  }
  // Матрас
  const mattH = clamp(H * 0.2, 0.14, 0.24);
  const mattBottom = frameTop - 0.08;
  const mattTop = mattBottom + mattH;
  const mz0 = -D / 2 + headT + 0.01;
  const mz1 = D / 2 - 0.05;
  k.box(W - 0.1, mattH, mz1 - mz0, 0, mattBottom + mattH / 2, (mz0 + mz1) / 2, mats.bedding);
  // Одеяло со свесами по бокам и в ногах, отвёрнутая простыня
  const duvetT = 0.05;
  const dz1 = D / 2 - 0.03;
  const duvetLen = (D - headT) * 0.66;
  const dz0 = dz1 - duvetLen;
  const dzc = (dz0 + dz1) / 2;
  k.box(W - 0.06, duvetT, duvetLen, 0, mattTop + duvetT / 2 - 0.005, dzc, k.body);
  const dh = mattH * 0.7;
  for (const sx of [-1, 1]) k.box(0.02, dh, duvetLen, sx * (W / 2 - 0.04), mattTop - dh / 2, dzc, k.body);
  k.box(W - 0.06, dh, 0.02, 0, mattTop - dh / 2, dz1 - 0.01, k.body);
  k.box(W - 0.06, duvetT + 0.01, 0.16, 0, mattTop + (duvetT + 0.01) / 2 - 0.005, dz0 + 0.08, mats.pillow);
  // Подушки у изголовья
  const count = isDouble ? 2 : 1;
  const pw = Math.min(0.7, (W - 0.2) / count - 0.06);
  for (let i = 0; i < count; i++) {
    const x = count === 1 ? 0 : (i === 0 ? -1 : 1) * (pw / 2 + 0.04);
    const p = k.ellipsoid(pw / 2, 0.075, 0.2, x, mattTop + 0.07, mz0 + 0.24, mats.pillow);
    p.rotation.x = -0.25;
  }
  // Декоративные подушки (двуспальная) и плед в ногах
  if (isDouble) {
    const cs = Math.min(0.2, (H - mattTop) * 0.45);
    for (const sx of [-1, 1]) {
      const c = k.ellipsoid(cs, cs * 0.9, 0.06, sx * (cs + 0.02), mattTop + cs * 0.9, mz0 + 0.5, mats.accentMustard);
      c.rotation.x = -0.3;
    }
  }
  const throwD = Math.min(0.4, duvetLen * 0.3);
  k.box(W - 0.04, 0.025, throwD, 0, mattTop + duvetT + 0.005, dz1 - 0.05 - throwD / 2, isDouble ? mats.accentMustard : mats.curtain);
}

function buildWardrobe(k: Kit): void {
  const { W, D, H, mats } = k;
  const st = 0.025;
  const plinthH = 0.08;
  const corniceH = 0.06;
  const iw = W - 2 * st;
  for (const sx of [-1, 1]) k.box(st, H, D, sx * (W / 2 - st / 2), H / 2, 0, k.bodyDark);
  k.box(iw, corniceH, D, 0, H - corniceH / 2, 0, k.bodyDark);
  k.box(iw, plinthH, D - 0.03, 0, plinthH / 2, -0.015, mats.trimDark);
  const backH = H - corniceH - plinthH;
  k.box(iw, backH, 0.01, 0, plinthH + backH / 2, -D / 2 + 0.005, k.bodyDark);
  // Направляющие раздвижных дверей
  k.box(iw, 0.03, 0.09, 0, H - corniceH - 0.015, D / 2 - 0.055, mats.metalDark);
  k.box(iw, 0.02, 0.09, 0, plinthH + 0.01, D / 2 - 0.055, mats.metalDark);
  // Две двери-панели на разных направляющих (с нахлёстом)
  const doorH = H - corniceH - plinthH - 0.06;
  const doorY = plinthH + 0.03 + doorH / 2;
  const doorW = iw / 2 + 0.03;
  const dt = 0.022;
  const zA = D / 2 - 0.075;
  const zB = D / 2 - 0.04;
  const xA = -iw / 2 + doorW / 2;
  const xB = iw / 2 - doorW / 2;
  k.box(doorW, doorH, dt, xA, doorY, zA, k.body);
  k.box(doorW, doorH, dt, xB, doorY, zB, k.body);
  // Зеркальная вставка на правой двери, декоративные раскладки на левой
  k.box(doorW - 0.12, doorH * 0.72, 0.004, xB, doorY, zB + dt / 2 + 0.002, mats.mirror);
  for (const f of [1 / 3, 2 / 3]) {
    k.box(doorW - 0.01, 0.018, 0.006, xA, plinthH + 0.03 + doorH * f, zA + dt / 2 + 0.003, mats.chrome);
  }
  // Вертикальные профили-ручки по краям дверей
  for (const [x, z] of [
    [xA, zA],
    [xB, zB],
  ]) {
    for (const sx of [-1, 1]) {
      k.box(0.022, doorH, 0.034, x + sx * (doorW / 2 - 0.011), doorY, z + 0.006, mats.chrome);
    }
  }
}

function buildNightstand(k: Kit): void {
  const { W, D, H, mats } = k;
  const legH = clamp(H * 0.12, 0.04, 0.1);
  const cabTop = H * 0.7;
  const st = 0.018;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.cyl(0.014, 0.01, legH, sx * (W / 2 - 0.04), legH / 2, sz * (D / 2 - 0.04), mats.woodWarm, 'y', 8);
    }
  }
  k.box(W, st, D, 0, cabTop - st / 2, 0, k.body);
  k.box(W, st, D, 0, legH + st / 2, 0, k.body);
  const sideH = cabTop - legH - 2 * st;
  for (const sx of [-1, 1]) k.box(st, sideH, D, sx * (W / 2 - st / 2), legH + st + sideH / 2, 0, k.body);
  k.box(W - 2 * st, sideH, 0.008, 0, legH + st + sideH / 2, -D / 2 + 0.004, k.bodyDark);
  // Ящик сверху, открытая ниша снизу
  const dh = sideH * 0.45;
  k.box(W - 2 * st, st, D - 0.01, 0, cabTop - st - dh - st / 2, -0.005, k.body);
  k.box(W - 2 * st - 0.006, dh - 0.006, 0.018, 0, cabTop - st - dh / 2, D / 2 - 0.025, k.bodyLight);
  k.cyl(0.012, 0.012, 0.016, 0, cabTop - st - dh / 2, D / 2 - 0.008, mats.chrome, 'z', 10);
  const nicheBottom = legH + st;
  const nh = sideH - dh - st;
  const b1 = Math.min(0.03, nh * 0.3);
  const b2 = Math.min(0.025, nh * 0.25);
  k.box((W - 2 * st) * 0.6, b1, D * 0.6, -W * 0.08, nicheBottom + b1 / 2, 0, k.product(3));
  const book2 = k.box((W - 2 * st) * 0.5, b2, D * 0.55, -W * 0.06, nicheBottom + b1 + b2 / 2, 0, k.product(6));
  book2.rotation.y = 0.12;
  // Настольная лампа с абажуром
  const lh = H - cabTop;
  const lx = -W * 0.15;
  const lz = -D * 0.1;
  const lr = Math.min(W, D) * 0.2;
  k.cyl(lr * 0.55, lr * 0.6, lh * 0.08, lx, cabTop + lh * 0.04, lz, mats.trimDark, 'y', 12);
  k.cyl(0.008, 0.008, lh * 0.45, lx, cabTop + lh * 0.08 + lh * 0.225, lz, mats.chrome, 'y', 8);
  k.cyl(lr * 0.7, lr, lh * 0.47, lx, H - lh * 0.235, lz, mats.lampGlow, 'y', 14);
}

function buildDresser(k: Kit): void {
  const { W, D, H, mats } = k;
  const legH = clamp(H * 0.1, 0.04, 0.1);
  const topT = 0.025;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.box(0.035, legH, 0.035, sx * (W / 2 - 0.04), legH / 2, sz * (D / 2 - 0.04), mats.metalDark);
    }
  }
  const carcH = H - legH - topT;
  k.box(W, carcH, D - 0.035, 0, legH + carcH / 2, -0.0175, k.bodyDark);
  k.box(W, topT, D, 0, H - topT / 2, 0, k.body);
  // Три ящика (нижний — самый высокий) с парой ручек
  const avail = carcH - 0.016;
  let y = legH + 0.008;
  for (const fr of [0.38, 0.33, 0.29]) {
    const fh = avail * fr - 0.01;
    const cy = y + 0.005 + fh / 2;
    k.box(W - 0.03, fh, 0.018, 0, cy, D / 2 - 0.026, k.body);
    for (const sx of [-1, 1]) k.cyl(0.014, 0.014, 0.017, sx * W * 0.25, cy, D / 2 - 0.0085, mats.chrome, 'z', 10);
    y += avail * fr;
  }
}

// ---------------------------------------------------------------------------
// Кухня
// ---------------------------------------------------------------------------

interface SinkTopOptions {
  topY: number;
  topT: number;
  bw: number;
  bd: number;
  bh: number;
  cz: number;
  deck: THREE.Material;
  wall: THREE.Material;
  floor: THREE.Material;
}

/**
 * Столешница с прямоугольным вырезом, утопленная чаша (бортики + дно) и смеситель.
 * Смеситель поднимается от topY до полной высоты H. 15 деталей.
 */
function addSinkTop(k: Kit, o: SinkTopOptions): void {
  const { W, D, H, mats } = k;
  const { topY, topT, bw, bd, bh, cz, deck, wall, floor } = o;
  const y = topY - topT / 2;
  const zFront = cz + bd / 2;
  const zBack = cz - bd / 2;
  const frontDepth = D / 2 - zFront;
  const backDepth = zBack + D / 2;
  const sideW = W / 2 - bw / 2;
  // Столешница из 4 полос вокруг выреза
  k.box(W, topT, frontDepth, 0, y, zFront + frontDepth / 2, deck);
  k.box(W, topT, backDepth, 0, y, -D / 2 + backDepth / 2, deck);
  for (const sx of [-1, 1]) k.box(sideW, topT, bd, sx * (bw / 2 + sideW / 2), y, cz, deck);
  // Чаша: бортики и дно
  const t = 0.008;
  for (const sz of [-1, 1]) k.box(bw, bh, t, 0, topY - bh / 2, cz + sz * (bd / 2 - t / 2), wall);
  for (const sx of [-1, 1]) k.box(t, bh, bd - 2 * t, sx * (bw / 2 - t / 2), topY - bh / 2, cz, wall);
  k.box(bw, 0.012, bd, 0, topY - bh + 0.006, cz, floor);
  k.cyl(0.028, 0.028, 0.006, 0, topY - bh + 0.015, cz, mats.trimDark, 'y', 12);
  // Смеситель на задней полосе столешницы
  const fz = Math.max(-D / 2 + 0.03, zBack - Math.min(0.045, backDepth / 2));
  const fh = H - topY;
  const colLen = Math.max(0.01, fh - 0.032);
  const spoutL = Math.min(bd * 0.55, 0.22);
  k.cyl(0.026, 0.03, 0.02, 0, topY + 0.01, fz, mats.chrome, 'y', 12);
  k.cyl(0.013, 0.013, colLen, 0, topY + 0.02 + colLen / 2, fz, mats.chrome, 'y', 10);
  k.cyl(0.011, 0.011, spoutL, 0, H - 0.012, fz + spoutL / 2, mats.chrome, 'z', 10);
  k.cyl(0.013, 0.011, 0.03, 0, H - 0.032, fz + spoutL - 0.01, mats.chrome, 'y', 10);
  k.box(0.06, 0.012, 0.014, 0.035, topY + 0.02 + colLen * 0.6, fz, mats.chrome);
}

function kitchenDims(H: number): { plinthH: number; topT: number } {
  return { plinthH: clamp(H * 0.11, 0.06, 0.12), topT: clamp(H * 0.044, 0.028, 0.04) };
}

function buildKitchenCounter(k: Kit): void {
  const { W, D, H, mats } = k;
  const { plinthH, topT } = kitchenDims(H);
  const carcH = H - topT - plinthH;
  k.box(W - 0.02, plinthH, D - 0.1, 0, plinthH / 2, -0.05, mats.screenDark);
  k.box(W, carcH, D - 0.04, 0, plinthH + carcH / 2, -0.02, k.bodyDark);
  // Столешница с тёмной кромкой
  k.box(W, topT, D - 0.006, 0, H - topT / 2, -0.003, mats.woodLight);
  k.box(W, topT, 0.006, 0, H - topT / 2, D / 2 - 0.003, mats.trimDark);
  // Слева — две распашные дверцы, справа — три ящика
  const g = 0.004;
  const fz = D / 2 - 0.031;
  const hz = D / 2 - 0.013;
  const fh = carcH - 2 * g;
  const fy0 = plinthH + g;
  const doorsW = W * 0.5;
  const dw = doorsW / 2 - g;
  const hl = Math.min(0.2, fh * 0.3);
  for (let i = 0; i < 2; i++) {
    const x = -W / 2 + (doorsW * (i + 0.5)) / 2;
    k.box(dw, fh, 0.018, x, fy0 + fh / 2, fz, k.body);
    const hx = x + (i === 0 ? 1 : -1) * (dw / 2 - 0.04);
    k.box(0.012, hl, 0.018, hx, fy0 + fh - hl / 2 - 0.05, hz, mats.chrome);
  }
  const drawerW = W - doorsW;
  const dx = W / 2 - drawerW / 2;
  let yTop = fy0 + fh;
  for (const fr of [0.25, 0.33, 0.42]) {
    const h = fh * fr - g;
    const cy = yTop - g / 2 - h / 2;
    k.box(drawerW - g * 2, h, 0.018, dx, cy, fz, k.body);
    k.box(Math.min(0.3, drawerW * 0.45), 0.012, 0.018, dx, cy + h / 2 - 0.045, hz, mats.chrome);
    yTop -= fh * fr;
  }
}

function buildKitchenSink(k: Kit): void {
  const { W, D, H, mats } = k;
  const { plinthH, topT } = kitchenDims(H);
  // Смеситель должен уместиться в габаритную высоту
  const faucetH = clamp(H * 0.13, 0.07, 0.14);
  const topY = H - faucetH;
  const carcH = topY - topT - plinthH;
  k.box(W - 0.02, plinthH, D - 0.1, 0, plinthH / 2, -0.05, mats.screenDark);
  // Каркас без крышки: боковины, задняя стенка, дно (под чашей пусто)
  for (const sx of [-1, 1]) k.box(0.018, carcH, D - 0.04, sx * (W / 2 - 0.009), plinthH + carcH / 2, -0.02, k.bodyDark);
  k.box(W - 0.036, carcH, 0.012, 0, plinthH + carcH / 2, -D / 2 + 0.006, k.bodyDark);
  k.box(W - 0.036, 0.018, D - 0.05, 0, plinthH + 0.009, -0.025, k.bodyDark);
  // Две дверцы с вертикальными ручками у стыка
  const fh = carcH - 0.008;
  for (const sx of [-1, 1]) {
    k.box(W / 2 - 0.006, fh, 0.018, (sx * W) / 4, plinthH + 0.004 + fh / 2, D / 2 - 0.031, k.body);
    const hl = Math.min(0.2, fh * 0.3);
    k.box(0.012, hl, 0.018, sx * 0.05, plinthH + fh - hl / 2 - 0.04, D / 2 - 0.013, mats.chrome);
  }
  addSinkTop(k, {
    topY,
    topT,
    bw: Math.min(W - 0.16, 0.5),
    bd: Math.min(D - 0.2, 0.4),
    bh: Math.min(0.18, carcH * 0.4),
    cz: 0.01,
    deck: mats.woodLight,
    wall: mats.chrome,
    floor: mats.chrome,
  });
}

function buildStove(k: Kit): void {
  const { W, D, H, mats } = k;
  const footH = 0.03;
  const burnerH = 0.02;
  const ctT = 0.012;
  const ctTop = H - burnerH;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.cyl(0.02, 0.02, footH, sx * (W / 2 - 0.05), footH / 2, sz * (D / 2 - 0.06), mats.rubber, 'y', 8);
    }
  }
  const bodyH = ctTop - ctT - footH;
  k.box(W, bodyH, D - 0.05, 0, footH + bodyH / 2, -0.025, k.body);
  // Варочная поверхность: 4 конфорки разного диаметра и чугунные решётки
  k.box(W, ctT, D, 0, ctTop - ctT / 2, 0, mats.screenDark);
  const br = Math.min(W, D) * 0.09;
  const burners: Array<[number, number, number]> = [
    [-1, 1, 1.15],
    [1, 1, 0.85],
    [-1, -1, 0.9],
    [1, -1, 1.1],
  ];
  for (const [sx, sz, f] of burners) {
    const r = br * f;
    k.cyl(r, r, 0.01, sx * W * 0.23, ctTop + 0.005, sz * D * 0.22, mats.metalDark, 'y', 14);
    k.cyl(r * 0.5, r * 0.55, burnerH, sx * W * 0.23, ctTop + burnerH / 2, sz * D * 0.22, mats.trimDark, 'y', 10);
  }
  for (const sz of [-1, 1]) k.box(W * 0.92, 0.01, 0.015, 0, H - 0.005, sz * D * 0.22, mats.metalDark);
  // Ящик, дверца духовки со стеклом и ручкой, панель управления
  const drawerH = bodyH * 0.15;
  const ovenH = bodyH * 0.6;
  const dY0 = footH + 0.01;
  k.box(W - 0.03, drawerH - 0.01, 0.02, 0, dY0 + (drawerH - 0.01) / 2, D / 2 - 0.04, k.bodyLight);
  k.box(W * 0.5, 0.014, 0.014, 0, dY0 + drawerH - 0.035, D / 2 - 0.023, mats.chrome);
  const oY0 = footH + drawerH + 0.01;
  k.box(W - 0.03, ovenH, 0.02, 0, oY0 + ovenH / 2, D / 2 - 0.04, k.bodyLight);
  k.box(W * 0.66, ovenH * 0.5, 0.004, 0, oY0 + ovenH * 0.45, D / 2 - 0.028, mats.screenDark);
  const hy = oY0 + ovenH - 0.045;
  k.cyl(0.011, 0.011, W * 0.72, 0, hy, D / 2 - 0.012, mats.chrome, 'x', 10);
  for (const sx of [-1, 1]) k.box(0.016, 0.016, 0.02, sx * W * 0.33, hy, D / 2 - 0.02, mats.chrome);
  const cY0 = oY0 + ovenH + 0.01;
  const cH = Math.max(0.02, ctTop - ctT - 0.005 - cY0);
  const cy = cY0 + cH / 2;
  k.box(W - 0.03, cH, 0.012, 0, cy, D / 2 - 0.044, mats.screenDark);
  for (const fx of [-0.36, -0.2, 0.2, 0.36]) {
    k.cyl(0.018, 0.018, 0.02, fx * W, cy, D / 2 - 0.028, mats.chrome, 'z', 12);
  }
  k.box(W * 0.16, cH * 0.4, 0.004, 0, cy, D / 2 - 0.036, mats.screenGlow);
}

function buildHomeFridge(k: Kit): void {
  const { W, D, H, mats } = k;
  const footH = 0.02;
  const doorT = 0.04;
  const carcD = D - 0.06;
  k.box(W, H - footH, carcD, 0, footH + (H - footH) / 2, -D / 2 + carcD / 2, k.bodyDark);
  for (const sx of [-1, 1]) k.cyl(0.018, 0.018, footH, sx * (W / 2 - 0.05), footH / 2, D / 2 - 0.09, mats.rubber, 'y', 8);
  // Две дверцы: морозильная камера снизу, холодильная сверху
  const grilleH = 0.06;
  const y0 = footH + grilleH + 0.004;
  const y1 = H - 0.004;
  const splitY = y0 + (y1 - y0) * 0.36;
  const dz = D / 2 - 0.04;
  k.box(W - 0.006, splitY - 0.004 - y0, doorT, 0, (y0 + splitY - 0.004) / 2, dz, k.body);
  k.box(W - 0.006, y1 - splitY - 0.004, doorT, 0, (splitY + 0.004 + y1) / 2, dz, k.body);
  k.box(W - 0.01, 0.008, doorT * 0.8, 0, splitY, dz, mats.rubber);
  k.box(W - 0.04, grilleH - 0.01, 0.01, 0, footH + grilleH / 2, D / 2 - 0.055, mats.metalDark);
  // Вертикальные ручки у стыка дверей
  const hx = W / 2 - 0.05;
  const upper = Math.min(0.4, (y1 - splitY) * 0.35);
  const lower = Math.min(0.3, (splitY - y0) * 0.45);
  k.box(0.022, upper, 0.02, hx, splitY + 0.054 + upper / 2, D / 2 - 0.01, mats.chrome);
  k.box(0.022, lower, 0.02, hx, splitY - 0.054 - lower / 2, D / 2 - 0.01, mats.chrome);
  // Дисплей, раздатчик воды и шильдик
  const fdH = y1 - splitY;
  k.box(0.09, Math.min(0.05, fdH * 0.06), 0.004, -W * 0.22, splitY + fdH * 0.85, D / 2 - 0.018, mats.screenGlow);
  k.box(0.14, Math.min(0.2, fdH * 0.2), 0.006, -W * 0.22, splitY + fdH * 0.6, D / 2 - 0.017, mats.screenDark);
  k.box(0.08, 0.015, 0.004, 0, y1 - 0.04, D / 2 - 0.018, mats.chrome);
}

// ---------------------------------------------------------------------------
// Санузел
// ---------------------------------------------------------------------------

function buildBathtub(k: Kit): void {
  const { W, D, H, mats } = k;
  const faucetH = clamp(H * 0.12, 0.05, 0.1);
  const rimY = H - faucetH;
  const capT = 0.015;
  const kickH = Math.min(0.05, rimY * 0.12);
  const t = clamp(Math.min(W, D) * 0.09, 0.05, 0.09);
  // Тёмный утопленный цоколь
  k.box(W - 0.03, kickH, D - 0.03, 0, kickH / 2, 0, mats.trimDark);
  // Бортики-стенки (керамика) и тёмный кант по верху
  const wallH = rimY - capT - kickH;
  const wy = kickH + wallH / 2;
  for (const sz of [-1, 1]) k.box(W, wallH, t, 0, wy, sz * (D / 2 - t / 2), k.body);
  for (const sx of [-1, 1]) k.box(t, wallH, D - 2 * t, sx * (W / 2 - t / 2), wy, 0, k.body);
  for (const sz of [-1, 1]) k.box(W, capT, t, 0, rimY - capT / 2, sz * (D / 2 - t / 2), mats.trimDark);
  for (const sx of [-1, 1]) k.box(t, capT, D - 2 * t, sx * (W / 2 - t / 2), rimY - capT / 2, 0, mats.trimDark);
  // Дно чаши (выемка между бортиками), слив и перелив
  const innerDepth = (rimY - kickH) * 0.72;
  const bottomY = rimY - innerDepth;
  k.box(W - 2 * t, 0.02, D - 2 * t, 0, bottomY - 0.01, 0, k.bodyLight);
  k.cyl(0.03, 0.03, 0.006, -W / 2 + t + 0.14, bottomY + 0.003, 0, mats.chrome, 'y', 12);
  k.cyl(0.03, 0.03, 0.006, -W / 2 + t + 0.003, Math.max(bottomY + 0.05, rimY - 0.12), 0, mats.chrome, 'x', 12);
  // Смеситель на торцевом бортике (-X)
  const fx = -W / 2 + t / 2;
  const riserH = faucetH * 0.7;
  k.box(Math.min(0.06, t), 0.016, 0.16, fx, rimY + 0.008, 0, mats.chrome);
  k.cyl(0.014, 0.014, riserH, fx, rimY + riserH / 2, 0, mats.chrome, 'y', 10);
  k.cyl(0.012, 0.012, 0.14, fx + 0.07, rimY + riserH - 0.012, 0, mats.chrome, 'x', 10);
  const hh = faucetH * 0.55;
  for (const sz of [-1, 1]) k.cyl(0.016, 0.016, hh, fx, rimY + hh / 2, sz * 0.065, mats.chrome, 'y', 10);
  // Подголовник у противоположного торца и поручень
  const hr = Math.min(0.2, innerDepth * 0.6);
  const headrest = k.box(0.04, hr, D * 0.35, W / 2 - t - 0.05, rimY - hr / 2 - 0.02, 0, mats.rubber);
  headrest.rotation.z = -0.3;
  k.box(0.2, 0.022, 0.022, 0, rimY + 0.011, -(D / 2 - t / 2), mats.chrome);
}

function buildShower(k: Kit): void {
  const { W, D, H, mats } = k;
  const kickH = 0.03;
  const trayH = clamp(H * 0.06, 0.08, 0.15);
  // Поддон с тёмным цоколем, внутренней поверхностью и трапом
  k.box(W - 0.04, kickH, D - 0.04, 0, kickH / 2, 0, mats.trimDark);
  k.box(W, trayH - kickH, D, 0, kickH + (trayH - kickH) / 2, 0, k.body);
  k.box(W - 0.1, 0.004, D - 0.1, 0, trayH + 0.002, 0, k.bodyLight);
  k.cyl(0.035, 0.035, 0.004, 0, trayH + 0.006, 0, mats.chrome, 'y', 12);
  // Хромированный каркас: 4 стойки и верхняя рама
  const pt = 0.03;
  const px = W / 2 - pt / 2;
  const pz = D / 2 - pt / 2;
  const postH = H - trayH;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) k.box(pt, postH, pt, sx * px, trayH + postH / 2, sz * pz, mats.chrome);
  }
  for (const sz of [-1, 1]) k.box(W - 2 * pt, pt, pt, 0, H - pt / 2, sz * pz, mats.chrome);
  for (const sx of [-1, 1]) k.box(pt, pt, D - 2 * pt, sx * px, H - pt / 2, 0, mats.chrome);
  // Стеклянные стенки и две раздвижные двери спереди
  const gh = postH - pt;
  const gy = trayH + gh / 2;
  const iw = W - 2 * pt;
  k.glass(iw, gh, 0.008, 0, gy, -pz);
  for (const sx of [-1, 1]) k.glass(0.008, gh, D - 2 * pt, sx * px, gy, 0);
  const dw = iw / 2 + 0.02;
  k.glass(dw, gh, 0.008, -iw / 4 + 0.01, gy, pz - 0.01);
  k.glass(dw, gh, 0.008, iw / 4 - 0.01, gy, pz + 0.002);
  k.box(0.016, 0.28, 0.026, 0.06, trayH + Math.min(1.0, postH * 0.5), pz + 0.002, mats.chrome);
  // Душевая стойка: штанга, смеситель, кронштейн, лейка, ручной душ, полочка
  const cz = -D / 2 + pt + 0.03;
  k.cyl(0.012, 0.012, postH * 0.45, 0, trayH + postH * 0.625, cz, mats.chrome, 'y', 8);
  k.box(0.16, 0.06, 0.05, 0, trayH + postH * 0.4, cz, mats.chrome);
  const armL = Math.min(0.25, D * 0.3);
  const armY = trayH + postH * 0.85;
  k.cyl(0.01, 0.01, armL, 0, armY, cz + armL / 2, mats.chrome, 'z', 8);
  const hr = Math.min(W, D) * 0.12;
  k.cyl(hr, hr, 0.012, 0, armY - 0.012, cz + armL, mats.chrome, 'y', 16);
  k.cyl(0.018, 0.014, 0.2, 0.08, trayH + postH * 0.6, cz + 0.01, mats.chrome, 'y', 8);
  k.box(0.16, 0.012, 0.12, -W / 2 + pt + 0.09, trayH + postH * 0.55, -D / 2 + pt + 0.07, mats.chrome);
}

function buildToilet(k: Kit): void {
  const { W, D, H, mats } = k;
  const tankD = clamp(D * 0.27, 0.14, 0.2);
  const seatY = clamp(H * 0.5, 0.3, 0.45);
  const lidT = 0.03;
  const rx = W / 2 - 0.005;
  const bowlBack = -D / 2 + tankD * 0.7;
  const rz = (D / 2 - bowlBack) / 2;
  const bcz = (D / 2 + bowlBack) / 2;
  // Тёмный кант по полу и керамическая нога
  k.box(W * 0.55, 0.012, D * 0.45, 0, 0.006, bcz - rz * 0.1, mats.trimDark);
  const pedH = seatY * 0.45;
  const ped = k.cyl(1, 0.85, pedH, 0, 0.012 + pedH / 2, bcz - rz * 0.15, k.body, 'y', 16);
  ped.scale.set(W * 0.26, 1, rz * 0.55);
  // Овальная чаша, тёмный уплотнитель, крышка сиденья и петли
  const bowlY0 = 0.012 + pedH;
  const bowlTop = seatY - 0.008 - lidT;
  const bowlH = bowlTop - bowlY0;
  const bowl = k.cyl(1, 0.7, bowlH, 0, bowlY0 + bowlH / 2, bcz, k.body, 'y', 16);
  bowl.scale.set(rx, 1, rz);
  const gasket = k.cyl(1, 1, 0.008, 0, bowlTop + 0.004, bcz, mats.trimDark, 'y', 16);
  gasket.scale.set(rx * 0.98, 1, rz * 0.97);
  const lid = k.cyl(1, 1, lidT, 0, bowlTop + 0.008 + lidT / 2, bcz, k.bodyLight, 'y', 16);
  lid.scale.set(rx * 0.95, 1, rz * 0.93);
  for (const sx of [-1, 1]) {
    k.cyl(0.012, 0.012, 0.04, sx * 0.06, bowlTop + 0.02, bowlBack + 0.04, mats.chrome, 'x', 8);
  }
  // Бачок у задней стороны с тёмным швом, крышкой и кнопкой смыва
  const tankBottom = seatY - 0.02;
  const tankLidT = 0.03;
  const tankH = H - tankBottom - tankLidT - 0.006 - 0.008;
  const tz = -D / 2 + tankD / 2;
  k.box(W * 0.9, tankH, tankD, 0, tankBottom + tankH / 2, tz, k.body);
  k.box(W * 0.9, 0.006, tankD, 0, tankBottom + tankH + 0.003, tz, mats.trimDark);
  k.box(W * 0.94, tankLidT, tankD, 0, tankBottom + tankH + 0.006 + tankLidT / 2, tz, k.bodyLight);
  k.cyl(0.024, 0.024, 0.008, 0, H - 0.004, tz, mats.chrome, 'y', 12);
  // Подводка воды и крышки крепёжных болтов
  k.cyl(0.014, 0.014, 0.04, -W * 0.3, 0.16, -D / 2 + 0.02, mats.chrome, 'z', 8);
  k.cyl(0.006, 0.006, tankBottom - 0.16, -W * 0.3, (tankBottom + 0.16) / 2, -D / 2 + 0.035, mats.chrome, 'y', 6);
  for (const sx of [-1, 1]) k.cyl(0.012, 0.014, 0.02, sx * W * 0.2, 0.022, bcz - rz * 0.15, mats.chrome, 'y', 8);
}

function buildWashbasin(k: Kit): void {
  const { W, D, H, mats } = k;
  const faucetH = clamp(H * 0.13, 0.07, 0.14);
  const topY = H - faucetH;
  const topT = 0.03;
  const plinthH = clamp(H * 0.08, 0.05, 0.1);
  const trimT = 0.014;
  k.box(W - 0.04, plinthH, D - 0.08, 0, plinthH / 2, -0.04, mats.screenDark);
  // Тумба из дерева: боковины, задняя стенка, дно и две дверцы
  const carcH = topY - topT - trimT - plinthH;
  for (const sx of [-1, 1]) k.box(0.018, carcH, D - 0.04, sx * (W / 2 - 0.009), plinthH + carcH / 2, -0.02, mats.woodWarm);
  k.box(W - 0.036, carcH, 0.012, 0, plinthH + carcH / 2, -D / 2 + 0.006, mats.woodWarm);
  k.box(W - 0.036, 0.018, D - 0.05, 0, plinthH + 0.009, -0.025, mats.woodWarm);
  for (const sx of [-1, 1]) {
    k.box(W / 2 - 0.006, carcH - 0.008, 0.018, (sx * W) / 4, plinthH + 0.004 + (carcH - 0.008) / 2, D / 2 - 0.031, mats.woodWarm);
    k.box(Math.min(0.12, W * 0.18), 0.012, 0.018, (sx * W) / 4, plinthH + carcH - 0.05, D / 2 - 0.013, mats.chrome);
  }
  // Тёмный кант под керамической столешницей (спереди и по бокам)
  const trimY = topY - topT - trimT / 2;
  k.box(W, trimT, 0.02, 0, trimY, D / 2 - 0.01, mats.trimDark);
  for (const sx of [-1, 1]) k.box(0.02, trimT, D - 0.02, sx * (W / 2 - 0.01), trimY, -0.01, mats.trimDark);
  addSinkTop(k, {
    topY,
    topT,
    bw: Math.min(W - 0.14, 0.46),
    bd: Math.min(D - 0.16, 0.32),
    bh: Math.min(0.14, carcH * 0.35),
    cz: 0.02,
    deck: k.body,
    wall: k.body,
    floor: k.bodyLight,
  });
}

function buildWashingMachine(k: Kit): void {
  const { W, D, H, mats } = k;
  const footH = 0.015;
  const topT = 0.02;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.cyl(0.02, 0.02, footH, sx * (W / 2 - 0.05), footH / 2, sz * (D / 2 - 0.06), mats.rubber, 'y', 8);
    }
  }
  const cabH = H - footH - topT;
  k.box(W, cabH, D - 0.02, 0, footH + cabH / 2, -0.01, k.body);
  k.box(W, topT, D, 0, H - topT / 2, 0, k.bodyLight);
  // Панель управления: дозатор, дисплей, селектор, кнопки
  const fz0 = D / 2 - 0.02;
  const panelH = Math.min(0.12, cabH * 0.15);
  const py = H - topT - panelH / 2 - 0.004;
  k.box(W - 0.02, panelH, 0.008, 0, py, fz0 + 0.004, k.bodyDark);
  k.box(W * 0.32, panelH * 0.75, 0.012, -W / 2 + 0.02 + W * 0.16, py, fz0 + 0.009, k.bodyLight);
  k.box(W * 0.16, panelH * 0.4, 0.004, W * 0.08, py, fz0 + 0.01, mats.screenGlow);
  const dialR = Math.min(0.032, panelH * 0.35);
  k.cyl(dialR, dialR, 0.012, W * 0.33, py, fz0 + 0.014, mats.chrome, 'z', 14);
  for (const fx of [0.02, 0.09, 0.16]) {
    k.box(0.022, 0.012, 0.006, W * fx, py - panelH * 0.28, fz0 + 0.011, mats.screenDark);
  }
  // Круглый люк: хромированное кольцо, резиновый уплотнитель, тёмное стекло, ручка
  const doorZone = H - topT - panelH - footH;
  const pY = footH + doorZone * 0.5;
  const pr = Math.min(W * 0.36, doorZone * 0.38);
  k.cyl(pr, pr, 0.014, 0, pY, fz0 + 0.007, mats.chrome, 'z', 16);
  k.cyl(pr * 0.86, pr * 0.86, 0.016, 0, pY, fz0 + 0.008, mats.rubber, 'z', 16);
  k.cyl(pr * 0.7, pr * 0.7, 0.018, 0, pY, fz0 + 0.009, mats.screenDark, 'z', 16);
  k.box(0.025, pr * 0.5, 0.016, pr * 0.92, pY, fz0 + 0.008, mats.trimDark);
  k.box(0.12, 0.08, 0.004, W / 2 - 0.1, footH + 0.06, fz0 + 0.002, k.bodyDark);
}

// ---------------------------------------------------------------------------
// Торговое оборудование
// ---------------------------------------------------------------------------

function buildShelf(k: Kit): void {
  const { W, D, H, mats } = k;
  const postT = 0.045;
  const shelfT = 0.03;
  const lx = W / 2 - postT / 2;
  const lz = D / 2 - postT / 2;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) k.box(postT, H, postT, sx * lx, H / 2, sz * lz, mats.metalDark);
  }
  const iw = W - 2 * postT;
  k.box(iw, H - 0.1, 0.015, 0, 0.05 + (H - 0.1) / 2, -D / 2 + 0.0175, k.bodyDark);
  k.box(iw, 0.08, 0.015, 0, 0.04, D / 2 - 0.0075, k.bodyDark);
  // 5 полок с ценниками, товар на 4 нижних
  const gap = (H - 0.16) / 4;
  const widths = [0.28, 0.22, 0.3];
  const hf = [0.62, 0.74, 0.55];
  for (let i = 0; i < 5; i++) {
    const y = 0.1 + gap * i;
    k.box(W - 0.01, shelfT, D - 0.01, 0, y, 0, k.body);
    k.box(iw - 0.02, 0.035, 0.006, 0, y - 0.004, D / 2 - 0.003, mats.cabinetWhite);
    if (i === 4) continue;
    for (let j = 0; j < 3; j++) {
      const pw = iw * widths[j];
      const ph = gap * hf[(i + j) % 3];
      const x = (j - 1) * iw * 0.32;
      const py = y + shelfT / 2 + ph / 2;
      if (j === 1) {
        const r = Math.min(D * 0.25, pw * 0.5, 0.07);
        k.cyl(r * 0.8, r, ph, x, py, 0.02, k.product(i * 3 + j), 'y', 10);
      } else {
        k.box(pw, ph, D * 0.62, x, py, 0.02, k.product(i * 3 + j));
      }
    }
  }
}

function buildShowcase(k: Kit): void {
  const { W, D, H, mats } = k;
  const plinthH = clamp(H * 0.07, 0.04, 0.09);
  const cabTop = H * 0.5;
  const cabD = D - 0.035;
  k.box(W - 0.04, plinthH, cabD - 0.04, 0, plinthH / 2, -0.0175, mats.metalDark);
  k.box(W, cabTop - plinthH, cabD, 0, plinthH + (cabTop - plinthH) / 2, -0.0175, k.body);
  // Распашные дверцы тумбы с ручками
  const doorH = cabTop - plinthH - 0.04;
  for (const sx of [-1, 1]) {
    k.box(W / 2 - 0.03, doorH, 0.02, (sx * W) / 4, plinthH + 0.02 + doorH / 2, D / 2 - 0.025, k.bodyLight);
    k.box(0.014, Math.min(0.14, doorH * 0.4), 0.012, sx * 0.04, plinthH + 0.02 + doorH * 0.62, D / 2 - 0.009, mats.chrome);
  }
  k.box(W, 0.03, D, 0, cabTop + 0.015, 0, mats.woodWarm);
  // Стеклянный колпак в металлической раме
  const frameT = 0.025;
  const glassBottom = cabTop + 0.03;
  const glassH = H - glassBottom;
  k.glass(W - 0.02, glassH - 0.005, D - 0.02, 0, glassBottom + (glassH - 0.005) / 2, 0);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.box(frameT, glassH, frameT, sx * (W / 2 - frameT / 2), glassBottom + glassH / 2, sz * (D / 2 - frameT / 2), mats.metalSilver);
    }
  }
  for (const sz of [-1, 1]) k.box(W - 2 * frameT, frameT, frameT, 0, H - frameT / 2, sz * (D / 2 - frameT / 2), mats.metalSilver);
  for (const sx of [-1, 1]) k.box(frameT, frameT, D - 2 * frameT, sx * (W / 2 - frameT / 2), H - frameT / 2, 0, mats.metalSilver);
  k.box(W - 0.1, 0.01, 0.02, 0, H - frameT - 0.008, -D / 2 + 0.04, mats.lampGlow);
  // Полка-подставка и выкладка товара
  const sy = glassBottom + glassH * 0.48;
  k.box(W * 0.8, 0.012, D * 0.45, 0, sy, -D * 0.15, mats.cabinetWhite);
  const ph = Math.min(0.08, glassH * 0.3);
  k.box(0.14, ph, 0.1, -W * 0.3, glassBottom + ph / 2, D * 0.15, k.product(0));
  k.cyl(0.05, 0.05, ph, 0, glassBottom + ph / 2, D * 0.15, k.product(5), 'y', 12);
  const br = Math.min(0.05, glassH * 0.2);
  k.ellipsoid(br, br, br, W * 0.3, glassBottom + br, D * 0.15, k.product(1));
  const sh = Math.min(0.1, glassH * 0.35);
  k.box(0.12, sh * 0.6, 0.1, -W * 0.2, sy + 0.006 + (sh * 0.6) / 2, -D * 0.15, k.product(3));
  k.cyl(0.04, 0.04, sh, W * 0.2, sy + 0.006 + sh / 2, -D * 0.15, k.product(4), 'y', 12);
}

function buildCheckout(k: Kit): void {
  const { W, D, H, mats } = k;
  const counterH = H * 0.76;
  const topT = 0.04;
  const plinthH = clamp(H * 0.07, 0.05, 0.09);
  const bodyD = D * 0.78;
  const bodyZ = -D / 2 + 0.02 + (bodyD - 0.02) / 2;
  const bodyFront = -D / 2 + bodyD;
  const bodyH = counterH - topT - plinthH;
  k.box(W - 0.08, plinthH, bodyD - 0.06, 0, plinthH / 2, bodyZ, mats.metalDark);
  k.box(W - 0.06, bodyH, bodyD - 0.02, 0, plinthH + bodyH / 2, bodyZ, k.body);
  for (const sx of [-1, 1]) {
    k.box(0.03, counterH - topT, bodyD, sx * (W / 2 - 0.015), (counterH - topT) / 2, -D / 2 + bodyD / 2, k.bodyDark);
  }
  k.box(W - 0.06, bodyH * 0.22, 0.01, 0, plinthH + bodyH * 0.72, bodyFront + 0.005, k.bodyLight);
  // Столешница и полка для сумок со стороны покупателя (+Z)
  const topD = D * 0.86;
  k.box(W, topT, topD, 0, counterH - topT / 2, -D / 2 + topD / 2, mats.woodLight);
  const sd = D / 2 - bodyFront - 0.01;
  k.box(W * 0.55, 0.03, sd, -W * 0.18, counterH * 0.5, bodyFront + sd / 2, mats.metalSilver);
  for (const sx of [-1, 1]) {
    k.box(0.025, 0.12, sd, -W * 0.18 + sx * W * 0.25, counterH * 0.5 - 0.075, bodyFront + sd / 2, mats.metalSilver);
  }
  // Лента транспортёра с бортиками и разделителем
  const bw = W * 0.42;
  const bd = D * 0.4;
  const bx = -W / 2 + 0.06 + bw / 2;
  const bz = -D * 0.05;
  k.box(bw, 0.012, bd, bx, counterH + 0.006, bz, mats.rubber);
  for (const sz of [-1, 1]) k.box(bw, 0.03, 0.015, bx, counterH + 0.015, bz + sz * (bd / 2 + 0.0075), mats.chrome);
  k.box(0.03, 0.03, bd * 0.9, bx + bw * 0.25, counterH + 0.027, bz, k.product(1));
  // Сканер, платёжный терминал, денежный ящик и клавиатура
  k.box(0.24, 0.008, 0.22, W * 0.04, counterH + 0.004, -D * 0.04, mats.screenDark);
  k.box(0.24, 0.13, 0.05, W * 0.04, counterH + 0.065, -D * 0.04 - 0.135, mats.trimDark);
  k.box(0.09, 0.025, 0.13, W * 0.28, counterH + 0.0125, D * 0.22, mats.trimDark);
  const term = k.box(0.07, 0.05, 0.008, W * 0.28, counterH + 0.04, D * 0.22 - 0.03, mats.screenGlow);
  term.rotation.x = -0.6;
  k.box(0.42, 0.1, 0.02, W * 0.22, counterH - topT - 0.07, -D / 2 + 0.01, k.bodyDark);
  k.box(0.34, 0.02, 0.12, W * 0.25, counterH + 0.01, -D * 0.32, mats.trimDark);
  // POS-монитор, обращённый к кассиру (-Z), вписан в габаритную высоту
  const screenH = Math.min(0.22, (H - counterH) * 0.72);
  const poleH = Math.max(0.01, H - counterH - screenH);
  const mx = W * 0.25;
  const mz = -D * 0.12;
  k.cyl(0.07, 0.08, 0.012, mx, counterH + 0.006, mz, mats.trimDark, 'y', 12);
  k.box(0.04, poleH, 0.03, mx, counterH + poleH / 2, mz, mats.trimDark);
  k.box(0.38, screenH, 0.03, mx, H - screenH / 2, mz, mats.screenDark);
  k.box(0.35, screenH - 0.03, 0.004, mx, H - screenH / 2, mz - 0.017, mats.screenGlow);
}

function buildRack(k: Kit): void {
  const { W, D, H, mats } = k;
  const baseH = clamp(H * 0.12, 0.08, 0.18);
  k.box(W, baseH, D, 0, baseH / 2, 0, k.bodyDark);
  k.box(W - 0.1, H - baseH - 0.07, 0.05, 0, baseH + (H - baseH - 0.07) / 2, 0, k.body);
  for (const sx of [-1, 1]) k.box(0.05, H - baseH, D * 0.92, sx * (W / 2 - 0.025), baseH + (H - baseH) / 2, 0, k.body);
  // Верхний фриз с табличками по обе стороны
  k.box(W - 0.1, 0.07, 0.06, 0, H - 0.035, 0, mats.metalDark);
  for (const sz of [-1, 1]) k.box((W - 0.1) * 0.6, 0.05, 0.006, 0, H - 0.035, sz * 0.033, mats.cabinetWhite);
  // Двусторонние ступенчатые полки (3 яруса) с товаром
  const ph = Math.min(0.16, (H - baseH) * 0.22);
  const fr = [0.1, 0.4, 0.7];
  for (let i = 0; i < 3; i++) {
    const y = baseH + (H - baseH) * fr[i];
    const dd = (D / 2 - 0.04) * (1 - i * 0.22);
    for (const sz of [-1, 1]) {
      const z = sz * (0.025 + dd / 2);
      k.box(W - 0.1, 0.03, dd, 0, y, z, mats.woodLight);
      for (const sx of [-1, 1]) {
        k.box((W - 0.1) * 0.3, ph, dd * 0.7, sx * (W - 0.1) * 0.22, y + 0.015 + ph / 2, z, k.product(i * 4 + (sx > 0 ? 2 : 0) + (sz > 0 ? 1 : 0)));
      }
    }
  }
}

function buildGondola(k: Kit): void {
  const { W, D, H, mats } = k;
  const baseH = 0.12;
  const postT = 0.05;
  const headerH = Math.min(0.12, H * 0.08);
  const iw = W - 2 * postT;
  const panelH = H - baseH - headerH;
  k.box(W - 0.02, baseH, D - 0.02, 0, baseH / 2, 0, k.bodyDark);
  k.box(iw, panelH, 0.04, 0, baseH + panelH / 2, 0, k.body);
  k.box(iw, headerH, 0.06, 0, H - headerH / 2, 0, k.bodyLight);
  for (const sx of [-1, 1]) k.box(postT, H, postT * 1.6, sx * (W / 2 - postT / 2), H / 2, 0, mats.metalSilver);
  // По 3 полки с каждой стороны: ценник и товар
  const gap = panelH * 0.3;
  const ph = Math.min(0.26, gap * 0.62);
  for (let i = 0; i < 3; i++) {
    const y = baseH + panelH * (0.22 + 0.3 * i);
    const sd = (D / 2 - 0.04) * (1 - i * 0.15);
    for (const sz of [-1, 1]) {
      const z = sz * (0.02 + sd / 2);
      k.box(W - 2.2 * postT, 0.025, sd, 0, y, z, mats.metalSilver);
      k.box(W - 2.4 * postT, 0.03, 0.006, 0, y - 0.01, sz * (0.02 + sd + 0.003), mats.cabinetWhite);
      for (const sx of [-1, 1]) {
        k.box(iw * 0.38, ph, sd * 0.75, sx * iw * 0.24, y + 0.0125 + ph / 2, z, k.product(i * 3 + (sx > 0 ? 1 : 0) + (sz > 0 ? 5 : 0)));
      }
    }
  }
}

function buildFridge(k: Kit): void {
  const { W, D, H, mats } = k;
  const plinthH = 0.1;
  const headerH = clamp(H * 0.09, 0.1, 0.2);
  const sideT = 0.05;
  const cabH = H - plinthH - headerH;
  const iw = W - 2 * sideT;
  k.box(W, plinthH, D - 0.02, 0, plinthH / 2, -0.01, mats.metalDark);
  for (const sx of [-1, 1]) k.box(sideT, cabH, D - 0.04, sx * (W / 2 - sideT / 2), plinthH + cabH / 2, -0.02, k.body);
  k.box(iw, cabH, 0.05, 0, plinthH + cabH / 2, -D / 2 + 0.025, k.body);
  k.box(W, headerH, D - 0.01, 0, H - headerH / 2, -0.005, k.body);
  k.box(W * 0.6, headerH * 0.45, 0.01, 0, H - headerH / 2, D / 2 - 0.005, mats.lampGlow);
  // Светлая внутренняя камера с полками и бутылками
  k.box(iw, 0.03, D - 0.06, 0, plinthH + 0.015, -0.005, mats.cabinetWhite);
  k.box(iw, cabH - 0.04, 0.008, 0, plinthH + cabH / 2, -D / 2 + 0.054, mats.cabinetWhite);
  const bh = Math.min(0.26, (cabH / 5) * 0.72);
  const br = Math.min(0.045, iw / 10);
  for (let i = 1; i <= 4; i++) {
    const y = plinthH + (cabH * i) / 5;
    k.box(iw - 0.01, 0.02, D - 0.16, 0, y, -0.03, mats.metalSilver);
    for (let j = 0; j < 3; j++) {
      k.cyl(br * 0.6, br, bh, (j - 1) * iw * 0.3, y + 0.01 + bh / 2, -0.03, k.product(i + j * 3), 'y', 8);
    }
  }
  // Рамы дверей, нижняя планка, две стеклянные двери и ручки
  for (const x of [-W / 2 + 0.02, 0, W / 2 - 0.02]) {
    k.box(0.04, cabH, 0.04, x, plinthH + cabH / 2, D / 2 - 0.02, k.bodyDark);
  }
  k.box(W, 0.05, 0.04, 0, plinthH + 0.025, D / 2 - 0.02, k.bodyDark);
  const gh = cabH - 0.06;
  for (const sx of [-1, 1]) {
    k.glass(W / 2 - 0.04, gh, 0.012, (sx * W) / 4, plinthH + 0.05 + gh / 2, D / 2 - 0.02);
    k.box(0.02, cabH * 0.45, 0.02, sx * 0.055, plinthH + cabH * 0.5, D / 2 - 0.01, mats.chrome);
  }
}

function buildFreezer(k: Kit): void {
  const { W, D, H, mats } = k;
  const plinthH = 0.06;
  const capT = 0.03;
  const t = 0.06;
  const bump = 0.02;
  const rimY = H - capT;
  const wallH = rimY - plinthH;
  const od = D - 2 * (t + bump);
  k.box(W - 0.06, plinthH, D - 0.06, 0, plinthH / 2, 0, mats.metalDark);
  // Ванна ларя: 4 стенки, тёмные отбойники, светлое дно
  for (const sz of [-1, 1]) k.box(W, wallH, t, 0, plinthH + wallH / 2, sz * (D / 2 - bump - t / 2), k.body);
  for (const sx of [-1, 1]) k.box(t, wallH, D - 2 * bump - 2 * t, sx * (W / 2 - t / 2), plinthH + wallH / 2, 0, k.body);
  for (const sz of [-1, 1]) k.box(W, 0.07, bump, 0, plinthH + wallH * 0.55, sz * (D / 2 - bump / 2), mats.trimDark);
  const innerDepth = Math.min(0.42, wallH * 0.7);
  const floorY = rimY - innerDepth;
  k.box(W - 2 * t, 0.03, D - 2 * bump - 2 * t, 0, floorY - 0.015, 0, k.bodyLight);
  // Хромированная рамка, средняя направляющая, две стеклянные крышки с ручками
  for (const sz of [-1, 1]) k.box(W, capT, t + bump, 0, H - capT / 2, sz * (D / 2 - (t + bump) / 2), mats.metalSilver);
  for (const sx of [-1, 1]) k.box(t, capT, od, sx * (W / 2 - t / 2), H - capT / 2, 0, mats.metalSilver);
  k.box(0.03, capT, od, 0, H - capT / 2, 0, mats.metalSilver);
  const lidW = W / 2 - t - 0.015;
  for (const sx of [-1, 1]) {
    k.glass(lidW, 0.01, od + 0.02, (sx * (W / 2 - t + 0.015)) / 2, H - 0.012, 0);
    k.box(0.03, 0.012, od * 0.4, sx * 0.055, H - 0.006, 0, mats.trimDark);
  }
  // Упаковки товара под стеклом
  const hf = [0.45, 0.6, 0.35];
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) {
      const ph = innerDepth * hf[(r + c) % 3];
      k.box((W - 2 * t) * 0.24, ph, od * 0.38, (c - 1) * (W - 2 * t) * 0.3, floorY + ph / 2, (r === 0 ? -1 : 1) * od * 0.22, k.product(r * 3 + c + 2));
    }
  }
}

function buildClothesRail(k: Kit): void {
  const { W, D, H, mats } = k;
  const casterR = 0.03;
  const sledH = 0.04;
  const ux = W / 2 - 0.04;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) k.cyl(casterR, casterR, 0.025, sx * ux, casterR, sz * (D / 2 - 0.045), mats.rubber, 'x', 10);
    k.box(0.05, sledH, D - 0.02, sx * ux, 2 * casterR + sledH / 2, 0, mats.metalDark);
  }
  const r = 0.016;
  const y0 = 2 * casterR + sledH;
  const upLen = H - r - y0;
  for (const sx of [-1, 1]) k.cyl(r, r, upLen, sx * ux, y0 + upLen / 2, 0, mats.chrome, 'y', 8);
  k.cyl(r, r, 2 * ux + 2 * r, 0, H - r, 0, mats.chrome, 'x', 8);
  k.cyl(0.012, 0.012, 2 * ux, 0, 0.3, 0, mats.chrome, 'x', 8);
  // 6 вещей на плечиках
  const span = W - 0.3;
  const lens = [0.5, 0.4, 0.55, 0.36, 0.48, 0.42];
  const garmentMats = [k.body, mats.curtain, k.bodyLight, mats.accentMustard, k.body, mats.fabricBlue];
  for (let i = 0; i < 6; i++) {
    const x = -span / 2 + (span * i) / 5;
    const len = H * lens[i];
    k.box(0.05, len, D * 0.78, x, H - 0.09 - len / 2, 0, garmentMats[i]);
    k.box(0.014, 0.014, D * 0.62, x, H - 0.075, 0, mats.woodWarm);
  }
}

function buildMannequin(k: Kit): void {
  const { W, D, H, mats } = k;
  const skin = mats.mannequinSkin;
  const r0 = Math.min(W, D) * 0.45;
  k.cyl(r0, r0, 0.025, 0, 0.0125, 0, mats.metalDark, 'y', 16);
  const hipY = H * 0.48;
  k.cyl(0.012, 0.012, hipY - 0.025, 0, 0.025 + (hipY - 0.025) / 2, -D * 0.2, mats.chrome, 'y', 8);
  const shoeTop = 0.065;
  for (const sx of [-1, 1]) {
    k.box(W * 0.12, 0.04, D * 0.34, sx * W * 0.09, 0.045, D * 0.06, mats.screenDark);
    k.cyl(W * 0.075, W * 0.05, hipY - shoeTop, sx * W * 0.09, shoeTop + (hipY - shoeTop) / 2, 0, skin, 'y', 10);
  }
  // Одежда цвета каталога: юбка, торс, плечи; тёмный пояс
  const skirtR = W * 0.27;
  const skirt = k.cyl(W * 0.2, skirtR, H * 0.17, 0, H * 0.455, 0, k.body, 'y', 14);
  skirt.scale.z = Math.min(1, (D * 0.4) / skirtR);
  const torso = k.cyl(W * 0.27, W * 0.19, H * 0.26, 0, H * 0.67, 0, k.body, 'y', 14);
  torso.scale.z = Math.min(0.62, (D * 0.35) / (W * 0.27));
  const belt = k.cyl(W * 0.2, W * 0.2, 0.03, 0, H * 0.54, 0, mats.trimDark, 'y', 14);
  belt.scale.z = Math.min(1, (D * 0.4) / (W * 0.2));
  k.ellipsoid(W * 0.3, 0.05, Math.min(D * 0.2, W * 0.16), 0, H * 0.8, 0, k.body);
  // Руки, кисти, шея, голова
  const armX = W / 2 - 0.04;
  for (const sx of [-1, 1]) {
    k.cyl(0.034, 0.026, H * 0.3, sx * armX, H * 0.65, 0, skin, 'y', 8);
    k.ellipsoid(0.03, 0.045, 0.025, sx * armX, H * 0.5 - 0.03, 0, skin);
  }
  k.cyl(0.03, 0.035, H * 0.05, 0, H * 0.825, 0, skin, 'y', 10);
  const headH = H * 0.15;
  k.ellipsoid(Math.min(W * 0.2, H * 0.055), headH / 2, Math.min(D * 0.28, H * 0.065), 0, H - headH / 2, 0, skin);
}

function buildPodium(k: Kit): void {
  const { W, D, H, mats } = k;
  const plinthH = Math.min(0.04, H * 0.15);
  const topT = Math.min(0.025, H * 0.08);
  const lowTop = H * 0.55;
  k.box(W - 0.06, plinthH, D - 0.06, 0, plinthH / 2, 0, mats.trimDark);
  k.box(W - 0.08, 0.012, 0.006, 0, plinthH * 0.5, D / 2 - 0.028, mats.lampGlow);
  const bodyH = lowTop - topT - plinthH;
  k.box(W, bodyH, D - 0.01, 0, plinthH + bodyH / 2, -0.005, k.body);
  k.box(W, topT, D, 0, lowTop - topT / 2, 0, mats.woodWarm);
  k.box(W, 0.012, 0.008, 0, lowTop - topT - 0.008, D / 2 - 0.004, mats.chrome);
  // Верхняя ступень
  const sw = W * 0.42;
  const sd = D * 0.45;
  const sx = W * 0.25;
  const sz = -D / 2 + sd / 2 + 0.03;
  const stepH = H - lowTop - topT;
  k.box(sw, stepH, sd, sx, lowTop + stepH / 2, sz, k.bodyDark);
  k.box(sw, topT, sd, sx, H - topT / 2, sz, mats.woodWarm);
  // Выкладка товара и ценник
  const avail = H - lowTop;
  const h1 = Math.min(0.1, avail * 0.7);
  k.box(Math.min(0.3, W * 0.2), h1, Math.min(0.18, D * 0.2), -W * 0.28, lowTop + h1 / 2, D * 0.12, k.product(0));
  const h2 = Math.min(0.12, avail * 0.85);
  k.cyl(0.04, 0.055, h2, -W * 0.05, lowTop + h2 / 2, D * 0.2, k.product(4), 'y', 12);
  const r = Math.min(0.06, avail * 0.45);
  k.ellipsoid(r, r, r, W * 0.08, lowTop + r, D * 0.25, k.product(2));
  const h3 = Math.min(0.1, avail * 0.7);
  k.box(Math.min(0.25, W * 0.15), h3, 0.1, W * 0.3, lowTop + h3 / 2, D * 0.32, k.product(5));
  const signH = Math.min(0.07, avail * 0.5);
  const sign = k.box(0.12, signH, 0.01, -W * 0.38, lowTop + signH / 2 + 0.005, D * 0.38, mats.cabinetWhite);
  sign.rotation.x = -0.35;
}

function buildPalletRack(k: Kit): void {
  const { W, D, H, mats } = k;
  const postT = 0.08;
  const px = W / 2 - postT / 2;
  const pz = D / 2 - postT / 2;
  const plate = postT + 0.02;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      k.box(postT, H, postT, sx * px, H / 2, sz * pz, k.body);
      k.box(plate, 0.01, plate, sx * (W / 2 - plate / 2), 0.005, sz * (D / 2 - plate / 2), mats.metalDark);
    }
  }
  // Связи боковых рам: горизонтали и зигзаг диагоналей
  const dz = D - 2 * postT;
  const y0 = 0.3;
  const y1 = H * 0.52;
  const y2 = H - 0.3;
  for (const sx of [-1, 1]) {
    k.box(0.03, 0.03, dz, sx * px, y0, 0, k.body);
    k.box(0.03, 0.03, dz, sx * px, y2, 0, k.body);
    const a1 = Math.atan2(y1 - y0, dz);
    const d1 = k.box(0.03, 0.03, Math.hypot(dz, y1 - y0), sx * px, (y0 + y1) / 2, 0, k.body);
    d1.rotation.x = -a1;
    const a2 = Math.atan2(y2 - y1, dz);
    const d2 = k.box(0.03, 0.03, Math.hypot(dz, y2 - y1), sx * px, (y1 + y2) / 2, 0, k.body);
    d2.rotation.x = a2;
  }
  // Оранжевые балки на 3 уровнях, паллеты и грузы
  const beamH = 0.1;
  const levels = [H * 0.06, H * 0.4, H * 0.74];
  const pw = (W - 2 * postT) / 2 - 0.06;
  for (let l = 0; l < 3; l++) {
    const yb = levels[l];
    for (const sz of [-1, 1]) k.box(W - 2 * postT, beamH, 0.05, 0, yb, sz * pz, mats.beamOrange);
    const py = yb + beamH / 2;
    const ceiling = (l < 2 ? levels[l + 1] - beamH / 2 : H) - 0.06;
    const loadH = Math.max(0.05, Math.min(ceiling - (py + 0.14), H * 0.34 * 0.65));
    for (let s = 0; s < 2; s++) {
      const x = (s === 0 ? -1 : 1) * (pw / 2 + 0.03);
      k.box(pw, 0.14, D * 0.9, x, py + 0.07, 0, mats.woodWarm);
      const loadMat = (l + s) % 2 === 1 ? mats.cardboard : k.product(l * 2 + s);
      k.box(pw * 0.94, loadH, D * 0.84, x, py + 0.14 + loadH / 2, 0, loadMat);
    }
  }
}

function buildSelfCheckout(k: Kit): void {
  const { W, D, H, mats } = k;
  const bodyH = H * 0.56;
  const plinthH = 0.06;
  const cx = -W * 0.19;
  const cw = W * 0.6;
  const cd = D * 0.8;
  const cz = -D * 0.1;
  k.box(cw - 0.04, plinthH, cd - 0.04, cx, plinthH / 2, cz, mats.metalDark);
  k.box(cw, bodyH - plinthH, cd, cx, plinthH + (bodyH - plinthH) / 2, cz, k.body);
  k.box(cw - 0.04, 0.05, 0.006, cx, bodyH - 0.12, cz + cd / 2 + 0.003, k.bodyLight);
  k.box(0.1, 0.012, 0.006, cx + cw * 0.2, bodyH - 0.2, cz + cd / 2 + 0.003, mats.screenDark);
  // Столешница, сканер со стойкой, платёжный терминал
  k.box(cw + 0.02, 0.04, D * 0.9, cx, bodyH + 0.02, -D * 0.05, mats.metalDark);
  k.box(cw * 0.4, 0.01, D * 0.28, cx, bodyH + 0.045, D * 0.15, mats.screenDark);
  k.box(cw * 0.4, 0.13, 0.04, cx, bodyH + 0.105, -D * 0.02, k.bodyDark);
  k.box(0.08, 0.03, 0.1, cx + cw * 0.4, bodyH + 0.055, D * 0.2, mats.trimDark);
  const head = k.box(0.08, 0.1, 0.02, cx + cw * 0.4, bodyH + 0.12, D * 0.2 - 0.03, mats.trimDark);
  head.rotation.x = -0.35;
  // Зона упаковки: платформа на стойке и рамка для пакетов
  const px = W * 0.32;
  const platY = bodyH * 0.8;
  k.box(W * 0.34, 0.03, cd, px, platY, cz, mats.metalSilver);
  k.cyl(0.02, 0.02, platY - 0.015, px, (platY - 0.015) / 2, cz, mats.chrome, 'y', 8);
  const rh = Math.min(0.38, H - platY - 0.1);
  for (const sx of [-1, 1]) {
    k.cyl(0.01, 0.01, rh, px + sx * W * 0.14, platY + rh / 2, cz - cd * 0.42, mats.chrome, 'y', 8);
    k.cyl(0.01, 0.01, cd * 0.8, px + sx * W * 0.14, platY + rh, cz, mats.chrome, 'z', 8);
  }
  // Стойка с наклонным сенсорным экраном и маячком
  const poleTop = H - 0.1;
  const poleLen = poleTop - bodyH - 0.04;
  k.cyl(0.03, 0.03, poleLen, cx, bodyH + 0.04 + poleLen / 2, -D * 0.42, mats.metalDark, 'y', 10);
  const sw = Math.min(W * 0.5, 0.42);
  const sh = Math.min(0.32, (H - bodyH) * 0.45);
  const sy = H - 0.12 - sh / 2;
  const tilt = -0.3;
  const bezel = k.box(sw, sh, 0.04, cx, sy, -D * 0.32, mats.screenDark);
  bezel.rotation.x = tilt;
  const nY = -Math.sin(tilt);
  const nZ = Math.cos(tilt);
  const display = k.box(sw - 0.04, sh - 0.04, 0.004, cx, sy + nY * 0.021, -D * 0.32 + nZ * 0.021, mats.screenGlow);
  display.rotation.x = tilt;
  k.cyl(0.035, 0.035, 0.1, cx, H - 0.05, -D * 0.42, mats.accentGreen, 'y', 10);
}

function buildSecurityGate(k: Kit): void {
  const { W, D, H, mats } = k;
  const pw = clamp(W * 0.07, 0.05, 0.08);
  const baseH = 0.05;
  const bw = pw * 1.3;
  const colH = H - baseH;
  for (const sx of [-1, 1]) {
    const x = sx * (W / 2 - pw / 2);
    k.box(bw, baseH, D, sx * (W / 2 - bw / 2), baseH / 2, 0, mats.metalDark);
    k.glass(pw * 0.6, colH - 0.06, D - 0.07, x, baseH + (colH - 0.06) / 2, 0);
    for (const sz of [-1, 1]) k.box(pw, colH, 0.035, x, baseH + colH / 2, sz * (D / 2 - 0.0175), k.body);
    k.box(pw, 0.06, D, x, H - 0.03, 0, k.body);
    // Зелёный индикатор на внутренней стороне, антенные петли, логотип
    k.box(0.008, colH * 0.55, 0.012, x - sx * (pw / 2 + 0.004), baseH + colH * 0.45, D / 2 - 0.0175, mats.accentGreen);
    for (const f of [0.3, 0.62]) k.box(pw * 0.3, 0.02, D - 0.1, x, H * f, 0, mats.metalSilver);
    k.box(pw * 0.65, 0.12, D * 0.45, x, H * 0.46, 0, k.bodyLight);
  }
  k.box(W - 2 * bw, 0.012, 0.1, 0, 0.006, 0, mats.trimDark);
}

function buildFittingRoom(k: Kit): void {
  const { W, D, H, mats } = k;
  const wt = 0.04;
  const iw = W - 2 * wt;
  k.box(W, H, wt, 0, H / 2, -D / 2 + wt / 2, k.body);
  for (const sx of [-1, 1]) k.box(wt, H, D - wt, sx * (W / 2 - wt / 2), H / 2, wt / 2, k.body);
  k.box(iw, 0.12, wt, 0, H - 0.06, D / 2 - wt / 2, k.bodyDark);
  // Карниз и занавеска складками (сдвинута влево, вход открыт)
  const rodY = H - 0.16;
  const rodZ = D / 2 - 0.07;
  k.cyl(0.012, 0.012, iw, 0, rodY, rodZ, mats.chrome, 'x', 8);
  const cw = (iw * 0.62) / 4;
  const ch = rodY - 0.02 - 0.06;
  // Повёрнутые складки не должны выходить за лицевую грань при любой ширине
  const foldHalfZ = ((cw * 1.15) / 2) * Math.sin(0.35) + 0.01;
  const curtainZ = Math.min(rodZ, D / 2 - 0.025 - foldHalfZ);
  for (let i = 0; i < 4; i++) {
    const fold = k.box(cw * 1.15, ch, 0.02, -iw / 2 + cw * (i + 0.5), 0.06 + ch / 2, curtainZ + (i % 2 ? 0.02 : -0.02), mats.curtain);
    fold.rotation.y = i % 2 ? 0.35 : -0.35;
  }
  // Зеркало в раме, скамья, крючки, коврик
  k.box(W * 0.4, H * 0.58, 0.008, 0, H * 0.55, -D / 2 + wt + 0.004, mats.trimDark);
  k.box(W * 0.36, H * 0.54, 0.006, 0, H * 0.55, -D / 2 + wt + 0.011, mats.mirror);
  const seatY = Math.min(0.46, H * 0.21);
  const bz = -D / 2 + wt + D * 0.14;
  k.box(W * 0.55, 0.04, D * 0.28, 0, seatY - 0.02, bz, mats.woodWarm);
  for (const sx of [-1, 1]) k.box(0.04, seatY - 0.04, D * 0.22, sx * W * 0.2, (seatY - 0.04) / 2, bz, mats.metalDark);
  for (let j = -1; j <= 1; j++) {
    k.cyl(0.01, 0.01, 0.07, -W / 2 + wt + 0.035, H * 0.78, j * D * 0.22, mats.chrome, 'x', 8);
  }
  k.box(iw - 0.1, 0.01, D * 0.45, 0, 0.005, D * 0.05, k.bodyLight);
}

/**
 * Создаёт композитную 3D-модель предмета мебели или оборудования (≈10–35 деталей)
 * с опорной точкой в центре основания (y = 0). Лицевая сторона — +Z (на плане +Y),
 * модель вписана в габариты `widthMeters × depthMeters × heightMeters` и масштабируется
 * вместе с ними. Основной корпус окрашен в `modelColor` каталога.
 */
export function buildFurnitureGroup(
  obj: FloorObject,
  mats: FurnitureMaterials,
  isSelected: boolean,
  enableShadows: boolean,
): THREE.Group {
  const group = new THREE.Group();
  group.name = `furniture-${obj.id}`;
  group.userData = { entityType: 'object', entityId: obj.id };

  // Контактная тень на полу (сдвинута на +0.012 по Y против Z-fighting)
  const shadowGeo = new THREE.PlaneGeometry(obj.widthMeters * 1.06, obj.depthMeters * 1.06);
  const shadowMesh = new THREE.Mesh(shadowGeo, mats.shadowDisc);
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.y = 0.012;
  group.add(shadowMesh);

  const k = createKit(group, obj, mats, isSelected, enableShadows);

  switch (obj.kind) {
    case 'table': buildTable(k); break;
    case 'chair': buildChair(k); break;
    case 'sofa': buildSofa(k); break;
    case 'bench': buildBench(k); break;
    case 'shelf': buildShelf(k); break;
    case 'showcase': buildShowcase(k); break;
    case 'checkout': buildCheckout(k); break;
    case 'rack': buildRack(k); break;
    case 'gondola': buildGondola(k); break;
    case 'fridge': buildFridge(k); break;
    case 'freezer': buildFreezer(k); break;
    case 'clothes-rail': buildClothesRail(k); break;
    case 'mannequin': buildMannequin(k); break;
    case 'podium': buildPodium(k); break;
    case 'pallet-rack': buildPalletRack(k); break;
    case 'self-checkout': buildSelfCheckout(k); break;
    case 'security-gate': buildSecurityGate(k); break;
    case 'fitting-room': buildFittingRoom(k); break;
    case 'armchair': buildArmchair(k); break;
    case 'coffee-table': buildCoffeeTable(k); break;
    case 'tv-stand': buildTvStand(k); break;
    case 'bookcase': buildBookcase(k); break;
    case 'desk': buildDesk(k); break;
    case 'bed-double': buildBed(k, true); break;
    case 'bed-single': buildBed(k, false); break;
    case 'wardrobe': buildWardrobe(k); break;
    case 'nightstand': buildNightstand(k); break;
    case 'dresser': buildDresser(k); break;
    case 'kitchen-counter': buildKitchenCounter(k); break;
    case 'kitchen-sink': buildKitchenSink(k); break;
    case 'stove': buildStove(k); break;
    case 'home-fridge': buildHomeFridge(k); break;
    case 'bathtub': buildBathtub(k); break;
    case 'shower': buildShower(k); break;
    case 'toilet': buildToilet(k); break;
    case 'washbasin': buildWashbasin(k); break;
    case 'washing-machine': buildWashingMachine(k); break;
    default: {
      // Исчерпывающая проверка: новый FurnitureKind без 3D-модели — ошибка tsc
      const unhandled: never = obj.kind;
      void unhandled;
    }
  }

  return group;
}
