// Kiểm tra phần Tuya với một "máy chủ Tuya giả": xác minh chữ ký độc lập bằng node:crypto
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import worker from "../src/index.js";

const ID = "testclientid123", SECRET = "testsecret456";
const calls = [];
const state = { devabc123: { switch_1: true, switch_2: false }, plugabc123: { switch_1: false } };

// Công thức theo tinytuya / tuya-connector-nodejs
function expectedSign(h, method, pathQ, body) {
  const str = ID + (h.access_token || "") + h.t + [method, createHash("sha256").update(body || "").digest("hex"), "", pathQ].join("\n");
  return createHmac("sha256", SECRET).update(str).digest("hex").toUpperCase();
}

async function fakeTuya(url, init = {}) {
  const u = new URL(url);
  const method = init.method || "GET";
  const h = init.headers;
  const pathQ = u.pathname + u.search;
  calls.push(method + " " + pathQ);
  assert.equal(u.origin, "https://openapi-sg.iotbing.com");
  assert.equal(h.client_id, ID);
  assert.equal(h.sign_method, "HMAC-SHA256");
  assert.equal(h.sign, expectedSign(h, method, decodeURIComponent(pathQ), init.body), "chữ ký sai cho " + pathQ);
  const ok = (result) => new Response(JSON.stringify({ success: true, result }));

  if (u.pathname === "/v1.0/token") return ok({ access_token: "tok", expire_time: 7200, uid: "x" });
  assert.equal(h.access_token, "tok");
  if (u.pathname === "/v1.0/iot-01/associated-users/devices") {
    if (!u.searchParams.get("last_row_key"))
      return ok({ has_more: true, last_row_key: "k1", devices: [
        { id: "devabc123", name: "Công tắc khách", uid: "u1", online: true, category: "kg",
          status: [{ code: "switch_2", value: state.devabc123.switch_2 }, { code: "switch_1", value: state.devabc123.switch_1 }, { code: "countdown_1", value: 0 }] },
        { id: "sensorabc123", name: "Cảm biến cửa", uid: "u1", online: true, category: "mcs", status: [{ code: "doorcontact_state", value: false }] },
      ] });
    return ok({ has_more: false, devices: [{ id: "plugabc123", name: "Ổ cắm", uid: "u1", online: false, category: "cz" }] });
  }
  if (u.pathname === "/v1.0/iot-03/devices/plugabc123/status") return ok([{ code: "switch_1", value: state.plugabc123.switch_1 }]);
  if (u.pathname === "/v1.0/users/u1/homes") return ok([{ home_id: 9, name: "Nhà" }]);
  if (u.pathname === "/v1.0/homes/9/rooms") return ok({ rooms: [{ room_id: 1, name: "Phòng khách" }] });
  if (u.pathname === "/v1.0/homes/9/rooms/1/devices") return ok([{ id: "devabc123" }]);
  if (u.pathname === "/v1.0/devices/devabc123/logs") {
    const q = u.searchParams;
    assert.equal(q.get("type"), "1,2,3,4,6,7,9");
    assert.equal(q.get("query_type"), "1");
    assert.ok(Number(q.get("end_time")) - Number(q.get("start_time")) <= 7 * 86400_000 + 5);
    if (!q.get("start_row_key"))
      return ok({ has_next: true, next_row_key: "a+b/c=", logs: [
        { event_id: 7, event_time: 1000, event_from: "3", code: "switch_1", value: "true" },
        { event_id: 2, event_time: 3000 },
        { event_id: 7, event_time: 2000, event_from: "1", code: "switch_1", value: "false" },
        { event_id: 7, event_time: 2500, event_from: "1", code: "countdown_1", value: "0" },
        { event_id: 9, event_time: 500 },
      ] });
    assert.equal(q.get("start_row_key"), "a+b/c=", "mã phân trang giữ nguyên ký tự đặc biệt");
    return ok({ has_next: false, logs: [{ event_id: 1, event_time: 100 }] });
  }
  const m = u.pathname.match(/^\/v1.0\/iot-03\/devices\/(\w+)\/commands$/);
  if (m && method === "POST") {
    const { commands } = JSON.parse(init.body);
    for (const c of commands) state[m[1]][c.code] = c.value;
    return ok(true);
  }
  return new Response(JSON.stringify({ success: false, code: 1108, msg: "uri path invalid" }));
}

const env = {
  APP_PASSWORD: "pw", SESSION_SECRET: "s".repeat(40), ALLOWED_ORIGINS: "https://tien97.github.io",
  TUYA_ACCESS_ID: ID, TUYA_ACCESS_SECRET: SECRET, TUYA_REGION: "sg", __fetch: fakeTuya,
};
const call = (path, init = {}, auth = true) => worker.fetch(new Request("https://w.test" + path, {
  ...init, headers: { "Content-Type": "application/json", ...(auth ? { Authorization: "Bearer " + token } : {}) },
}), env);

let token = (await (await call("/api/login", { method: "POST", body: JSON.stringify({ password: "pw" }) }, false)).json()).token;

let r = await call("/api/devices", {}, false);
assert.equal(r.status, 401, "chưa đăng nhập không xem được thiết bị");

r = await call("/api/devices");
assert.equal(r.status, 200);
let devices = await r.json();
assert.deepEqual(devices, [
  { id: "plugabc123", name: "Ổ cắm", room: "Chưa phân phòng", online: false, category: "cz",
    gangs: [{ code: "switch_1", name: "Nguồn", value: false }] },
  { id: "devabc123", name: "Công tắc khách", room: "Phòng khách", online: true, category: "kg",
    gangs: [{ code: "switch_1", name: "Nút 1", value: true }, { code: "switch_2", name: "Nút 2", value: false }] },
], "danh sách thiết bị (bỏ cảm biến, sắp xếp nút, lấy phòng)");

r = await call("/api/devices/devabc123/commands", { method: "POST", body: JSON.stringify({ code: "switch_2", value: true }) });
assert.equal(r.status, 200);
assert.equal(state.devabc123.switch_2, true, "lệnh bật đã tới thiết bị");

r = await call("/api/devices/devabc123/commands", { method: "POST", body: JSON.stringify({ code: "countdown_1", value: 60 }) });
assert.equal(r.status, 400, "chặn lệnh không phải bật/tắt");
r = await call("/api/devices/devabc123/commands", { method: "POST", body: JSON.stringify({ code: "switch_1", value: "true" }) });
assert.equal(r.status, 400, "giá trị phải là true/false");
r = await call("/api/devices/devabc123/commands", { method: "POST", body: JSON.stringify({ code: "switch_1", value: false }) }, false);
assert.equal(r.status, 401, "chưa đăng nhập không điều khiển được");

r = await worker.fetch(new Request("https://w.test/api/devices", { headers: { Authorization: "Bearer " + token } }), { ...env, TUYA_ACCESS_SECRET: undefined });
assert.equal(r.status, 502);
assert.match((await r.json()).error, /Chưa cấu hình TUYA/);

r = await call("/api/devices/devabc123/logs?days=30");
assert.equal(r.status, 200);
let page = await r.json();
assert.deepEqual(page, { stored: false, nextCursor: "a+b/c=", logs: [
  { time: 3000, kind: "offline", text: "Mất kết nối" },
  { time: 2000, kind: "switch", on: false, text: "Tắt", source: "Bấm trên công tắc" },
  { time: 1000, kind: "switch", on: true, text: "Bật", source: "Google Home / trợ lý ảo" },
  { time: 500, kind: "error", text: "Thiết bị khởi động lại" },
] }, "nhật ký: sắp xếp mới nhất trước, bỏ thông số không liên quan");
r = await call("/api/devices/devabc123/logs?days=1&cursor=" + encodeURIComponent(page.nextCursor));
page = await r.json();
assert.deepEqual(page, { stored: false, nextCursor: null, logs: [{ time: 100, kind: "online", text: "Kết nối lại" }] });
r = await call("/api/devices/devabc123/logs", {}, false);
assert.equal(r.status, 401, "chưa đăng nhập không xem được nhật ký");

assert.equal(calls.filter((c) => c.startsWith("GET /v1.0/token")).length, 1, "token được dùng lại, không xin lại mỗi lần");
console.log("✓ Tất cả test Tuya đều qua (" + calls.length + " lệnh gọi Tuya giả, chữ ký đều đúng)");
