// DEV LOCAL ONLY — shim gắn các Vercel Serverless handler trong api/* vào
// Express + Vite middleware để `npm run dev` chạy được toàn bộ /api/* ở máy nhà.
// Production trên Vercel KHÔNG dùng file này: Vercel tự route api/*.ts,
// frontend tĩnh qua vercel.json rewrites. Đừng thêm logic nghiệp vụ ở đây.
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });
dotenv.config();

import bootstrap from './api/bootstrap';
import bankConfig from './api/bank-config';
import services from './api/services';
import customers from './api/customers';
import bookings from './api/bookings';
import chatbot from './api/chatbot';
import cronAutoCancel from './api/cron/auto-cancel';
import authLogin from './api/auth/login';
import authMe from './api/auth/me';
import authLogout from './api/auth/logout';

const app = express();
const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

app.use(express.json());

app.get('/health', (_req: Request, res: Response) => {
  return res.status(200).json({ status: 'ok', service: 'chicstay-dev' });
});

// Gắn nguyên xi handler serverless (chúng dùng req/res của node:http).
const mount = (route: string, handler: (req: any, res: any) => unknown) => {
  app.all(route, (req: Request, res: Response) => {
    void handler(req, res);
  });
};
mount('/api/bootstrap', bootstrap);
mount('/api/bank-config', bankConfig);
mount('/api/services', services);
mount('/api/customers', customers);
mount('/api/bookings', bookings);
mount('/api/chatbot', chatbot);
mount('/api/cron/auto-cancel', cronAutoCancel);
mount('/api/auth/login', authLogin);
mount('/api/auth/me', authMe);
mount('/api/auth/logout', authLogout);

async function startServer() {
  const isDev = process.env.npm_lifecycle_event === 'dev' && process.env.NODE_ENV !== 'production';

  if (isDev) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
    }
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'API không tồn tại' });
      }
      const indexPath = path.resolve(distPath, 'index.html');
      if (fs.existsSync(indexPath)) {
        return res.sendFile(indexPath);
      }
      return res.status(200).send('Chicstay: hãy chạy npm run build trước (npm start chỉ để xem thử bản build).');
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Chicstay dev server: http://localhost:${PORT} (API qua api/*.ts, không qua Express cũ)`);
  });

  const handleShutdown = (signal: string) => {
    console.log(`${signal} signal received: closing HTTP server`);
    server.close(() => {
      console.log('HTTP server closed');
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  process.on('SIGINT', () => handleShutdown('SIGINT'));
}

startServer();
