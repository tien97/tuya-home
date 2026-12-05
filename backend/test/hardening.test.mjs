// Kiểm tra độ bền: header bảo mật, body quá lớn, token dị dạng, Tuya trả lỗi lạ, xin token song song
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { TuyaClient, gangSuffix } from "../src/tuya.js";

let tokenCalls = 0, mode = "ok";
async function fakeTuya(url) {
  const u = new URL(url);
  if (u.pathname === "/v1.0/token") {
    tokenCalls++;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ success: true, result: { access_token: "tok", expire_time: 7200 } }));
  }
  if (mode === "html") return new Response("<html>502 Bad Gateway</html>", { status: 502 });
  if (mode === "network") throw new TypeError("fetch failed");
  return new Response(JSON.stringify({ success: true, result: [{ code: "switch_1", value: true }] }));
}
const env = {
  APP_PASSWORD: "pw", SESSION_SECRET: "s".repeat(40), ALLOWED_ORIGINS: "https://ok.example",
  TUYA_ACCESS_ID: "hid", TUYA_ACCESS_SECRET: "hsec", TUYA_REGION: "sg", __fetch: fakeTuya,
};
const req = (path, init = {}) => worker.fetch(new Request("https://w" + path, init), env);

// 1. Header bảo mật + CORS chỉ cho origin hợp lệ
let r = await req("/api/me", { headers: { Origin: "https://evil.example" } });
assert.equal(r.status, 401);
assert.equal(r.headers.get("Cache-Control"), "no-store");
assert.equal(r.headers.get("X-Content-Type-Options"), "nosniff");
assert.equal(r.headers.get("Access-Control-Allow-Origin"), null, "origin lạ không được CORS");
r = await req("/api/me", { headers: { Origin: "https://ok.example" } });
assert.equal(r.headers.get("Access-Control-Allow-Origin"), "https://ok.example");

// 2. Body quá lớn bị từ chối như sai mật khẩu, không làm sập
r = await req("/api/login", { method: "POST", body: JSON.stringify({ password: "x".repeat(5000) }) });
assert.equal(r.status, 401);
r = await req("/api/login", { method: "POST", body: "null" });
assert.equal(r.status, 401);
r = await req("/api/login", { method: "POST", body: JSON.stringify({ password: "pw" }) });
const { token } = await r.json();
const auth = (t) => ({ headers: { Authorization: "Bearer " + t } });

// 3. Token dị dạng
for (const bad of [token + ".x", "." + token.split(".")[1], token.split(".")[0] + ".", "a.b", "", token + "A"]) {
  assert.equal((await req("/api/me", auth(bad))).status, 401, "từ chối token: " + bad.slice(0, 20));
}
assert.equal((await req("/api/me", auth(token))).status, 200);

// 4. Lệnh sai kiểu bị chặn
const cmd = (body) => req("/api/devices/devabc123/commands", { method: "POST", ...auth(token), body });
assert.equal((await cmd(JSON.stringify({ code: ["switch_1"], value: true }))).status, 400, "code dạng mảng");
assert.equal((await cmd(JSON.stringify({ code: "countdown_1", value: true }))).status, 400);
assert.equal((await cmd(JSON.stringify({ code: "switch_1", value: "true" }))).status, 400);
assert.equal((await cmd("{bad json")).status, 400);

// 5. Tuya trả HTML / mất mạng -> lỗi dễ hiểu, mã 502
mode = "html";
r = await req("/api/devices", auth(token));
assert.equal(r.status, 502);
assert.match((await r.json()).error, /không hợp lệ \(HTTP 502\)/);
mode = "network";
r = await req("/api/devices", auth(token));
assert.equal(r.status, 502);
assert.match((await r.json()).error, /Không kết nối được Tuya/);
mode = "ok";

// 6. Nhiều yêu cầu cùng lúc chỉ xin token 1 lần
tokenCalls = 0;
const client = new TuyaClient(env, fakeTuya);
await Promise.all([client.getToken(true), client.getToken(true), client.getToken(true)]);
assert.equal(tokenCalls, 1, "xin token song song dùng chung 1 lần");

// 7. Hàm dùng chung
assert.equal(gangSuffix("switch_1"), "");
assert.equal(gangSuffix("switch_3"), " nút 3");
assert.equal(gangSuffix("switch_led"), "");

console.log("✓ Tất cả test độ bền / bảo mật đều qua");
