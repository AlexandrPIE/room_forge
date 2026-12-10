/**
 * Генератор собственного синтетического двухстраничного PDF-чертежа для демонстрации
 * и проверки RoomForge без сторонних конфиденциальных файлов и зависимостей.
 *
 * Страница 1: Секция этажа торгового центра (14 x 10 м) с внешними стенами,
 *             внутренней перегородкой, подсобкой и масштабной линейкой 10 м.
 * Страница 2: План комнаты / студии (6 x 4 м) с перегородкой, двумя дверями (дуги открывания),
 *             окном (три линии остекления) и масштабной линейкой 6 м — для проверки поиска проёмов.
 *
 * Запуск: npx tsx scripts/generate-demo-pdf.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { createDemoMallProject } from '../src/model/defaults';
import { serializeProject } from '../src/storage/serializer';

function buildTwoPagePdf(): Buffer {
  // Размер листа A4 landscape: 842 x 595 pt
  const W = 842;
  const H = 595;

  // Страница 1: Этаж торгового центра 14 x 10 м (масштаб 40 pt = 1 м -> 560 x 400 pt)
  // Координаты PDF: (0,0) — левый нижний угол
  const page1Stream = [
    // Белый фон
    '1 1 1 rg',
    `0 0 ${W} ${H} re f`,
    // Тонкая рамка листа (у края, распознаватель её игнорирует)
    '0.75 0.78 0.82 RG 0.8 w',
    '18 18 806 559 re S',
    // Заголовок и масштабная шкала (используем встроенный Helvetica, только ASCII в строках PDF)
    '0.12 0.16 0.23 rg',
    'BT /F1 14 Tf 140 545 Td (RoomForge Demo Plan - Page 1: Retail Floor 14m x 10m) Tj ET',
    'BT /F1 10 Tf 140 526 Td (Scale reference bar below: 10.00 m = 400 pt) Tj ET',
    // Толстые чёрные стены (заливка прямоугольниками для реалистичной толщины скана)
    '0.08 0.1 0.14 rg',
    // Внешний контур: x in [140, 700] (560 pt = 14 м), y in [100, 500] (400 pt = 10 м)
    // Северная стена (верх)
    '140 492 560 12 re f',
    // Южная стена (низ)
    '140 96 560 12 re f',
    // Западная стена (лево)
    '140 96 12 408 re f',
    // Восточная стена (право)
    '688 96 12 408 re f',
    // Внутренняя вертикальная стена: x = 480 (делит зал на 8.5 м и 5.5 м), y in [220, 500]
    '476 220 9 278 re f',
    // Горизонтальная перегородка галереи: y = 220, x in [146, 694]
    '146 216 548 9 re f',
    // Подсобка в верхнем левом углу: x = 320 (4.5 м), y in [360, 498] и y = 360, x in [146, 326]
    '316 360 9 138 re f',
    '146 356 179 9 re f',
    // Масштабная линейка 10 м (400 pt) внизу листа (тонкая, не похожа на стену)
    '0.2 0.35 0.65 RG 1.5 w',
    '140 56 m 540 56 l S',
    '140 50 m 140 62 l S',
    '540 50 m 540 62 l S',
    '0.2 0.35 0.65 rg',
    'BT /F1 10 Tf 315 64 Td (10.00 m) Tj ET',
  ].join('\n');

  // Страница 2: План комнаты 6 x 4 м (масштаб 80 pt = 1 м -> 480 x 320 pt)
  const page2Stream = [
    '1 1 1 rg',
    `0 0 ${W} ${H} re f`,
    '0.75 0.78 0.82 RG 0.8 w',
    '18 18 806 559 re S',
    '0.12 0.16 0.23 rg',
    'BT /F1 14 Tf 180 545 Td (RoomForge Demo Plan - Page 2: Studio Room 6m x 4m) Tj ET',
    'BT /F1 10 Tf 180 526 Td (Outer contour: 6.00 m x 4.00 m = 24.0 m2) Tj ET',
    // Внешние стены комнаты: x in [180, 660] (480 pt = 6 м), y in [140, 460] (320 pt = 4 м)
    '0.08 0.1 0.14 rg',
    // Северная стена с окном 1.5 м (x = 420..540)
    '180 452 240 12 re f',
    '540 452 120 12 re f',
    // Южная стена с входной дверью 0.9 м (x = 480..552)
    '180 136 300 12 re f',
    '552 136 108 12 re f',
    '180 136 12 328 re f',
    '648 136 12 328 re f',
    // Внутренняя перегородка зоны хранения: x = 340 (2 м от левой стены), дверь 0.9 м (y = 200..272)
    '336 142 9 58 re f',
    '336 272 9 186 re f',
    // Окно: три линии остекления (грани стены и середина)
    '0.08 0.1 0.14 RG 1.5 w',
    '420 452.75 m 540 452.75 l S',
    '420 458 m 540 458 l S',
    '420 463.25 m 540 463.25 l S',
    // Входная дверь: створка от петли (480, 148) внутрь и дуга открывания радиусом 72 pt
    '480 148 m 480 220 l S',
    '480 220 m 519.77 220 552 187.77 552 148 c S',
    // Дверь в перегородке: створка от петли (345, 272) вправо и дуга до второго откоса
    '345 272 m 417 272 l S',
    '417 272 m 417 232.23 384.77 200 345 200 c S',
    // Масштабная линейка 6 м (480 pt)
    '0.2 0.35 0.65 RG 1.5 w',
    '180 76 m 660 76 l S',
    '180 70 m 180 82 l S',
    '660 70 m 660 82 l S',
    '0.2 0.35 0.65 rg',
    'BT /F1 10 Tf 400 84 Td (6.00 m) Tj ET',
  ].join('\n');

  const objects: string[] = [
    // 1: Catalog
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    // 2: Pages
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>\nendobj',
    // 3: Page 1
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 5 0 R >> >> /Contents 6 0 R >>\nendobj`,
    // 4: Page 2
    `4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>\nendobj`,
    // 5: Standard Type1 Font
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj',
    // 6: Content stream Page 1
    `6 0 obj\n<< /Length ${Buffer.byteLength(page1Stream, 'ascii')} >>\nstream\n${page1Stream}\nendstream\nendobj`,
    // 7: Content stream Page 2
    `7 0 obj\n<< /Length ${Buffer.byteLength(page2Stream, 'ascii')} >>\nstream\n${page2Stream}\nendstream\nendobj`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'ascii'));
    pdf += `${obj}\n`;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'ascii');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'ascii');
}

const outDir = path.resolve(process.cwd(), 'public/demo');
fs.mkdirSync(outDir, { recursive: true });

const pdfBuf = buildTwoPagePdf();
const pdfPath = path.join(outDir, 'roomforge-demo-plan.pdf');
fs.writeFileSync(pdfPath, pdfBuf);

const demoJsonPath = path.join(outDir, 'mall-wing.roomforge.json');
fs.writeFileSync(demoJsonPath, serializeProject(createDemoMallProject()), 'utf-8');

console.log(`Generated ${pdfPath} (${pdfBuf.length} bytes)`);
console.log(`Generated ${demoJsonPath}`);
