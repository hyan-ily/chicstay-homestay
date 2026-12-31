/**
 * Seed sinh SQL từ src/data/initialData.ts (nguồn chuẩn, không dùng file SQL Server cũ).
 *
 * Chạy:  npx tsx scripts/seed-supabase.ts
 * Kết quả: supabase/seed.sql — dán vào Supabase SQL Editor SAU khi chạy
 * migration 0001_init_schema.sql. Script idempotent (TRUNCATE ... CASCADE đầu file).
 *
 * - Validate FK/count trước khi sinh; sai dữ liệu -> exit 1, không ghi file.
 * - Datetime dạng '2025-06-02 10:00:00' được hiểu là giờ Asia/Ho_Chi_Minh (+07:00).
 * - Mật khẩu seed được hash scrypt (node:crypto): format scrypt$N$r$p$saltB64$hashB64.
 *   Giai đoạn 3 (auth ở server) verify bằng crypto.scryptSync + timingSafeEqual.
 */
import { scryptSync, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  INITIAL_BANK_CONFIG,
  INITIAL_USERS,
  INITIAL_ROOMS,
  INITIAL_CUSTOMERS,
  INITIAL_SERVICES,
  INITIAL_BOOKINGS,
  INITIAL_PAYMENT_RECEIPTS,
  INITIAL_SERVICE_ITEMS,
  INITIAL_INVOICES,
} from '../src/data/initialData';

const TZ_OFFSET = '+07:00'; // Asia/Ho_Chi_Minh

const esc = (v: string | number | null | undefined): string => {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
};

const dt = (v: string | null | undefined): string => {
  if (!v) return 'NULL';
  const iso = v.includes('T') ? v : v.replace(' ', 'T');
  const withTz = /Z$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}${TZ_OFFSET}`;
  return esc(withTz);
};

const hashPassword = (plain: string): string => {
  const salt = randomBytes(16);
  const N = 16384, r = 8, p = 1;
  const hash = scryptSync(plain, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${hash.toString('base64')}`;
};

// ---- Validate ----------------------------------------------------------
const errors: string[] = [];
const checkDup = (label: string, keys: string[]) => {
  const seen = new Set<string>();
  for (const k of keys) (seen.has(k) ? errors.push(`${label}: trùng khoá '${k}'`) : seen.add(k));
};
checkDup('phong', INITIAL_ROOMS.map((x) => x.MaPhong));
checkDup('nguoi_dung', INITIAL_USERS.map((x) => x.MaND));
checkDup('khach_hang', INITIAL_CUSTOMERS.map((x) => x.MaKH));
checkDup('dich_vu', INITIAL_SERVICES.map((x) => x.MaDV));
checkDup('don_dat_phong', INITIAL_BOOKINGS.map((x) => x.MaDon));
checkDup('phieu_thanh_toan', INITIAL_PAYMENT_RECEIPTS.map((x) => x.MaPhieu));
checkDup('chi_tiet_dich_vu', INITIAL_SERVICE_ITEMS.map((x) => x.MaChiTiet ?? x.id));
checkDup('hoa_don', INITIAL_INVOICES.map((x) => x.MaHoaDon));

const has = (arr: { [k: string]: string }[], key: string) => new Set(arr.map((x) => x[key]));
const roomIds = has(INITIAL_ROOMS as never, 'MaPhong');
const userIds = has(INITIAL_USERS as never, 'MaND');
const custIds = has(INITIAL_CUSTOMERS as never, 'MaKH');
const svcIds = has(INITIAL_SERVICES as never, 'MaDV');
const bookIds = has(INITIAL_BOOKINGS as never, 'MaDon');

for (const b of INITIAL_BOOKINGS) {
  if (!userIds.has(b.MaND)) errors.push(`don ${b.MaDon}: MaND '${b.MaND}' không tồn tại`);
  if (!custIds.has(b.MaKH)) errors.push(`don ${b.MaDon}: MaKH '${b.MaKH}' không tồn tại`);
  if (!roomIds.has(b.MaPhong)) errors.push(`don ${b.MaDon}: MaPhong '${b.MaPhong}' không tồn tại`);
  if (Number.isNaN(Date.parse(b.NgayNhanPhong)) || b.NgayTraPhong <= b.NgayNhanPhong)
    errors.push(`don ${b.MaDon}: khoảng ngày không hợp lệ ${b.NgayNhanPhong} -> ${b.NgayTraPhong}`);
}
for (const p of INITIAL_PAYMENT_RECEIPTS) {
  if (!bookIds.has(p.MaDon)) errors.push(`phieu ${p.MaPhieu}: MaDon '${p.MaDon}' không tồn tại`);
  if (!userIds.has(p.NguoiLap)) errors.push(`phieu ${p.MaPhieu}: NguoiLap '${p.NguoiLap}' không tồn tại`);
}
for (const it of INITIAL_SERVICE_ITEMS) {
  if (!bookIds.has(it.MaDon)) errors.push(`chi_tiet ${it.MaChiTiet ?? it.id}: MaDon '${it.MaDon}' không tồn tại`);
  if (!svcIds.has(it.MaDV)) errors.push(`chi_tiet ${it.MaChiTiet ?? it.id}: MaDV '${it.MaDV}' không tồn tại`);
}
const invoiceDons = new Set<string>();
for (const h of INITIAL_INVOICES) {
  if (!bookIds.has(h.MaDon)) errors.push(`hoa_don ${h.MaHoaDon}: MaDon '${h.MaDon}' không tồn tại`);
  if (invoiceDons.has(h.MaDon)) errors.push(`hoa_don ${h.MaHoaDon}: MaDon '${h.MaDon}' có >1 hoá đơn (vi phạm UNIQUE)`);
  invoiceDons.add(h.MaDon);
  if (!userIds.has(h.NguoiXuat)) errors.push(`hoa_don ${h.MaHoaDon}: NguoiXuat '${h.NguoiXuat}' không tồn tại`);
}

if (errors.length) {
  console.error(`Seed validation FAILED (${errors.length} lỗi):`);
  errors.forEach((e) => console.error(`  - ${e}`));
  process.exit(1);
}

// ---- Sinh SQL ----------------------------------------------------------
const lines: string[] = [];
const insert = (table: string, cols: string[], row: string) =>
  lines.push(`insert into public.${table} (${cols.join(', ')}) values (${row});`);

// Thứ tự xoá ngược thứ tự FK; truncate cascade để idempotent khi chạy lại.
lines.push('-- Sinh bởi scripts/seed-supabase.ts từ src/data/initialData.ts — chạy SAU migration 0001.');
lines.push('-- Idempotent: truncate toàn bộ bảng public tạo bởi migration 0001 rồi insert lại.');
lines.push('truncate public.hoa_don, public.phieu_thanh_toan, public.chi_tiet_dich_vu,');
lines.push('  public.lich_su_thay_doi_don, public.don_dat_phong, public.dich_vu,');
lines.push('  public.khach_hang, public.nguoi_dung, public.phong, public.cau_hinh cascade;');
lines.push('');

for (const u of INITIAL_USERS)
  insert('nguoi_dung', ['ma_nd','ho_ten','email','vai_tro','mat_khau_hash'],
    [u.MaND, u.HoTen, u.Email, u.VaiTro, hashPassword(u.MatKhau)].map(esc).join(', '));

for (const r of INITIAL_ROOMS)
  insert('phong', ['ma_phong','ten_phong','loai_phong','gia_phong','suc_chua','trang_thai_phong','mo_ta'],
    [r.MaPhong, r.TenPhong, r.LoaiPhong, r.GiaPhong, r.SucChua, r.TrangThaiPhong, r.MoTa ?? null].map(esc).join(', '));

for (const c of INITIAL_CUSTOMERS)
  insert('khach_hang', ['ma_kh','ho_ten','so_dien_thoai','email','cccd','dia_chi','ghi_chu'],
    [c.MaKH, c.HoTen, c.SoDienThoai, c.Email ?? null, c.CCCD ?? null, c.DiaChi ?? null, c.GhiChu ?? null].map(esc).join(', '));

for (const s of INITIAL_SERVICES)
  insert('dich_vu', ['ma_dv','ten_dich_vu','nhom_dich_vu','don_vi_tinh','don_gia','thoi_diem_ap_dung','trang_thai'],
    [s.MaDV, s.TenDichVu, s.NhomDichVu, s.DonViTinh, s.DonGia, s.ThoiDiemApDung, s.TrangThai].map(esc).join(', '));

const lichSuRows: string[] = [];
for (const b of INITIAL_BOOKINGS) {
  const row = [
    esc(b.MaDon), esc(b.MaND), esc(b.MaKH), esc(b.MaPhong), esc(b.NgayNhanPhong), esc(b.NgayTraPhong),
    esc(b.SoKhach), esc(b.SoDem), esc(b.TienPhong), esc(b.TienCocYeuCau), esc(b.TienDichVu),
    esc(b.TongTien), esc(b.DaThu), esc(b.ConLai), esc(b.TrangThaiDon), esc(b.TrangThaiThanhToan),
    dt(b.ThoiGianTaoDon), dt(b.ThoiGianCheckInThucTe), dt(b.ThoiGianCheckOutThucTe),
    esc(b.YeuCauDacBiet ?? null), esc(b.LyDoHuy ?? null), dt(b.ThoiGianHuy),
    esc(b.MaDonGoc ?? null), esc(b.MaDonTaiTao ?? null), esc(b.HangThanhVienApDung ?? null),
    esc(b.TyLeUuDaiApDung ?? null), esc(b.TienUuDai ?? null), esc(b.TienPhongGoc ?? null),
  ].join(', ');
  insert('don_dat_phong',
    ['ma_don','ma_nd','ma_kh','ma_phong','ngay_nhan_phong','ngay_tra_phong','so_khach','so_dem',
     'tien_phong','tien_coc_yeu_cau','tien_dich_vu','tong_tien','da_thu','con_lai','trang_thai_don',
     'trang_thai_thanh_toan','thoi_gian_tao_don','thoi_gian_check_in_thuc_te','thoi_gian_check_out_thuc_te',
     'yeu_cau_dac_biet','ly_do_huy','thoi_gian_huy','ma_don_goc','ma_don_tai_tao',
     'hang_thanh_vien_ap_dung','ty_le_uu_dai_ap_dung','tien_uu_dai','tien_phong_goc'], row);
  for (const ls of b.lichSuThayDoi ?? [])
    lichSuRows.push(
      `insert into public.lich_su_thay_doi_don (id, ma_don, thoi_gian, nguoi_thuc_hien, noi_dung_thay_doi) values (${[esc(ls.id), esc(b.MaDon), dt(ls.thoiGian), esc(ls.nguoiThucHien), esc(ls.noiDungThayDoi)].join(', ')});`);
}
lines.push(...lichSuRows);

for (const it of INITIAL_SERVICE_ITEMS)
  insert('chi_tiet_dich_vu',
    ['ma_chi_tiet','ma_don','ma_dv','ten_dich_vu','don_vi_tinh','so_luong','don_gia_tai_thoi_diem','thanh_tien',
     'thoi_diem_them','ghi_chu','giai_doan','trang_thai_thuc_hien','ty_le_thu_huy','ghi_chu_huy','ly_do_huy'],
    [esc(it.MaChiTiet ?? it.id), esc(it.MaDon), esc(it.MaDV), esc(it.TenDichVu), esc(it.DonViTinh ?? null),
     esc(it.SoLuong), esc(it.DonGiaTaiThoiDiem), esc(it.ThanhTien), dt(it.ThoiDiemThem), esc(it.GhiChu ?? null),
     esc(it.GiaiDoan ?? null), esc(it.TrangThaiThucHien ?? 'Đã yêu cầu'), esc(it.TyLeThuHuy ?? 0),
     esc(it.GhiChuHuy ?? null), esc(it.LyDoHuy ?? null)].join(', '));

for (const p of INITIAL_PAYMENT_RECEIPTS)
  insert('phieu_thanh_toan',
    ['ma_phieu','ma_don','loai_phieu','so_tien','phuong_thuc','ma_giao_dich_ngan_hang','trang_thai_thanh_toan','ngay_lap','nguoi_lap','ghi_chu'],
    [esc(p.MaPhieu), esc(p.MaDon), esc(p.LoaiPhieu), esc(p.SoTien), esc(p.PhuongThuc),
     esc(p.MaGiaoDichNganHang ?? null), esc(p.TrangThaiThanhToan), dt(p.NgayLap), esc(p.NguoiLap),
     esc(p.GhiChu ?? null)].join(', '));

for (const h of INITIAL_INVOICES)
  insert('hoa_don',
    ['ma_hoa_don','ma_don','tien_phong','tien_dich_vu','tien_coc_da_tra','tien_thanh_toan_khi_check_out',
     'tong_tien_da_thanh_toan','phuong_thuc','ngay_xuat','nguoi_xuat','ghi_chu',
     'hang_thanh_vien_ap_dung','ty_le_uu_dai_ap_dung','tien_uu_dai','tien_phong_goc'],
    [esc(h.MaHoaDon), esc(h.MaDon), esc(h.TienPhong), esc(h.TienDichVu), esc(h.TienCocDaTra),
     esc(h.TienThanhToanKhiCheckOut), esc(h.TongTienDaThanhToan), esc(h.PhuongThuc), dt(h.NgayXuat),
     esc(h.NguoiXuat), esc(h.GhiChu ?? null), esc(h.HangThanhVienApDung ?? null),
     esc(h.TyLeUuDaiApDung ?? null), esc(h.TienUuDai ?? null), esc(h.TienPhongGoc ?? null)].join(', '));

insert('cau_hinh', ['id','bank_name','account_no','account_name','bank_code'],
  [esc(1), esc(INITIAL_BANK_CONFIG.bankName), esc(INITIAL_BANK_CONFIG.accountNo),
   esc(INITIAL_BANK_CONFIG.accountName), esc(INITIAL_BANK_CONFIG.bankCode)].join(', '));

const out = resolve(process.cwd(), 'supabase/seed.sql');
writeFileSync(out, lines.join('\n') + '\n', 'utf-8');

console.log(`OK -> ${out}`);
console.log(
  `nguoi_dung=${INITIAL_USERS.length} phong=${INITIAL_ROOMS.length} khach_hang=${INITIAL_CUSTOMERS.length} ` +
  `dich_vu=${INITIAL_SERVICES.length} don_dat_phong=${INITIAL_BOOKINGS.length} ` +
  `lich_su=${lichSuRows.length} chi_tiet_dich_vu=${INITIAL_SERVICE_ITEMS.length} ` +
  `phieu_thanh_toan=${INITIAL_PAYMENT_RECEIPTS.length} hoa_don=${INITIAL_INVOICES.length} cau_hinh=1`
);
