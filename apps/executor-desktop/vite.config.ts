import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import electron from 'vite-plugin-electron';
import renderer from 'vite-plugin-electron-renderer';
import { resolve } from 'path';

export default defineConfig({
  root: 'src/renderer',
  plugins: [
    react(),
    tailwindcss(),
    electron([
      {
        // 主进程入口
        entry: resolve(__dirname, 'src/main/index.ts'),
        onstart(options) {
          // vite root 是 src/renderer，startup 默认把 cwd 当 Electron app 路径；
          // 必须显式传项目根，否则 Electron 会把 src/renderer 当入口目录。
          options.startup([resolve(__dirname), '--no-sandbox']);
        },
        vite: {
          build: {
            sourcemap: true,
            outDir: resolve(__dirname, 'dist/main'),
            rollupOptions: {
              external: ['electron', 'electron-store', 'auto-launch', 'electron-log'],
            },
          },
        },
      },
      {
        // Preload 入口
        entry: resolve(__dirname, 'src/preload/index.ts'),
        onstart(options) {
          options.reload();
        },
        vite: {
          build: {
            sourcemap: 'inline',
            outDir: resolve(__dirname, 'dist/preload'),
            rollupOptions: {
              external: ['electron'],
            },
          },
        },
      },
    ]),
    renderer(),
  ],
  build: {
    outDir: resolve(__dirname, 'dist/renderer'),
    emptyOutDir: true,
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src/renderer'),
      '@autocodeflow/workbench-ui': resolve(__dirname, '../../packages/workbench-ui/src'),
      'react/jsx-runtime': resolve(__dirname, 'node_modules/react/jsx-runtime.js'),
      'react/jsx-dev-runtime': resolve(__dirname, 'node_modules/react/jsx-dev-runtime.js'),
      react: resolve(__dirname, 'node_modules/react'),
    },
    dedupe: ['react', 'react-dom'],
  },
});
