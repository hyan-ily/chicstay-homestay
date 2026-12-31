import { requireSession } from './_lib/auth.js';
import {
  getSupabaseConfig,
  parseJsonBody,
  sbFetch,
  sbFetchOne,
  sendJson,
  sendSbError,
  type ApiRequest,
  type Row,
} from './_lib/server.js';
import type { ServerResponse } from 'node:http';

const SELECT = 'ma_dv,ten_dich_vu,nhom_dich_vu,don_vi_tinh,don_gia,thoi_diem_ap_dung,trang_thai';
const THOI_DIEM = ['Cả hai', 'Chỉ Pre-stay', 'Chỉ In-house'];
const TRANG_THAI = ['Đang hoạt động', 'Ngừng hoạt động'];
const MIN_PRICE = 1;
const MAX_PRICE = 10000000;

function mapService(r: Row) {
  return {
    MaDV: r.ma_dv,
    TenDichVu: r.ten_dich_vu,
    NhomDichVu: r.nhom_dich_vu,
    DonViTinh: r.don_vi_tinh,
    DonGia: Number(r.don_gia),
    ThoiDiemApDung: r.thoi_diem_ap_dung,
    TrangThai: r.trang_thai,
  };
}

type ServiceFields = {
  ten_dich_vu: string;
  nhom_dich_vu: string;
  don_vi_tinh: string;
  don_gia: number;
  thoi_diem_ap_dung: string;
  trang_thai: string;
};

// Validate theo dung quy tac hien tai cua HomestayContext.createService/updateService.
function validateService(input: {
  TenDichVu?: unknown;
  NhomDichVu?: unknown;
  DonViTinh?: unknown;
  DonGia?: unknown;
  ThoiDiemApDung?: unknown;
  TrangThai?: unknown;
}): { fields: ServiceFields } | { error: string } {
  const ten = String(input.TenDichVu ?? '').trim();
  if (!ten) return { error: 'Vui lòng nhập tên dịch vụ.' };
  const nhom = String(input.NhomDichVu ?? '').trim();
  if (!nhom) return { error: 'Vui lòng nhập nhóm dịch vụ.' };
  const donVi = String(input.DonViTinh ?? '').trim();
  if (!donVi) return { error: 'Vui lòng nhập đơn vị tính.' };
  const gia = Number(input.DonGia);
  if (!Number.isFinite(gia) || gia < MIN_PRICE || gia > MAX_PRICE) {
    return { error: `Đơn giá dịch vụ phải từ ${MIN_PRICE} đến ${MAX_PRICE.toLocaleString('vi-VN')} ₫.` };
  }
  const thoiDiem = String(input.ThoiDiemApDung ?? 'Cả hai').trim();
  if (!THOI_DIEM.includes(thoiDiem)) return { error: 'Thời điểm áp dụng không hợp lệ.' };
  const trangThai = String(input.TrangThai ?? 'Đang hoạt động').trim();
  if (!TRANG_THAI.includes(trangThai)) return { error: 'Trạng thái dịch vụ không hợp lệ.' };
  return {
    fields: {
      ten_dich_vu: ten,
      nhom_dich_vu: nhom,
      don_vi_tinh: donVi,
      don_gia: Math.round(gia),
      thoi_diem_ap_dung: thoiDiem,
      trang_thai: trangThai,
    },
  };
}

function targetId(req: ApiRequest, body: Record<string, any>): string {
  const q = req.query?.id;
  const fromQuery = Array.isArray(q) ? q[0] : q;
  return String(fromQuery || body.MaDV || body.maDV || '').trim().toUpperCase();
}

// POST   /api/services            tao dich vu (MaDV tu body, da validate o client + server)
// PUT    /api/services?id=D001    cap nhat (body la dich vu day du hoac tung phan de gop)
// DELETE /api/services?id=D001    xoa (se loi 409 neu dang bi chi_tiet_dich_vu tham chieu)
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
      const maDV = String(body.MaDV || '').trim().toUpperCase();
      if (!maDV) return sendJson(res, 400, { error: 'Vui lòng nhập mã dịch vụ.' });
      const v = validateService(body);
      if ('error' in v) return sendJson(res, 400, { error: v.error });
      const sbRes = await sbFetch(cfg, '/rest/v1/dich_vu', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ ma_dv: maDV, ...v.fields }),
      });
      if (!sbRes.ok) return sendSbError(res, sbRes, `Mã dịch vụ "${maDV}"`);
      const rows = (await sbRes.json()) as Row[];
      return sendJson(res, 201, { service: rows[0] ? mapService(rows[0]) : { MaDV: maDV, ...body } });
    }

    const maDV = targetId(req, body);
    if (!maDV) return sendJson(res, 400, { error: 'Thiếu mã dịch vụ (MaDV).' });

    if (req.method === 'DELETE') {
      const sbRes = await sbFetch(cfg, `/rest/v1/dich_vu?ma_dv=eq.${encodeURIComponent(maDV)}`, {
        method: 'DELETE',
        headers: { Prefer: 'return=representation' },
      });
      if (!sbRes.ok) return sendSbError(res, sbRes, `Xóa dịch vụ "${maDV}"`);
      const rows = (await sbRes.json().catch(() => [])) as Row[];
      if (!rows.length) return sendJson(res, 404, { error: `Không tìm thấy dịch vụ ${maDV}.` });
      return sendJson(res, 200, { success: true, maDV });
    }

    // PUT/PATCH: gop body voi ban ghi hien tai roi validate truoc khi ghi.
    const existing = await sbFetchOne(cfg, 'dich_vu', SELECT, 'ma_dv', maDV);
    if (!existing) return sendJson(res, 404, { error: `Không tìm thấy dịch vụ ${maDV}.` });
    const current = mapService(existing);
    const merged = {
      TenDichVu: body.TenDichVu !== undefined ? body.TenDichVu : current.TenDichVu,
      NhomDichVu: body.NhomDichVu !== undefined ? body.NhomDichVu : current.NhomDichVu,
      DonViTinh: body.DonViTinh !== undefined ? body.DonViTinh : current.DonViTinh,
      DonGia: body.DonGia !== undefined ? body.DonGia : current.DonGia,
      ThoiDiemApDung: body.ThoiDiemApDung !== undefined ? body.ThoiDiemApDung : current.ThoiDiemApDung,
      TrangThai: body.TrangThai !== undefined ? body.TrangThai : current.TrangThai,
    };
    const v = validateService(merged);
    if ('error' in v) return sendJson(res, 400, { error: v.error });
    const sbRes = await sbFetch(cfg, `/rest/v1/dich_vu?ma_dv=eq.${encodeURIComponent(maDV)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
      body: JSON.stringify(v.fields),
    });
    if (!sbRes.ok) return sendSbError(res, sbRes, `Cập nhật dịch vụ "${maDV}"`);
    const rows = (await sbRes.json()) as Row[];
    return sendJson(res, 200, { service: rows[0] ? mapService(rows[0]) : { MaDV: maDV, ...merged } });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi máy chủ khi xử lý dịch vụ' });
  }
}
