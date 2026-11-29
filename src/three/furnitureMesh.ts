import * as THREE from 'three';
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
}

export function createFurnitureMaterials(isSoftwareGl: boolean): FurnitureMaterials {
  return {
    woodLight: new THREE.MeshStandardMaterial({
      color: 0xd9c2a3,
      roughness: 0.72,
      metalness: 0.04,
    }),
    woodWarm: new THREE.MeshStandardMaterial({
      color: 0xa67c52,
      roughness: 0.68,
      metalness: 0.05,
    }),
    metalDark: new THREE.MeshStandardMaterial({
      color: 0x334155,
      roughness: 0.34,
      metalness: 0.75,
    }),
    metalSilver: new THREE.MeshStandardMaterial({
      color: 0x94a3b8,
      roughness: 0.28,
      metalness: 0.8,
    }),
    fabricBlue: new THREE.MeshStandardMaterial({
      color: 0x476b99,
      roughness: 0.88,
      metalness: 0.0,
    }),
    cushionLight: new THREE.MeshStandardMaterial({
      color: 0x6487b5,
      roughness: 0.9,
      metalness: 0.0,
    }),
    cabinetWhite: new THREE.MeshStandardMaterial({
      color: 0xf1f5f9,
      roughness: 0.48,
      metalness: 0.08,
    }),
    accentGreen: new THREE.MeshStandardMaterial({
      color: 0x1e6b4f,
      roughness: 0.55,
      metalness: 0.12,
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
    screenDark: new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.18,
      metalness: 0.45,
    }),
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
  };
}

export function disposeFurnitureMaterials(mats: FurnitureMaterials): void {
  Object.values(mats).forEach((m) => m.dispose());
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
  const geo = new THREE.BoxGeometry(Math.max(0.01, w), Math.max(0.01, h), Math.max(0.01, d));
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  mesh.castShadow = castShadow;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/**
 * Создаёт композитную 3D-модель предмета мебели или торгового оборудования (3–12 деталей)
 * с опорной точкой в центре основания (y = 0).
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

  const W = obj.widthMeters;
  const D = obj.depthMeters;
  const H = obj.heightMeters;
  const primaryMat = isSelected ? mats.highlight : undefined;

  // Контактная тень на полу (сдвинута на +0.012 по Y против Z-fighting)
  const shadowGeo = new THREE.PlaneGeometry(W * 1.06, D * 1.06);
  const shadowMesh = new THREE.Mesh(shadowGeo, mats.shadowDisc);
  shadowMesh.rotation.x = -Math.PI / 2;
  shadowMesh.position.y = 0.012;
  group.add(shadowMesh);

  switch (obj.kind) {
    case 'table': {
      const topT = Math.min(0.06, H * 0.1);
      const legT = Math.min(0.055, Math.min(W, D) * 0.09);
      const legH = H - topT;
      // Столешница
      addBox(group, W, topT, D, 0, H - topT / 2, 0, primaryMat ?? mats.woodLight, enableShadows);
      // Царга под столешницей
      addBox(group, W - legT * 2.5, topT * 0.9, D - legT * 2.5, 0, H - topT - topT * 0.45, 0, mats.metalDark, enableShadows);
      // 4 ножки
      const lx = W / 2 - legT * 1.2;
      const lz = D / 2 - legT * 1.2;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(group, legT, legH, legT, sx * lx, legH / 2, sz * lz, mats.metalDark, enableShadows);
        }
      }
      break;
    }

    case 'chair': {
      const seatY = H * 0.52;
      const seatT = Math.min(0.055, H * 0.08);
      const legT = Math.min(0.04, Math.min(W, D) * 0.1);
      const lx = W / 2 - legT;
      const lz = D / 2 - legT;
      // Сиденье
      addBox(group, W * 0.94, seatT, D * 0.92, 0, seatY, 0, primaryMat ?? mats.woodWarm, enableShadows);
      // 4 ножки
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(group, legT, seatY - seatT / 2, legT, sx * lx, (seatY - seatT / 2) / 2, sz * lz, mats.metalDark, enableShadows);
        }
      }
      // Спинка (по заднему краю -Z)
      const backH = H - seatY;
      addBox(group, legT, backH, legT, -lx, seatY + backH / 2, -lz, mats.metalDark, enableShadows);
      addBox(group, legT, backH, legT, lx, seatY + backH / 2, -lz, mats.metalDark, enableShadows);
      addBox(group, W * 0.92, backH * 0.55, seatT * 0.8, 0, H - backH * 0.3, -lz, primaryMat ?? mats.woodWarm, enableShadows);
      break;
    }

    case 'sofa': {
      const legH = Math.min(0.1, H * 0.14);
      const baseH = H * 0.24;
      const seatH = H * 0.16;
      const armW = Math.min(0.22, W * 0.14);
      const backD = Math.min(0.24, D * 0.28);
      const innerW = Math.max(0.2, W - armW * 2);
      // Основание
      addBox(group, W - 0.04, baseH, D - 0.04, 0, legH + baseH / 2, 0, primaryMat ?? mats.fabricBlue, enableShadows);
      // Подлокотники
      const armH = H * 0.62;
      addBox(group, armW, armH, D, -W / 2 + armW / 2, legH + armH / 2, 0, primaryMat ?? mats.fabricBlue, enableShadows);
      addBox(group, armW, armH, D, W / 2 - armW / 2, legH + armH / 2, 0, primaryMat ?? mats.fabricBlue, enableShadows);
      // Спинка
      const backH = H - legH;
      addBox(group, innerW, backH, backD, 0, legH + backH / 2, -D / 2 + backD / 2, primaryMat ?? mats.fabricBlue, enableShadows);
      // 3 подушки сиденья
      const seatY = legH + baseH + seatH / 2;
      const cushionW = innerW / 3 - 0.02;
      for (let i = -1; i <= 1; i++) {
        addBox(group, cushionW, seatH, D - backD - 0.04, i * (innerW / 3), seatY, backD / 2, primaryMat ?? mats.cushionLight, enableShadows);
      }
      // 4 ножки
      const lx = W / 2 - 0.1;
      const lz = D / 2 - 0.1;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(group, 0.06, legH, 0.06, sx * lx, legH / 2, sz * lz, mats.woodWarm, enableShadows);
        }
      }
      break;
    }

    case 'bench': {
      const seatT = Math.min(0.07, H * 0.18);
      const legW = Math.min(0.1, W * 0.08);
      // 3 продольные деревянные рейки сиденья
      const slatD = (D - 0.06) / 3;
      for (let i = -1; i <= 1; i++) {
        addBox(group, W, seatT, slatD, 0, H - seatT / 2, i * (slatD + 0.02), primaryMat ?? mats.woodWarm, enableShadows);
      }
      // 2 металлические опоры-рамы
      const legH = H - seatT;
      addBox(group, legW, legH, D * 0.88, -W / 2 + legW * 1.4, legH / 2, 0, mats.metalDark, enableShadows);
      addBox(group, legW, legH, D * 0.88, W / 2 - legW * 1.4, legH / 2, 0, mats.metalDark, enableShadows);
      // Продольная стяжка
      addBox(group, W - legW * 3, 0.05, 0.05, 0, legH * 0.35, 0, mats.metalDark, enableShadows);
      break;
    }

    case 'shelf': {
      const postT = 0.045;
      const shelfT = 0.032;
      const lx = W / 2 - postT / 2;
      const lz = D / 2 - postT / 2;
      // 4 вертикальные стойки
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(group, postT, H, postT, sx * lx, H / 2, sz * lz, mats.metalDark, enableShadows);
        }
      }
      // Задняя панель
      addBox(group, W - postT, H - 0.08, 0.02, 0, H / 2, -D / 2 + 0.02, mats.cabinetWhite, enableShadows);
      // 5 полок по высоте
      const levels = 5;
      for (let i = 0; i < levels; i++) {
        const y = 0.08 + ((H - 0.14) * i) / (levels - 1);
        addBox(group, W - 0.02, shelfT, D - 0.02, 0, y, 0, primaryMat ?? mats.woodLight, enableShadows);
      }
      break;
    }

    case 'showcase': {
      const plinthH = H * 0.48;
      const glassH = H - plinthH;
      const frameT = 0.032;
      // Нижняя тумба с цоколем
      addBox(group, W * 0.94, 0.08, D * 0.92, 0, 0.04, 0, mats.metalDark, enableShadows);
      addBox(group, W, plinthH - 0.08, D, 0, 0.08 + (plinthH - 0.08) / 2, 0, primaryMat ?? mats.cabinetWhite, enableShadows);
      // Стеклянный колпак (полупрозрачный)
      const glassMesh = addBox(group, W - 0.04, glassH - 0.03, D - 0.04, 0, plinthH + glassH / 2, 0, mats.glass, false);
      glassMesh.renderOrder = 2;
      // Металлические угловые стойки витрины + верхняя рамка
      const lx = W / 2 - frameT / 2;
      const lz = D / 2 - frameT / 2;
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          addBox(group, frameT, glassH, frameT, sx * lx, plinthH + glassH / 2, sz * lz, mats.metalSilver, enableShadows);
        }
      }
      // Внутренняя выкладка
      addBox(group, W * 0.82, 0.025, D * 0.72, 0, plinthH + glassH * 0.45, 0, mats.woodLight, false);
      addBox(group, W, frameT, D, 0, H - frameT / 2, 0, mats.metalSilver, enableShadows);
      break;
    }

    case 'checkout': {
      const counterH = H * 0.84;
      // Основной корпус стойки
      addBox(group, W, counterH, D * 0.84, 0, counterH / 2, 0, primaryMat ?? mats.cabinetWhite, enableShadows);
      // Акцентная передняя панель
      addBox(group, W * 0.96, counterH * 0.78, 0.04, 0, counterH * 0.48, D * 0.42 + 0.01, primaryMat ?? mats.accentGreen, enableShadows);
      // Столешница
      addBox(group, W + 0.04, 0.05, D, 0, counterH + 0.025, 0, mats.woodLight, enableShadows);
      // Полка для сумок со стороны покупателя
      addBox(group, W * 0.65, 0.04, D * 0.25, -W * 0.12, counterH * 0.68, D * 0.48, mats.metalSilver, enableShadows);
      // POS-монитор на стойке
      const monY = counterH + 0.05;
      addBox(group, 0.05, 0.14, 0.05, W * 0.2, monY + 0.07, -D * 0.08, mats.metalDark, enableShadows);
      addBox(group, 0.32, 0.22, 0.035, W * 0.2, monY + 0.2, -D * 0.08, mats.screenDark, enableShadows);
      break;
    }

    case 'rack': {
      const baseH = 0.18;
      // Нижний подиум торгового острова
      addBox(group, W, baseH, D, 0, baseH / 2, 0, mats.metalDark, enableShadows);
      // Центральная перегородка
      addBox(group, W - 0.06, H - baseH, 0.06, 0, baseH + (H - baseH) / 2, 0, primaryMat ?? mats.cabinetWhite, enableShadows);
      // Торцевые стенки
      addBox(group, 0.05, H - baseH, D * 0.9, -W / 2 + 0.025, baseH + (H - baseH) / 2, 0, primaryMat ?? mats.woodWarm, enableShadows);
      addBox(group, 0.05, H - baseH, D * 0.9, W / 2 - 0.025, baseH + (H - baseH) / 2, 0, primaryMat ?? mats.woodWarm, enableShadows);
      // Двусторонние ступенчатые полки (3 яруса)
      const tierCount = 3;
      for (let i = 0; i < tierCount; i++) {
        const ratio = (i + 1) / (tierCount + 0.4);
        const y = baseH + (H - baseH) * ratio * 0.85;
        const depthScale = 1 - i * 0.18;
        addBox(group, W - 0.1, 0.035, D * 0.88 * depthScale, 0, y, 0, primaryMat ?? mats.woodLight, enableShadows);
      }
      // Верхний фриз
      addBox(group, W, 0.06, 0.16, 0, H - 0.03, 0, mats.metalDark, enableShadows);
      break;
    }
  }

  return group;
}
