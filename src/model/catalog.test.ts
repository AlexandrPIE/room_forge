import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { CATALOG_BY_KIND, FURNITURE_CATALOG, getCatalogItem } from './catalog';
import {
  buildFurnitureGroup,
  createFurnitureMaterials,
  disposeFurnitureMaterials,
} from '../three/furnitureMesh';
import type { FloorObject } from './types';

const LEGACY_KINDS = ['table', 'chair', 'sofa', 'bench', 'shelf', 'showcase', 'checkout', 'rack'];

test('каталог: уникальные ключи, обе категории, исходные 8 предметов на месте', () => {
  const kinds = FURNITURE_CATALOG.map((c) => c.kind);
  assert.equal(new Set(kinds).size, kinds.length);
  for (const kind of LEGACY_KINDS) assert.ok(kinds.includes(kind as never), kind);
  assert.ok(FURNITURE_CATALOG.filter((c) => c.category === 'Торговое оборудование').length >= 14);
  assert.ok(FURNITURE_CATALOG.some((c) => c.category === 'Мебель'));
  for (const item of FURNITURE_CATALOG) {
    assert.equal(getCatalogItem(item.kind), item);
    assert.equal(CATALOG_BY_KIND[item.kind], item);
    assert.ok(item.nameRu.trim() && item.descriptionRu.trim(), item.kind);
    for (const v of [item.defaultWidthMeters, item.defaultDepthMeters, item.defaultHeightMeters]) {
      assert.ok(Number.isFinite(v) && v > 0 && v <= 5, `${item.kind}: ${v}`);
    }
  }
});

test('каталог: 3D-модель каждого предмета состоит из 6–40 деталей, стоит на полу и вписана в габариты', () => {
  const mats = createFurnitureMaterials(true);
  for (const item of FURNITURE_CATALOG) {
    const obj: FloorObject = {
      id: `t-${item.kind}`,
      kind: item.kind,
      position: { x: 0, y: 0 },
      rotationRadians: 0,
      widthMeters: item.defaultWidthMeters,
      depthMeters: item.defaultDepthMeters,
      heightMeters: item.defaultHeightMeters,
    };
    const group = buildFurnitureGroup(obj, mats, false, false);
    const parts = group.children.filter(
      (c) => (c as THREE.Mesh).material !== mats.shadowDisc,
    ) as THREE.Mesh[];
    assert.ok(parts.length >= 6, `${item.kind}: деталей ${parts.length}`);
    assert.ok(parts.length <= 40, `${item.kind}: деталей ${parts.length}`);
    const box = new THREE.Box3();
    for (const part of parts) box.expandByObject(part);
    const eps = 0.03;
    assert.ok(box.min.y >= -1e-6, `${item.kind}: ниже пола ${box.min.y}`);
    assert.ok(box.max.y <= item.defaultHeightMeters + eps, `${item.kind}: выше ${box.max.y}`);
    assert.ok(box.max.x - box.min.x <= item.defaultWidthMeters + eps, `${item.kind}: шире`);
    assert.ok(box.max.z - box.min.z <= item.defaultDepthMeters + eps, `${item.kind}: глубже`);
    assert.ok(Math.max(Math.abs(box.min.x), Math.abs(box.max.x)) <= item.defaultWidthMeters / 2 + eps, `${item.kind}: сдвиг по X`);
    assert.ok(Math.max(Math.abs(box.min.z), Math.abs(box.max.z)) <= item.defaultDepthMeters / 2 + eps, `${item.kind}: сдвиг по Z`);
    // Основной корпус окрашен в цвет каталога (контрастный к стенам и полу)
    const bodyHex = item.modelColor.slice(1).toLowerCase();
    assert.ok(
      parts.some((p) => (p.material as THREE.MeshStandardMaterial).color?.getHexString() === bodyHex),
      `${item.kind}: нет детали цвета ${item.modelColor}`,
    );
    // Стекло не отбрасывает тень и рисуется после непрозрачных деталей
    for (const p of parts) {
      if ((p.material as THREE.Material).transparent) {
        assert.equal(p.castShadow, false, `${item.kind}: стекло с тенью`);
        assert.equal(p.renderOrder, 2, `${item.kind}: renderOrder стекла`);
      }
    }
  }
});

test('каталог: выделенный предмет подсвечивается, материалы корпуса кэшируются и освобождаются', () => {
  const mats = createFurnitureMaterials(false);
  const item = getCatalogItem('sofa');
  const obj: FloorObject = {
    id: 'sel',
    kind: item.kind,
    position: { x: 0, y: 0 },
    rotationRadians: 0,
    widthMeters: item.defaultWidthMeters,
    depthMeters: item.defaultDepthMeters,
    heightMeters: item.defaultHeightMeters,
  };
  const selected = buildFurnitureGroup(obj, mats, true, false);
  assert.ok(selected.children.some((c) => (c as THREE.Mesh).material === mats.highlight));
  const before = mats.bodies.size;
  buildFurnitureGroup(obj, mats, false, false);
  const afterFirst = mats.bodies.size;
  buildFurnitureGroup(obj, mats, false, false);
  assert.ok(afterFirst >= before);
  assert.equal(mats.bodies.size, afterFirst, 'повторная сборка не создаёт новых материалов');
  disposeFurnitureMaterials(mats);
  assert.equal(mats.bodies.size, 0);
});
