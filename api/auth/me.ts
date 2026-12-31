import { requireSession } from '../_lib/auth.js';
import { getSupabaseConfig, sbFetchOne, sendJson, type ApiRequest } from '../_lib/server.js';
import type { ServerResponse } from 'node:http';

// GET /api/auth/me -> khoi phuc phien tu cookie, tra user moi nhat tu DB.
export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  const session = requireSession(req, res);
  if (!session) return;

  const cfg = getSupabaseConfig();
  if (!cfg) {
    return sendJson(res, 503, { error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' });
  }
  try {
    const user = await sbFetchOne(cfg, 'nguoi_dung', 'ma_nd,ho_ten,email,vai_tro', 'ma_nd', session.MaND);
    if (!user) {
      return sendJson(res, 401, { error: 'Chưa đăng nhập hoặc phiên đã hết hạn' });
    }
    return sendJson(res, 200, {
      user: { MaND: user.ma_nd, HoTen: user.ho_ten, Email: user.email, VaiTro: user.vai_tro },
    });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi máy chủ khi khôi phục phiên' });
  }
}
