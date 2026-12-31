import { requireSession } from './_lib/auth.js';
import {
  getSupabaseConfig,
  parseJsonBody,
  sbFetch,
  sbFetchAll,
  sbFetchOne,
  sendJson,
  sendSbError,
  type ApiRequest,
  type Row,
} from './_lib/server.js';
import type { ServerResponse } from 'node:http';

const SELECT = 'ma_kh,ho_ten,so_dien_thoai,email,cccd,dia_chi,ghi_chu';

function mapCustomer(r: Row) {
  return {
    MaKH: r.ma_kh,
    HoTen: r.ho_ten,
    SoDienThoai: r.so_dien_thoai,
    Email: r.email ?? undefined,
    CCCD: r.cccd ?? undefined,
    DiaChi: r.dia_chi ?? undefined,
    GhiChu: r.ghi_chu ?? undefined,
  };
}

// Giong generateMaKH ben client: KH + so lon nhat + 1, dem 3 chu so.
function generateMaKH(existingCodes: string[]): string {
  let maxNum = 0;
  for (const code of existingCodes) {
    if (code.startsWith('KH')) {
      const n = parseInt(code.slice(2), 10);
      if (!isNaN(n) && n > maxNum) maxNum = n;
    }
  }
  return `KH${(maxNum + 1).toString().padStart(3, '0')}`;
}

function normalizePhone(phone: unknown): string {
  return String(phone ?? '').trim().replace(/^\+84/, '0');
}

// Mirror validateCustomerFull (helpers.ts): moi truong deu bat buoc.
function validateCustomer(input: {
  HoTen?: unknown;
  SoDienThoai?: unknown;
  CCCD?: unknown;
  Email?: unknown;
  DiaChi?: unknown;
  GhiChu?: unknown;
}): { fields: Row } | { error: string } {
  const hoTen = String(input.HoTen ?? '').trim();
  if (!hoTen) return { error: 'Họ và tên: Họ và tên bắt buộc phải nhập.' };
  if (hoTen.length > 100) return { error: 'Họ và tên: Họ và tên tối đa 100 ký tự.' };
  if (!/\p{L}/u.test(hoTen)) return { error: 'Họ và tên: Họ và tên phải chứa ít nhất một chữ cái.' };

  const phone = normalizePhone(input.SoDienThoai);
  if (!phone) return { error: 'Số điện thoại: Số điện thoại bắt buộc phải nhập.' };
  if (!/^0[0-9]{9}$/.test(phone)) {
    return { error: 'Số điện thoại: Số điện thoại phải gồm đúng 10 chữ số, bắt đầu bằng số 0 (có thể nhập +84).' };
  }

  const cccd = String(input.CCCD ?? '').trim();
  if (!cccd) return { error: 'CCCD: CCCD là bắt buộc và phải gồm đúng 12 chữ số.' };
  if (!/^[0-9]{12}$/.test(cccd)) return { error: 'CCCD: CCCD phải gồm đúng 12 chữ số.' };

  const email = String(input.Email ?? '').trim();
  if (!email) return { error: 'Email: Email là bắt buộc, vui lòng nhập email.' };
  if (email.length > 100) return { error: 'Email: Email không được vượt quá 100 ký tự.' };
  if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(email)) {
    return { error: 'Email: Email không đúng định dạng (VD: example@gmail.com).' };
  }

  const diaChi = String(input.DiaChi ?? '').trim();
  if (!diaChi) return { error: 'Địa chỉ: Địa chỉ là bắt buộc, vui lòng nhập địa chỉ khách hàng.' };
  if (diaChi.length > 255) return { error: 'Địa chỉ: Địa chỉ tối đa 255 ký tự.' };

  const ghiChu = String(input.GhiChu ?? '').trim();
  return {
    fields: {
      ho_ten: hoTen,
      so_dien_thoai: phone,
      cccd,
      email,
      dia_chi: diaChi,
      ghi_chu: ghiChu || null,
    },
  };
}

function targetId(req: ApiRequest, body: Record<string, any>): string {
  const q = req.query?.id;
  return String((Array.isArray(q) ? q[0] : q) || body.MaKH || '').trim();
}

// POST   /api/customers             tao khach hang; MaKH uuu tien theo body neu chua ton tai,
//                                   nguoc lai server tu sinh nguyen tu tu du lieu DB (kem retry khi trung khoa).
// PUT    /api/customers?id=KH001    cap nhat (gop body voi ban ghi hien tai roi validate).
// DELETE /api/customers?id=KH001    xoa (409 neu khach da co don dat phong).
export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'POST' && req.method !== 'PUT' && req.method !== 'PATCH' && req.method !== 'DELETE') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  if (!requireSession(req, res)) return;

  const cfg = getSupabaseConfig();
  if (!cfg) {
    return sendJson(res, 503, { error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' });
  }
  const body = parseJsonBody(req);

  try {
    if (req.method === 'POST') {
      const v = validateCustomer(body);
      if ('error' in v) return sendJson(res, 400, { error: v.error });

      const preferred = String(body.MaKH || '').trim().toUpperCase();
      // Sinh maKH tai server tu DB; neu body gui ma chua dung thi dung ma do.
      for (let attempt = 0; attempt < 3; attempt++) {
        const all = await sbFetchAll(cfg, 'khach_hang', 'ma_kh', 'ma_kh.asc');
        const codes = all.map((r) => String(r.ma_kh));
        const maKH =
          attempt === 0 && /^KH\d+$/.test(preferred) && !codes.includes(preferred)
            ? preferred
            : generateMaKH(codes);
        const sbRes = await sbFetch(cfg, '/rest/v1/khach_hang', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
          body: JSON.stringify({ ma_kh: maKH, ...v.fields }),
        });
        if (sbRes.ok) {
          const rows = (await sbRes.json()) as Row[];
          return sendJson(res, 201, { customer: rows[0] ? mapCustomer(rows[0]) : { MaKH: maKH, ...body } });
        }
        // Trung khoa (race sinh ma hoac trung CCCD/email): neu do maKH thi thu lai lan nua.
        const text = await sbRes.text();
        let code = '';
        try { code = String(JSON.parse(text).code || ''); } catch {}
        if (code === '23505' && attempt < 2 && text.includes(maKH)) {
          continue;
        }
        // Tra loi nhu loi PostgREST: can doc lai body -> dung lai Response-like qua sendSbError voi text da doc.
        const msg = code === '23505'
          ? 'CCCD hoặc Email đã tồn tại trên hệ thống.'
          : `Tạo khách hàng: Supabase lỗi HTTP ${sbRes.status}.`;
        return sendJson(res, code === '23505' ? 409 : 502, { error: msg });
      }
      return sendJson(res, 409, { error: 'Không sinh được mã khách hàng (bận), vui lòng thử lại.' });
    }

    const maKH = targetId(req, body);
    if (!maKH) return sendJson(res, 400, { error: 'Thiếu mã khách hàng (MaKH).' });

    if (req.method === 'DELETE') {
      const sbRes = await sbFetch(cfg, `/rest/v1/khach_hang?ma_kh=eq.${encodeURIComponent(maKH)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=representation' },
      });
      if (!sbRes.ok) return sendSbError(res, sbRes, `Xóa khách hàng "${maKH}"`);
      const rows = (await sbRes.json().catch(() => [])) as Row[];
      if (!rows.length) return sendJson(res, 404, { error: `Không tìm thấy khách hàng ${maKH}.` });
      return sendJson(res, 200, { success: true, maKH });
    }

    // PUT/PATCH
    const existing = await sbFetchOne(cfg, 'khach_hang', SELECT, 'ma_kh', maKH);
    if (!existing) return sendJson(res, 404, { error: `Không tìm thấy khách hàng ${maKH}.` });
    const cur = mapCustomer(existing);
    const v = validateCustomer({
      HoTen: body.HoTen !== undefined ? body.HoTen : cur.HoTen,
      SoDienThoai: body.SoDienThoai !== undefined ? body.SoDienThoai : cur.SoDienThoai,
      CCCD: body.CCCD !== undefined ? body.CCCD : cur.CCCD,
      Email: body.Email !== undefined ? body.Email : cur.Email,
      DiaChi: body.DiaChi !== undefined ? body.DiaChi : cur.DiaChi,
      GhiChu: body.GhiChu !== undefined ? body.GhiChu : cur.GhiChu,
    });
    if ('error' in v) return sendJson(res, 400, { error: v.error });
    const sbRes = await sbFetch(cfg, `/rest/v1/khach_hang?ma_kh=eq.${encodeURIComponent(maKH)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(v.fields),
    });
    if (!sbRes.ok) return sendSbError(res, sbRes, `Cập nhật khách hàng "${maKH}"`);
    const rows = (await sbRes.json()) as Row[];
    return sendJson(res, 200, { customer: rows[0] ? mapCustomer(rows[0]) : { MaKH: maKH } });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi máy chủ khi xử lý khách hàng' });
  }
}
