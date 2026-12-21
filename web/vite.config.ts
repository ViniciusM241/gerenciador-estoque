import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { loadEnv, type Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Content Security Policy restrita ao próprio site e à API (seção 12).
 * Aplicada só no build: o servidor de desenvolvimento do Vite usa scripts
 * inline e WebSocket para recarregar a página.
 */
function csp(apiUrl: string): Plugin {
  const api = apiUrl ? new URL(apiUrl).origin : '';
  const policy = [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    // read-excel-file lê o .xlsx num Web Worker criado a partir de blob: (sem isso a leitura trava).
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    `connect-src 'self'${api ? ` ${api}` : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
  return {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: (html) => html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`),
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    plugins: [react(), tailwindcss(), csp(env.VITE_API_URL ?? '')],
    server: {
      port: 5173,
      // Em desenvolvimento, /api é encaminhado ao NestJS.
      proxy: { '/api': 'http://localhost:3000' },
    },
    build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1000 },
    test: { environment: 'node', include: ['src/**/*.test.ts'] },
  };
});
