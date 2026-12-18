import { defineConfig } from 'tsup';

// ESM (dist/index.js) + CJS (dist/index.cjs) with matching declarations (.d.ts / .d.cts).
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: true,
  sourcemap: true,
  target: 'node18',
  platform: 'node',
  splitting: false,
  treeshake: true,
});
