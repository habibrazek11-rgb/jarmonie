import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@jarmonie/shared': fileURLToPath(new URL('../../packages/shared/src/index.ts', import.meta.url)),
      '@brand': fileURLToPath(new URL('../../assets/brand', import.meta.url)),
    },
  },
  server: { port: 5183, strictPort: true, fs: { allow: ['../..'] } },
  build: { outDir: 'dist', emptyOutDir: true, target: 'chrome130', assetsInlineLimit: 0 },
});
