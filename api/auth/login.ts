import { setSessionCookie, verifyPasswordScrypt, type SessionUser } from '../_lib/auth.js';
import { getSupabaseConfig, parseJsonBody, sbFetchAll, sendJson, type ApiRequest, type Row } from '../_lib/server.js';
import type { ServerResponse } from 'node:http';

// POST /api/auth/login { email, password } -> set cookie chicstay_session (httpOnly), tra user (khong hash).
export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  const secret = process.env.AUTH_JWT_SECRET;
  if (!secret) {
    return sendJson(res, 503, { error: 'Server chưa cấu hình AUTH_JWT_SECRET' });
  }
  const cfg = getSupabaseConfig();
  if (!cfg) {
    return sendJson(res, 503, { error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' });
  }

  const body = parseJsonBody(req);
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password ?? body.matKhau ?? '');
  if (!email || !password) {
    return sendJson(res, 400, { error: 'Vui lòng nhập đầy đủ Email và Mật khẩu.' });
  }

  try {
    const users = await sbFetchAll(cfg, 'nguoi_dung', 'ma_nd,ho_ten,email,vai_tro,mat_khau_hash', 'ma_nd.asc');
    const user: Row | undefined = users.find(
      (u) => String(u.email || '').trim().toLowerCase() === email,
    );
    // Thong bao chung cho moi truong hop sai -> khong lo email nao ton tai.
    if (!user || !verifyPasswordScrypt(password, String(user.mat_khau_hash || ''))) {
      return sendJson(res, 401, { error: 'Email hoặc mật khẩu không đúng.' });
    }
    const sessionUser: SessionUser = {
      MaND: user.ma_nd,
      HoTen: user.ho_ten,
      Email: user.email,
      VaiTro: user.vai_tro,
    };
    setSessionCookie(req, res, sessionUser, secret);
    return sendJson(res, 200, { user: sessionUser });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi máy chủ khi đăng nhập' });
  }
}
