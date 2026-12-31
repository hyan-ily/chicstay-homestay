import type { IncomingMessage, ServerResponse } from 'node:http';

export type ApiRequest = IncomingMessage & { body?: unknown; query?: Record<string, string | string[]> };
export type Row = Record<string, any>;

export function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export function parseJsonBody(req: ApiRequest): Record<string, any> {
  const raw: unknown = req.body;
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw || '{}');
    } catch {
      return {};
    }
  }
  return (raw as Record<string, any>) || {};
}

export interface SupabaseConfig {
  base: string;
  key: string;
}

export function getSupabaseConfig(): SupabaseConfig | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  // SUPABASE_URL co the da chua san hau to /rest/v1 -> chuan hoa de tranh lap path.
  const base = url.replace(/\/+$/, '').replace(/\/rest\/v1$/, '');
  return { base, key };
}

export function sbFetch(cfg: SupabaseConfig, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${cfg.base}${path}`, {
    ...init,
    headers: {
      apikey: cfg.key,
      Authorization: `Bearer ${cfg.key}`,
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

// Doc toan bo bang qua PostgREST (phan trang 1000 dong/trang).
export async function sbFetchAll(
  cfg: SupabaseConfig,
  table: string,
  select: string,
  order: string,
): Promise<Row[]> {
  const rows: Row[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const qs = new URLSearchParams({ select, order, limit: String(pageSize), offset: String(offset) });
    const res = await sbFetch(cfg, `/rest/v1/${table}?${qs.toString()}`);
    if (!res.ok) {
      const detail = await res.text();
      throw new Error(`Supabase ${res.status} khi đọc bảng ${table}: ${detail.slice(0, 300)}`);
    }
    const page = (await res.json()) as Row[];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

export async function sbFetchOne(
  cfg: SupabaseConfig,
  table: string,
  select: string,
  filterColumn: string,
  filterValue: string,
): Promise<Row | null> {
  const qs = new URLSearchParams({ select, limit: '1' });
  qs.set(filterColumn, `eq.${filterValue}`);
  const res = await sbFetch(cfg, `/rest/v1/${table}?${qs.toString()}`);
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Supabase ${res.status} khi đọc bảng ${table}: ${detail.slice(0, 300)}`);
  }
  const rows = (await res.json()) as Row[];
  return rows[0] ?? null;
}

// Map loi PostgREST sang response gon gang (khong bao gio tra thong tin nhay cam).
export async function sendSbError(res: ServerResponse, sbRes: Response, context: string): Promise<void> {
  const text = await sbRes.text();
  let code = '';
  let message = text.slice(0, 300);
  try {
    const parsed = JSON.parse(text);
    code = String(parsed.code || '');
    message = String(parsed.message || message);
  } catch {}
  if (code === '23505') {
    return sendJson(res, 409, { error: `${context}: dữ liệu đã tồn tại (trùng khóa duy nhất).` });
  }
  if (code === '23503') {
    return sendJson(res, 409, {
      error: `${context}: bản ghi đang được tham chiếu bởi dữ liệu khác nên không thể xóa/sửa.`,
    });
  }
  if (code === '23514') {
    return sendJson(res, 400, { error: `${context}: dữ liệu không hợp lệ (${message}).` });
  }
  const status = [400, 401, 403, 404, 409].includes(sbRes.status) ? sbRes.status : 502;
  return sendJson(res, status, { error: `${context}: Supabase lỗi HTTP ${sbRes.status} (${message}).` });
}
