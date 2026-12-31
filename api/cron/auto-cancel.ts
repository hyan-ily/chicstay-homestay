import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type CronRequest = IncomingMessage & { body?: unknown; headers: IncomingMessage['headers'] };

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function secretMatches(provided: string, expected: string): boolean {
  // HMAC both sides so timingSafeEqual always compares equal-length buffers.
  const a = createHmac('sha256', 'chicstay').update(provided).digest();
  const b = createHmac('sha256', 'chicstay').update(expected).digest();
  return timingSafeEqual(a, b);
}

function isAuthorized(req: CronRequest, cronSecret: string): boolean {
  const authorization = req.headers['authorization'];
  const bearer = typeof authorization === 'string' && authorization.startsWith('Bearer ')
    ? authorization.slice('Bearer '.length).trim()
    : '';
  const headerSecret = req.headers['x-cron-secret'];
  const provided = bearer || (typeof headerSecret === 'string' ? headerSecret : '');
  return provided.length > 0 && secretMatches(provided, cronSecret);
}

// Vercel Serverless Function: GET|POST /api/cron/auto-cancel
// Manual/back-up trigger only — the real 12h auto-cancel runs via pg_cron in
// Supabase (public.auto_cancel_overdue_bookings, every 10 minutes; see
// supabase/migrations/0001_init_schema.sql). No background timer and no
// local JSON store. This endpoint is protected by CRON_SECRET (Vercel Cron sends it as
// `Authorization: Bearer $CRON_SECRET` automatically).
export default async function handler(req: CronRequest, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return sendJson(res, 405, { success: false, error: 'Method not allowed' });
  }

  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) {
    return sendJson(res, 503, { success: false, error: 'Server chưa cấu hình CRON_SECRET' });
  }
  if (!isAuthorized(req, cronSecret)) {
    return sendJson(res, 401, { success: false, error: 'Unauthorized' });
  }

  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    return sendJson(res, 500, {
      success: false,
      error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY',
    });
  }

  try {
    // PostgREST RPC -> SELECT * FROM auto_cancel_overdue_bookings()
    // (service_role bypasses RLS; the function updates don_dat_phong,
    // lich_su_thay_doi_don and phong exactly like the pg_cron job).
    // SUPABASE_URL co the da chua san hau to /rest/v1 -> chuan hoa truoc khi gan them
    const rpcBase = supabaseUrl.replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
    const rpcRes = await fetch(`${rpcBase}/rest/v1/rpc/auto_cancel_overdue_bookings`, {
      method: 'POST',
      headers: {
        apikey: serviceRoleKey,
        Authorization: `Bearer ${serviceRoleKey}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });

    if (!rpcRes.ok) {
      const detail = await rpcRes.text();
      return sendJson(res, 502, {
        success: false,
        error: `Supabase RPC auto_cancel_overdue_bookings lỗi HTTP ${rpcRes.status}: ${detail.slice(0, 500)}`,
      });
    }

    const data: unknown = await rpcRes.json().catch(() => []);
    const row = (Array.isArray(data) ? data[0] : data) as
      | { canceled_bookings?: string[]; released_rooms?: string[] }
      | undefined;
    const canceledBookings = row?.canceled_bookings ?? [];
    const releasedRooms = row?.released_rooms ?? [];
    const now = new Date();

    return sendJson(res, 200, {
      success: true,
      timezone: 'Asia/Ho_Chi_Minh',
      timestamp: now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
      isoTimestamp: now.toISOString(),
      overdueCount: canceledBookings.length,
      canceledBookings,
      releasedRooms,
      message:
        canceledBookings.length > 0
          ? `Đã tự động hủy ${canceledBookings.length} đơn (${canceledBookings.join(', ')}) do quá hạn xác nhận tiền cọc 12 giờ. Đã giải phóng các phòng: ${releasedRooms.join(', ') || 'N/A'}.`
          : 'Tất cả các đơn chờ đặt cọc đều trong thời hạn 12 giờ hợp lệ. Không có đơn nào bị quá hạn.',
    });
  } catch (err: any) {
    return sendJson(res, 500, { success: false, error: err?.message || 'Lỗi không xác định' });
  }
}
