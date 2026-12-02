import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const REMOTE_APP_URL = (process.env.DIGIKAMBING_SYNC_URL || 'https://digikambing.ai.studio').replace(/\/+$/, '');

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '10mb' }));

  // Info endpoint exposing active target integration link
  app.get('/api/realtime/config', (_req: Request, res: Response) => {
    res.json({
      targetUrl: REMOTE_APP_URL,
      status: 'active',
    });
  });

  // Proxy GET /api/realtime/state -> https://digikambing.ai.studio/api/realtime/state
  app.get('/api/realtime/state', async (_req: Request, res: Response) => {
    try {
      const upstream = await fetch(`${REMOTE_APP_URL}/api/realtime/state`, {
        method: 'GET',
        cache: 'no-store',
        headers: {
          Accept: 'application/json',
        },
      });

      const bodyText = await upstream.text();
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(bodyText);
    } catch (error) {
      console.error('[Realtime Proxy] Error fetching remote state:', error);
      res.status(502).json({
        error: `Gagal terhubung ke ${REMOTE_APP_URL}`,
      });
    }
  });

  // Proxy POST /api/realtime/mutate -> https://digikambing.ai.studio/api/realtime/mutate
  app.post('/api/realtime/mutate', async (req: Request, res: Response) => {
    try {
      const upstream = await fetch(`${REMOTE_APP_URL}/api/realtime/mutate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(req.body),
      });

      const bodyText = await upstream.text();
      res.status(upstream.status);
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.send(bodyText);
    } catch (error) {
      console.error('[Realtime Proxy] Error forwarding mutation:', error);
      res.status(502).json({
        error: `Gagal mengirim perubahan ke ${REMOTE_APP_URL}`,
      });
    }
  });

  // Proxy SSE GET /api/realtime/stream -> https://digikambing.ai.studio/api/realtime/stream
  app.get('/api/realtime/stream', async (req: Request, res: Response) => {
    const clientId = typeof req.query.clientId === 'string' && req.query.clientId.trim()
      ? req.query.clientId.trim()
      : `proxy_${Date.now()}`;

    const abortController = new AbortController();
    let isClosed = false;

    req.on('close', () => {
      isClosed = true;
      abortController.abort();
    });

    try {
      const upstreamUrl = `${REMOTE_APP_URL}/api/realtime/stream?clientId=${encodeURIComponent(clientId)}`;
      const upstream = await fetch(upstreamUrl, {
        method: 'GET',
        headers: {
          Accept: 'text/event-stream',
          'Cache-Control': 'no-cache',
        },
        signal: abortController.signal,
      });

      if (!upstream.ok || !upstream.body) {
        if (!isClosed) {
          res.status(upstream.status || 502).json({
            error: `SSE stream gagal terhubung ke ${REMOTE_APP_URL} (${upstream.status})`,
          });
        }
        return;
      }

      res.status(200);
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders();

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();

      while (!isClosed) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && !isClosed) {
          res.write(decoder.decode(value, { stream: true }));
        }
      }

      if (!isClosed) {
        res.end();
      }
    } catch (error) {
      if (!isClosed && (error as Error)?.name !== 'AbortError') {
        console.error('[Realtime Proxy] SSE stream error:', error);
        if (!res.headersSent) {
          res.status(502).json({ error: `Koneksi SSE ke ${REMOTE_APP_URL} terputus` });
        } else {
          res.end();
        }
      }
    }
  });

  // Mount Vite dev middleware or serve built dist/
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DigiKambing RFID server running on http://0.0.0.0:${PORT} (synced with ${REMOTE_APP_URL})`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
