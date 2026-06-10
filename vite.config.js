import { defineConfig } from 'vite';
import path from 'path';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  root: path.join(__dirname, 'renderer'),
  base: './',
  build: {
    outDir: path.join(__dirname, 'dist'),
    emptyOutDir: true,
  },
  server: {
    port: 3000, // 요청하신 3000번 포트 사용
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: path.join(__dirname, 'renderer', 'src', 'test', 'setup.js'),
    include: ['src/**/*.{test,spec}.{js,jsx}'],
    css: true,
    clearMocks: true,
    restoreMocks: true,
  },
});
