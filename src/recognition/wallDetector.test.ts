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

test('дверь без дуги у угла: стена замыкается до угла, разрыв становится проёмом', () => {
  const width = 800;
  const height = 600;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  // Комната 600 x 400 со стенами 10 px; северная стена начинается в 80 px от западной (x = 185)
  fillRect(rgba, width, height, 185, 95, 520, 10); // северная, с дверным разрывом 105..185 у угла
  fillRect(rgba, width, height, 95, 495, 610, 10); // южная
  fillRect(rgba, width, height, 95, 95, 10, 410); // западная
  fillRect(rgba, width, height, 695, 95, 10, 410); // восточная
  fillRect(rgba, width, height, 295, 105, 10, 390); // перегородка
  const proposal = detectWallsFromImageData({
    rgba,
    width,
    height,
    originalWidthPx: width,
    originalHeightPx: height,
    mode: 'balanced',
  });
  const north = proposal.segments.find((s) => Math.abs(s.start.y - 100) < 2 && Math.abs(s.end.y - 100) < 2);
  assert.ok(north, 'северная стена найдена');
  assert.ok(Math.min(north.start.x, north.end.x) <= 102, `северная стена доходит до угла: ${north.start.x}`);
  const doors = (proposal.openings ?? []).filter((o) => o.segmentId === north.id);
  assert.equal(doors.length, 1);
  assert.equal(doors[0].type, 'door');
  assert.equal(doors[0].evidence, 'gap');
  const len = Math.abs(north.end.x - north.start.x);
  const centerX = Math.min(north.start.x, north.end.x) + doors[0].positionRatio * len;
  assert.ok(Math.abs(centerX - 145) <= 3, `центр двери ≈ 145, получено ${centerX}`);
  assert.ok(Math.abs(doors[0].widthPx - 80) <= 3, `ширина двери ≈ 80, получено ${doors[0].widthPx}`);
});

test('плотная наклонная штриховка не замедляет поиск диагональных стен (лист 1600 x 1130)', () => {
  const width = 1600;
  const height = 1130;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  let seed = 12345;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const stroke = (ax: number, ay: number, bx: number, by: number, t: number) => {
    const len = Math.hypot(bx - ax, by - ay);
    const ux = (bx - ax) / len;
    const uy = (by - ay) / len;
    const pad = t / 2 + 2;
    for (let y = Math.floor(Math.min(ay, by) - pad); y <= Math.max(ay, by) + pad; y++) {
      for (let x = Math.floor(Math.min(ax, bx) - pad); x <= Math.max(ax, bx) + pad; x++) {
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const px = x + 0.5 - ax;
        const py = y + 0.5 - ay;
        const along = px * ux + py * uy;
        if (along < -t / 2 || along > len + t / 2 || Math.abs(-px * uy + py * ux) > t / 2) continue;
        const o = (y * width + x) * 4;
        rgba[o] = rgba[o + 1] = rgba[o + 2] = 30;
      }
    }
  };
  stroke(80, 80, 1520, 80, 14);
  stroke(1520, 80, 1520, 1050, 14);
  stroke(1520, 1050, 80, 1050, 14);
  stroke(80, 1050, 80, 80, 14);
  // 2500 коротких толстых наклонных штрихов (≈ 45 % листа в чернилах)
  for (let i = 0; i < 2500; i++) {
    const x = 120 + rnd() * 1360;
    const y = 120 + rnd() * 890;
    const len = 20 + rnd() * 40;
    const angle = ((rnd() < 0.5 ? 1 : 3) * Math.PI) / 4 + (rnd() - 0.5) * 0.6;
    stroke(x, y, x + len * Math.cos(angle), y + len * Math.sin(angle), 6 + rnd() * 6);
  }
  const started = performance.now();
  const proposal = detectWallsFromImageData({
    rgba,
    width,
    height,
    originalWidthPx: width,
    originalHeightPx: height,
    mode: 'balanced',
  });
  const elapsed = performance.now() - started;
  // До исправления этап Хафа занимал ≈ 6.4 с; таймаут Worker — 20 с
  assert.ok(elapsed < 3000, `распознавание заняло ${Math.round(elapsed)} мс`);
  assert.ok(proposal.segments.length >= 4, 'контур листа найден');
});

/** Цветной план ТЦ: заливка помещений, тонкие бордовые стены (как на планах арендаторов) */
function mallCanvas(width: number, height: number): Uint8ClampedArray {
  return new Uint8ClampedArray(width * height * 4).fill(255);
}
const WALL_RGB = [123, 30, 30] as const;
const FILL_RGB = [205, 239, 200] as const;
function mallWall(rgba: Uint8ClampedArray, width: number, height: number, x0: number, y0: number, w: number, h: number) {
  fillRect(rgba, width, height, x0, y0, w, h, WALL_RGB[0], WALL_RGB[1], WALL_RGB[2]);
}
function mallFill(rgba: Uint8ClampedArray, width: number, height: number, x0: number, y0: number, w: number, h: number) {
  fillRect(rgba, width, height, x0, y0, w, h, FILL_RGB[0], FILL_RGB[1], FILL_RGB[2]);
}
function detectMall(rgba: Uint8ClampedArray, width: number, height: number) {
  return detectWallsFromImageData({ rgba, width, height, originalWidthPx: width, originalHeightPx: height, mode: 'balanced' });
}
const horizontalAt = (segments: Array<{ start: { x: number; y: number }; end: { x: number; y: number } }>, y: number) =>
  segments.filter((s) => Math.abs(s.start.y - y) < 3 && Math.abs(s.end.y - y) < 3);

test('наружная стена по краю листа не принимается за рамку, если к ней примыкают стены', () => {
  const width = 900;
  const height = 600;
  const rgba = mallCanvas(width, height);
  // Ряд магазинов вдоль верхнего края листа: стена y = 0..4 на всю ширину
  mallFill(rgba, width, height, 0, 0, width, 220);
  mallWall(rgba, width, height, 0, 0, width, 5);
  mallWall(rgba, width, height, 0, 0, 5, 220);
  mallWall(rgba, width, height, width - 5, 0, 5, 220);
  for (const x of [220, 450, 680]) mallWall(rgba, width, height, x, 0, 5, 220);
  mallWall(rgba, width, height, 0, 215, width, 5);
  const proposal = detectMall(rgba, width, height);
  const top = horizontalAt(proposal.segments, 3);
  assert.equal(top.length, 1, 'верхняя наружная стена найдена');
  assert.ok(Math.abs(top[0].end.x - top[0].start.x) > width * 0.9);
  // Верх, низ, две боковые стены по краям листа и три перегородки
  assert.equal(proposal.segments.length, 7);
});

test('«пунктирная» витрина из коротких простенков — одна стена с дверями, коридор между блоками не перекрыт', () => {
  // Меньшая сторона 800 px: «чистый» разрыв до 4 % листа (32 px) правдоподобен как дверь
  const width = 1000;
  const height = 800;
  const rgba = mallCanvas(width, height);
  // Два блока магазинов, верхние стены коллинеарны (y = 150..154), коридор x = 425..449 (25 px)
  mallFill(rgba, width, height, 100, 150, 325, 300);
  mallFill(rgba, width, height, 450, 150, 350, 300);
  for (const [x0, x1] of [
    [100, 425],
    [445, 800],
  ]) {
    mallWall(rgba, width, height, x0, 150, x1 - x0, 5); // верх
    mallWall(rgba, width, height, x0, 445, x1 - x0, 5); // низ
    mallWall(rgba, width, height, x1 - 5, 150, 5, 300); // правая
  }
  mallWall(rgba, width, height, 100, 150, 5, 300); // левая стена левого блока
  // Левая стена правого блока (витрина вдоль коридора): простенки по 20–35 px между дверями 26 px
  for (const [y0, y1] of [
    [150, 185],
    [211, 240],
    [266, 290],
    [316, 345],
    [371, 395],
    [421, 450],
  ]) {
    mallWall(rgba, width, height, 445, y0, 5, y1 - y0);
  }
  const proposal = detectMall(rgba, width, height);
  const storefront = proposal.segments.filter(
    (s) => Math.abs(s.start.x - 447.5) < 3 && Math.abs(s.end.x - 447.5) < 3,
  );
  assert.equal(storefront.length, 1, 'витрина — одна стена');
  assert.ok(Math.abs(storefront[0].end.y - storefront[0].start.y) > 280, 'витрина проходит через все двери');
  const doors = (proposal.openings ?? []).filter((o) => o.segmentId === storefront[0].id);
  assert.equal(doors.length, 5);
  assert.ok(doors.every((o) => o.type === 'door' && o.evidence === 'gap'));
  // Верхние стены двух блоков не склеены через коридор
  const tops = horizontalAt(proposal.segments, 152.5);
  assert.equal(tops.length, 2, `верхних стен: ${tops.length}`);
  assert.ok(tops.every((s) => Math.abs(s.end.x - s.start.x) < 360));
});

test('на цветном плане серая штриховка лестницы и чёрные значки у стены не становятся стенами', () => {
  const width = 900;
  const height = 600;
  const rgba = mallCanvas(width, height);
  mallFill(rgba, width, height, 100, 100, 500, 400);
  mallWall(rgba, width, height, 100, 100, 500, 5);
  mallWall(rgba, width, height, 100, 495, 500, 5);
  mallWall(rgba, width, height, 100, 100, 5, 400);
  mallWall(rgba, width, height, 595, 100, 5, 400);
  // Штриховка лестницы вплотную к правой стене снаружи: серые полосы 7 px длиной 36 px
  for (let y = 200; y < 320; y += 12) fillRect(rgba, width, height, 600, y, 36, 7, 140, 140, 140);
  // Чёрная рамка значка «выход», примыкающая к нижней стене
  fillRect(rgba, width, height, 300, 500, 3, 30, 20, 20, 20);
  fillRect(rgba, width, height, 324, 500, 3, 30, 20, 20, 20);
  fillRect(rgba, width, height, 300, 527, 27, 3, 20, 20, 20);
  const proposal = detectMall(rgba, width, height);
  assert.equal(proposal.segments.length, 4, JSON.stringify(proposal.segments.map((s) => [s.start, s.end])));
});

test('короткий скос цвета стен у угла помещения распознаётся как наклонная стена', () => {
  const width = 900;
  const height = 600;
  const rgba = mallCanvas(width, height);
  mallFill(rgba, width, height, 100, 100, 500, 400);
  mallWall(rgba, width, height, 100, 100, 500, 5);
  mallWall(rgba, width, height, 100, 100, 5, 400);
  mallWall(rgba, width, height, 595, 100, 5, 340); // правая стена до y = 440
  mallWall(rgba, width, height, 100, 495, 440, 5); // нижняя стена до x = 540
  // Скос 45° от (597, 440) к (540, 497), толщина ≈ 5 px
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const along = (x + 0.5 - 597.5 - (y + 0.5 - 440)) / Math.SQRT2;
      const across = (x + 0.5 - 597.5 + (y + 0.5 - 440)) / Math.SQRT2;
      if (Math.abs(across) <= 2.5 && along <= 0 && along >= -82) {
        const o = (y * width + x) * 4;
        rgba[o] = WALL_RGB[0];
        rgba[o + 1] = WALL_RGB[1];
        rgba[o + 2] = WALL_RGB[2];
      }
    }
  }
  const proposal = detectMall(rgba, width, height);
  const diagonal = proposal.segments.find(
    (s) => Math.abs(s.end.x - s.start.x) > 20 && Math.abs(s.end.y - s.start.y) > 20,
  );
  assert.ok(diagonal, 'наклонная стена найдена');
  assert.equal(proposal.segments.length, 5);
});
