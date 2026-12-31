import type { ServerResponse } from 'node:http';
import { requireSession } from './_lib/auth.js';
import {
  getSupabaseConfig,
  sbFetchAll,
  sendJson,
  type ApiRequest,
  type Row,
} from './_lib/server.js';

function num(v: unknown): number {
  return v === null || v === undefined ? 0 : Number(v);
}

function optNum(v: unknown): number | undefined {
  return v === null || v === undefined ? undefined : Number(v);
}

function optStr(v: unknown): string | undefined {
  return v === null || v === undefined ? undefined : String(v);
}

// Vercel Serverless Function: GET /api/bootstrap (GĐ 3a — chỉ đọc, GĐ 3b-1: bắt buộc đăng nhập)
// Đọc toàn bộ dữ liệu từ Supabase (service_role, bypass RLS) và map
// snake_case -> PascalCase đúng interface trong src/types.ts.
// nguoi_dung: select tường minh, KHÔNG bao giờ lấy/trả mat_khau_hash;
// MatKhau bị bỏ trống — đăng nhập qua cookie sẽ làm ở GĐ 3b.
export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'GET') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  if (!requireSession(req, res)) return;

  const cfg = getSupabaseConfig();
  if (!cfg) {
    return sendJson(res, 500, {
      error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY',
    });
  }

  try {
    const [phong, nguoiDung, khachHang, dichVu, donDatPhong, lichSu, chiTiet, phieu, hoaDon, cauHinh] =
      await Promise.all([
        sbFetchAll(cfg, 'phong', 'ma_phong,ten_phong,loai_phong,gia_phong,suc_chua,trang_thai_phong,mo_ta', 'ma_phong.asc'),
        sbFetchAll(cfg, 'nguoi_dung', 'ma_nd,ho_ten,email,vai_tro', 'ma_nd.asc'),
        sbFetchAll(cfg, 'khach_hang', 'ma_kh,ho_ten,so_dien_thoai,email,cccd,dia_chi,ghi_chu', 'ma_kh.asc'),
        sbFetchAll(cfg, 'dich_vu', 'ma_dv,ten_dich_vu,nhom_dich_vu,don_vi_tinh,don_gia,thoi_diem_ap_dung,trang_thai', 'ma_dv.asc'),
        sbFetchAll(
          cfg, 'don_dat_phong',
          'ma_don,ma_nd,ma_kh,ma_phong,ngay_nhan_phong,ngay_tra_phong,so_khach,so_dem,tien_phong,tien_coc_yeu_cau,tien_dich_vu,tong_tien,da_thu,con_lai,trang_thai_don,trang_thai_thanh_toan,thoi_gian_tao_don,thoi_gian_check_in_thuc_te,thoi_gian_check_out_thuc_te,yeu_cau_dac_biet,ly_do_huy,thoi_gian_huy,ma_don_goc,ma_don_tai_tao,hang_thanh_vien_ap_dung,ty_le_uu_dai_ap_dung,tien_uu_dai,tien_phong_goc',
          'thoi_gian_tao_don.asc',
        ),
        sbFetchAll(cfg, 'lich_su_thay_doi_don', 'id,ma_don,thoi_gian,nguoi_thuc_hien,noi_dung_thay_doi', 'thoi_gian.desc'),
        sbFetchAll(
          cfg, 'chi_tiet_dich_vu',
          'ma_chi_tiet,ma_don,ma_dv,ten_dich_vu,don_vi_tinh,so_luong,don_gia_tai_thoi_diem,thanh_tien,thoi_diem_them,ghi_chu,giai_doan,trang_thai_thuc_hien,ty_le_thu_huy,ghi_chu_huy,ly_do_huy',
          'thoi_diem_them.asc',
        ),
        sbFetchAll(cfg, 'phieu_thanh_toan', 'ma_phieu,ma_don,loai_phieu,so_tien,phuong_thuc,ma_giao_dich_ngan_hang,trang_thai_thanh_toan,ngay_lap,nguoi_lap,ghi_chu', 'ngay_lap.asc'),
        sbFetchAll(cfg, 'hoa_don', 'ma_hoa_don,ma_don,tien_phong,tien_dich_vu,tien_coc_da_tra,tien_thanh_toan_khi_check_out,tong_tien_da_thanh_toan,phuong_thuc,ngay_xuat,nguoi_xuat,ghi_chu,hang_thanh_vien_ap_dung,ty_le_uu_dai_ap_dung,tien_uu_dai,tien_phong_goc', 'ngay_xuat.asc'),
        sbFetchAll(cfg, 'cau_hinh', 'bank_name,account_no,account_name,bank_code', 'id.asc'),
      ]);

    // lich_su_thay_doi_don -> lichSuThayDoi của từng đơn (mới nhất trước,
    // đúng quy ước prepend trong HomestayContext).
    const lichSuByDon = new Map<string, Row[]>();
    for (const ls of lichSu) {
      const list = lichSuByDon.get(ls.ma_don) ?? [];
      list.push({
        id: ls.id,
        thoiGian: ls.thoi_gian,
        nguoiThucHien: ls.nguoi_thuc_hien,
        noiDungThayDoi: ls.noi_dung_thay_doi,
      });
      lichSuByDon.set(ls.ma_don, list);
    }

    const bookings = donDatPhong.map((b: Row) => ({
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
      lichSuThayDoi: lichSuByDon.get(b.ma_don) ?? [],
      LyDoHuy: optStr(b.ly_do_huy),
      ThoiGianHuy: optStr(b.thoi_gian_huy),
      MaDonGoc: optStr(b.ma_don_goc),
      MaDonTaiTao: optStr(b.ma_don_tai_tao),
      HangThanhVienApDung: optStr(b.hang_thanh_vien_ap_dung),
      TyLeUuDaiApDung: optNum(b.ty_le_uu_dai_ap_dung),
      TienUuDai: optNum(b.tien_uu_dai),
      TienPhongGoc: optNum(b.tien_phong_goc),
    }));

    const bankRow = cauHinh[0] as Row | undefined;

    return sendJson(res, 200, {
      users: nguoiDung.map((u: Row) => ({
        MaND: u.ma_nd,
        HoTen: u.ho_ten,
        Email: u.email,
        VaiTro: u.vai_tro,
        MatKhau: '',
      })),
      rooms: phong.map((r: Row) => ({
        MaPhong: r.ma_phong,
        TenPhong: r.ten_phong,
        LoaiPhong: r.loai_phong,
        GiaPhong: num(r.gia_phong),
        SucChua: num(r.suc_chua),
        TrangThaiPhong: r.trang_thai_phong,
        MoTa: optStr(r.mo_ta),
      })),
      customers: khachHang.map((c: Row) => ({
        MaKH: c.ma_kh,
        HoTen: c.ho_ten,
        SoDienThoai: c.so_dien_thoai,
        Email: optStr(c.email),
        CCCD: optStr(c.cccd),
        DiaChi: optStr(c.dia_chi),
        GhiChu: optStr(c.ghi_chu),
      })),
      services: dichVu.map((s: Row) => ({
        MaDV: s.ma_dv,
        TenDichVu: s.ten_dich_vu,
        NhomDichVu: s.nhom_dich_vu,
        DonViTinh: s.don_vi_tinh,
        DonGia: num(s.don_gia),
        ThoiDiemApDung: s.thoi_diem_ap_dung,
        TrangThai: s.trang_thai,
      })),
      bookings,
      serviceItems: chiTiet.map((it: Row) => ({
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
      })),
      paymentReceipts: phieu.map((p: Row) => ({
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
      })),
      invoices: hoaDon.map((h: Row) => ({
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
      })),
      bankConfig: bankRow
        ? {
            bankName: bankRow.bank_name,
            accountNo: bankRow.account_no,
            accountName: bankRow.account_name,
            bankCode: bankRow.bank_code,
          }
        : null,
    });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi không xác định khi đọc Supabase' });
  }
}
