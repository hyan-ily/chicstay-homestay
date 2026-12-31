-- =====================================================================
-- CHICSTAY - Migration 0002: RPC nguyên tử cho nghiệp vụ đơn đặt phòng (GĐ 3b-2)
-- Chạy trên Supabase SQL Editor TRƯỚC khi smoke-test VITE_DATA_SOURCE=supabase.
-- Mọi thao tác chạm nhiều bảng nằm trong 1 transaction của 1 hàm RPC:
--   create_booking       : khách mới (nếu có) + đơn + giữ phòng + lịch sử (+ liên kết đơn gốc)
--   confirm_deposit      : đơn + phiếu cọc + trạng thái phòng (quá 12h -> từ chối thu cọc; pg_cron tự hủy)
--   check_in_booking     : đơn + phòng + chi tiết D008 (nếu áp phí sớm)
--   add/update/cancel/status service item: chi_tiet_dich_vu + tổng tiền đơn
--   check_out_booking    : đơn + phòng + D009 + hoàn thành dịch vụ + phiếu tất toán + hóa đơn
--   cancel_booking       : đơn + trả phòng + lịch sử (tính đủ điều kiện hoàn 48h)
--   process_refund       : phiếu Hoàn cọc + trạng thái thanh toán (chỉ khi đủ 48h)
-- Mã MaDon/MaPhieu/MaHoaDon/MaKH/MaChiTiet sinh trong DB kèm pg_advisory_xact_lock
-- để không trùng khóa khi hai quản lý thao tác đồng thời.
-- Lỗi nghiệp vụ: RAISE EXCEPTION 'CONFLICT:|INVALID:|NOT_FOUND:|OVERDUE_12H:<thông điệp>'
-- (api/bookings.ts dịch prefix này thành HTTP 409/400/404/400).
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- Sinh mã nguyên tử (max hiện tại + 1) dưới advisory lock theo từng loại mã
-- ---------------------------------------------------------------------
create or replace function public._next_ma_don() returns text as $$
declare
  v_year text := to_char((now() at time zone 'Asia/Ho_Chi_Minh'), 'YYYY');
  v_max bigint := 0;
  v_n bigint;
begin
  perform pg_advisory_xact_lock(hashtext('chicstay:ma_don'));
  for v_n in
    select (regexp_replace(ma_don, '^DP[0-9]{4}', ''))::bigint
    from public.don_dat_phong
    where ma_don ~ ('^DP' || v_year || '[0-9]+$') or ma_don ~ '^DP2025[0-9]+$'
  loop
    if v_n > v_max then v_max := v_n; end if;
  end loop;
  return 'DP' || v_year || lpad((v_max + 1)::text, 4, '0');
end;
$$ language plpgsql;

create or replace function public._next_ma_phieu() returns text as $$
declare v_max bigint := 0; v_n bigint;
begin
  perform pg_advisory_xact_lock(hashtext('chicstay:ma_phieu'));
  for v_n in
    select (regexp_replace(ma_phieu, '^PT', ''))::bigint
    from public.phieu_thanh_toan where ma_phieu ~ '^PT[0-9]+$'
  loop if v_n > v_max then v_max := v_n; end if; end loop;
  return 'PT' || lpad((v_max + 1)::text, 5, '0');
end;
$$ language plpgsql;

create or replace function public._next_ma_hoa_don() returns text as $$
declare
  v_year text := to_char((now() at time zone 'Asia/Ho_Chi_Minh'), 'YYYY');
  v_max bigint := 0; v_n bigint;
begin
  perform pg_advisory_xact_lock(hashtext('chicstay:ma_hoa_don'));
  for v_n in
    select (regexp_replace(ma_hoa_don, '^HD[0-9]{4}', ''))::bigint
    from public.hoa_don
    where ma_hoa_don ~ ('^HD' || v_year || '[0-9]+$') or ma_hoa_don ~ '^HD2025[0-9]+$'
  loop if v_n > v_max then v_max := v_n; end if; end loop;
  return 'HD' || v_year || lpad((v_max + 1)::text, 4, '0');
end;
$$ language plpgsql;

create or replace function public._next_ma_kh() returns text as $$
declare v_max bigint := 0; v_n bigint;
begin
  perform pg_advisory_xact_lock(hashtext('chicstay:ma_kh'));
  for v_n in
    select (regexp_replace(ma_kh, '^KH', ''))::bigint
    from public.khach_hang where ma_kh ~ '^KH[0-9]+$'
  loop if v_n > v_max then v_max := v_n; end if; end loop;
  return 'KH' || lpad((v_max + 1)::text, 3, '0');
end;
$$ language plpgsql;

create or replace function public._next_ma_chi_tiet() returns text as $$
declare v_max bigint := 0; v_n bigint;
begin
  perform pg_advisory_xact_lock(hashtext('chicstay:ma_chi_tiet'));
  for v_n in
    select (regexp_replace(ma_chi_tiet, '^CT', ''))::bigint
    from public.chi_tiet_dich_vu where ma_chi_tiet ~ '^CT[0-9]+$'
  loop if v_n > v_max then v_max := v_n; end if; end loop;
  return 'CT' || lpad((v_max + 1)::text, 5, '0');
end;
$$ language plpgsql;

-- Ghi một dòng lich_su_thay_doi_don (id duy nhất theo uuid).
create or replace function public._insert_history(p_ma_don text, p_nguoi text, p_noi_dung text)
returns void as $$
begin
  insert into public.lich_su_thay_doi_don (id, ma_don, thoi_gian, nguoi_thuc_hien, noi_dung_thay_doi)
  values ('LS_' || replace(gen_random_uuid()::text, '-', ''), p_ma_don, now(), p_nguoi, p_noi_dung);
end;
$$ language plpgsql;

-- Tính lại TienDichVu/TongTien/ConLai của đơn từ các dòng dịch vụ được tính tiền
-- (không tính 'Đã hủy' không thu phí; 'Đã hủy' có ty_le_thu_huy > 0 vẫn tính).
create or replace function public._recalc_booking_totals(p_ma_don text) returns void as $$
begin
  update public.don_dat_phong d
     set tien_dich_vu = coalesce((
           select sum(ct.thanh_tien) from public.chi_tiet_dich_vu ct
            where ct.ma_don = d.ma_don
              and (ct.trang_thai_thuc_hien <> 'Đã hủy' or ct.ty_le_thu_huy > 0)
         ), 0),
         updated_at = now()
   where d.ma_don = p_ma_don;
  update public.don_dat_phong d
     set tong_tien = d.tien_phong + d.tien_dich_vu,
         con_lai = greatest(0, d.tien_phong + d.tien_dich_vu - d.da_thu),
         updated_at = now()
   where d.ma_don = p_ma_don;
end;
$$ language plpgsql;

-- Giới hạn số lượng theo dịch vụ (bản sao của getServiceMaxQuantity trong helpers.ts).
create or replace function public._service_max(p_ma_dv text, p_so_khach integer, p_so_dem integer)
returns integer as $$
begin
  return case p_ma_dv
    when 'D001' then 20
    when 'D002' then 4
    when 'D003' then 4
    when 'D004' then greatest(1, p_so_khach) * greatest(1, p_so_dem)
    when 'D005' then greatest(1, p_so_dem) * 4
    when 'D006' then 2
    when 'D007' then 3
    when 'D008' then 1
    when 'D009' then 1
    when 'D010' then 1
    when 'D011' then 2
    when 'D012' then 10
    else 50
  end;
end;
$$ language plpgsql;

-- Cộng kiểm tra trần dịch vụ: còn lại = max - tổng SL các dòng chưa hủy (trừ dòng p_exclude).
create or replace function public._service_remaining(
  p_ma_don text, p_ma_dv text, p_so_khach integer, p_so_dem integer, p_exclude text default null)
returns integer as $$
declare v_cur bigint;
begin
  select coalesce(sum(ct.so_luong), 0) into v_cur
    from public.chi_tiet_dich_vu ct
   where ct.ma_don = p_ma_don and ct.ma_dv = p_ma_dv
     and ct.trang_thai_thuc_hien <> 'Đã hủy'
     and (p_exclude is null or ct.ma_chi_tiet <> p_exclude);
  return greatest(0, public._service_max(p_ma_dv, p_so_khach, p_so_dem) - v_cur::integer);
end;
$$ language plpgsql;

-- Đủ điều kiện hoàn cọc: hủy trước mốc 14:00 ngày check-in >= 48 giờ (isEligibleForRefund48Hours).
create or replace function public._eligible_refund_48h(p_ngay_nhan date) returns boolean as $$
begin
  return (((p_ngay_nhan + interval '14 hours') at time zone 'Asia/Ho_Chi_Minh') - now()) >= interval '48 hours';
end;
$$ language plpgsql;

-- =====================================================================
-- 1) TẠO ĐƠN (+ khách mới + giữ phòng + lịch sử + liên kết đơn gốc)
-- =====================================================================
create or replace function public.create_booking(
  p_ma_nd text,
  p_ma_kh text default null,
  p_new_customer jsonb default null,
  p_ma_phong text default null,
  p_ngay_nhan_phong date default null,
  p_ngay_tra_phong date default null,
  p_so_khach integer default null,
  p_yeu_cau_dac_biet text default null,
  p_ma_don_goc text default null,
  p_ty_le_uu_dai numeric default 0,
  p_hang_thanh_vien text default null,
  p_nguoi_thuc_hien text default 'Quản lý Homestay'
) returns jsonb as $$
declare
  v_phong record;
  v_kh record;
  v_ma_kh text := p_ma_kh;
  v_ma_don text;
  v_nights integer;
  v_gross bigint;
  v_discount bigint;
  v_tien_phong bigint;
  v_deposit bigint;
  v_booking record;
begin
  if p_ngay_nhan_phong is null or p_ngay_tra_phong is null or p_ngay_tra_phong <= p_ngay_nhan_phong then
    raise exception 'INVALID:Ngày trả phòng phải sau ngày nhận phòng ít nhất 1 đêm.';
  end if;
  if p_so_khach is null or p_so_khach < 1 then
    raise exception 'INVALID:Số lượng khách phải tối thiểu là 1 người.';
  end if;
  if coalesce(p_ty_le_uu_dai, 0) < 0 or coalesce(p_ty_le_uu_dai, 0) >= 1 then
    raise exception 'INVALID:Tỷ lệ ưu đãi không hợp lệ.';
  end if;

  select * into v_phong from public.phong where ma_phong = p_ma_phong for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy thông tin phòng đã chọn.'; end if;

  -- Chồng lấn lịch với đơn chưa kết thúc (Đã hủy/No-show không chặn).
  if exists (
    select 1 from public.don_dat_phong d
     where d.ma_phong = p_ma_phong
       and d.trang_thai_don not in ('Đã hủy', 'No-show')
       and d.ngay_nhan_phong < p_ngay_tra_phong
       and d.ngay_tra_phong > p_ngay_nhan_phong
  ) then
    raise exception 'CONFLICT:Phòng đã có đơn đặt trong khoảng thời gian này. Vui lòng chọn phòng hoặc ngày khác!';
  end if;

  if p_new_customer is not null then
    if exists (select 1 from public.khach_hang k
                where k.cccd = nullif(trim(p_new_customer ->> 'cccd'), '')) then
      raise exception 'CONFLICT:CCCD đã tồn tại trên hệ thống. Vui lòng chọn khách hàng có sẵn.';
    end if;
    v_ma_kh := public._next_ma_kh();
    insert into public.khach_hang (ma_kh, ho_ten, so_dien_thoai, email, cccd, dia_chi, ghi_chu)
    values (
      v_ma_kh,
      trim(p_new_customer ->> 'ho_ten'),
      trim(p_new_customer ->> 'so_dien_thoai'),
      nullif(trim(coalesce(p_new_customer ->> 'email', '')), ''),
      nullif(trim(coalesce(p_new_customer ->> 'cccd', '')), ''),
      nullif(trim(coalesce(p_new_customer ->> 'dia_chi', '')), ''),
      nullif(trim(coalesce(p_new_customer ->> 'ghi_chu', '')), '')
    )
    returning * into v_kh;
  else
    select * into v_kh from public.khach_hang where ma_kh = v_ma_kh;
    if not found then raise exception 'NOT_FOUND:Vui lòng chọn hoặc nhập thông tin khách hàng.'; end if;
  end if;

  if p_ma_don_goc is not null and not exists (select 1 from public.don_dat_phong where ma_don = p_ma_don_goc) then
    raise exception 'NOT_FOUND:Không tìm thấy đơn gốc để tái tạo.';
  end if;

  v_nights := (p_ngay_tra_phong - p_ngay_nhan_phong);
  v_gross := v_phong.gia_phong * v_nights;
  v_discount := round(v_gross * coalesce(p_ty_le_uu_dai, 0))::bigint;
  v_tien_phong := greatest(0, v_gross - v_discount);
  -- Cọc 30% tiền phòng (sau ưu đãi), làm tròn nghìn — khớp calculateDeposit().
  v_deposit := (round((v_tien_phong * 0.3) / 1000) * 1000)::bigint;

  v_ma_don := public._next_ma_don();
  insert into public.don_dat_phong (
    ma_don, ma_nd, ma_kh, ma_phong, ngay_nhan_phong, ngay_tra_phong, so_khach, so_dem,
    tien_phong, tien_coc_yeu_cau, tien_dich_vu, tong_tien, da_thu, con_lai,
    trang_thai_don, trang_thai_thanh_toan, thoi_gian_tao_don, yeu_cau_dac_biet,
    hang_thanh_vien_ap_dung, ty_le_uu_dai_ap_dung, tien_uu_dai, tien_phong_goc, ma_don_goc
  ) values (
    v_ma_don, p_ma_nd, v_ma_kh, p_ma_phong, p_ngay_nhan_phong, p_ngay_tra_phong, p_so_khach, v_nights,
    v_tien_phong, v_deposit, 0, v_tien_phong, 0, v_tien_phong,
    'Chờ đặt cọc', 'Chưa thanh toán', now(), p_yeu_cau_dac_biet,
    p_hang_thanh_vien, coalesce(p_ty_le_uu_dai, 0), v_discount, v_gross, p_ma_don_goc
  ) returning * into v_booking;

  perform public._insert_history(v_ma_don, p_nguoi_thuc_hien,
    case when p_ma_don_goc is not null
      then 'Tạo đơn mới kế thừa từ đơn đã hủy ' || p_ma_don_goc || '. Bắt đầu với Đã thu: 0 ₫, trạng thái Chờ đặt cọc (yêu cầu cọc 30%: ' || v_deposit::text || ' ₫).'
      else 'Tạo mới đơn đặt phòng. Tiền cọc yêu cầu: ' || v_deposit::text || ' ₫ (30%).' end);

  if p_ma_don_goc is not null then
    update public.don_dat_phong set ma_don_tai_tao = v_ma_don, updated_at = now()
     where ma_don = p_ma_don_goc;
    perform public._insert_history(p_ma_don_goc, p_nguoi_thuc_hien,
      'Đã tái tạo thành công đơn mới: ' || v_ma_don || ' từ đơn này. Giữ nguyên trạng thái Đã hủy của đơn gốc.');
  end if;

  update public.phong set trang_thai_phong = 'Tạm giữ', updated_at = now()
   where ma_phong = p_ma_phong;

  return jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'customer', to_jsonb(v_kh),
    'ma_don', v_ma_don, 'ma_kh', v_ma_kh);
end;
$$ language plpgsql;

-- =====================================================================
-- 2) XÁC NHẬN CỌC (+ phiếu cọc + trạng thái phòng Đã được đặt)
-- =====================================================================
create or replace function public.confirm_deposit(
  p_ma_don text,
  p_ma_nd text,
  p_phuong_thuc text,
  p_so_tien bigint,
  p_ma_giao_dich text default null,
  p_ghi_chu text default null
) returns jsonb as $$
declare
  v_b record;
  v_receipt record := null;
  v_min bigint;
  v_max bigint;
  v_now timestamptz := now();
begin
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy đơn đặt phòng.'; end if;

  if v_b.trang_thai_don = 'Đã hủy' then
    raise exception 'INVALID:Đơn đặt phòng đã bị hủy! Tuyệt đối từ chối không cho phép thu cọc hoặc khôi phục đơn đã bị hủy.';
  end if;

  if v_b.trang_thai_don = 'Chờ đặt cọc' and v_b.thoi_gian_tao_don + interval '12 hours' <= v_now then
    -- Chỉ báo lỗi: RAISE sẽ rollback transaction nên không hủy đơn tại đây được.
    -- Việc tự hủy 12h do pg_cron (auto_cancel_overdue_bookings, migration 0001)
    -- và bản client đảm nhiệm như hiện tại; RPC chỉ từ chối thu cọc.
    raise exception 'OVERDUE_12H:Đơn đặt phòng đã quá hạn 12 giờ xác nhận tiền cọc! Từ chối thu cọc. Đơn sẽ được tự động hủy và giải phóng phòng bởi hệ thống tự hủy quá hạn.';
  end if;

  if v_b.trang_thai_don <> 'Chờ đặt cọc' then
    raise exception 'INVALID:Đơn đặt phòng đang ở trạng thái "%", không thể thu cọc.', v_b.trang_thai_don;
  end if;

  v_min := greatest(0, v_b.tien_coc_yeu_cau - v_b.da_thu);
  v_max := greatest(0, v_b.tong_tien - v_b.da_thu);
  if p_so_tien is null or p_so_tien < v_min or p_so_tien > v_max or (p_so_tien = 0 and v_min > 0) then
    raise exception 'INVALID:Số tiền cọc thực nhận phải từ % ₫ đến % ₫.', v_min, v_max;
  end if;

  if p_so_tien > 0 then
    insert into public.phieu_thanh_toan (
      ma_phieu, ma_don, loai_phieu, so_tien, phuong_thuc, ma_giao_dich_ngan_hang,
      trang_thai_thanh_toan, ngay_lap, nguoi_lap, ghi_chu)
    values (
      public._next_ma_phieu(), p_ma_don, 'Cọc', p_so_tien, p_phuong_thuc, p_ma_giao_dich,
      'Đã đặt cọc', v_now, p_ma_nd,
      coalesce(nullif(trim(coalesce(p_ghi_chu, '')), ''), 'Ghi nhận đặt cọc qua ' || p_phuong_thuc))
    returning * into v_receipt;
  end if;

  update public.don_dat_phong
     set da_thu = da_thu + p_so_tien,
         con_lai = greatest(0, tong_tien - (da_thu + p_so_tien)),
         trang_thai_don = 'Đã xác nhận',
         trang_thai_thanh_toan = 'Đã đặt cọc',
         updated_at = v_now
   where ma_don = p_ma_don
   returning * into v_b;

  update public.phong set trang_thai_phong = 'Đã được đặt', updated_at = v_now
   where ma_phong = v_b.ma_phong;

  return jsonb_build_object('booking', to_jsonb(v_b), 'receipt', to_jsonb(v_receipt));
end;
$$ language plpgsql;

-- =====================================================================
-- 3) CHECK-IN (+ D008 nếu áp phí sớm + phòng Đang sử dụng)
-- =====================================================================
create or replace function public.check_in_booking(
  p_ma_don text,
  p_apply_early_fee boolean default false
) returns jsonb as $$
declare
  v_b record;
  v_svc record;
  v_item record := null;
  v_now timestamptz := now();
begin
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy đơn đặt phòng.'; end if;
  if v_b.trang_thai_don <> 'Đã xác nhận' then
    raise exception 'INVALID:Chỉ có thể check-in đối với đơn ở trạng thái "Đã xác nhận".';
  end if;

  if coalesce(p_apply_early_fee, false) and not exists (
    select 1 from public.chi_tiet_dich_vu ct
     where ct.ma_don = p_ma_don and ct.ma_dv = 'D008'
       and ct.so_luong > 0 and ct.trang_thai_thuc_hien <> 'Đã hủy'
  ) then
    select * into v_svc from public.dich_vu where ma_dv = 'D008';
    if not found then raise exception 'INVALID:Chưa cấu hình dịch vụ D008 (phụ thu nhận phòng sớm).'; end if;
    insert into public.chi_tiet_dich_vu (
      ma_chi_tiet, ma_don, ma_dv, ten_dich_vu, don_vi_tinh, so_luong,
      don_gia_tai_thoi_diem, thanh_tien, thoi_diem_them, ghi_chu, giai_doan, trang_thai_thuc_hien)
    values (
      public._next_ma_chi_tiet(), p_ma_don, 'D008', v_svc.ten_dich_vu, v_svc.don_vi_tinh, 1,
      v_svc.don_gia, v_svc.don_gia, v_now, 'Phụ thu check-in sớm trước 14:00', 'Pre-stay', 'Đã hoàn thành')
    returning * into v_item;
  end if;

  update public.don_dat_phong
     set trang_thai_don = 'Đã check-in', thoi_gian_check_in_thuc_te = v_now, updated_at = v_now
   where ma_don = p_ma_don;
  perform public._recalc_booking_totals(p_ma_don);
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don;

  update public.phong set trang_thai_phong = 'Đang sử dụng', updated_at = v_now
   where ma_phong = v_b.ma_phong;

  return jsonb_build_object('booking', to_jsonb(v_b), 'service_item', to_jsonb(v_item));
end;
$$ language plpgsql;

-- =====================================================================
-- 4) THÊM / SỬA SL / ĐỔI TRẠNG THÁI / HỦY dịch vụ phát sinh trong đơn
-- =====================================================================
create or replace function public.add_service_to_booking(
  p_ma_don text,
  p_ma_dv text,
  p_so_luong integer,
  p_ghi_chu text default null
) returns jsonb as $$
declare
  v_b record;
  v_svc record;
  v_item record;
  v_remaining integer;
begin
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy đơn đặt phòng.'; end if;
  if v_b.trang_thai_don not in ('Đã xác nhận', 'Đã check-in') then
    raise exception 'INVALID:Đơn đang ở trạng thái "%": không cho phép thêm hay sửa dịch vụ. Chỉ cho phép khi đơn ở trạng thái "Đã xác nhận" hoặc "Đã check-in".', v_b.trang_thai_don;
  end if;

  select * into v_svc from public.dich_vu where ma_dv = p_ma_dv;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy dịch vụ đã chọn.'; end if;
  if v_svc.trang_thai <> 'Đang hoạt động' then
    raise exception 'INVALID:Dịch vụ đã ngừng hoạt động, không thể thêm vào đơn.';
  end if;
  if p_so_luong is null or p_so_luong < 1 then
    raise exception 'INVALID:Số lượng phải là số nguyên từ 1 trở lên.';
  end if;
  if not (
    (v_b.trang_thai_don = 'Đã xác nhận' and v_svc.thoi_diem_ap_dung in ('Chỉ Pre-stay', 'Cả hai'))
    or (v_b.trang_thai_don = 'Đã check-in' and v_svc.thoi_diem_ap_dung in ('Chỉ In-house', 'Cả hai'))
  ) then
    raise exception 'INVALID:%',
      case when v_b.trang_thai_don = 'Đã check-in'
        then 'Dịch vụ này chỉ được thêm trước khi check-in (Chỉ Pre-stay).'
        else 'Dịch vụ này chỉ được thêm khi khách đã check-in (Chỉ In-house).' end;
  end if;

  v_remaining := public._service_remaining(p_ma_don, p_ma_dv, v_b.so_khach, v_b.so_dem);
  if p_so_luong > v_remaining then
    raise exception 'INVALID:Vượt quá giới hạn! Dịch vụ này chỉ được thêm tối đa còn lại % trên đơn.', v_remaining;
  end if;

  insert into public.chi_tiet_dich_vu (
    ma_chi_tiet, ma_don, ma_dv, ten_dich_vu, don_vi_tinh, so_luong,
    don_gia_tai_thoi_diem, thanh_tien, thoi_diem_them, ghi_chu, giai_doan, trang_thai_thuc_hien, ty_le_thu_huy)
  values (
    public._next_ma_chi_tiet(), p_ma_don, p_ma_dv, v_svc.ten_dich_vu, v_svc.don_vi_tinh, p_so_luong,
    v_svc.don_gia, v_svc.don_gia * p_so_luong, now(), nullif(trim(coalesce(p_ghi_chu, '')), ''),
    case when v_b.trang_thai_don = 'Đã xác nhận' then 'Pre-stay' else 'In-house' end, 'Đã yêu cầu', 0)
  returning * into v_item;

  perform public._recalc_booking_totals(p_ma_don);
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don;
  return jsonb_build_object('booking', to_jsonb(v_b), 'service_item', to_jsonb(v_item));
end;
$$ language plpgsql;

create or replace function public.update_service_item_quantity(
  p_ma_chi_tiet text,
  p_so_luong integer
) returns jsonb as $$
declare
  v_item record;
  v_b record;
  v_remaining integer;
begin
  select * into v_item from public.chi_tiet_dich_vu where ma_chi_tiet = p_ma_chi_tiet for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy dòng dịch vụ.'; end if;
  select * into v_b from public.don_dat_phong where ma_don = v_item.ma_don for update;
  if v_b.trang_thai_don in ('Đã hoàn thành', 'Đã hủy', 'No-show') then
    raise exception 'INVALID:Đơn đã %: không thể sửa số lượng dịch vụ.', lower(v_b.trang_thai_don);
  end if;
  if v_item.trang_thai_thuc_hien in ('Đã hoàn thành', 'Đã hủy', 'Đang thực hiện') then
    raise exception 'INVALID:Dịch vụ "%" đã ở trạng thái "%": không thể sửa số lượng, chỉ được xem thông tin.', v_item.ten_dich_vu, v_item.trang_thai_thuc_hien;
  end if;
  if p_so_luong is null or p_so_luong < 1 then
    raise exception 'INVALID:Số lượng tối thiểu là 1. Dùng nút Xóa để bỏ dịch vụ khỏi đơn.';
  end if;
  v_remaining := public._service_remaining(v_item.ma_don, v_item.ma_dv, v_b.so_khach, v_b.so_dem, p_ma_chi_tiet);
  if p_so_luong > v_remaining then
    raise exception 'INVALID:Số lượng % vượt quá giới hạn tối đa cho phép (tối đa còn lại %).', p_so_luong, v_remaining;
  end if;

  update public.chi_tiet_dich_vu
     set so_luong = p_so_luong, thanh_tien = p_so_luong * don_gia_tai_thoi_diem
   where ma_chi_tiet = p_ma_chi_tiet
   returning * into v_item;

  perform public._recalc_booking_totals(v_item.ma_don);
  select * into v_b from public.don_dat_phong where ma_don = v_item.ma_don;
  return jsonb_build_object('booking', to_jsonb(v_b), 'service_item', to_jsonb(v_item));
end;
$$ language plpgsql;

create or replace function public.update_service_item_status(
  p_ma_chi_tiet text,
  p_new_status text
) returns jsonb as $$
declare
  v_item record;
  v_b record;
  v_allowed text[];
begin
  select * into v_item from public.chi_tiet_dich_vu where ma_chi_tiet = p_ma_chi_tiet for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy dòng dịch vụ.'; end if;
  select * into v_b from public.don_dat_phong where ma_don = v_item.ma_don for update;
  if v_b.trang_thai_don in ('Đã hoàn thành', 'Đã hủy', 'No-show') then
    raise exception 'INVALID:Đơn % đã "%": trạng thái dịch vụ chỉ được xem.', v_b.ma_don, v_b.trang_thai_don;
  end if;
  if p_new_status = 'Đã hoàn thành' and v_b.trang_thai_don <> 'Đã check-in' then
    raise exception 'INVALID:Đơn % đang ở trạng thái "%" (chưa check-in): khách phải check-in xong mới được chuyển dịch vụ sang "Đã hoàn thành".', v_b.ma_don, v_b.trang_thai_don;
  end if;
  if v_item.trang_thai_thuc_hien = p_new_status then
    raise exception 'INVALID:Dịch vụ đã ở trạng thái "%".', p_new_status;
  end if;

  -- getNextServiceExecStatuses() trong helpers.ts
  if v_b.trang_thai_don not in ('Đã xác nhận', 'Đã check-in') then
    v_allowed := '{}';
  elsif v_item.trang_thai_thuc_hien = 'Đã yêu cầu' then
    v_allowed := case when v_b.trang_thai_don = 'Đã check-in'
      then array['Đang thực hiện', 'Đã hoàn thành'] else array['Đang thực hiện'] end;
  elsif v_item.trang_thai_thuc_hien = 'Đang thực hiện' then
    v_allowed := case when v_b.trang_thai_don = 'Đã check-in'
      then array['Đã hoàn thành'] else '{}' end;
  else
    v_allowed := '{}';
  end if;
  if not (p_new_status = any (v_allowed)) then
    raise exception 'INVALID:Không thể chuyển dịch vụ từ "%" sang "%" khi đơn đang ở trạng thái "%".',
      v_item.trang_thai_thuc_hien, p_new_status, v_b.trang_thai_don;
  end if;

  update public.chi_tiet_dich_vu set trang_thai_thuc_hien = p_new_status
   where ma_chi_tiet = p_ma_chi_tiet
   returning * into v_item;

  perform public._recalc_booking_totals(v_item.ma_don);
  select * into v_b from public.don_dat_phong where ma_don = v_item.ma_don;
  return jsonb_build_object('booking', to_jsonb(v_b), 'service_item', to_jsonb(v_item));
end;
$$ language plpgsql;

create or replace function public.cancel_service_item(
  p_ma_chi_tiet text,
  p_ly_do_huy text default null,
  p_nguoi_thuc_hien text default 'Quản lý Homestay'
) returns jsonb as $$
declare
  v_item record;
  v_b record;
  v_fee bigint := 0;
  v_reason text;
begin
  select * into v_item from public.chi_tiet_dich_vu where ma_chi_tiet = p_ma_chi_tiet for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy dòng dịch vụ.'; end if;
  select * into v_b from public.don_dat_phong where ma_don = v_item.ma_don for update;
  if v_b.trang_thai_don in ('Đã hoàn thành', 'Đã hủy', 'No-show') then
    raise exception 'INVALID:Đơn % đã "%": không thể xóa hoặc hủy dịch vụ.', v_b.ma_don, v_b.trang_thai_don;
  end if;
  if v_item.trang_thai_thuc_hien = 'Đã hoàn thành' then
    raise exception 'INVALID:Dịch vụ "%" đã hoàn thành: không thể xóa hoặc hủy khỏi đơn.', v_item.ten_dich_vu;
  end if;
  if v_item.trang_thai_thuc_hien = 'Đã hủy' then
    raise exception 'INVALID:Dịch vụ "%" đã ở trạng thái Đã hủy.', v_item.ten_dich_vu;
  end if;

  if v_item.trang_thai_thuc_hien = 'Đã yêu cầu' then
    update public.chi_tiet_dich_vu
       set trang_thai_thuc_hien = 'Đã hủy', ty_le_thu_huy = 0, thanh_tien = 0,
           ghi_chu_huy = 'Khách hủy khi chưa thực hiện (Miễn phí 100%)',
           ghi_chu = case when coalesce(ghi_chu, '') <> ''
             then ghi_chu || ' · [Đã hủy miễn phí]' else '[Đã hủy khi chưa thực hiện]' end
     where ma_chi_tiet = p_ma_chi_tiet
     returning * into v_item;
    perform public._insert_history(v_item.ma_don, p_nguoi_thuc_hien,
      'Hủy dịch vụ "' || v_item.ten_dich_vu || '" (SL: ' || v_item.so_luong || ') khi chưa thực hiện (Miễn phí 100%)');
  elsif v_item.trang_thai_thuc_hien = 'Đang thực hiện' then
    v_reason := coalesce(nullif(trim(coalesce(p_ly_do_huy, '')), ''), 'Khách yêu cầu hủy khi đang thực hiện');
    v_fee := round(v_item.don_gia_tai_thoi_diem * v_item.so_luong * 0.3)::bigint;
    update public.chi_tiet_dich_vu
       set trang_thai_thuc_hien = 'Đã hủy', ty_le_thu_huy = 30, thanh_tien = v_fee,
           ly_do_huy = v_reason,
           ghi_chu_huy = 'Khách hủy khi đang thực hiện (Thu phí 30%: ' || v_fee::text || ' ₫) - Lý do: ' || v_reason,
           ghi_chu = case when coalesce(ghi_chu, '') <> ''
             then ghi_chu || ' · [Phí hủy 30%: ' || v_fee::text || ' ₫ - Lý do: ' || v_reason || ']'
             else '[Khách hủy khi đang thực hiện - Thu phí 30%: ' || v_fee::text || ' ₫ - Lý do: ' || v_reason || ']' end
     where ma_chi_tiet = p_ma_chi_tiet
     returning * into v_item;
    perform public._insert_history(v_item.ma_don, p_nguoi_thuc_hien,
      'Hủy dịch vụ "' || v_item.ten_dich_vu || '" (SL: ' || v_item.so_luong || ') khi đang thực hiện: Thu phí 30% (' || v_fee::text || ' ₫), Lý do: ' || v_reason);
  else
    raise exception 'INVALID:Thao tác không hợp lệ.';
  end if;

  perform public._recalc_booking_totals(v_item.ma_don);
  select * into v_b from public.don_dat_phong where ma_don = v_item.ma_don;
  return jsonb_build_object('booking', to_jsonb(v_b), 'service_item', to_jsonb(v_item), 'phi_huy', v_fee);
end;
$$ language plpgsql;

-- =====================================================================
-- 5) CHECK-OUT (+ D009 + phiếu tất toán + hóa đơn + phòng Chờ dọn phòng)
-- =====================================================================
create or replace function public.check_out_booking(
  p_ma_don text,
  p_ma_nd text,
  p_phuong_thuc text,
  p_ma_giao_dich text default null,
  p_apply_late_fee boolean default false,
  p_settlement_amount bigint default null,
  p_ghi_chu text default null
) returns jsonb as $$
declare
  v_b record;
  v_svc record;
  v_receipt record := null;
  v_invoice record;
  v_late_item record := null;
  v_con bigint;
  v_now timestamptz := now();
begin
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy đơn đặt phòng.'; end if;
  if v_b.trang_thai_don <> 'Đã check-in' then
    raise exception 'INVALID:Chỉ có thể check-out cho đơn đang ở trạng thái "Đã check-in".';
  end if;

  if coalesce(p_apply_late_fee, false) and not exists (
    select 1 from public.chi_tiet_dich_vu ct
     where ct.ma_don = p_ma_don and ct.ma_dv = 'D009'
       and ct.so_luong > 0 and ct.trang_thai_thuc_hien <> 'Đã hủy'
  ) then
    select * into v_svc from public.dich_vu where ma_dv = 'D009';
    if not found then raise exception 'INVALID:Chưa cấu hình dịch vụ D009 (phụ thu trả phòng muộn).'; end if;
    insert into public.chi_tiet_dich_vu (
      ma_chi_tiet, ma_don, ma_dv, ten_dich_vu, don_vi_tinh, so_luong,
      don_gia_tai_thoi_diem, thanh_tien, thoi_diem_them, ghi_chu, giai_doan, trang_thai_thuc_hien)
    values (
      public._next_ma_chi_tiet(), p_ma_don, 'D009', v_svc.ten_dich_vu, v_svc.don_vi_tinh, 1,
      v_svc.don_gia, v_svc.don_gia, v_now, 'Phụ thu trả phòng muộn sau 12:00', 'In-house', 'Đã hoàn thành')
    returning * into v_late_item;
  end if;

  -- Mọi dịch vụ chưa hủy -> Đã hoàn thành.
  update public.chi_tiet_dich_vu ct
     set trang_thai_thuc_hien = 'Đã hoàn thành'
   where ct.ma_don = p_ma_don and ct.trang_thai_thuc_hien <> 'Đã hủy';

  perform public._recalc_booking_totals(p_ma_don);
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don;
  v_con := greatest(0, v_b.tong_tien - v_b.da_thu);

  if v_con > 0 then
    if p_settlement_amount is null or p_settlement_amount <> v_con then
      raise exception 'INVALID:Số tiền nhập phải bằng đúng số còn phải thu (% ₫) để hoàn tất tất toán.', v_con;
    end if;
    insert into public.phieu_thanh_toan (
      ma_phieu, ma_don, loai_phieu, so_tien, phuong_thuc, ma_giao_dich_ngan_hang,
      trang_thai_thanh_toan, ngay_lap, nguoi_lap, ghi_chu)
    values (
      public._next_ma_phieu(), p_ma_don, 'Tất toán', v_con, p_phuong_thuc, p_ma_giao_dich,
      'Đã thanh toán', v_now, p_ma_nd,
      coalesce(nullif(trim(coalesce(p_ghi_chu, '')), ''), 'Tất toán check-out qua ' || p_phuong_thuc))
    returning * into v_receipt;
  elsif p_settlement_amount is not null and p_settlement_amount > 0 then
    raise exception 'INVALID:Đơn đặt phòng không còn nợ, không ghi nhận thu vượt số còn nợ.';
  end if;

  insert into public.hoa_don (
    ma_hoa_don, ma_don, tien_phong, tien_dich_vu, tien_coc_da_tra,
    tien_thanh_toan_khi_check_out, tong_tien_da_thanh_toan, phuong_thuc, ngay_xuat,
    nguoi_xuat, ghi_chu, hang_thanh_vien_ap_dung, ty_le_uu_dai_ap_dung, tien_uu_dai, tien_phong_goc)
  values (
    public._next_ma_hoa_don(), p_ma_don, v_b.tien_phong, v_b.tien_dich_vu, v_b.da_thu,
    v_con, v_b.tong_tien, p_phuong_thuc, v_now, p_ma_nd,
    coalesce(nullif(trim(coalesce(p_ghi_chu, '')), ''), 'Hóa đơn tất toán check-out đơn ' || p_ma_don),
    v_b.hang_thanh_vien_ap_dung, v_b.ty_le_uu_dai_ap_dung, v_b.tien_uu_dai, v_b.tien_phong_goc)
  returning * into v_invoice;

  update public.don_dat_phong
     set trang_thai_don = 'Đã hoàn thành',
         trang_thai_thanh_toan = 'Đã thanh toán',
         thoi_gian_check_out_thuc_te = v_now,
         da_thu = tong_tien,
         con_lai = 0,
         updated_at = v_now
   where ma_don = p_ma_don
   returning * into v_b;

  update public.phong set trang_thai_phong = 'Chờ dọn phòng', updated_at = v_now
   where ma_phong = v_b.ma_phong;

  return jsonb_build_object(
    'booking', to_jsonb(v_b),
    'receipt', to_jsonb(v_receipt),
    'invoice', to_jsonb(v_invoice),
    'service_item', to_jsonb(v_late_item));
end;
$$ language plpgsql;

-- =====================================================================
-- 6) HỦY ĐƠN (tính eligible 48h, trả phòng) + HOÀN CỌC (phiếu Hoàn cọc)
-- =====================================================================
create or replace function public.cancel_booking(
  p_ma_don text,
  p_ly_do text default null,
  p_nguoi_thuc_hien text default 'Quản lý Homestay'
) returns jsonb as $$
declare
  v_b record;
  v_reason text := coalesce(nullif(trim(coalesce(p_ly_do, '')), ''), 'Theo yêu cầu khách');
  v_eligible boolean := false;
  v_now timestamptz := now();
  v_room_status text;
  v_note_suffix text;
begin
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy đơn đặt phòng.'; end if;
  if v_b.trang_thai_don = 'Đã check-in' then
    raise exception 'INVALID:Đơn đã check-in không được phép hủy! Phải tiếp tục quy trình Check-out.';
  end if;
  if v_b.trang_thai_don in ('Đã hoàn thành', 'Đã hủy') then
    raise exception 'INVALID:Đơn đã kết thúc hoặc đã hủy trước đó.';
  end if;

  if v_b.trang_thai_don = 'Chờ đặt cọc' or v_b.da_thu = 0 then
    v_eligible := false;
    v_room_status := 'Sẵn sàng';
    v_note_suffix := '[Hủy: ' || v_reason || ']';
    perform public._insert_history(p_ma_don, p_nguoi_thuc_hien,
      'Hủy đơn: ' || v_reason || '. Không phát sinh hoàn cọc. Giải phóng phòng về Sẵn sàng.');
  else
    v_eligible := public._eligible_refund_48h(v_b.ngay_nhan_phong);
    v_room_status := case when v_eligible then 'Sẵn sàng' else 'Chờ dọn phòng' end;
    v_note_suffix := '[Hủy: ' || v_reason || '. ' ||
      case when v_eligible then 'Đủ điều kiện hoàn cọc' else 'Không hoàn cọc (< 48h)' end || ']';
    perform public._insert_history(p_ma_don, p_nguoi_thuc_hien,
      'Hủy đơn: ' || v_reason || '. ' ||
      case when v_eligible then 'Đủ điều kiện hoàn cọc (>= 48h)' else 'Không hoàn cọc (< 48h)' end || '.');
  end if;

  update public.don_dat_phong
     set trang_thai_don = 'Đã hủy',
         ly_do_huy = v_reason,
         thoi_gian_huy = v_now,
         yeu_cau_dac_biet = coalesce(yeu_cau_dac_biet, '') || ' ' || v_note_suffix,
         updated_at = v_now
   where ma_don = p_ma_don
   returning * into v_b;

  update public.phong set trang_thai_phong = v_room_status, updated_at = v_now
   where ma_phong = v_b.ma_phong;

  return jsonb_build_object('booking', to_jsonb(v_b), 'eligible_for_refund', v_eligible);
end;
$$ language plpgsql;

create or replace function public.process_refund(
  p_ma_don text,
  p_ma_nd text,
  p_ma_giao_dich text default null,
  p_ghi_chu text default null
) returns jsonb as $$
declare
  v_b record;
  v_receipt record;
  v_now timestamptz := now();
begin
  select * into v_b from public.don_dat_phong where ma_don = p_ma_don for update;
  if not found then raise exception 'NOT_FOUND:Không tìm thấy đơn đặt phòng.'; end if;
  if v_b.trang_thai_don <> 'Đã hủy' then
    raise exception 'INVALID:Chỉ có thể xử lý hoàn cọc cho đơn ở trạng thái Đã hủy.';
  end if;
  if v_b.trang_thai_thanh_toan = 'Đã hoàn tiền' then
    raise exception 'INVALID:Đơn này đã được lập phiếu hoàn cọc trước đó!';
  end if;
  if v_b.da_thu <= 0 then
    raise exception 'INVALID:Đơn chưa có khoản tiền cọc nào được ghi nhận.';
  end if;
  -- Chính sách 48h (khớp isEligibleForRefund48Hours + nút Hoàn cọc phía UI).
  if not public._eligible_refund_48h(v_b.ngay_nhan_phong) then
    raise exception 'INVALID:Đơn không đủ điều kiện hoàn cọc (hủy dưới 48 giờ trước 14:00 ngày check-in).';
  end if;

  insert into public.phieu_thanh_toan (
    ma_phieu, ma_don, loai_phieu, so_tien, phuong_thuc, ma_giao_dich_ngan_hang,
    trang_thai_thanh_toan, ngay_lap, nguoi_lap, ghi_chu)
  values (
    public._next_ma_phieu(), p_ma_don, 'Hoàn cọc', v_b.da_thu, 'VietQR', p_ma_giao_dich,
    'Đã hoàn tiền', v_now, p_ma_nd,
    coalesce(nullif(trim(coalesce(p_ghi_chu, '')), ''), 'Hoàn cọc theo chính sách hủy trước >= 48h'))
  returning * into v_receipt;

  update public.don_dat_phong
     set trang_thai_thanh_toan = 'Đã hoàn tiền', updated_at = v_now
   where ma_don = p_ma_don
   returning * into v_b;

  return jsonb_build_object('booking', to_jsonb(v_b), 'receipt', to_jsonb(v_receipt));
end;
$$ language plpgsql;

-- PostgREST (service_role) cần quyền gọi RPC; helper chỉ dùng nội bộ trong cùng transaction.
grant execute on function public.create_booking(text, text, jsonb, text, date, date, integer, text, text, numeric, text, text) to service_role;
grant execute on function public.confirm_deposit(text, text, text, bigint, text, text) to service_role;
grant execute on function public.check_in_booking(text, boolean) to service_role;
grant execute on function public.check_out_booking(text, text, text, text, boolean, bigint, text) to service_role;
grant execute on function public.cancel_booking(text, text, text) to service_role;
grant execute on function public.process_refund(text, text, text, text) to service_role;
grant execute on function public.add_service_to_booking(text, text, integer, text) to service_role;
grant execute on function public.update_service_item_quantity(text, integer) to service_role;
grant execute on function public.update_service_item_status(text, text) to service_role;
grant execute on function public.cancel_service_item(text, text, text) to service_role;

commit;
