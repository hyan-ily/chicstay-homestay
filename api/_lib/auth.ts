import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import { sendJson, type ApiRequest } from './server.js';

export const SESSION_COOKIE = 'chicstay_session';
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 ngay

export interface SessionUser {
  MaND: string;
  HoTen: string;
  Email: string;
  VaiTro: string;
}

interface SessionPayload extends SessionUser {
  exp: number;
}

function getJwtSecret(): string | null {
  return process.env.AUTH_JWT_SECRET || null;
}

function b64url(buf: Buffer): string {
  return buf.toString('base64url');
}

function sign(payloadB64: string, secret: string): string {
  return b64url(createHmac('sha256', secret).update(payloadB64).digest());
}

export function createSessionToken(user: SessionUser, secret: string): string {
  const payload: SessionPayload = {
    ...user,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
  };
  const payloadB64 = b64url(Buffer.from(JSON.stringify(payload), 'utf-8'));
  return `${payloadB64}.${sign(payloadB64, secret)}`;
}

export function verifySessionToken(token: string, secret: string): SessionPayload | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payloadB64 = token.slice(0, dot);
  const signature = token.slice(dot + 1);
  const expected = sign(payloadB64, secret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf-8')) as SessionPayload;
    if (!payload.MaND || typeof payload.exp !== 'number') return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(req: ApiRequest): Record<string, string> {
  const header = req.headers['cookie'];
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function isSecureRequest(req: ApiRequest): boolean {
  const proto = req.headers['x-forwarded-proto'];
  return proto === 'https' || (Array.isArray(proto) && proto.includes('https'));
}

export function setSessionCookie(req: ApiRequest, res: ServerResponse, user: SessionUser, secret: string): void {
  const token = createSessionToken(user, secret);
  const secure = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`,
  );
}

export function clearSessionCookie(req: ApiRequest, res: ServerResponse): void {
  const secure = isSecureRequest(req) ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`,
  );
}

// Tra ve payload neu cookie hop le; nguoc lai da gui loi 401/503 va tra null.
export function requireSession(req: ApiRequest, res: ServerResponse): SessionPayload | null {
  const secret = getJwtSecret();
  if (!secret) {
    sendJson(res, 503, { error: 'Server chưa cấu hình AUTH_JWT_SECRET' });
    return null;
  }
  const token = parseCookies(req)[SESSION_COOKIE];
  const payload = token ? verifySessionToken(token, secret) : null;
  if (!payload) {
    sendJson(res, 401, { error: 'Chưa đăng nhập hoặc phiên đã hết hạn' });
    return null;
  }
  return payload;
}

// Verify mat khau theo format seed: scrypt$N$r$p$saltB64$hashB64
export function verifyPasswordScrypt(plain: string, stored: string): boolean {
  try {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = parseInt(parts[1], 10);
    const r = parseInt(parts[2], 10);
    const p = parseInt(parts[3], 10);
    if (!N || !r || !p) return false;
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = scryptSync(plain, salt, expected.length, { N, r, p });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
