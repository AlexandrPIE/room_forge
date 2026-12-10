/**
 * Собирает презентацию RoomForge в один самодостаточный HTML-файл:
 * presentation/template.html + бандл presentation/main.ts (3D-сцены scenes.ts и ролики demos.ts).
 *
 *   npm run presentation
 *
 * Результат: presentation/roomforge-presentation.html — открывается двойным щелчком,
 * без сервера и сети (шрифты — системные, если Manrope не установлен).
 */
import { build } from 'esbuild';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'roomforge-presentation.html');

const result = await build({
  entryPoints: [path.join(here, 'main.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  minify: true,
  write: false,
  legalComments: 'none',
  logLevel: 'warning',
});

// Закрывающий тег скрипта внутри бандла сломал бы встраивание
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const template = await readFile(path.join(here, 'template.html'), 'utf8');
const marker = '/*__SCENES_BUNDLE__*/';
if (!template.includes(marker)) throw new Error('В template.html нет метки бандла');
const html = template.replace(marker, () => js);
await writeFile(out, html);
console.log(`Готово: ${path.relative(process.cwd(), out)} (${(html.length / 1024).toFixed(0)} КБ)`);
