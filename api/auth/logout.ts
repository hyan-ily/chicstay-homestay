import { clearSessionCookie } from '../_lib/auth.js';
import { sendJson, type ApiRequest } from '../_lib/server.js';
import type { ServerResponse } from 'node:http';

// POST /api/auth/logout -> xoa cookie phien (ke ca khi chua dang nhap).
export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  clearSessionCookie(req, res);
  return sendJson(res, 200, { success: true });
}
