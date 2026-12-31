# Chicstay — agent notes

Vietnamese homestay-management SPA (React 19 + Vite + Tailwind v4). Production runs on **Vercel** (static frontend + Serverless `api/*.ts`) against **Supabase Postgres** (snake_case, RLS deny-all, server dùng `service_role`). Migration hoàn tất GĐ 4 (`MIGRATION_PLAN.md`); `server.ts` giờ chỉ là shim dev local.

## Commands

- `npm install` rồi `npm run dev` — dev local: `tsx server.ts` gắn `api/*.ts` + Vite middleware (port `PORT`, mặc định 3000). Chạy `vite` một mình sẽ vỡ `/api/*`. Không cần Vercel CLI, nhưng `.env.local` phải có `SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY`/`AUTH_JWT_SECRET` thì API mới hoạt động.
- `npm run build` — frontend → `dist/`. `npm run lint` = `tsc --noEmit` (không ESLint/test suite; tsconfig non-strict). Trước khi bàn giao luôn chạy cả hai.
- `npm start` — chỉ để xem thử bản build ở máy nhà (`tsx server.ts` nhánh production); trên Vercel không dùng.

## Kiến trúc

- `index.html` → `src/main.tsx` → `src/App.tsx`. Không router: `App.tsx` đổi tab qua `Sidebar` và gate bằng `currentUser` (null → `LoginView`).
- `src/context/HomestayContext.tsx` là tầng nghiệp vụ phía client (giữ nguyên PascalCase interface cho Views/Modals). Nguồn dữ liệu theo cờ `VITE_DATA_SOURCE`: **mặc định `supabase`** từ GĐ 4; chỉ khai báo tường minh `=local` mới dùng localStorage/seed. Ở chế độ supabase: bootstrap qua `GET /api/bootstrap` sau đăng nhập (cookie), lỗi thì **fallback về state local** đã khởi tạo — app không trắng màn hình. Các `useEffect` ghi `localStorage` (prefix `chicstay_seed2025_`) vẫn còn làm fallback này; muốn cắt hẳn thì phải sửa cả đường fallback.
- Ghi nghiệp vụ ở chế độ supabase: chữ ký hàm context vẫn đồng bộ, state local cập nhật ngay, RPC chạy nền rồi đối soát lại theo dữ liệu DB trả về (kiểu 3b-1). Lỗi RPC hiện toast, không lặng lẽ lệch dữ liệu. `updateBooking`/`noShowBooking`/`cleanRoom` chưa qua RPC, vẫn local ở cả hai chế độ.
- Domain model: `src/types.ts`; seed gốc `src/data/initialData.ts` (chỉ còn là nguồn cho `scripts/seed-supabase.ts` sinh `supabase/seed.sql` và fallback local). UI dùng tiếng Việt + literal trạng thái có dấu (`'Chờ đặt cọc'`, `'Sẵn sàng'`...) — đổi chữ là vỡ so sánh khắp nơi.
- Tailwind v4 CSS-first (`src/index.css`, không config file). Alias `@/*` trỏ **gốc repo**. Không đụng block `server.hmr`/`watch` trong `vite.config.ts`.

## Serverless `api/*` (đều bắt buộc cookie trừ cron)

- `_lib/auth.ts`: cookie httpOnly ký HMAC (`chicstay_session`, 7 ngày), mật khẩu hash scrypt trong `nguoi_dung.mat_khau_hash`. `_lib/server.ts`: gọi PostgREST bằng service_role.
- `auth/login|me|logout` — đăng nhập tự chế (chưa dùng Supabase Auth). `bootstrap.ts` — đọc toàn bộ bảng, map snake_case → PascalCase (không bao giờ trả `mat_khau_hash`).
- `bank-config.ts`, `services.ts`, `customers.ts` — CRUD từng bảng qua PostgREST.
- `bookings.ts` — `POST {action}` → RPC nguyên tử trong `supabase/migrations/0002_booking_rpcs.sql`: create (khách mới + đơn + giữ phòng + lịch sử), confirm-deposit, check-in (+D008), check-out (+D009 + phiếu + hóa đơn), cancel, refund, add/update-quantity/update-status/cancel service item. Mã `MaDon/MaPhieu/MaHoaDon/MaKH/MaChiTiet` do DB sinh dưới advisory lock. RPC mới phải khai báo trong file migration mới (đánh số tiếp theo) và `grant execute ... to service_role`.
- `chatbot.ts` — Gemini khi có `GEMINI_API_KEY`, không có thì fallback keyword (vẫn chạy). Prompt/fallback có nhắc lại quy tắc cọc/hoàn/phụ thu.
- `cron/auto-cancel.ts` — chỉ là nút bấm thủ công bảo vệ bằng `CRON_SECRET`, gọi RPC `auto_cancel_overdue_bookings()` (pg_cron mỗi 10 phút trong 0001 là chính; `vercel.json` cron hằng ngày chỉ là lớp đệm).
- In hóa đơn: client tự mở HTML từ `src/utils/printHelpers.ts` (popup/blob). Không còn print-session phía server. `DatabaseView`/`getRawSQL()` vẫn sinh SQL (dialect cũ kiểu SQL Server) từ state phía client — nợ kỹ thuật còn lại, không có endpoint `/api/database/sql`.

## Quy tắc nghiệp vụ — các bản sao phải khớp nhau

1. `src/utils/helpers.ts` (canonical phía client): cọc = 30% × tiền phòng, tròn nghìn; hạn cọc = tạo đơn + 12h; hoàn 100% khi hủy ≥48h trước 14:00 ngày check-in; check-in 14:00/check-out 12:00; trần dịch vụ theo mã; snapshot giá D008/D009 lấy từ bảng `dich_vu` (seed 150.000 ₫).
2. SQL: `0001` (`auto_cancel_overdue_bookings`) + `0002` (RPC bookings tính lại giá phòng theo `phong.gia_phong`, cọc 30% tròn nghìn, hạn 12h, hoàn 48h mốc 14:00 Asia/Ho_Chi_Minh, phí hủy dịch vụ 30%).
3. Text trong `api/chatbot.ts` (prompt + fallback) — chỉ để trả lời, không phải nguồn tính tiền.
4. `HomestayContext.tsx` chạy logic local trước khi gọi RPC (và là toàn bộ logic khi `VITE_DATA_SOURCE=local`), nên đổi chính sách phải sửa cả đây lẫn helpers.

Lưu ý lệch múi giờ: `isEligibleForRefund48Hours` dùng giờ máy trình duyệt, SQL dùng Asia/Ho_Chi_Minh — chỉ khác khi trình duyệt đặt ngoài múi VN.

## State/schema gotchas

- Supabase: `supabase/migrations/0001_init_schema.sql` (schema + pg_cron) → `0002_booking_rpcs.sql` (RPC). Chạy bằng tay trên SQL Editor theo đúng thứ tự; `seed.sql` sinh từ `initialData.ts`, sửa seed TS xong phải sinh lại và nạp lại DB.
- Đã bỏ `data/chicstay_backend_store.json` và toàn bộ backend Express cũ (chatbot/cron/print-session trùng lặp). `chicstay_database_sqlserver.sql` chỉ còn làm tham chiếu lịch sử.
- Trạng thái phòng là cột lưu trong `phong`, RPC tự chuyển (`Tạm giữ` → `Đã được đặt` → `Đang sử dụng` → `Chờ dọn phòng` → `Sẵn sàng`) cùng lịch sử `lich_su_thay_doi_don`.
- Đăng nhập seed: `minh.quanly@chicstay.com` / `1234567` (`ND001`, mật khẩu đã hash trong DB).
