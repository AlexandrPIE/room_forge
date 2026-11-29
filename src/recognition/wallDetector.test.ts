import test from 'node:test';
import assert from 'node:assert/strict';
import { detectWallsFromImageData } from './wallDetector';

function fillRect(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  r = 20,
  g = 24,
  b = 32,
) {
  for (let y = y0; y < y0 + h; y++) {
    if (y < 0 || y >= height) continue;
    for (let x = x0; x < x0 + w; x++) {
      if (x < 0 || x >= width) continue;
      const o = (y * width + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
}

function createSyntheticPlanBuffer(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);

  // Прямоугольный контур комнаты 400 x 260 px (толщина стен 8 px) + внутренняя перегородка
  fillRect(rgba, width, height, 100, 70, 400, 8); // северная стена (y ≈ 74)
  fillRect(rgba, width, height, 100, 322, 400, 8); // южная стена (y ≈ 326)
  fillRect(rgba, width, height, 100, 70, 8, 260); // западная стена (x ≈ 104)
  fillRect(rgba, width, height, 492, 70, 8, 260); // восточная стена (x ≈ 496)
  fillRect(rgba, width, height, 280, 74, 7, 252); // внутренняя перегородка (x ≈ 283)

  return rgba;
}

test('detectWallsFromImageData распознаёт реальные прямые стены и пересчитывает координаты в масштаб исходной подложки', () => {
  const workW = 600;
  const workH = 400;
  const origW = 1200; // коэффициент масштабирования 2x
  const origH = 800;

  const rgba = createSyntheticPlanBuffer(workW, workH);
  const proposal = detectWallsFromImageData({
    rgba,
    width: workW,
    height: workH,
    originalWidthPx: origW,
    originalHeightPx: origH,
  });

  // Должны быть найдены ровно 5 основных стен (4 внешние + 1 внутренняя), без дублей
  assert.equal(proposal.segments.length, 5, `Ожидалось 5 сегментов, получено ${proposal.segments.length}`);

  // Проверяем, что северная стена пересчитана в координаты исходной подложки (y ≈ 74 * 2 = 148, длина ≈ 400 * 2 = 800)
  const northWall = proposal.segments.find(
    (s) => Math.abs(s.start.y - s.end.y) < 5 && Math.abs(s.start.y - 148) < 12,
  );
  assert.ok(northWall, 'Не найдена северная стена в масштабе исходной подложки');
  if (northWall) {
    const len = Math.abs(northWall.end.x - northWall.start.x);
    assert.ok(len > 750 && len < 830, `Ожидалась длина ~800 px, получено ${len}`);
  }
});

test('detectWallsFromImageData отфильтровывает лишние линии: рамку листа, размерные линии, мебель, цветную шкалу и пунктир', () => {
  const workW = 700;
  const workH = 500;
  const rgba = new Uint8ClampedArray(workW * workH * 4).fill(255);

  // 1. Внешняя тонкая рамка листа по ГОСТ (отступ 12 px от края, толщина 2 px) — НЕ стена
  fillRect(rgba, workW, workH, 12, 12, workW - 24, 2, 70, 70, 70);
  fillRect(rgba, workW, workH, 12, workH - 14, workW - 24, 2, 70, 70, 70);
  fillRect(rgba, workW, workH, 12, 12, 2, workH - 24, 70, 70, 70);
  fillRect(rgba, workW, workH, workW - 14, 12, 2, workH - 24, 70, 70, 70);

  // 2. 5 настоящих толстых стен плана (толщина 9 px, чёрные)
  fillRect(rgba, workW, workH, 120, 90, 440, 9); // север
  fillRect(rgba, workW, workH, 120, 360, 440, 9); // юг
  fillRect(rgba, workW, workH, 120, 90, 9, 279); // запад
  fillRect(rgba, workW, workH, 551, 90, 9, 279); // восток
  fillRect(rgba, workW, workH, 330, 95, 8, 270); // перегородка

  // 3. Тонкие размерные линии вокруг плана (толщина 2 px, чёрные/серые) — НЕ стены
  fillRect(rgba, workW, workH, 120, 56, 440, 2, 40, 40, 40);
  fillRect(rgba, workW, workH, 86, 90, 2, 279, 40, 40, 40);

  // 4. Синяя масштабная линейка внизу (толщина 3 px, цветная) — НЕ стена
  fillRect(rgba, workW, workH, 120, 428, 320, 3, 50, 90, 175);

  // 5. Тонкий контур стола/мебели внутри комнаты (2 px) — НЕ стены
  fillRect(rgba, workW, workH, 165, 160, 110, 2, 60, 60, 60);
  fillRect(rgba, workW, workH, 165, 220, 110, 2, 60, 60, 60);
  fillRect(rgba, workW, workH, 165, 160, 2, 62, 60, 60, 60);
  fillRect(rgba, workW, workH, 273, 160, 2, 62, 60, 60, 60);

  // 6. Пунктирная осевая линия — НЕ стена
  for (let x = 140; x < 540; x += 12) {
    fillRect(rgba, workW, workH, x, 230, 5, 2, 30, 30, 30);
  }

  // 7. Отдельно стоящий чёрный штамп в правом нижнем углу — НЕ стены
  fillRect(rgba, workW, workH, 580, 420, 90, 4, 20, 20, 20);
  fillRect(rgba, workW, workH, 580, 460, 90, 4, 20, 20, 20);
  fillRect(rgba, workW, workH, 580, 420, 4, 44, 20, 20, 20);
  fillRect(rgba, workW, workH, 666, 420, 4, 44, 20, 20, 20);

  const balanced = detectWallsFromImageData({
    rgba,
    width: workW,
    height: workH,
    originalWidthPx: workW,
    originalHeightPx: workH,
    mode: 'balanced',
  });

  // Из всей зашумлённой сцены должны остаться ТОЛЬКО 5 настоящих стен
  assert.equal(
    balanced.segments.length,
    5,
    `Ожидалось ровно 5 стен без ложных линий, получено ${balanced.segments.length}`,
  );

  // В строгом режиме результат также не должен содержать лишних стен
  const strict = detectWallsFromImageData({
    rgba,
    width: workW,
    height: workH,
    originalWidthPx: workW,
    originalHeightPx: workH,
    mode: 'strict',
  });
  assert.ok(strict.segments.length <= balanced.segments.length);
  assert.equal(strict.segments.length, 5);
});

test('detectWallsFromImageData корректно объединяет полые двойные CAD-стены и отсекает одиночные тонкие размерные линии', () => {
  const workW = 600;
  const workH = 420;
  const rgba = new Uint8ClampedArray(workW * workH * 4).fill(255);

  // Полый прямоугольник комнаты: двойные линии толщиной 2 px на расстоянии 8 px друг от друга
  // Север (y=80 и y=88)
  fillRect(rgba, workW, workH, 100, 80, 380, 2);
  fillRect(rgba, workW, workH, 108, 88, 364, 2);
  // Юг (y=320 и y=328)
  fillRect(rgba, workW, workH, 108, 320, 364, 2);
  fillRect(rgba, workW, workH, 100, 328, 380, 2);
  // Запад (x=100 и x=108)
  fillRect(rgba, workW, workH, 100, 80, 2, 250);
  fillRect(rgba, workW, workH, 108, 88, 2, 234);
  // Восток (x=470 и x=478)
  fillRect(rgba, workW, workH, 470, 88, 2, 234);
  fillRect(rgba, workW, workH, 478, 80, 2, 250);

  // Одиночная тонкая размерная линия сверху (y=48, 2 px) — должна быть отсеяна
  fillRect(rgba, workW, workH, 100, 48, 380, 2);

  const proposal = detectWallsFromImageData({
    rgba,
    width: workW,
    height: workH,
    originalWidthPx: workW,
    originalHeightPx: workH,
    mode: 'balanced',
  });

  assert.equal(
    proposal.segments.length,
    4,
    `Ожидалось 4 объединённые двойные стены без размерной линии, получено ${proposal.segments.length}`,
  );
});

test('detectWallsFromImageData на пустом белом изображении возвращает 0 сегментов и понятное сообщение', () => {
  const workW = 300;
  const workH = 200;
  const blank = new Uint8ClampedArray(workW * workH * 4).fill(255);
  const proposal = detectWallsFromImageData({
    rgba: blank,
    width: workW,
    height: workH,
    originalWidthPx: 600,
    originalHeightPx: 400,
  });

  assert.equal(proposal.segments.length, 0);
  assert.ok(Boolean(proposal.message && proposal.message.length > 0));
});
