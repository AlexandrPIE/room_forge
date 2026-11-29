import test from 'node:test';
import assert from 'node:assert/strict';
import { createDemoMallProject } from '../model/defaults';
import {
  sanitizeProjectFilename,
  serializeProject,
  validateAndParseProject,
} from './serializer';

test('сериализация и восстановление проекта с подложкой проходят без потери данных', () => {
  const demo = createDemoMallProject();
  demo.floor.background = {
    imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    sourcePage: 2,
    widthPx: 1200,
    heightPx: 800,
  };

  const json = serializeProject(demo);
  const parsed = validateAndParseProject(json);

  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.project.name, demo.name);
    assert.equal(parsed.project.floor.walls.length, demo.floor.walls.length);
    assert.equal(parsed.project.floor.openings.length, demo.floor.openings.length);
    assert.equal(parsed.project.floor.objects.length, demo.floor.objects.length);
    assert.equal(parsed.project.floor.background?.sourcePage, 2);
    assert.equal(parsed.project.floor.background?.widthPx, 1200);
  }
});

test('validateAndParseProject отклоняет повреждённый JSON, неверную версию и битые ссылки', () => {
  assert.equal(validateAndParseProject('{ broken json').ok, false);
  assert.equal(validateAndParseProject(JSON.stringify({ format: 'other', version: 1 })).ok, false);
  assert.equal(validateAndParseProject(JSON.stringify({ format: 'roomforge', version: 99 })).ok, false);

  // Проём со ссылкой на несуществующую стену
  const brokenRef = createDemoMallProject();
  brokenRef.floor.openings.push({
    id: 'bad-op',
    wallId: 'missing-wall',
    type: 'door',
    positionRatio: 0.5,
    widthMeters: 0.9,
    heightMeters: 2.1,
    sillHeightMeters: 0,
  });
  assert.equal(validateAndParseProject(JSON.stringify(brokenRef)).ok, false);

  // Превышение лимита размера файла
  const okJson = serializeProject(createDemoMallProject());
  assert.equal(validateAndParseProject(okJson, 50 * 1024 * 1024).ok, false);
});

test('sanitizeProjectFilename формирует безопасные имена файлов из названия проекта', () => {
  assert.equal(
    sanitizeProjectFilename('Этаж ТЦ: Секция / А?', '.roomforge.json'),
    'Этаж_ТЦ_Секция_А.roomforge.json',
  );
  assert.equal(sanitizeProjectFilename('   ', '_3d.png'), 'roomforge_project_3d.png');
});
