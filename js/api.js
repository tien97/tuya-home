/**
 * Lớp API – hiện tại chạy chế độ DEMO (dữ liệu giả lập, lưu trong localStorage).
 *
 * Sau này để điều khiển công tắc Tuya thật:
 *   1. Viết backend (Node.js/Python) dùng Tuya OpenAPI (Access ID / Secret
 *      lấy từ iot.tuya.com). KHÔNG để Access Secret trong code trình duyệt.
 *   2. Backend cung cấp 2 endpoint:
 *        GET  /api/devices                  -> danh sách thiết bị
 *        POST /api/devices/:id/commands     body: { code: "switch_1", value: true }
 *   3. Đặt USE_MOCK = false bên dưới.
 *
 * Định dạng thiết bị dùng trong giao diện:
 *   { id, name, room, online, gangs: [{ code: "switch_1", name: "Đèn trần", value: true }] }
 * (code "switch_1", "switch_2"… là mã data point chuẩn của công tắc Tuya)
 */
const Api = (() => {
  const USE_MOCK = true;
  const BASE_URL = "/api";
  const STORE_KEY = "tuya-home-demo";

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

  async function http(path, options = {}) {
    const res = await fetch(BASE_URL + path, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (!res.ok) throw new Error(`Lỗi ${res.status}`);
    return res.json();
  }

  return {
    isMock: USE_MOCK,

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
      gang.value = value;
      saveMock(list);
      return { success: true };
    },
  };
})();
