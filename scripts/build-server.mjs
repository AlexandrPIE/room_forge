/**
 * Сборка production-сервера (server/index.ts) в один файл dist-server/server.mjs.
 * Зависимостей во время работы нет: в Docker-образ копируются только dist/ и server.mjs.
 */
import { build } from 'esbuild';

await build({
  entryPoints: ['server/index.ts'],
  outfile: 'dist-server/server.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  legalComments: 'none',
  logLevel: 'info',
});
