import { defineConfig } from 'vite';

// 前端放在 web/，打包到 dist/，由 server/index.js 提供（所有套件都在本機打包，不走 CDN）
export default defineConfig({
  root: 'web',
  build: { outDir: '../dist', emptyOutDir: true },
});
