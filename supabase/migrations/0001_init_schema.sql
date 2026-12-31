-- =====================================================================
-- CHICSTAY - Migration 0001: Initial PostgreSQL schema (Supabase)
-- Source of truth: src/types.ts + src/data/initialData.ts
-- (chicstay_database_sqlserver.sql is legacy T-SQL, NOT used as source)
--
-- Conventions:
--   * snake_case identifiers; the app layer maps PascalCase TS interfaces.
--   * Money is integer VND -> bigint (no decimals in this domain).
--   * Status literals keep the exact Vietnamese strings used by the UI.
--   * RLS is enabled with NO policies (deny-all for anon/authenticated);
--     the server uses the service_role key (bypasses RLS) until/unless
--     the app moves to Supabase Auth.
-- Run: Supabase Dashboard -> SQL Editor, or `supabase db push`.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- phong (Phong)
-- ---------------------------------------------------------------------
create table if not exists public.phong (
  ma_phong        text primary key,
  ten_phong       text not null,
  loai_phong      text not null,
  gia_phong       bigint not null check (gia_phong >= 0),
  suc_chua        integer not null check (suc_chua > 0),
  trang_thai_phong text not null default 'Sẵn sàng'
    check (trang_thai_phong in ('Sẵn sàng','Tạm giữ','Đã được đặt','Đang sử dụng','Chờ dọn phòng')),
  mo_ta           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- nguoi_dung (NguoiDung) - mat khau chi luu hash (scrypt/bcrypt), khong plaintext
-- ---------------------------------------------------------------------
create table if not exists public.nguoi_dung (
  ma_nd           text primary key,
  ho_ten          text not null check (length(trim(ho_ten)) > 0),
  email           text not null unique check (email !~ '\s' and position('@' in email) > 1),
  vai_tro         text not null check (vai_tro in ('Quản lý','Admin')),
  mat_khau_hash   text not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- khach_hang (KhachHang)
-- Email/CCCD nullable: seed co email tieng Viet co dau va khach khong dien CCCD.
-- ---------------------------------------------------------------------
create table if not exists public.khach_hang (
  ma_kh           text primary key,
  ho_ten          text not null check (length(trim(ho_ten)) > 0),
  so_dien_thoai   text not null check (so_dien_thoai ~ '^0[0-9]{9}$'),
  email           text unique check (email is null or (email !~ '\s' and position('@' in email) > 1)),
  cccd            text unique check (cccd is null or cccd ~ '^[0-9]{12}$'),
  dia_chi         text,
  ghi_chu         text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- dich_vu (DichVu)
-- ---------------------------------------------------------------------
create table if not exists public.dich_vu (
  ma_dv            text primary key,
  ten_dich_vu      text not null,
  nhom_dich_vu     text not null,
  don_vi_tinh      text not null,
  don_gia          bigint not null check (don_gia >= 0),
  thoi_diem_ap_dung text not null check (thoi_diem_ap_dung in ('Cả hai','Chỉ Pre-stay','Chỉ In-house')),
  trang_thai       text not null default 'Đang hoạt động'
    check (trang_thai in ('Đang hoạt động','Ngừng hoạt động')),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- don_dat_phong (DonDatPhong)
-- ---------------------------------------------------------------------
create table if not exists public.don_dat_phong (
  ma_don                  text primary key,
  ma_nd                   text not null references public.nguoi_dung(ma_nd),
  ma_kh                   text not null references public.khach_hang(ma_kh),
  ma_phong                text not null references public.phong(ma_phong),
  ngay_nhan_phong         date not null,
  ngay_tra_phong          date not null check (ngay_tra_phong > ngay_nhan_phong),
  so_khach                integer not null check (so_khach > 0),
  so_dem                  integer not null check (so_dem > 0),
  tien_phong              bigint not null check (tien_phong >= 0),
  tien_coc_yeu_cau        bigint not null default 0 check (tien_coc_yeu_cau >= 0),
  tien_dich_vu            bigint not null default 0 check (tien_dich_vu >= 0),
  tong_tien               bigint not null default 0 check (tong_tien >= 0),
  da_thu                  bigint not null default 0 check (da_thu >= 0),
  con_lai                 bigint not null default 0 check (con_lai >= 0),
  trang_thai_don          text not null
    check (trang_thai_don in ('Chờ đặt cọc','Đã xác nhận','Đã check-in','Đã hoàn thành','Đã hủy','No-show')),
  trang_thai_thanh_toan   text not null
    check (trang_thai_thanh_toan in ('Chưa thanh toán','Đã đặt cọc','Đã thanh toán','Đã hoàn tiền')),
  thoi_gian_tao_don       timestamptz not null,
  thoi_gian_check_in_thuc_te  timestamptz,
  thoi_gian_check_out_thuc_te timestamptz,
  yeu_cau_dac_biet        text,
  ly_do_huy               text,
  thoi_gian_huy           timestamptz,
  ma_don_goc              text references public.don_dat_phong(ma_don),
  ma_don_tai_tao          text references public.don_dat_phong(ma_don),
  hang_thanh_vien_ap_dung text check (hang_thanh_vien_ap_dung is null
    or hang_thanh_vien_ap_dung in ('Thành viên','Bạc','Vàng','Kim cương')),
  ty_le_uu_dai_ap_dung    numeric(6,4) check (ty_le_uu_dai_ap_dung is null or (ty_le_uu_dai_ap_dung >= 0 and ty_le_uu_dai_ap_dung < 1)),
  tien_uu_dai             bigint check (tien_uu_dai is null or tien_uu_dai >= 0),
  tien_phong_goc          bigint check (tien_phong_goc is null or tien_phong_goc >= 0),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);
create index if not exists idx_don_trang_thai_tao
  on public.don_dat_phong (trang_thai_don, thoi_gian_tao_don);
create index if not exists idx_don_phong_ngay
  on public.don_dat_phong (ma_phong, ngay_nhan_phong, ngay_tra_phong);

-- ---------------------------------------------------------------------
-- lich_su_thay_doi_don (LichSuThayDoiDon[]) - tach khoi JSON trong booking
-- ---------------------------------------------------------------------
create table if not exists public.lich_su_thay_doi_don (
  id               text primary key,
  ma_don           text not null references public.don_dat_phong(ma_don) on delete cascade,
  thoi_gian        timestamptz not null,
  nguoi_thuc_hien  text not null,
  noi_dung_thay_doi text not null,
  created_at       timestamptz not null default now()
);
create index if not exists idx_lich_su_ma_don on public.lich_su_thay_doi_don (ma_don, thoi_gian desc);

-- ---------------------------------------------------------------------
-- chi_tiet_dich_vu (ChiTietDichVu) - id va MaChiTiet hien trung nhau -> 1 PK
-- ---------------------------------------------------------------------
create table if not exists public.chi_tiet_dich_vu (
  ma_chi_tiet          text primary key,
  ma_don               text not null references public.don_dat_phong(ma_don) on delete cascade,
  ma_dv                text not null references public.dich_vu(ma_dv),
  ten_dich_vu          text not null,          -- snapshot tai thoi diem dat
  don_vi_tinh          text,                    -- snapshot nhu tren
  so_luong             integer not null check (so_luong > 0),
  don_gia_tai_thoi_diem bigint not null check (don_gia_tai_thoi_diem >= 0),
  thanh_tien           bigint not null check (thanh_tien >= 0),
  thoi_diem_them       timestamptz not null,
  ghi_chu              text,
  giai_doan            text check (giai_doan is null or giai_doan in ('Pre-stay','In-house','Cả hai')),
  trang_thai_thuc_hien text not null default 'Đã yêu cầu'
    check (trang_thai_thuc_hien in ('Đã yêu cầu','Đang thực hiện','Đã hoàn thành','Đã hủy')),
  ty_le_thu_huy        integer not null default 0 check (ty_le_thu_huy in (0,30)),
  ghi_chu_huy          text,
  ly_do_huy            text,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index if not exists idx_ctdv_ma_don on public.chi_tiet_dich_vu (ma_don);

-- ---------------------------------------------------------------------
-- phieu_thanh_toan (PhieuThanhToan)
-- ---------------------------------------------------------------------
create table if not exists public.phieu_thanh_toan (
  ma_phieu              text primary key,
  ma_don                text not null references public.don_dat_phong(ma_don),
  loai_phieu            text not null check (loai_phieu in ('Cọc','Tất toán','Hoàn cọc','Hóa đơn tổng hợp')),
  so_tien               bigint not null check (so_tien >= 0),
  phuong_thuc           text not null check (phuong_thuc in ('VietQR','Tiền mặt')),
  ma_giao_dich_ngan_hang text,
  trang_thai_thanh_toan text not null
    check (trang_thai_thanh_toan in ('Chưa thanh toán','Đã đặt cọc','Đã thanh toán','Đã hoàn tiền')),
  ngay_lap              timestamptz not null,
  nguoi_lap             text not null references public.nguoi_dung(ma_nd),
  ghi_chu               text,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create index if not exists idx_phieu_ma_don on public.phieu_thanh_toan (ma_don);

-- ---------------------------------------------------------------------
-- hoa_don (HoaDon) - UNIQUE(ma_don): moi don toi da 1 hoa don
-- ---------------------------------------------------------------------
create table if not exists public.hoa_don (
  ma_hoa_don                text primary key,
  ma_don                    text not null unique references public.don_dat_phong(ma_don),
  tien_phong                bigint not null check (tien_phong >= 0),
  tien_dich_vu              bigint not null default 0 check (tien_dich_vu >= 0),
  tien_coc_da_tra           bigint not null default 0 check (tien_coc_da_tra >= 0),
  tien_thanh_toan_khi_check_out bigint not null default 0 check (tien_thanh_toan_khi_check_out >= 0),
  tong_tien_da_thanh_toan   bigint not null default 0 check (tong_tien_da_thanh_toan >= 0),
  phuong_thuc               text not null check (phuong_thuc in ('VietQR','Tiền mặt')),
  ngay_xuat                 timestamptz not null,
  nguoi_xuat                text not null references public.nguoi_dung(ma_nd),
  ghi_chu                   text,
  hang_thanh_vien_ap_dung   text check (hang_thanh_vien_ap_dung is null
    or hang_thanh_vien_ap_dung in ('Thành viên','Bạc','Vàng','Kim cương')),
  ty_le_uu_dai_ap_dung      numeric(6,4) check (ty_le_uu_dai_ap_dung is null or (ty_le_uu_dai_ap_dung >= 0 and ty_le_uu_dai_ap_dung < 1)),
  tien_uu_dai               bigint check (tien_uu_dai is null or tien_uu_dai >= 0),
  tien_phong_goc            bigint check (tien_phong_goc is null or tien_phong_goc >= 0),
  created_at                timestamptz not null default now(),
  updated_at                timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- cau_hinh (BankConfig singleton) - dung 1 dong id=1
-- ---------------------------------------------------------------------
create table if not exists public.cau_hinh (
  id          smallint primary key check (id = 1),
  bank_name   text not null,
  account_no  text not null,
  account_name text not null,
  bank_code   text not null,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------
-- RLS: bat tren moi bang, KHONG tao policy -> anon/authenticated bi tu choi.
-- Server dung service_role key (bypass RLS).
-- ---------------------------------------------------------------------
alter table public.phong               enable row level security;
alter table public.nguoi_dung          enable row level security;
alter table public.khach_hang          enable row level security;
alter table public.dich_vu             enable row level security;
alter table public.don_dat_phong       enable row level security;
alter table public.lich_su_thay_doi_don enable row level security;
alter table public.chi_tiet_dich_vu    enable row level security;
alter table public.phieu_thanh_toan    enable row level security;
alter table public.hoa_don             enable row level security;
alter table public.cau_hinh            enable row level security;

-- ---------------------------------------------------------------------
-- Auto-cancel: don 'Chờ đặt cọc' qua 12h tu thoi gian tao -> 'Đã hủy',
-- ghi lich su, giai phong phong 'Tạm giữ' -> 'Sẵn sàng' neu khong con
-- don cho nao giu phong. Chay bang pg_cron (xem cuoi file).
-- ---------------------------------------------------------------------
create or replace function public.auto_cancel_overdue_bookings()
returns table (canceled_bookings text[], released_rooms text[]) as $$
declare
  v_canceled text[] := '{}';
  v_released text[] := '{}';
  r record;
  v_now timestamptz := now();
begin
  for r in
    select d.ma_don, d.ma_phong
    from public.don_dat_phong d
    where d.trang_thai_don = 'Chờ đặt cọc'
      and d.thoi_gian_tao_don + interval '12 hours' <= v_now
    for update of d skip locked
  loop
    update public.don_dat_phong
       set trang_thai_don = 'Đã hủy',
           ly_do_huy = 'Quá hạn xác nhận tiền cọc 12 giờ',
           thoi_gian_huy = v_now,
           updated_at = v_now
     where ma_don = r.ma_don;

    insert into public.lich_su_thay_doi_don (id, ma_don, thoi_gian, nguoi_thuc_hien, noi_dung_thay_doi)
    values (
      'LS_CRON_' || extract(epoch from v_now)::bigint::text || '_' || r.ma_don,
      r.ma_don, v_now, 'Hệ thống Cron Tự động (Asia/Ho_Chi_Minh)',
      'Tự động hủy đơn do quá hạn xác nhận tiền cọc 12 giờ (Thời hạn: +12h kể từ thời điểm tạo đơn). Tự động giải phóng phòng về Sẵn sàng.'
    );

    v_canceled := array_append(v_canceled, r.ma_don);

    if not exists (
      select 1 from public.don_dat_phong
       where ma_phong = r.ma_phong and trang_thai_don = 'Chờ đặt cọc'
    ) then
      update public.phong p
         set trang_thai_phong = 'Sẵn sàng', updated_at = v_now
       where p.ma_phong = r.ma_phong and p.trang_thai_phong = 'Tạm giữ';
      if found then
        v_released := array_append(v_released, r.ma_phong);
      end if;
    end if;
  end loop;

  return query select v_canceled, v_released;
end;
$$ language plpgsql;

-- ---------------------------------------------------------------------
-- pg_cron: moi 10 phut. Tren Supabase can bat extension pg_cron
-- (Dashboard -> Database -> Extensions, schema "extensions" hoac "cron").
-- Khoi DO nay khong lam migration that bai neu extension chua bat;
-- khi do chi can chay lai 2 dong cron.schedule thu cong.
-- ---------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule(
      'chicstay-auto-cancel-12h',
      '*/10 * * * *',
      $job$ select public.auto_cancel_overdue_bookings(); $job$
    );
  else
    raise notice 'pg_cron chua bat: hay enable trong Dashboard roi chay lai cron.schedule';
  end if;
exception when others then
  raise notice 'Khong dat lich pg_cron duoc (%). Dat lich thu cong sau khi enable pg_cron.', sqlerrm;
end $$;

commit;
