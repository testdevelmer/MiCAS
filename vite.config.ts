import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { fileURLToPath } from 'url';
import { defineConfig } from 'vite';

export default defineConfig(() => {
  const rootDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
  return {
    plugins: [
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    build: {
      chunkSizeWarningLimit: 600,
      rolldownOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/zrender/')) {
              return 'vendor-zrender';
            }
            if (id.includes('/echarts/')) {
              return 'vendor-echarts';
            }
            if (
              id.includes('node_modules/recharts/') ||
              id.includes('node_modules/victory-vendor/') ||
              id.includes('node_modules/d3-')
            ) {
              return 'vendor-recharts';
            }
            if (
              id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/lucide-react')
            ) {
              return 'vendor-ui';
            }
          },
        },
      },
    },
    server: {
      // Retain Vite's default denials and keep non-public documentation out of dev responses.
      fs: {
        deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**',
          '**/docs/internal/**', '**/docs/reference/**'],
      },
      host: '127.0.0.1',
      port: 3000,
    },
  };
});
