# Chicstay — Quản lý homestay

SPA quản lý đặt phòng (React + Vite + Tailwind), backend **Vercel Serverless** (`api/*.ts`) trên **Supabase PostgreSQL**. Chi tiết kiến trúc & quy tắc nghiệp vụ xem `AGENTS.md` / `MIGRATION_PLAN.md`.

## Chạy local

```bash
npm install
cp .env.example .env.local   # điền khóa Supabase + AUTH_JWT_SECRET (xem mục Env)
npm run dev                  # http://localhost:3000 (shim server.ts gắn api/*.ts + Vite)
```

Đăng nhập: `minh.quanly@chicstay.com` / `1234567`.

Kiểm chứng trước khi bàn giao: `npm run lint && npm run build` (trên Windows PowerShell cũ chạy hai lệnh riêng).

## Database (Supabase)

Chạy lần lượt trên SQL Editor, sau đó mới chạy app:

1. `supabase/migrations/0001_init_schema.sql` — schema + seed cấu trúc + pg_cron tự hủy đơn quá 12h.
2. `supabase/migrations/0002_booking_rpcs.sql` — RPC nguyên tử cho nghiệp vụ đơn.
3. `supabase/seed.sql` — dữ liệu mẫu (sinh lại bằng `npx tsx scripts/seed-supabase.ts` nếu sửa `src/data/initialData.ts`).

## Deploy Vercel

```bash
npm run build   # hoặc để Vercel tự build (framework: Vite, output: dist/)
```

Đặt các biến ở mục Env bên dưới trong Vercel Project Settings. `vercel.json` đã có rewrite SPA (`/api/*` được loại trừ) và cron hằng ngày gọi `/api/cron/auto-cancel` (lớp đệm; scheduler chính là pg_cron trong DB).

## Biến môi trường

| Biến | Phạm vi | Ghi chú |
|---|---|---|
| `SUPABASE_URL` | Server | URL project Supabase (không hậu tố `/rest/v1` cũng được) |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only | Bypass RLS; tuyệt đối không để ở frontend |
| `AUTH_JWT_SECRET` | Server-only | Ký cookie đăng nhập tự chế |
| `CRON_SECRET` | Server-only | Bảo vệ endpoint cron thủ công |
| `GEMINI_API_KEY` | Server-only | Tùy chọn — thiếu thì chatbot dùng fallback keyword, vẫn chạy |
| `VITE_DATA_SOURCE` | Build-time | Mặc định `supabase`; chỉ đặt `local` khi muốn chạy offline bằng localStorage/seed |

`DATABASE_URL` không còn được code sử dụng (mọi truy cập DB qua PostgREST/RPC) nên không cần đặt.

## Luồng chính

Đăng nhập (cookie httpOnly) → bootstrap nạp dữ liệu → tạo đơn → xác nhận cọc (30%, hạn 12h, quá hạn tự hủy) → check-in (phụ thu D008 nếu đến sớm) → dịch vụ phát sinh → check-out (D009 nếu muộn, phiếu tất toán + hóa đơn) hoặc hủy (hoàn 100% nếu trước 14:00 ngày check-in ≥48h). In hóa đơn mở trực tiếp từ trình duyệt.
