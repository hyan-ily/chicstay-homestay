import { requireSession } from './_lib/auth.js';
import {
  getSupabaseConfig,
  parseJsonBody,
  sbFetch,
  sendJson,
  sendSbError,
  type ApiRequest,
} from './_lib/server.js';
import type { ServerResponse } from 'node:http';

// PUT/PATCH /api/bank-config { bankName, accountNo, accountName, bankCode }
// Ghi len cau_hinh singleton id=1 (upsert). Bat buoc dang nhap.
export default async function handler(req: ApiRequest, res: ServerResponse) {
  if (req.method !== 'PUT' && req.method !== 'PATCH') {
    return sendJson(res, 405, { error: 'Method not allowed' });
  }
  if (!requireSession(req, res)) return;

  const cfg = getSupabaseConfig();
  if (!cfg) {
    return sendJson(res, 503, { error: 'Server chưa cấu hình SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY' });
  }

  const body = parseJsonBody(req);
  const bankName = String(body.bankName ?? '').trim();
  const accountNo = String(body.accountNo ?? '').trim();
  const accountName = String(body.accountName ?? '').trim();
  const bankCode = String(body.bankCode ?? '').trim();
  if (!bankName || !accountNo || !accountName || !bankCode) {
    return sendJson(res, 400, { error: 'Cấu hình ngân hàng phải đủ Tên ngân hàng, Số tài khoản, Chủ tài khoản và Mã ngân hàng.' });
  }

  try {
    const sbRes = await sbFetch(cfg, '/rest/v1/cau_hinh?on_conflict=id', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Prefer: 'resolution=merge-duplicates,return=representation',
      },
      body: JSON.stringify({
        id: 1,
        bank_name: bankName,
        account_no: accountNo,
        account_name: accountName,
        bank_code: bankCode,
      }),
    });
    if (!sbRes.ok) {
      return sendSbError(res, sbRes, 'Lưu cấu hình ngân hàng');
    }
    const rows = (await sbRes.json()) as any[];
    const row = rows[0] || {};
    return sendJson(res, 200, {
      bankConfig: {
        bankName: row.bank_name ?? bankName,
        accountNo: row.account_no ?? accountNo,
        accountName: row.account_name ?? accountName,
        bankCode: row.bank_code ?? bankCode,
      },
    });
  } catch (err: any) {
    return sendJson(res, 502, { error: err?.message || 'Lỗi máy chủ khi lưu cấu hình ngân hàng' });
  }
}
