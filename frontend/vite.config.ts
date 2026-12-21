import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function readReleaseVersion(): string {
  try {
    const cargo = fs.readFileSync(path.resolve(import.meta.dirname, '../Cargo.toml'), 'utf8');
    const match = cargo.match(/^version\s*=\s*"([^"]+)"/m);
    if (match?.[1]) return match[1].trim();
  } catch {
    // fallback below
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    // ignore
  }
  return '0.0.0';
}

const APP_VERSION = readReleaseVersion();
const BACKEND = 'http://127.0.0.1:8440';
const BACKEND_WS = 'ws://127.0.0.1:8440';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: BACKEND,
        changeOrigin: true,
        ws: true,
      },
      '/api/ws': {
        target: BACKEND_WS,
        ws: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
  },
});
