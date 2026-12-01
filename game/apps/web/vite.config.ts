import path from 'node:path';
import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const DIST_ASSETS_DIR = path.resolve(__dirname, '../../../card-pipeline/output/dist');

function serveCardDistPlugin(): Plugin {
  return {
    name: 'serve-card-pipeline-dist',
    configureServer(server) {
      server.middlewares.use('/assets/cards', (req, res, next) => {
        const cleanUrl = (req.url ?? '/').split('?')[0] ?? '/';
        const relPath = decodeURIComponent(cleanUrl).replace(/^\/+/, '');
        const fullPath = path.resolve(DIST_ASSETS_DIR, relPath);
        if (!fullPath.startsWith(DIST_ASSETS_DIR)) {
          res.statusCode = 403;
          res.end('Forbidden');
          return;
        }
        if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
          const ext = path.extname(fullPath).toLowerCase();
          const mime =
            ext === '.webp'
              ? 'image/webp'
              : ext === '.png'
                ? 'image/png'
                : ext === '.json'
                  ? 'application/json; charset=utf-8'
                  : 'application/octet-stream';
          res.setHeader('Content-Type', mime);
          res.setHeader('Cache-Control', 'public, max-age=300');
          fs.createReadStream(fullPath).pipe(res);
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serveCardDistPlugin()],
  resolve: {
    alias: {
      '@assets-dist': DIST_ASSETS_DIR,
    },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
    fs: {
      allow: [path.resolve(__dirname, '../../..')],
    },
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/ws': {
        target: 'ws://127.0.0.1:3001',
        ws: true,
      },
    },
  },
});
