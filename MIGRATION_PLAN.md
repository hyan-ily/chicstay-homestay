# Kế hoạch chuyển Chicstay sang PostgreSQL (Supabase) + Vercel Serverless

> Trạng thái: **đã chốt kế hoạch, đang thực hiện Giai đoạn 1**.
> Nguồn chuẩn dữ liệu: `src/types.ts` + `src/data/initialData.ts`
> (file `chicstay_database_sqlserver.sql` là T-SQL cũ cho SQL Server, lạc hậu so với `types.ts` — chỉ dùng làm tham chiếu).

## Quyết định đã chốt

1. **Xác thực (giai đoạn đầu):** giữ đăng nhập tự chế — server đối chiếu mật khẩu đã **hash** (scrypt/bcrypt), phát cookie httpOnly đã ký. Chưa dùng Supabase Auth.
2. **In hoá đơn:** bỏ `print_sessions` — in trực tiếp phía client bằng HTML/blob URL từ `printHelpers.ts`. Xoá endpoint `/api/invoice/print-session` và `/print/invoice/:id`.
3. **Auto-cancel:** dùng **pg_cron** trong Supabase (hàm SQL chạy mỗi 5–10 phút), không dựa vào Vercel Cron (gói Hobby chỉ 1 lần/ngày — không đủ cho hạn cọc 12h) và không dựa vào `setInterval` của Express.
4. **Kiến trúc dữ liệu:** frontend gọi qua `/api/*`; `service_role key`/`DATABASE_URL` chỉ tồn tại ở server. Postgres dùng **snake_case**, có lớp mapping ở tầng data-access để giữ nguyên interface PascalCase hiện tại (`Phong`, `DonDatPhong`...) cho các View.
5. **RLS:** bật RLS + deny-all trên mọi bảng ngay từ đầu (service_role bypass). Viết policy `authenticated` sau, khi chuyển Supabase Auth.

## 1. Bảng trên Supabase (sau migration `0001`)

| Bảng | Nguồn TS | Ghi chú |
|---|---|---|
| `phong` | `Phong` | PK `ma_phong`, tiền `bigint`, CHECK trạng thái phòng |
| `nguoi_dung` | `NguoiDung` | `email UNIQUE`, `mat_khau_hash` (không lưu plaintext) |
| `khach_hang` | `KhachHang` | email/CCCD nullable; CHECK lỏng vì seed có email tiếng Việt có dấu |
| `dich_vu` | `DichVu` | PK `ma_dv` |
| `don_dat_phong` | `DonDatPhong` | FK → người dùng/khách/phòng; FK tự tham chiếu `ma_don_goc/tai_tao`; đủ cột tier, huỷ đơn, trạng thái thanh toán |
| `lich_su_thay_doi_don` | `LichSuThayDoiDon[]` | Tách khỏi JSON array trong booking |
| `chi_tiet_dich_vu` | `ChiTietDichVu` | PK `ma_chi_tiet` (gộp `id`+`MaChiTiet` đang trùng); giữ snapshot tên/đơn giá |
| `phieu_thanh_toan` | `PhieuThanhToan` | FK → đơn + người lập |
| `hoa_don` | `HoaDon` | `UNIQUE (ma_don)`, kèm cột tier |
| `cau_hinh` | `BankConfig` | Singleton `id = 1` (cấu hình VietQR) |

Hàm `auto_cancel_overdue_bookings()` + lịch pg_cron nằm trong migration.

## 2. Chuyển `server.ts` → Vercel Serverless (`api/*.ts`)

| Hiện tại | Mới | Thay đổi chính |
|---|---|---|
| `POST /api/chatbot` | `api/chatbot.ts` | Khởi tạo Gemini trong handler; giữ fallback keyword khi không có `GEMINI_API_KEY` |
| `GET\|POST /api/cron/auto-cancel`, `/api/bookings/auto-cancel-overdue` | pg_cron trong DB (chính), endpoint giữ làm nút bấm thủ công có `CRON_SECRET` | Bỏ `fs` + `data/chicstay_backend_store.json`, bỏ `setInterval` 60s |
| `POST /api/invoice/print-session`, `GET /print/invoice/:id` | **Xoá** | Client tự mở HTML bằng blob URL |
| `GET /api/database/sql` | Bỏ hoặc phát file tĩnh bản Postgres | `DatabaseView` vốn tải từ `getRawSQL()` phía client |
| `GET /health*` | Bỏ | Vercel không cần |
| Express static + SPA fallback | `vercel.json` rewrites | Thêm rewrite `/` → `index.html`, loại trừ `/api/*` |

## 3. Biến môi trường

| Biến | Phạm vi |
|---|---|
| `DATABASE_URL` (pooler, port 6543) | Server-only |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | Server-only (tuỳ đường truy cập DB ở các giai đoạn sau) |
| `GEMINI_API_KEY` | Server-only, tuỳ chọn |
| `CRON_SECRET` | Server-only, bảo vệ endpoint cron thủ công |
| `AUTH_JWT_SECRET` | Server-only, ký cookie đăng nhập tự chế |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Chỉ khi chuyển sang Supabase Auth + RLS (giai đoạn muộn) |
| `PORT`, `DISABLE_HMR` | Chỉ dev local; Vercel tự quản lý port |

Local thống nhất dùng `.env.local` (Vite đọc `VITE_*`, `vercel dev` đọc cho `api/`).

## 4. Lộ trình theo giai đoạn

- **GĐ 0 — Đóng băng:** branch + `npm run lint && npm run build` làm mốc; xuất dữ liệu `localStorage` thật của trình duyệt đang dùng để đối chiếu khi seed (dữ liệu thật có thể lệch seed).
- **GĐ 1 — DB (đang làm):** migration Postgres + seed từ `initialData.ts`. Chưa đụng frontend/`localStorage`.
  - `supabase/migrations/0001_init_schema.sql`
  - `scripts/seed-supabase.ts` → sinh `supabase/seed.sql`
- **GĐ 2 — Serverless hoá `/api/*`:** chatbot + cron đọc/ghi DB, xoá print-session phía server, `vercel.json` rewrites. Frontend vẫn `localStorage` → app không thể sập vì giai đoạn này.
- **GĐ 3 — Thay tầng dữ liệu trong `HomestayContext`** sau cờ `VITE_DATA_SOURCE=local|supabase`:
  - 3a chỉ đọc: `GET /api/bootstrap`, lỗi → rơi về `localStorage`/seed.
  - 3b ghi theo thứ tự rủi ro tăng dần: cấu hình ngân hàng → dịch vụ → khách hàng → cụm đơn nguyên tử (tạo đơn, cọc, check-in/out gồm `D008/D009` + phiếu/h hoá đơn + trạng thái phòng, huỷ/hoàn cọc). Giữ nguyên chữ ký hàm context.
  - Đăng nhập: `POST /api/auth/login` + cookie httpOnly; `sessionStorage` chỉ còn là trạng thái hiển thị, khôi phục qua `/api/auth/me`.
- **GĐ 4 — Cắt bỏ:** lật cờ mặc định, xoá sync `localStorage`, xoá `data/chicstay_backend_store.json`, `getRawSQL()` chuyển sang Postgres. Quy tắc nghiệp vụ (cọc 30%, hạn 12h, hoàn 48h) chỉ còn 2 bản sao: `helpers.ts` + DB/server.

**Nghiệm thu mỗi giai đoạn:** lint+build xanh; luồng tạo đơn → cọc → check-in/out → hoá đơn → in; đơn quá 12h tự huỷ và trả phòng; chatbot chạy không cần key; mở bằng trình duyệt khác vẫn thấy cùng dữ liệu.
