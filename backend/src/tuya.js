/**
 * Gọi Tuya Cloud OpenAPI (thuật toán ký mới, HMAC-SHA256).
 *
 * Bí mật cần đặt trên Cloudflare (loại Secret):
 *   TUYA_ACCESS_ID      – Access ID / Client ID của Cloud Project
 *   TUYA_ACCESS_SECRET  – Access Secret / Client Secret
 * Biến thường (wrangler.toml):
 *   TUYA_REGION – trung tâm dữ liệu của Cloud Project: sg, us, ueaz, eu, weaz, in, cn
 */

export const TUYA_ENDPOINTS = {
  cn: "https://openapi.tuyacn.com",          // China
  us: "https://openapi.tuyaus.com",          // Western America
  ueaz: "https://openapi-ueaz.tuyaus.com",   // Eastern America
  eu: "https://openapi.tuyaeu.com",          // Central Europe
  weaz: "https://openapi-weaz.tuyaeu.com",   // Western Europe
  in: "https://openapi.tuyain.com",          // India
  sg: "https://openapi-sg.iotbing.com",      // Singapore
};

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256Hex(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
async function hmacUpper(str, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(str))).toUpperCase();
}

/**
 * Ghép đường dẫn + query đã sắp xếp theo khoá (Tuya yêu cầu khi ký).
 * encode=false: dạng dùng để ký (không mã hoá); encode=true: dạng gửi đi.
 */
export function buildPath(path, query = {}, encode = false) {
  const keys = Object.keys(query).filter((k) => query[k] !== undefined && query[k] !== "").sort();
  if (!keys.length) return path;
  const v = (x) => (encode ? encodeURIComponent(String(x)).replace(/%2C/g, ",") : x);
  return path + "?" + keys.map((k) => `${k}=${v(query[k])}`).join("&");
}

/** Tạo chữ ký: clientId + [accessToken] + t + nonce + stringToSign */
export async function signRequest({ clientId, secret, accessToken = "", t, method, path, body = "" }) {
  const stringToSign = [method, await sha256Hex(body), "", path].join("\n");
  return hmacUpper(clientId + accessToken + t + stringToSign, secret);
}

// Token được giữ trong bộ nhớ của Worker (hiệu lực ~2 giờ), tránh xin lại mỗi lần
let tokenCache = { key: "", token: "", expiresAt: 0 };
// Lần xin token đang chạy: nhiều yêu cầu song song dùng chung, không xin trùng
let tokenInFlight = null;

const TIMEOUT_MS = 10_000;

/** Gọi Tuya có giới hạn thời gian; luôn trả về JSON dạng { success, code, msg, result }. */
async function fetchJson(fetchImpl, url, init) {
  let res;
  try {
    res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    const timeout = e?.name === "TimeoutError" || e?.name === "AbortError";
    throw new Error(timeout ? "Tuya không phản hồi (quá 10 giây)" : "Không kết nối được Tuya: " + e.message);
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Tuya trả về dữ liệu không hợp lệ (HTTP ${res.status})`);
  }
}

export class TuyaClient {
  constructor(env, fetchImpl = fetch) {
    const region = (env.TUYA_REGION || "").trim();
    this.baseUrl = TUYA_ENDPOINTS[region];
    this.clientId = env.TUYA_ACCESS_ID;
    this.secret = env.TUYA_ACCESS_SECRET;
    this.fetch = (...args) => fetchImpl(...args); // gọi gián tiếp: Workers báo lỗi nếu fetch bị gọi như phương thức của object khác
    if (!this.clientId || !this.secret) throw new Error("Chưa cấu hình TUYA_ACCESS_ID / TUYA_ACCESS_SECRET");
    if (!this.baseUrl) throw new Error(`TUYA_REGION không hợp lệ: "${region}"`);
  }

  async getToken(force = false) {
    const cacheKey = this.baseUrl + this.clientId;
    if (!force && tokenCache.key === cacheKey && tokenCache.expiresAt > Date.now() + 60_000) {
      return tokenCache.token;
    }
    if (!tokenInFlight) {
      tokenInFlight = this.fetchToken(cacheKey).finally(() => { tokenInFlight = null; });
    }
    return tokenInFlight;
  }

  async fetchToken(cacheKey) {
    const path = "/v1.0/token?grant_type=1";
    const t = Date.now().toString();
    const sign = await signRequest({ clientId: this.clientId, secret: this.secret, t, method: "GET", path });
    const data = await fetchJson(this.fetch, this.baseUrl + path, {
      headers: { client_id: this.clientId, sign, t, sign_method: "HMAC-SHA256" },
    });
    if (!data.success) throw new Error(`Tuya từ chối cấp token (${data.code}): ${data.msg}`);
    tokenCache = {
      key: cacheKey,
      token: data.result.access_token,
      expiresAt: Date.now() + data.result.expire_time * 1000,
    };
    return tokenCache.token;
  }

  async request(method, path, { query, body } = {}, retried = false) {
    const fullPath = buildPath(path, query);
    const sendPath = buildPath(path, query, true);
    const bodyStr = body === undefined ? "" : JSON.stringify(body);
    const accessToken = await this.getToken();
    const t = Date.now().toString();
    const sign = await signRequest({
      clientId: this.clientId, secret: this.secret, accessToken, t, method, path: fullPath, body: bodyStr,
    });
    const data = await fetchJson(this.fetch, this.baseUrl + sendPath, {
      method,
      headers: {
        client_id: this.clientId, access_token: accessToken, sign, t,
        sign_method: "HMAC-SHA256", "Content-Type": "application/json",
      },
      body: bodyStr || undefined,
    });
    // 1010/1011: token hết hạn hoặc không hợp lệ -> xin token mới và thử lại 1 lần
    if (!data.success && (data.code === 1010 || data.code === 1011) && !retried) {
      await this.getToken(true);
      return this.request(method, path, { query, body }, true);
    }
    if (!data.success) {
      const err = new Error(`Lỗi Tuya (${data.code}): ${data.msg}`);
      err.tuyaCode = data.code;
      throw err;
    }
    return data.result;
  }

  /** Tất cả thiết bị của các tài khoản app đã liên kết với Cloud Project. */
  async listAllDevices() {
    const devices = [];
    let lastRowKey;
    for (let page = 0; page < 20; page++) {
      const r = await this.request("GET", "/v1.0/iot-01/associated-users/devices", {
        query: { size: 50, last_row_key: lastRowKey },
      });
      devices.push(...(r.devices || []));
      if (!r.has_more || !r.last_row_key) break;
      lastRowKey = r.last_row_key;
    }
    return devices;
  }

  async getStatus(deviceId) {
    return this.request("GET", `/v1.0/iot-03/devices/${deviceId}/status`);
  }

  /** Map deviceId -> tên phòng (lấy từ "Nhà" trong app). Lỗi thì trả về map rỗng. */
  async roomMap(uids) {
    const map = {};
    for (const uid of uids) {
      try {
        const homes = await this.request("GET", `/v1.0/users/${uid}/homes`);
        for (const home of homes || []) {
          const r = await this.request("GET", `/v1.0/homes/${home.home_id}/rooms`);
          // Hỏi thiết bị của các phòng song song thay vì lần lượt
          await Promise.all((r?.rooms || []).map(async (room) => {
            const devs = await this.request("GET", `/v1.0/homes/${home.home_id}/rooms/${room.room_id}/devices`);
            for (const d of devs || []) map[d.id] = room.name;
          }));
        }
      } catch {
        // Không có quyền API "nhà/phòng" -> bỏ qua, thiết bị sẽ vào nhóm "Chưa phân phòng"
      }
    }
    return map;
  }

  /**
   * Nhật ký thiết bị (Tuya lưu khoảng 7 ngày).
   * type: 1 online, 2 offline, 3 kích hoạt, 4 đặt lại, 6 cập nhật firmware, 7 báo trạng thái, 9 khởi động lại
   */
  async getLogs(deviceId, { startTime, endTime, cursor, size = 100 }) {
    return this.request("GET", `/v1.0/devices/${deviceId}/logs`, {
      query: {
        type: "1,2,3,4,6,7,9", start_time: startTime, end_time: endTime,
        size, query_type: 1, start_row_key: cursor,
      },
    });
  }

  async sendCommand(deviceId, code, value) {
    return this.request("POST", `/v1.0/iot-03/devices/${deviceId}/commands`, {
      body: { commands: [{ code, value }] },
    });
  }
}

/* ---------- Chuyển dữ liệu Tuya sang định dạng giao diện ---------- */

// switch, switch_1..switch_8 (công tắc, ổ cắm), switch_led (đèn)
export const SWITCH_CODE = /^switch(_[1-8]|_led)?$/;

/** "switch_2" -> "2"; "switch", "switch_led" -> undefined */
export const gangNumber = (code) => /_(\d)$/.exec(code || "")?.[1];

/** Phần mô tả nút trong câu nhật ký: "" với nút 1 / công tắc 1 nút, " nút 2" với nút 2… */
export const gangSuffix = (code) => {
  const n = gangNumber(code);
  return n && n !== "1" ? ` nút ${n}` : "";
};

export function toGangs(status = []) {
  const gangs = status
    .filter((s) => SWITCH_CODE.test(s.code) && typeof s.value === "boolean")
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  return gangs.map((s) => {
    const n = gangNumber(s.code);
    return {
      code: s.code,
      name: gangs.length === 1 ? "Nguồn" : n ? `Nút ${n}` : s.code === "switch_led" ? "Đèn" : "Nguồn",
      value: s.value,
    };
  });
}

let roomCache = { at: 0, map: {} };

export async function getDevicesForUi(client) {
  const raw = await client.listAllDevices();

  // Một số phiên bản API không trả status kèm danh sách -> hỏi riêng
  await Promise.all(raw.filter((d) => !Array.isArray(d.status)).map(async (d) => {
    try { d.status = await client.getStatus(d.id); } catch { d.status = []; }
  }));

  if (Date.now() - roomCache.at > 10 * 60_000) {
    const uids = [...new Set(raw.map((d) => d.uid).filter(Boolean))];
    roomCache = { at: Date.now(), map: await client.roomMap(uids) };
  }

  return raw
    .map((d) => ({
      id: d.id,
      name: d.name || d.product_name || d.id,
      room: roomCache.map[d.id] || "Chưa phân phòng",
      online: !!d.online,
      category: d.category,
      gangs: toGangs(d.status),
    }))
    .filter((d) => d.gangs.length > 0)
    .sort((a, b) => a.room.localeCompare(b.room, "vi") || a.name.localeCompare(b.name, "vi"));
}

/* ---------- Nhật ký: chuyển sang dạng dễ đọc ---------- */

// Nguồn phát sinh sự kiện (event_from) theo Tuya
const SOURCES = {
  "1": "Bấm trên công tắc",
  "2": "App Smart Life",
  "3": "Google Home / trợ lý ảo",
  "4": "Trang web này",
  "5": "Hẹn giờ / tự động",
  "-1": "Không rõ",
};

export function toLogEntry(l) {
  const time = Number(l.event_time);
  const source = SOURCES[String(l.event_from)] || (l.event_from ? `Nguồn ${l.event_from}` : "");
  switch (Number(l.event_id)) {
    case 1: return { time, kind: "online", text: "Kết nối lại" };
    case 2: return { time, kind: "offline", text: "Mất kết nối" };
    case 3: return { time, kind: "other", text: "Thiết bị được kích hoạt" };
    case 4: return { time, kind: "error", text: "Thiết bị bị đặt lại (reset)" };
    case 6: return { time, kind: "other", text: "Cập nhật firmware" };
    case 9: return { time, kind: "error", text: "Thiết bị khởi động lại" };
    case 7: {
      const code = l.code || "";
      const val = String(l.value).toLowerCase();
      if (SWITCH_CODE.test(code) && (val === "true" || val === "false")) {
        return { time, kind: "switch", on: val === "true",
          text: (val === "true" ? "Bật" : "Tắt") + gangSuffix(code), source };
      }
      if (/fault|alarm|error/i.test(code) && val !== "0" && val !== "false") {
        return { time, kind: "error", text: `Báo lỗi: ${code} = ${l.value}`, source };
      }
      return null; // các thông số khác (đếm ngược, đèn báo...) bỏ qua
    }
    default: return null;
  }
}
