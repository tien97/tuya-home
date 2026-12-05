/**
 * Backend Nhà Thông Minh – Cloudflare Worker
 *
 *   POST /api/login   { password }  -> { token, expiresAt }
 *   GET  /api/me                     -> { ok: true, expiresAt }          (cần token)
 *   GET  /api/devices                -> [{ id, name, room, online, gangs }] (cần token)
 *   POST /api/devices/:id/commands   { code: "switch_1", value: true }   (cần token)
 *   GET  /api/devices/:id/logs?days=1..7&cursor=  -> { logs, nextCursor } (cần token)
 *
 * Bí mật (đặt bằng `npx wrangler secret put <TÊN>`, KHÔNG ghi vào code):
 *   APP_PASSWORD    – mật khẩu đăng nhập trang
 *   SESSION_SECRET  – chuỗi ngẫu nhiên dài để ký token. Đổi chuỗi này = đăng xuất mọi thiết bị.
 *   TUYA_ACCESS_ID, TUYA_ACCESS_SECRET – khoá của Cloud Project trên iot.tuya.com
 *
 * Biến thường (trong wrangler.toml):
 *   ALLOWED_ORIGINS – các địa chỉ giao diện được phép gọi, cách nhau bởi dấu phẩy
 *   SESSION_DAYS    – số ngày token còn hiệu lực
 */

import { TuyaClient, getDevicesForUi, toLogEntry, SWITCH_CODE } from "./tuya.js";

const enc = new TextEncoder();

/* ---------- Tiện ích ---------- */
function b64url(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(str) {
  const s = str.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(s + "===".slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
async function hmacKey(secret) {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}
async function sign(data, secret) {
  return new Uint8Array(await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(data)));
}

/* ---------- Token: base64url(payload).base64url(HMAC) ---------- */
async function createToken(env) {
  const days = Number(env.SESSION_DAYS) || 30;
  const exp = Date.now() + days * 86400_000;
  const payload = b64url(enc.encode(JSON.stringify({ exp })));
  const sig = b64url(await sign(payload, env.SESSION_SECRET));
  return { token: `${payload}.${sig}`, expiresAt: exp };
}
async function verifyToken(token, env) {
  if (!token || !token.includes(".")) return null;
  const [payload, sig] = token.split(".");
  try {
    const expected = await sign(payload, env.SESSION_SECRET);
    if (!timingSafeEqual(expected, b64urlDecode(sig))) return null;
    const data = JSON.parse(new TextDecoder().decode(b64urlDecode(payload)));
    return typeof data.exp === "number" && data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

/* ---------- HTTP ---------- */
function corsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const h = {
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
  if (allowed.includes(origin)) h["Access-Control-Allow-Origin"] = origin;
  return h;
}
function json(data, status, cors) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
  });
}
async function requireAuth(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  return verifyToken(token, env);
}

/* ---------- Xử lý ---------- */
async function handleLogin(request, env, cors) {
  // Giới hạn số lần thử theo IP (nếu đã cấu hình rate limit trong wrangler.toml)
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  if (env.LOGIN_LIMITER) {
    const { success } = await env.LOGIN_LIMITER.limit({ key: ip });
    if (!success) return json({ error: "Thử quá nhiều lần, vui lòng đợi 1 phút" }, 429, cors);
  }

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const password = typeof body.password === "string" ? body.password : "";

  const ok = timingSafeEqual(await sha256(password), await sha256(env.APP_PASSWORD));
  if (!ok) {
    await new Promise((r) => setTimeout(r, 800)); // làm chậm dò mật khẩu
    return json({ error: "Sai mật khẩu" }, 401, cors);
  }
  return json(await createToken(env), 200, cors);
}

export default {
  async fetch(request, env) {
    const cors = corsHeaders(request, env);
    const { pathname } = new URL(request.url);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    if (!env.APP_PASSWORD || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32) {
      return json({ error: "Máy chủ chưa cấu hình APP_PASSWORD / SESSION_SECRET (>= 32 ký tự)" }, 500, cors);
    }

    if (pathname === "/api/login" && request.method === "POST") {
      return handleLogin(request, env, cors);
    }

    // Từ đây trở xuống đều cần đăng nhập
    const session = await requireAuth(request, env);
    if (!session) return json({ error: "Chưa đăng nhập hoặc phiên đã hết hạn" }, 401, cors);

    if (pathname === "/api/me" && request.method === "GET") {
      return json({ ok: true, expiresAt: session.exp }, 200, cors);
    }

    if (pathname === "/api/devices" && request.method === "GET") {
      try {
        const client = new TuyaClient(env, env.__fetch);
        return json(await getDevicesForUi(client), 200, cors);
      } catch (e) {
        return json({ error: e.message }, 502, cors);
      }
    }

    const logs = pathname.match(/^\/api\/devices\/([A-Za-z0-9]{6,40})\/logs$/);
    if (logs && request.method === "GET") {
      const params = new URL(request.url).searchParams;
      const days = Math.min(7, Math.max(1, Number(params.get("days")) || 1));
      const cursor = (params.get("cursor") || "").slice(0, 200) || undefined;
      const endTime = Date.now();
      try {
        const client = new TuyaClient(env, env.__fetch);
        const r = await client.getLogs(logs[1], { startTime: endTime - days * 86400_000, endTime, cursor });
        const entries = (r.logs || []).map(toLogEntry).filter(Boolean).sort((a, b) => b.time - a.time);
        return json({ logs: entries, nextCursor: r.has_next ? r.next_row_key : null }, 200, cors);
      } catch (e) {
        return json({ error: e.message }, 502, cors);
      }
    }

    const cmd = pathname.match(/^\/api\/devices\/([A-Za-z0-9]{6,40})\/commands$/);
    if (cmd && request.method === "POST") {
      let body;
      try { body = await request.json(); } catch { body = {}; }
      // Chỉ cho phép bật/tắt công tắc, không cho gửi lệnh tuỳ ý tới thiết bị
      if (!SWITCH_CODE.test(body.code || "") || typeof body.value !== "boolean") {
        return json({ error: "Lệnh không hợp lệ" }, 400, cors);
      }
      try {
        const client = new TuyaClient(env, env.__fetch);
        await client.sendCommand(cmd[1], body.code, body.value);
        return json({ success: true }, 200, cors);
      } catch (e) {
        return json({ error: e.message }, 502, cors);
      }
    }

    return json({ error: "Không tìm thấy" }, 404, cors);
  },
};
