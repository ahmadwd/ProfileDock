import { build } from 'esbuild';
import { cpSync } from 'node:fs';
const node = { bundle: true, platform: 'node', format: 'cjs', packages: 'external', target: 'node22', logLevel: 'warning' };
await Promise.all([
  build({ ...node, external: ['electron'], entryPoints: { main: 'src/main.ts', preload: 'src/preload.ts', cli: 'src/cli.ts', test: 'test/test.ts' }, outdir: 'dist' }),
  build({ bundle: true, platform: 'browser', format: 'iife', target: 'chrome130', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' }, entryPoints: { ui: 'src/ui/app.tsx' }, outdir: 'dist', logLevel: 'warning' }),
]);
cpSync('src/ui/index.html', 'dist/index.html');
cpSync('src/ui/style.css', 'dist/style.css');
