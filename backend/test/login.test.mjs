import assert from "node:assert/strict";
import worker from "../src/index.js";

const env = {
  APP_PASSWORD: "mat-khau-thu",
  SESSION_SECRET: "x".repeat(40),
  ALLOWED_ORIGINS: "https://tien97.github.io",
  SESSION_DAYS: "30",
};
const ORIGIN = "https://tien97.github.io";
const call = (path, init = {}, e = env) =>
  worker.fetch(new Request("https://w.test" + path, { ...init, headers: { Origin: ORIGIN, ...(init.headers || {}) } }), e);
const login = (password, e) =>
  call("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) }, e);

let r = await login("sai");
assert.equal(r.status, 401, "sai mật khẩu -> 401");

r = await login("mat-khau-thu");
assert.equal(r.status, 200);
assert.equal(r.headers.get("Access-Control-Allow-Origin"), ORIGIN);
const { token, expiresAt } = await r.json();
assert.ok(token && expiresAt > Date.now());

r = await call("/api/me", { headers: { Authorization: "Bearer " + token } });
assert.equal(r.status, 200, "token đúng -> 200");

r = await call("/api/me");
assert.equal(r.status, 401, "không token -> 401");

const [p, s] = token.split(".");
r = await call("/api/me", { headers: { Authorization: `Bearer ${p}.${s.slice(0, -2)}AA` } });
assert.equal(r.status, 401, "chữ ký bị sửa -> 401");

r = await call("/api/me", { headers: { Authorization: "Bearer " + token } }, { ...env, SESSION_SECRET: "y".repeat(40) });
assert.equal(r.status, 401, "đổi SESSION_SECRET -> token cũ vô hiệu");

r = await login("mat-khau-thu", { ...env, SESSION_DAYS: "-1" });
const expired = (await r.json()).token;
r = await call("/api/me", { headers: { Authorization: "Bearer " + expired } });
assert.equal(r.status, 401, "token hết hạn -> 401");

r = await worker.fetch(new Request("https://w.test/api/login", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }), env);
assert.equal(r.headers.get("Access-Control-Allow-Origin"), null, "origin lạ không được CORS");

r = await login("mat-khau-thu", { ...env, SESSION_SECRET: "ngan" });
assert.equal(r.status, 500, "secret quá ngắn -> từ chối chạy");

let n = 0;
const limited = { ...env, LOGIN_LIMITER: { limit: async () => ({ success: ++n <= 5 }) } };
for (let i = 0; i < 5; i++) await login("sai", limited);
r = await login("mat-khau-thu", limited);
assert.equal(r.status, 429, "quá 5 lần/phút -> 429");

console.log("✓ Tất cả test đăng nhập đều qua");
