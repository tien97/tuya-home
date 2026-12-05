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

/** Ghép đường dẫn + query đã sắp xếp theo khoá (Tuya yêu cầu khi ký). */
export function buildPath(path, query = {}) {
  const keys = Object.keys(query).filter((k) => query[k] !== undefined && query[k] !== "").sort();
  if (!keys.length) return path;
  return path + "?" + keys.map((k) => `${k}=${query[k]}`).join("&");
}

/** Tạo chữ ký: clientId + [accessToken] + t + nonce + stringToSign */
export async function signRequest({ clientId, secret, accessToken = "", t, method, path, body = "" }) {
  const stringToSign = [method, await sha256Hex(body), "", path].join("\n");
  return hmacUpper(clientId + accessToken + t + stringToSign, secret);
}

// Token được giữ trong bộ nhớ của Worker (hiệu lực ~2 giờ), tránh xin lại mỗi lần
let tokenCache = { key: "", token: "", expiresAt: 0 };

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
    const path = "/v1.0/token?grant_type=1";
    const t = Date.now().toString();
    const sign = await signRequest({ clientId: this.clientId, secret: this.secret, t, method: "GET", path });
    const res = await this.fetch(this.baseUrl + path, {
      headers: { client_id: this.clientId, sign, t, sign_method: "HMAC-SHA256" },
    });
    const data = await res.json();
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
    const bodyStr = body === undefined ? "" : JSON.stringify(body);
    const accessToken = await this.getToken();
    const t = Date.now().toString();
    const sign = await signRequest({
      clientId: this.clientId, secret: this.secret, accessToken, t, method, path: fullPath, body: bodyStr,
    });
    const res = await this.fetch(this.baseUrl + fullPath, {
      method,
      headers: {
        client_id: this.clientId, access_token: accessToken, sign, t,
        sign_method: "HMAC-SHA256", "Content-Type": "application/json",
      },
      body: bodyStr || undefined,
    });
    const data = await res.json();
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
          for (const room of r?.rooms || []) {
            const devs = await this.request("GET", `/v1.0/homes/${home.home_id}/rooms/${room.room_id}/devices`);
            for (const d of devs || []) map[d.id] = room.name;
          }
        }
      } catch {
        // Không có quyền API "nhà/phòng" -> bỏ qua, thiết bị sẽ vào nhóm "Chưa phân phòng"
      }
    }
    return map;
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

export function toGangs(status = []) {
  const gangs = status
    .filter((s) => SWITCH_CODE.test(s.code) && typeof s.value === "boolean")
    .sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  return gangs.map((s) => {
    const n = s.code.match(/_(\d)$/)?.[1];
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
