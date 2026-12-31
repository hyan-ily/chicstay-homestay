import { requireSession } from './_lib/auth.js';
import {
  getSupabaseConfig,
  parseJsonBody,
  sbFetch,
  sendJson,
  type ApiRequest,
  type Row,
} from './_lib/server.js';
import type { ServerResponse } from 'node:http';

// GĐ 3b-2: POST /api/bookings { action, ... } -> RPC nguyên tử trong
// supabase/migrations/0002_booking_rpcs.sql (toàn bộ ghi nhiều bảng nằm
// trong 1 transaction phía DB; mã MaDon/MaPhieu/MaHoaDon/MaChiTiet do DB sinh).
// action: create | confirm-deposit | check-in | check-out | cancel | refund
//       | add-service | update-service-quantity | update-service-status | cancel-service
// Bắt buộc cookie đăng nhập (requireSession). service_role chỉ ở server.
const ACTIONS = new Set([
  'create',
  'confirm-deposit',
  'check-in',
  'check-out',
  'cancel',
  'refund',
  'add-service',
  'update-service-quantity',
  'update-service-status',
  'cancel-service',
]);

function num(v: unknown): number {
  return v === null || v === undefined ? 0 : Number(v);
}
function optNum(v: unknown): number | undefined {
  return v === null || v === undefined ? undefined : Number(v);
}
function optStr(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v);
}

function mapBooking(b: Row | null | undefined) {
  if (!b) return undefined;
  return {
    MaDon: b.ma_don,
    MaND: b.ma_nd,
    MaKH: b.ma_kh,
    MaPhong: b.ma_phong,
    NgayNhanPhong: b.ngay_nhan_phong,
    NgayTraPhong: b.ngay_tra_phong,
    SoKhach: num(b.so_khach),
    SoDem: num(b.so_dem),
    TienPhong: num(b.tien_phong),
    TienCocYeuCau: num(b.tien_coc_yeu_cau),
    TienDichVu: num(b.tien_dich_vu),
    TongTien: num(b.tong_tien),
    DaThu: num(b.da_thu),
    ConLai: num(b.con_lai),
    TrangThaiDon: b.trang_thai_don,
    TrangThaiThanhToan: b.trang_thai_thanh_toan,
    ThoiGianTaoDon: b.thoi_gian_tao_don,
    ThoiGianCheckInThucTe: optStr(b.thoi_gian_check_in_thuc_te),
    ThoiGianCheckOutThucTe: optStr(b.thoi_gian_check_out_thuc_te),
    YeuCauDacBiet: optStr(b.yeu_cau_dac_biet),
    LyDoHuy: optStr(b.ly_do_huy),
    ThoiGianHuy: optStr(b.thoi_gian_huy),
    MaDonGoc: optStr(b.ma_don_goc),
    MaDonTaiTao: optStr(b.ma_don_tai_tao),
    HangThanhVienApDung: optStr(b.hang_thanh_vien_ap_dung),
    TyLeUuDaiApDung: optNum(b.ty_le_uu_dai_ap_dung),
    TienUuDai: optNum(b.tien_uu_dai),
    TienPhongGoc: optNum(b.tien_phong_goc),
  };
}

function mapReceipt(p: Row | null | undefined) {
  if (!p) return undefined;
  return {
    MaPhieu: p.ma_phieu,
    MaDon: p.ma_don,
    LoaiPhieu: p.loai_phieu,
    SoTien: num(p.so_tien),
    PhuongThuc: p.phuong_thuc,
    MaGiaoDichNganHang: optStr(p.ma_giao_dich_ngan_hang),
    TrangThaiThanhToan: p.trang_thai_thanh_toan,
    NgayLap: p.ngay_lap,
    NguoiLap: p.nguoi_lap,
    GhiChu: optStr(p.ghi_chu),
  };
}

function mapInvoice(h: Row | null | undefined) {
  if (!h) return undefined;
  return {
    MaHoaDon: h.ma_hoa_don,
    MaDon: h.ma_don,
    TienPhong: num(h.tien_phong),
    TienDichVu: num(h.tien_dich_vu),
    TienCocDaTra: num(h.tien_coc_da_tra),
    TienThanhToanKhiCheckOut: num(h.tien_thanh_toan_khi_check_out),
    TongTienDaThanhToan: num(h.tong_tien_da_thanh_toan),
    PhuongThuc: h.phuong_thuc,
    NgayXuat: h.ngay_xuat,
    NguoiXuat: h.nguoi_xuat,
    GhiChu: optStr(h.ghi_chu),
    HangThanhVienApDung: optStr(h.hang_thanh_vien_ap_dung),
    TyLeUuDaiApDung: optNum(h.ty_le_uu_dai_ap_dung),
    TienUuDai: optNum(h.tien_uu_dai),
    TienPhongGoc: optNum(h.tien_phong_goc),
  };
}

function mapServiceItem(it: Row | null | undefined) {
  if (!it) return undefined;
  return {
    id: it.ma_chi_tiet,
    MaChiTiet: it.ma_chi_tiet,
    MaDon: it.ma_don,
    MaDV: it.ma_dv,
    TenDichVu: it.ten_dich_vu,
    DonViTinh: optStr(it.don_vi_tinh),
    SoLuong: num(it.so_luong),
    DonGiaTaiThoiDiem: num(it.don_gia_tai_thoi_diem),
    ThanhTien: num(it.thanh_tien),
    ThoiDiemThem: it.thoi_diem_them,
    GhiChu: optStr(it.ghi_chu),
    GiaiDoan: optStr(it.giai_doan),
    TrangThaiThucHien: optStr(it.trang_thai_thuc_hien),
    TyLeThuHuy: optNum(it.ty_le_thu_huy),
    GhiChuHuy: optStr(it.ghi_chu_huy),
    LyDoHuy: optStr(it.ly_do_huy),
  };
}

function mapCustomer(c: Row | null | undefined) {
  if (!c) return undefined;
  return {
    MaKH: c.ma_kh,
    HoTen: c.ho_ten,
    SoDienThoai: c.so_dien_thoai,
    Email: optStr(c.email),
    CCCD: optStr(c.cccd),
    DiaChi: optStr(c.dia_chi),
    GhiChu: optStr(c.ghi_chu),
  };
}

// Dịch prefix lỗi nghiệp vụ của RPC ('INVALID:...', 'CONFLICT:...', ...) -> HTTP.
function rpcErrorPayload(message: string): { status: number; error: string } {
  const m = message || '';
  const cut = (prefix: string) => m.slice(m.indexOf(prefix) + prefix.length).split('\n')[0].trim();
  if (m.includes('CONFLICT:')) return { status: 409, error: cut('CONFLICT:') };
  if (m.includes('NOT_FOUND:')) return { status: 404, error: cut('NOT_FOUND:') };
  if (m.includes('OVERDUE_12H:')) return { status: 400, error: cut('OVERDUE_12H:') };
  if (m.includes('INVALID:')) return { status: 400, error: cut('INVALID:') };
  // 0002 chưa chạy trên Supabase -> PostgREST 404/PGRST202.
  if (/PGRST202|Could not find the function/i.test(m)) {
    return {
      status: 503,
      error: 'RPC nghiệp vụ chưa có trên Supabase: hãy chạy supabase/migrations/0002_booking_rpcs.sql trên SQL Editor rồi thử lại.',
    };
  }
  return { status: 502, error: `RPC đơn đặt phòng lỗi: ${m.slice(0, 300)}` };
}

export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
  const session = requireSession(req, res);
  if (!session) return;

  const cfg = getSupabaseConfig();
  if (!cfg) {
    return sendJson(res, 503, { error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' });
  }

  const body = parseJsonBody(req);
  const action = String(body.action || '').trim();
  if (!ACTIONS.has(action)) {
    return sendJson(res, 400, { error: `action không hợp lệ: ${action || '(trống)'}` });
  }

  const maND = session.MaND;
  const actor = `${session.HoTen} (${session.VaiTro})`;
  const str = (v: unknown) => {
    const s = String(v ?? '').trim();
    return s === '' ? null : s;
  };
  const dateOnly = (v: unknown) => {
    const s = String(v ?? '').trim().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
  };

  let fn = '';
  let params: Row = {};

  switch (action) {
    case 'create': {
      const nc = (body.newCustomer || null) as Row | null;
      fn = 'create_booking';
      params = {
        p_ma_nd: maND,
        p_ma_kh: str(body.maKH),
        p_new_customer: nc
          ? {
              ho_ten: str(nc.ho_ten ?? nc.HoTen),
              so_dien_thoai: str(nc.so_dien_thoai ?? nc.SoDienThoai),
              email: str(nc.email ?? nc.Email),
              cccd: str(nc.cccd ?? nc.CCCD),
              dia_chi: str(nc.dia_chi ?? nc.DiaChi),
              ghi_chu: str(nc.ghi_chu ?? nc.GhiChu),
            }
          : null,
        p_ma_phong: str(body.maPhong),
        p_ngay_nhan_phong: dateOnly(body.ngayNhanPhong),
        p_ngay_tra_phong: dateOnly(body.ngayTraPhong),
        p_so_khach: Number(body.soKhach),
        p_yeu_cau_dac_biet: str(body.yeuCauDacBiet),
        p_ma_don_goc: str(body.maDonGoc),
        p_ty_le_uu_dai: Number(body.tyLeUuDaiApDung ?? 0),
        p_hang_thanh_vien: str(body.hangThanhVienApDung),
        p_nguoi_thuc_hien: actor,
      };
      break;
    }
    case 'confirm-deposit':
      fn = 'confirm_deposit';
      params = {
        p_ma_don: str(body.maDon),
        p_ma_nd: maND,
        p_phuong_thuc: str(body.phuongThuc),
        p_so_tien: Number(body.soTien),
        p_ma_giao_dich: str(body.maGiaoDich),
        p_ghi_chu: str(body.ghiChu),
      };
      break;
    case 'check-in':
      fn = 'check_in_booking';
      params = { p_ma_don: str(body.maDon), p_apply_early_fee: Boolean(body.applyEarlyFee) };
      break;
    case 'check-out':
      fn = 'check_out_booking';
      params = {
        p_ma_don: str(body.maDon),
        p_ma_nd: maND,
        p_phuong_thuc: str(body.phuongThuc),
        p_ma_giao_dich: str(body.maGiaoDich),
        p_apply_late_fee: Boolean(body.applyLateFee),
        p_settlement_amount:
          body.settlementAmount === undefined || body.settlementAmount === null
            ? null
            : Number(body.settlementAmount),
        p_ghi_chu: str(body.ghiChu),
      };
      break;
    case 'cancel':
      fn = 'cancel_booking';
      params = { p_ma_don: str(body.maDon), p_ly_do: str(body.lyDo), p_nguoi_thuc_hien: actor };
      break;
    case 'refund':
      fn = 'process_refund';
      params = {
        p_ma_don: str(body.maDon),
        p_ma_nd: maND,
        p_ma_giao_dich: str(body.maGiaoDichHoan),
        p_ghi_chu: str(body.ghiChu),
      };
      break;
    case 'add-service':
      fn = 'add_service_to_booking';
      params = {
        p_ma_don: str(body.maDon),
        p_ma_dv: str(body.maDV),
        p_so_luong: Number(body.soLuong),
        p_ghi_chu: str(body.ghiChu),
      };
      break;
    case 'update-service-quantity':
      fn = 'update_service_item_quantity';
      params = { p_ma_chi_tiet: str(body.id), p_so_luong: Number(body.soLuong) };
      break;
    case 'update-service-status':
      fn = 'update_service_item_status';
      params = { p_ma_chi_tiet: str(body.id), p_new_status: str(body.newStatus) };
      break;
    case 'cancel-service':
      fn = 'cancel_service_item';
      params = {
        p_ma_chi_tiet: str(body.id),
        p_ly_do_huy: str(body.lyDoHuy),
        p_nguoi_thuc_hien: actor,
      };
      break;
  }

  try {
    const sbRes = await sbFetch(cfg, `/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    if (!sbRes.ok) {
      const text = await sbRes.text();
      let message = text;
      try {
        message = String(JSON.parse(text).message || text);
      } catch {}
      const mapped = rpcErrorPayload(message);
      // Lỗi RPC khác (không phải nghiệp vụ) -> giữ nguyên mã HTTP gốc nếu là 4xx.
      const status = mapped.status === 502 && sbRes.status >= 400 && sbRes.status < 500 ? sbRes.status : mapped.status;
      return sendJson(res, status, { error: mapped.error });
    }
    const data = (await sbRes.json().catch(() => ({}))) as Row;
    const result: Row = Array.isArray(data) ? (data[0] as Row) : data;

    return sendJson(res, 200, {
      success: true,
      action,
      booking: mapBooking(result.booking),
      receipt: mapReceipt(result.receipt),
      invoice: mapInvoice(result.invoice),
      serviceItem: mapServiceItem(result.service_item),
      customer: mapCustomer(result.customer),
      eligibleForRefund:
        result.eligible_for_refund === undefined ? undefined : Boolean(result.eligible_for_refund),
      phiHuy: result.phi_huy === undefined ? undefined : num(result.phi_huy),
    });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi máy chủ khi xử lý đơn đặt phòng' });
  }
}
