// Kiểm tra lưu nhật ký vào D1, dùng SQLite của Node giả làm D1
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";

/* D1 giả: đủ các hàm prepare/bind/run/all/first/batch mà code dùng */
function fakeD1() {
  const sql = new DatabaseSync(":memory:");
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    async run() { const r = sql.prepare(q).run(...args); return { meta: { changes: r.changes } }; },
    async all() { return { results: sql.prepare(q).all(...args).map((r) => ({ ...r })) }; },
    async first() { const r = sql.prepare(q).get(...args); return r ? { ...r } : null; },
  });
  return { prepare: (q) => stmt(q), async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; }, sql };
}

const NOW = Date.now(), H = 3600_000;
// Tuya giả: mỗi thiết bị có vài sự kiện, có 2 trang
let tuyaLogs = {
  pumpabc123: [
    { event_id: 7, event_time: NOW - 2 * H, event_from: "1", code: "switch_1", value: "true" },
    { event_id: 2, event_time: NOW - 3 * H },
    { event_id: 1, event_time: NOW - 3 * H + 60_000 },
    { event_id: 7, event_time: NOW - 30 * H, event_from: "3", code: "switch_1", value: "false" },
  ],
};
const logCalls = [];
async function fakeTuya(url, init = {}) {
  const u = new URL(url);
  const ok = (result) => new Response(JSON.stringify({ success: true, result }));
  if (u.pathname === "/v1.0/token") return ok({ access_token: "tok", expire_time: 7200 });
  if (u.pathname === "/v1.0/iot-01/associated-users/devices")
    return ok({ has_more: false, devices: [{ id: "pumpabc123", name: "Máy bơm", online: true, status: [{ code: "switch_1", value: true }] }] });
  const m = u.pathname.match(/^\/v1.0\/devices\/(\w+)\/logs$/);
  if (m) {
    const q = u.searchParams;
    logCalls.push({ start: Number(q.get("start_time")), cursor: q.get("start_row_key") });
    const all = (tuyaLogs[m[1]] || []).filter((l) => l.event_time >= Number(q.get("start_time")));
    if (!q.get("start_row_key")) return ok({ logs: all.slice(0, 2), has_next: all.length > 2, next_row_key: "p2" });
    return ok({ logs: all.slice(2), has_next: false });
  }
  const c = u.pathname.match(/^\/v1.0\/iot-03\/devices\/(\w+)\/commands$/);
  if (c) {
    if (c[1] === "deadabc123") return new Response(JSON.stringify({ success: false, code: 2001, msg: "device is offline" }));
    return ok(true);
  }
  return new Response(JSON.stringify({ success: false, code: 1108, msg: "uri path invalid " + u.pathname }));
}

const DB = fakeD1();
const env = {
  APP_PASSWORD: "pw", SESSION_SECRET: "s".repeat(40), ALLOWED_ORIGINS: "",
  TUYA_ACCESS_ID: "id", TUYA_ACCESS_SECRET: "sec", TUYA_REGION: "sg", __fetch: fakeTuya, DB,
};
const login = await worker.fetch(new Request("https://w/api/login", { method: "POST", body: JSON.stringify({ password: "pw" }) }), env);
const token = (await login.json()).token;
const call = (path, init = {}) => worker.fetch(new Request("https://w" + path, {
  ...init, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } }), env);
const count = () => DB.sql.prepare("SELECT COUNT(*) n FROM device_logs").get().n;

// 1. Cron đồng bộ: lấy đủ 2 trang, lưu 4 sự kiện
await worker.scheduled({}, env, {});
assert.equal(count(), 4, "cron lưu đủ 4 sự kiện");
assert.equal(logCalls.length, 2, "đọc cả 2 trang");

// 2. Chạy lại: không trùng lặp, chỉ lấy từ lần đồng bộ trước (chồng 1 giờ)
await worker.scheduled({}, env, {});
assert.equal(count(), 4, "không lưu trùng");
assert.ok(logCalls[2].start >= NOW - 2 * H - H - 1000, "lần sau chỉ hỏi từ mốc mới nhất - 1 giờ");

// 3. Tuya xoá sự kiện cũ (sau 7 ngày) -> D1 vẫn còn
DB.sql.exec("UPDATE sync_state SET synced_at = synced_at - 60000"); // lần đồng bộ trước đã cách 1 phút
tuyaLogs.pumpabc123 = [{ event_id: 7, event_time: NOW - 60_000, event_from: "4", code: "switch_1", value: "false" }];
let r = await call("/api/devices/pumpabc123/logs?days=0");
let body = await r.json();
assert.equal(body.stored, true);
assert.deepEqual(body.logs.map((l) => l.text), ["Tắt", "Bật", "Kết nối lại", "Mất kết nối", "Tắt"],
  "mở nhật ký: đồng bộ cái mới + giữ cái cũ, mới nhất trước");
assert.equal(body.logs[0].source, "Trang web này");
assert.equal(body.logs[1].on, true);

// 3b. Mở lại ngay: không gọi Tuya lần nữa (giãn nhịp 15 giây)
const before = logCalls.length;
await call("/api/devices/pumpabc123/logs?days=0");
assert.equal(logCalls.length, before, "mở nhật ký liên tục không gọi Tuya dồn dập");

// 4. Lọc theo số ngày
r = await call("/api/devices/pumpabc123/logs?days=1");
assert.equal((await r.json()).logs.length, 4, "1 ngày: bỏ sự kiện 30 giờ trước");

// 5. Ghi lệnh từ web, cả khi lỗi
await call("/api/devices/pumpabc123/commands", { method: "POST", body: JSON.stringify({ code: "switch_1", value: true }) });
r = await call("/api/devices/deadabc123/commands", { method: "POST", body: JSON.stringify({ code: "switch_1", value: false }) });
assert.equal(r.status, 502);
const rows = DB.sql.prepare("SELECT device_id, kind, text FROM device_logs WHERE event_id = 100 ORDER BY id").all().map((x) => ({ ...x }));
assert.deepEqual(rows, [
  { device_id: "pumpabc123", kind: "command", text: "Gửi lệnh bật" },
  { device_id: "deadabc123", kind: "error", text: "Lệnh tắt từ trang web thất bại: Lỗi Tuya (2001): device is offline" },
]);

// 6. Phân trang trong D1
const ins = DB.sql.prepare("INSERT INTO device_logs (device_id, event_time, event_id, code, value, kind, text, created_at) VALUES ('manyabc123', ?, 1, '', ?, 'online', 'Kết nối lại', 0)");
for (let i = 0; i < 250; i++) ins.run(NOW - i * 1000 - (i % 3 === 0 ? 0 : 1), String(i));
let seen = 0, cursor = "", pages = 0;
do {
  r = await call("/api/devices/manyabc123/logs?days=0" + (cursor ? "&cursor=" + cursor : ""));
  body = await r.json(); seen += body.logs.length; cursor = body.nextCursor; pages++;
} while (cursor);
assert.equal(seen, 250, "phân trang đủ 250 dòng, không trùng không sót");
assert.equal(pages, 3);

console.log("✓ Tất cả test lưu nhật ký D1 đều qua");
