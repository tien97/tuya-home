/**
 * Lớp API – hiện tại chạy chế độ DEMO (dữ liệu giả lập, lưu trong localStorage).
 *
 * Khi API_URL được đặt: bắt đăng nhập và lấy thiết bị thật qua backend (thư mục backend/):
 *        GET  /api/devices                  -> danh sách thiết bị
 *        POST /api/devices/:id/commands     body: { code: "switch_1", value: true }
 * Khi API_URL để trống: chạy demo với dữ liệu giả.
 *
 * Định dạng thiết bị dùng trong giao diện:
 *   { id, name, room, online, gangs: [{ code: "switch_1", name: "Đèn trần", value: true }] }
 * (code "switch_1", "switch_2"… là mã data point chuẩn của công tắc Tuya)
 */
const Api = (() => {
  // Địa chỉ backend Cloudflare Worker, ví dụ "https://tuya-home.ten-ban.workers.dev"
  // Để trống ("") = chạy demo, không cần đăng nhập.
  const API_URL = "https://tuya-home.trannhattien97.workers.dev";
  // true = dùng dữ liệu giả; false = lấy thiết bị thật từ Tuya qua backend
  const USE_MOCK = !API_URL;
  const BASE_URL = API_URL + "/api";
  const STORE_KEY = "tuya-home-demo";
  const TOKEN_KEY = "tuya-home-token";

  const getToken = () => localStorage.getItem(TOKEN_KEY);
  const setToken = (t) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

  const DEMO_DEVICES = [
    { id: "dev-pk-01", name: "Công tắc phòng khách", room: "Phòng khách", online: true,
      gangs: [
        { code: "switch_1", name: "Đèn trần", value: true },
        { code: "switch_2", name: "Đèn hắt", value: false },
        { code: "switch_3", name: "Quạt trần", value: false },
      ] },
    { id: "dev-pk-02", name: "Ổ cắm TV", room: "Phòng khách", online: true,
      gangs: [{ code: "switch_1", name: "TV", value: true }] },
    { id: "dev-pn-01", name: "Công tắc phòng ngủ", room: "Phòng ngủ", online: true,
      gangs: [
        { code: "switch_1", name: "Đèn chính", value: false },
        { code: "switch_2", name: "Đèn ngủ", value: true },
      ] },
    { id: "dev-pn-02", name: "Điều hoà", room: "Phòng ngủ", online: false,
      gangs: [{ code: "switch_1", name: "Nguồn", value: false }] },
    { id: "dev-bep-01", name: "Công tắc bếp", room: "Bếp", online: true,
      gangs: [
        { code: "switch_1", name: "Đèn bếp", value: false },
        { code: "switch_2", name: "Máy hút mùi", value: false },
      ] },
    { id: "dev-wc-01", name: "Bình nóng lạnh", room: "Nhà tắm", online: true,
      gangs: [{ code: "switch_1", name: "Bình nóng lạnh", value: false }] },
    { id: "dev-san-01", name: "Đèn sân", room: "Sân vườn", online: true,
      gangs: [
        { code: "switch_1", name: "Đèn cổng", value: true },
        { code: "switch_2", name: "Đèn vườn", value: false },
      ] },
  ];

  const delay = (ms) => new Promise((r) => setTimeout(r, ms));

  function loadMock() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY));
      if (Array.isArray(saved)) return saved;
    } catch (_) {}
    return structuredClone(DEMO_DEVICES);
  }
  function saveMock(list) {
    localStorage.setItem(STORE_KEY, JSON.stringify(list));
  }

  class AuthError extends Error {}

  const TIMEOUT_MS = 15_000; // máy chủ gọi Tuya tối đa 10 giây, cộng thêm thời gian mạng

  async function http(path, options = {}) {
    const headers = { "Content-Type": "application/json" };
    const token = getToken();
    if (token) headers.Authorization = "Bearer " + token;
    let res;
    try {
      res = await fetch(BASE_URL + path, { ...options, headers, cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new Error(e?.name === "TimeoutError" ? "Máy chủ không phản hồi, thử lại sau" : "Không kết nối được máy chủ");
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "/login") {
      setToken(null);
      throw new AuthError(data.error || "Phiên đăng nhập đã hết hạn");
    }
    if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
    return data;
  }

  return {
    isMock: USE_MOCK,
    needsLogin: !!API_URL,
    AuthError,

    /** Kiểm tra token đã lưu còn hợp lệ không. */
    async checkSession() {
      if (!API_URL) return true;
      if (!getToken()) return false;
      try { await http("/me"); return true; }
      catch (e) { if (e instanceof AuthError) return false; throw e; }
    },

    async login(password) {
      const { token } = await http("/login", { method: "POST", body: JSON.stringify({ password }) });
      setToken(token);
    },

    logout() { setToken(null); },

    async getDevices() {
      if (!USE_MOCK) return http("/devices");
      await delay(300);
      return loadMock();
    },

    async setSwitch(deviceId, code, value) {
      if (!USE_MOCK) {
        return http(`/devices/${encodeURIComponent(deviceId)}/commands`, {
          method: "POST",
          body: JSON.stringify({ code, value }),
        });
      }
      await delay(250);
      const list = loadMock();
      const dev = list.find((d) => d.id === deviceId);
      if (!dev) throw new Error("Không tìm thấy thiết bị");
      if (!dev.online) throw new Error(`${dev.name} đang ngoại tuyến`);
      const gang = dev.gangs.find((g) => g.code === code);
      if (!gang) throw new Error("Không tìm thấy nút " + code);
      gang.value = value;
      saveMock(list);
      return { success: true };
    },

    /** Nhật ký thiết bị: { logs: [{ time, kind, text, on?, source? }], nextCursor } */
    async getLogs(deviceId, { days = 1, cursor } = {}) {
      if (!USE_MOCK) {
        const q = new URLSearchParams({ days });
        if (cursor) q.set("cursor", cursor);
        return http(`/devices/${encodeURIComponent(deviceId)}/logs?${q}`);
      }
      await delay(300);
      return { logs: mockLogs(days || 30), nextCursor: null, stored: true };
    },
  };

  // Nhật ký giả cho chế độ demo
  function mockLogs(days) {
    const sources = ["Bấm trên công tắc", "App Smart Life", "Google Home / trợ lý ảo", "Trang web này"];
    const logs = [];
    let t = Date.now() - 5 * 60_000;
    const end = Date.now() - days * 86400_000;
    let on = true;
    for (let i = 0; t > end && i < 200; i++) {
      const r = (i * 7919) % 100;
      if (r < 8) logs.push({ time: t, kind: "offline", text: "Mất kết nối" }, { time: t - 1, kind: "online", text: "Kết nối lại" });
      else if (r < 11) logs.push({ time: t, kind: "error", text: "Thiết bị khởi động lại" });
      else { logs.push({ time: t, kind: "switch", on, text: on ? "Bật" : "Tắt", source: sources[r % sources.length] }); on = !on; }
      t -= (45 + (r * 37) % 300) * 60_000;
    }
    return logs.sort((a, b) => b.time - a.time);
  }
})();
