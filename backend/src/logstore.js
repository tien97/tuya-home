/**
 * Lưu nhật ký thiết bị lâu dài vào Cloudflare D1 (binding "DB").
 * Bảng tự tạo ở lần dùng đầu tiên, không cần chạy migration.
 *
 * - syncDevice(): lấy nhật ký mới từ Tuya (từ lần đồng bộ trước) và lưu vào D1
 * - recordCommand(): ghi lại lệnh bật/tắt gửi từ trang web (cả khi thất bại)
 * - queryLogs(): đọc nhật ký từ D1, mới nhất trước, phân trang
 */
import { toLogEntry, gangSuffix } from "./tuya.js";

const TUYA_KEEP_MS = 7 * 86400_000; // Tuya chỉ giữ ~7 ngày
const OVERLAP_MS = 60 * 60_000;     // lấy chồng 1 giờ để không sót sự kiện đến muộn
const MAX_PAGES = 10;               // tối đa 1000 sự kiện / thiết bị / lần đồng bộ

let schemaReady = false;

export async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS device_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_id TEXT NOT NULL,
      event_time INTEGER NOT NULL,
      event_id INTEGER NOT NULL,
      event_from TEXT,
      code TEXT NOT NULL DEFAULT '',
      value TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL,
      text TEXT NOT NULL,
      source TEXT,
      on_state INTEGER,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS uq_device_logs
      ON device_logs (device_id, event_time, event_id, code, value)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS ix_device_logs_time
      ON device_logs (device_id, event_time DESC, id DESC)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS sync_state (
      device_id TEXT PRIMARY KEY,
      last_event_time INTEGER NOT NULL,
      synced_at INTEGER NOT NULL
    )`),
  ]);
  schemaReady = true;
}

function insertStmt(db, deviceId, raw, entry) {
  return db.prepare(`INSERT OR IGNORE INTO device_logs
      (device_id, event_time, event_id, event_from, code, value, kind, text, source, on_state, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      deviceId, entry.time, Number(raw.event_id), raw.event_from == null ? null : String(raw.event_from),
      raw.code || "", raw.value == null ? "" : String(raw.value),
      entry.kind, entry.text, entry.source || null,
      entry.on === undefined ? null : entry.on ? 1 : 0, Date.now(),
    );
}

/**
 * Lấy nhật ký mới của 1 thiết bị từ Tuya và lưu vào D1. Trả về số dòng đã ghi.
 * minIntervalMs > 0: bỏ qua nếu vừa đồng bộ trong khoảng đó (tránh gọi Tuya dồn dập khi mở nhật ký liên tục).
 */
export async function syncDevice(db, client, deviceId, { minIntervalMs = 0 } = {}) {
  await ensureSchema(db);
  const now = Date.now();
  const row = await db.prepare("SELECT last_event_time, synced_at FROM sync_state WHERE device_id = ?").bind(deviceId).first();
  if (minIntervalMs > 0 && row && now - row.synced_at < minIntervalMs) return 0;
  const startTime = Math.max(now - TUYA_KEEP_MS, (row?.last_event_time ?? 0) - OVERLAP_MS);

  let cursor, saved = 0, maxTime = row?.last_event_time ?? 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const r = await client.getLogs(deviceId, { startTime, endTime: now, cursor });
    const stmts = [];
    for (const raw of r.logs || []) {
      const entry = toLogEntry(raw);
      if (!entry) continue;
      stmts.push(insertStmt(db, deviceId, raw, entry));
      if (entry.time > maxTime) maxTime = entry.time;
    }
    if (stmts.length) {
      const results = await db.batch(stmts);
      saved += results.reduce((n, x) => n + (x.meta?.changes || 0), 0);
    }
    if (!r.has_next || !r.next_row_key) break;
    cursor = r.next_row_key;
  }

  await db.prepare(`INSERT INTO sync_state (device_id, last_event_time, synced_at) VALUES (?, ?, ?)
      ON CONFLICT(device_id) DO UPDATE SET last_event_time = excluded.last_event_time, synced_at = excluded.synced_at`)
    .bind(deviceId, maxTime, now).run();
  return saved;
}

/** Ghi lại lệnh bật/tắt gửi từ trang web. error = thông báo lỗi nếu thất bại. */
export async function recordCommand(db, deviceId, code, value, error) {
  await ensureSchema(db);
  const what = (value ? "bật" : "tắt") + gangSuffix(code);
  const entry = error
    ? { time: Date.now(), kind: "error", text: `Lệnh ${what} từ trang web thất bại: ${error}`, source: "Trang web này" }
    : { time: Date.now(), kind: "command", text: `Gửi lệnh ${what}`, source: "Trang web này" };
  await insertStmt(db, deviceId, { event_id: 100, event_from: "web", code, value }, entry).run();
}

/** Đọc nhật ký từ D1. cursor dạng "thời_gian:id" của dòng cuối trang trước. */
export async function queryLogs(db, deviceId, { days, cursor, limit = 100 }) {
  await ensureSchema(db);
  const since = days ? Date.now() - days * 86400_000 : 0;
  let sql = `SELECT id, event_time, kind, text, source, on_state FROM device_logs
             WHERE device_id = ? AND event_time >= ?`;
  const args = [deviceId, since];
  const m = /^(\d+):(\d+)$/.exec(cursor || "");
  if (m) {
    sql += " AND (event_time < ? OR (event_time = ? AND id < ?))";
    args.push(Number(m[1]), Number(m[1]), Number(m[2]));
  }
  sql += " ORDER BY event_time DESC, id DESC LIMIT ?";
  args.push(limit + 1);
  const { results } = await db.prepare(sql).bind(...args).all();
  const page = results.slice(0, limit);
  const last = page[page.length - 1];
  return {
    logs: page.map((r) => {
      const e = { time: r.event_time, kind: r.kind, text: r.text };
      if (r.on_state !== null) e.on = !!r.on_state;
      if (r.source) e.source = r.source;
      return e;
    }),
    nextCursor: results.length > limit ? `${last.event_time}:${last.id}` : null,
  };
}
