const state = { devices: [], room: "Tất cả", query: "" };
// Số lệnh bật/tắt đang gửi: khi > 0 thì tạm dừng tự làm mới để không ghi đè trạng thái
let pending = 0;

const $ = (id) => document.getElementById(id);
const els = {
  grid: $("grid"), rooms: $("rooms"), empty: $("empty"), emptyText: $("emptyText"),
  emptyRetry: $("emptyRetry"), summary: $("summary"), search: $("search"),
  toast: $("toast"), conn: $("conn"), tpl: $("cardTpl"),
  allOn: $("btnAllOn"), allOff: $("btnAllOff"), refresh: $("btnRefresh"),
};
const gangKey = (devId, code) => `${devId}|${code}`;

/* ---------- Thông báo ---------- */
let toastTimer;
function toast(msg, isError = false, ms = isError ? 5000 : 2200) {
  els.toast.textContent = msg;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), ms);
}

/* ---------- Biểu tượng theo loại thiết bị ----------
 * Ưu tiên tên nút, rồi tên thiết bị, rồi loại thiết bị (category) của Tuya. */
const NAME_ICONS = [
  [/bơm|pump/i, "💧", "Máy bơm"],
  [/nóng lạnh|nước nóng|\bmnn\b|heater/i, "♨️", "Bình nóng lạnh"],
  [/điều ho[àa]|máy lạnh|\bac\b|air ?con/i, "❄️", "Điều hoà"],
  [/hút mùi/i, "🌬️", "Máy hút mùi"],
  [/quạt|\bfan\b/i, "🌀", "Quạt"],
  [/\btv\b|tivi|ti vi/i, "📺", "TV"],
  [/ổ cắm|socket|plug/i, "🔌", "Ổ cắm"],
  [/đèn|light|lamp/i, "💡", "Đèn"],
  [/cổng|gate|cửa/i, "🚪", "Cổng/cửa"],
];
const CATEGORY_ICONS = {
  dj: "💡", dd: "💡", xdd: "💡", fs: "🌀", kt: "❄️", rs: "♨️", cz: "🔌", pc: "🔌",
};
const GENERIC_GANG = /^(nguồn|nút \d+|đèn)$/i;

function iconFor(dev, gang) {
  const names = GENERIC_GANG.test(gang.name) ? [dev.name] : [gang.name, dev.name];
  for (const n of names) {
    for (const [re, icon] of NAME_ICONS) if (re.test(n)) return icon;
  }
  return CATEGORY_ICONS[dev.category] || "⏻";
}

/* ---------- Render ---------- */
function renderSummary() {
  const gangs = state.devices.flatMap((d) => d.gangs);
  const on = gangs.filter((g) => g.value).length;
  const offline = state.devices.filter((d) => !d.online).length;
  els.summary.textContent =
    `${state.devices.length} thiết bị · ${on}/${gangs.length} đang bật` +
    (offline ? ` · ${offline} ngoại tuyến` : "");
}

function renderRooms() {
  const rooms = ["Tất cả", ...new Set(state.devices.map((d) => d.room))];
  if (!rooms.includes(state.room)) state.room = "Tất cả";
  els.rooms.innerHTML = "";
  rooms.forEach((r) => {
    const b = document.createElement("button");
    b.className = "chip" + (r === state.room ? " active" : "");
    b.textContent = r;
    b.setAttribute("aria-pressed", String(r === state.room));
    b.onclick = () => { state.room = r; renderRooms(); renderGrid(); };
    els.rooms.appendChild(b);
  });
}

function visibleDevices() {
  const q = state.query.trim().toLowerCase();
  return state.devices.filter((d) =>
    (state.room === "Tất cả" || d.room === state.room) &&
    (!q || d.name.toLowerCase().includes(q) ||
      d.gangs.some((g) => g.name.toLowerCase().includes(q)))
  );
}

/** Trạng thái trống / lỗi, luôn kèm nút để thử lại ngay. */
function showEmpty(text, action = "retry") {
  els.empty.hidden = false;
  els.emptyText.textContent = text;
  els.emptyRetry.textContent = action === "clear" ? "Xoá bộ lọc" : "⟳ Thử lại";
  els.emptyRetry.onclick = action === "clear"
    ? () => { state.query = ""; els.search.value = ""; state.room = "Tất cả"; renderRooms(); renderGrid(); }
    : () => load();
}

function renderGrid() {
  const list = visibleDevices();
  els.grid.innerHTML = "";
  els.empty.hidden = true;
  if (!list.length) {
    if (state.devices.length) showEmpty("Không có thiết bị nào khớp bộ lọc.", "clear");
    else showEmpty("Chưa có thiết bị nào. Hãy kiểm tra đã liên kết app Smart Life với Cloud Project trên iot.tuya.com.");
  }

  list.forEach((dev) => {
    const card = els.tpl.content.firstElementChild.cloneNode(true);
    card.classList.toggle("offline", !dev.online);
    const nameBtn = card.querySelector(".name");
    nameBtn.textContent = dev.name;
    nameBtn.dataset.dev = dev.id;
    nameBtn.setAttribute("aria-haspopup", "dialog");
    nameBtn.onclick = () => openSheet(dev.id, nameBtn);
    card.querySelector(".meta").textContent = `${dev.room} · ${dev.gangs.length} nút`;

    const status = card.querySelector(".status");
    status.textContent = dev.online ? "Trực tuyến" : "Ngoại tuyến";
    status.classList.toggle("off", !dev.online);

    const gangsEl = card.querySelector(".gangs");
    dev.gangs.forEach((g) => {
      const key = gangKey(dev.id, g.code);
      const row = document.createElement("div");
      row.className = "gang" + (g.value ? " on" : "") + (verifyQueue.has(key) ? " verifying" : "");
      row.innerHTML = `
        <span class="gang-label"><span class="bulb" aria-hidden="true"></span><span class="gang-name"></span></span>
        <label class="toggle">
          <input type="checkbox" />
          <span class="slider"></span>
        </label>`;
      row.querySelector(".bulb").textContent = iconFor(dev, g);
      row.querySelector(".gang-name").textContent = g.name;
      const input = row.querySelector("input");
      input.checked = g.value;
      input.disabled = !dev.online || bulkBusy;
      input.dataset.key = key;
      input.setAttribute("aria-label", `${dev.name} – ${g.name}`);
      input.onchange = () => toggleGang(dev, g, input.checked, row);
      gangsEl.appendChild(row);
    });

    els.grid.appendChild(card);
  });
  renderSummary();
}

/** Lấy trạng thái chuẩn từ máy chủ và vẽ lại. */
async function syncDevices() {
  const list = await Api.getDevices();
  state.devices = list;
  setConn(true);
  renderRooms();
  renderGrid();
  return list;
}

/* ---------- Bật/tắt một nút + xác nhận trạng thái thật ---------- */
async function toggleGang(dev, gang, value, row) {
  const toggle = row.querySelector(".toggle");
  const input = row.querySelector("input");
  toggle.classList.add("busy");
  pending++;
  input.disabled = true;
  try {
    await Api.setSwitch(dev.id, gang.code, value);
    gang.value = value;
    row.classList.toggle("on", value);
    toast(`${gang.name}: đã gửi lệnh ${value ? "BẬT" : "TẮT"}, đang chờ thiết bị xác nhận…`);
    scheduleVerify(dev, gang, value);
  } catch (e) {
    input.checked = !value; // hoàn tác
    if (e instanceof Api.AuthError) return showLogin(e.message);
    toast(`${dev.name} – ${gang.name}: ${e.message}`, true);
  } finally {
    toggle.classList.remove("busy");
    pending--;
    input.disabled = !dev.online || bulkBusy;
    renderSummary();
  }
}

// Các nút đang chờ thiết bị xác nhận: key -> { value, label }
const verifyQueue = new Map();
let verifyTimer;
const VERIFY_DELAYS = [1500, 2500, 4000]; // hỏi lại tối đa 3 lần (~8 giây)

function scheduleVerify(dev, gang, value) {
  const key = gangKey(dev.id, gang.code);
  verifyQueue.set(key, { value, label: `${dev.name} – ${gang.name}` });
  document.querySelector(`input[data-key="${CSS.escape(key)}"]`)?.closest(".gang")?.classList.add("verifying");
  clearTimeout(verifyTimer);
  verifyTimer = setTimeout(() => runVerify(0), VERIFY_DELAYS[0]);
}

async function runVerify(attempt) {
  if (!verifyQueue.size) return;
  if (pending > 0) { verifyTimer = setTimeout(() => runVerify(attempt), 1000); return; }
  let list;
  try {
    list = await Api.getDevices();
  } catch (e) {
    if (e instanceof Api.AuthError) return showLogin(e.message);
    if (attempt + 1 < VERIFY_DELAYS.length) verifyTimer = setTimeout(() => runVerify(attempt + 1), VERIFY_DELAYS[attempt + 1]);
    else { verifyQueue.clear(); renderGrid(); toast("Không kiểm tra được trạng thái thật của thiết bị: " + e.message, true); }
    return;
  }
  if (pending > 0) { verifyTimer = setTimeout(() => runVerify(attempt), 1000); return; }

  const mismatched = [];
  for (const [key, v] of verifyQueue) {
    const [devId, code] = key.split("|");
    const g = list.find((d) => d.id === devId)?.gangs.find((x) => x.code === code);
    if (g && g.value === v.value) verifyQueue.delete(key);
    else mismatched.push(v);
  }

  if (mismatched.length && attempt + 1 < VERIFY_DELAYS.length) {
    // Chưa khớp: giữ hiển thị lệnh vừa gửi, hỏi lại sau
    verifyTimer = setTimeout(() => runVerify(attempt + 1), VERIFY_DELAYS[attempt + 1]);
    return;
  }

  verifyQueue.clear();
  state.devices = list; // hiển thị trạng thái thật
  setConn(true);
  renderRooms();
  renderGrid();
  if (mismatched.length) {
    const names = mismatched.map((m) => m.label).join(", ");
    toast(`${names}: thiết bị chưa đổi trạng thái theo lệnh. Đang hiển thị trạng thái thật, hãy kiểm tra thiết bị.`, true, 7000);
  }
}

/* ---------- Hộp thoại xác nhận ---------- */
const confirmBox = { el: $("confirm"), title: $("confirmTitle"), msg: $("confirmMsg"), ok: $("confirmOk"), cancel: $("confirmCancel") };
let confirmResolve = null, confirmReturnFocus = null;

function confirmDialog({ title, items = [], warning = "", okLabel }) {
  confirmBox.title.textContent = title;
  confirmBox.msg.innerHTML = "";
  if (warning) {
    const w = document.createElement("p");
    w.className = "confirm-warning";
    w.textContent = warning;
    confirmBox.msg.appendChild(w);
  }
  if (items.length) {
    const ul = document.createElement("ul");
    items.slice(0, 8).forEach((t) => { const li = document.createElement("li"); li.textContent = t; ul.appendChild(li); });
    if (items.length > 8) { const li = document.createElement("li"); li.textContent = `… và ${items.length - 8} nút khác`; ul.appendChild(li); }
    confirmBox.msg.appendChild(ul);
  }
  confirmBox.ok.textContent = okLabel;
  confirmReturnFocus = document.activeElement;
  confirmBox.el.hidden = false;
  confirmBox.cancel.focus(); // mặc định chọn "Huỷ" cho an toàn
  return new Promise((resolve) => { confirmResolve = resolve; });
}
function closeConfirm(result) {
  if (confirmBox.el.hidden) return;
  confirmBox.el.hidden = true;
  const r = confirmResolve;
  confirmResolve = null;
  if (confirmReturnFocus?.isConnected) confirmReturnFocus.focus();
  r?.(result);
}
confirmBox.ok.onclick = () => closeConfirm(true);
confirmBox.cancel.onclick = () => closeConfirm(false);
confirmBox.el.addEventListener("click", (e) => { if (e.target === confirmBox.el) closeConfirm(false); });

/* ---------- Bật/tắt hàng loạt ---------- */
let bulkBusy = false;
const BULK_CONCURRENCY = 4; // gửi tối đa 4 lệnh cùng lúc để không vượt giới hạn tốc độ của Tuya

/** Như Promise.allSettled nhưng chỉ chạy tối đa `limit` tác vụ cùng lúc; giữ đúng thứ tự kết quả. */
async function allSettledLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try { results[i] = { status: "fulfilled", value: await fn(items[i]) }; }
      catch (reason) { results[i] = { status: "rejected", reason }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function setBulkBusy(busy, keys = []) {
  bulkBusy = busy;
  els.allOn.disabled = busy;
  els.allOff.disabled = busy;
  els.allOn.setAttribute("aria-busy", String(busy));
  els.allOff.setAttribute("aria-busy", String(busy));
  els.grid.querySelectorAll("input[data-key]").forEach((input) => {
    const target = keys.includes(input.dataset.key);
    if (busy) input.disabled = true;
    input.closest(".toggle").classList.toggle("busy", busy && target);
  });
}

async function setAll(value) {
  if (bulkBusy) return;
  const verb = value ? "bật" : "tắt";
  const targets = visibleDevices()
    .filter((d) => d.online)
    .flatMap((d) => d.gangs.filter((g) => g.value !== value).map((g) => [d, g]));
  if (!targets.length) return toast(`Không có nút nào cần ${verb}.`);

  const label = ([d, g]) => (d.gangs.length > 1 ? `${d.name} – ${g.name}` : d.name);
  const pumps = targets.filter(([d, g]) => iconFor(d, g) === "💧").map(label);
  const ok = await confirmDialog({
    title: `${value ? "Bật" : "Tắt"} ${targets.length} nút?`,
    items: targets.map(([d, g]) => `${iconFor(d, g)} ${label([d, g])}`),
    warning: pumps.length ? `⚠️ Danh sách có ${pumps.join(", ")}. Kiểm tra kỹ trước khi ${verb}.` : "",
    okLabel: `${value ? "Bật" : "Tắt"} ${targets.length} nút`,
  });
  if (!ok) return;

  const keys = targets.map(([d, g]) => gangKey(d.id, g.code));
  setBulkBusy(true, keys);
  const btn = value ? els.allOn : els.allOff;
  const btnText = btn.textContent;
  btn.textContent = `Đang ${verb}…`;
  pending++;
  let results;
  try {
    results = await allSettledLimit(targets, BULK_CONCURRENCY, ([d, g]) => Api.setSwitch(d.id, g.code, value));
  } finally {
    pending--;
  }

  if (results.some((r) => r.status === "rejected" && r.reason instanceof Api.AuthError)) {
    setBulkBusy(false); btn.textContent = btnText;
    return showLogin("Phiên đăng nhập đã hết hạn");
  }

  // Đợt lệnh xong: lấy trạng thái chuẩn từ thiết bị rồi mới vẽ lại
  await new Promise((r) => setTimeout(r, 1200));
  let synced = true;
  try {
    await syncDevices();
  } catch {
    synced = false;
    results.forEach((r, i) => { if (r.status === "fulfilled") targets[i][1].value = value; });
  }
  setBulkBusy(false);
  btn.textContent = btnText;
  if (!synced) renderGrid();

  const failed = results
    .map((r, i) => (r.status === "rejected" ? `${label(targets[i])} (${r.reason?.message || "lỗi"})` : null))
    .filter(Boolean);
  const okCount = targets.length - failed.length;
  let msg = `${value ? "Bật" : "Tắt"} thành công ${okCount}/${targets.length} nút`;
  if (failed.length) msg += `. Thất bại ${failed.length}: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? "…" : ""}`;
  if (!synced) msg += ". (Chưa lấy được trạng thái thật, hãy bấm ⟳)";
  toast(msg + ".", failed.length > 0 || !synced);
}

let loading = false;
async function load() {
  if (loading) return; // bấm ⟳ liên tục: chỉ 1 yêu cầu, tránh kết quả cũ ghi đè kết quả mới
  loading = true;
  els.emptyRetry.disabled = true;
  els.refresh.disabled = true;
  els.refresh.setAttribute("aria-busy", "true");
  try {
    await syncDevices();
  } catch (e) {
    if (e instanceof Api.AuthError) return showLogin(e.message);
    els.summary.textContent = "Không tải được thiết bị";
    setConn(false);
    els.grid.innerHTML = "";
    showEmpty("Không tải được thiết bị: " + e.message);
    toast(e.message, true);
  } finally {
    loading = false;
    els.emptyRetry.disabled = false;
    els.refresh.disabled = false;
    els.refresh.setAttribute("aria-busy", "false");
  }
}

/* ---------- Đăng nhập ---------- */
const login = { box: $("login"), form: $("loginForm"), pw: $("password"), btn: $("btnLogin"), err: $("loginError") };

function showLogin(message = "") {
  clearTimeout(verifyTimer);
  verifyQueue.clear();
  if (!sheet.el.hidden) closeSheet(false);
  closeConfirm(false);
  login.err.textContent = message;
  login.box.hidden = false;
  $("main").hidden = true;
  $("btnLogout").hidden = true;
  login.pw.value = "";
  login.pw.focus();
}
function hideLogin() {
  login.box.hidden = true;
  $("main").hidden = false;
  $("btnLogout").hidden = !Api.needsLogin;
}

login.form.onsubmit = async (e) => {
  e.preventDefault();
  login.btn.disabled = true;
  login.btn.textContent = "Đang đăng nhập…";
  login.err.textContent = "";
  try {
    const password = login.pw.value;
    await Api.login(password);
    // Nhờ trình duyệt lưu mật khẩu (Chrome, Edge hiện hộp thoại "Lưu mật khẩu?")
    if (window.PasswordCredential) {
      navigator.credentials
        .store(new PasswordCredential({ id: "tuya-home", password, name: "Nhà Thông Minh" }))
        .catch(() => {});
    }
    hideLogin();
    load();
  } catch (err) {
    login.err.textContent = err.message;
    login.pw.select();
  } finally {
    login.btn.disabled = false;
    login.btn.textContent = "Đăng nhập";
  }
};
$("btnLogout").onclick = () => {
  Api.logout();
  state.devices = [];
  showLogin("Đã đăng xuất");
};

async function start() {
  try {
    if (await Api.checkSession()) { hideLogin(); load(); }
    else showLogin();
  } catch (e) {
    showLogin(e.message);
  }
}

/* ---------- Khởi động ---------- */
function setConn(ok) {
  // ok: true = đã kết nối, false = lỗi, null = đang kết nối
  els.conn.lastChild.textContent = Api.isMock ? "Chế độ demo"
    : ok === null ? "Đang kết nối…" : ok ? "Đã kết nối Tuya" : "Lỗi kết nối Tuya";
  els.conn.classList.toggle("online", !Api.isMock && ok === true);
  els.conn.classList.toggle("error", !Api.isMock && ok === false);
}
setConn(null);
els.search.oninput = (e) => { state.query = e.target.value; renderGrid(); };
els.refresh.onclick = load;
els.allOn.onclick = () => setAll(true);
els.allOff.onclick = () => setAll(false);

/* ---------- Bảng chức năng thiết bị ---------- */
const sheet = {
  el: $("sheet"), title: $("sheetTitle"), sub: $("sheetSub"), back: $("sheetBack"),
  close: $("sheetClose"), menu: $("sheetMenu"), logs: $("sheetLogs"), list: $("logList"),
  more: $("logMore"), days: $("logDays"), kinds: $("logKinds"), note: $("logNote"),
  logsItem: $("sheetMenu").querySelector('[data-action="logs"]'),
};
const logState = { deviceId: null, entries: [], cursor: null, kind: "all", loading: false };
let logReq = 0;            // tăng mỗi lần tải lại: bỏ qua kết quả của yêu cầu cũ
let sheetReturnFocus = null;

function currentDevice() {
  return state.devices.find((d) => d.id === logState.deviceId);
}

/** Dọn dữ liệu nhật ký (giữ bộ lọc loại sự kiện) và huỷ yêu cầu cũ. */
function resetLogsData() {
  logReq++;
  logState.entries = [];
  logState.cursor = null;
  logState.loading = false;
  sheet.note.hidden = true;
  sheet.more.hidden = true;
}

/** Dọn toàn bộ khi mở thiết bị khác: dữ liệu + bộ lọc về "Tất cả". */
function resetLogs() {
  resetLogsData();
  logState.kind = "all";
  sheet.kinds.querySelectorAll(".chip").forEach((c) => {
    const on = c.dataset.kind === "all";
    c.classList.toggle("active", on);
    c.setAttribute("aria-pressed", String(on));
  });
  sheet.list.innerHTML = "";
}

function openSheet(deviceId, trigger) {
  sheetReturnFocus = trigger || document.activeElement;
  logState.deviceId = deviceId;
  resetLogs(); // dọn nhật ký của thiết bị trước
  const dev = currentDevice();
  sheet.sub.textContent = dev ? `${dev.room} · ${dev.online ? "Trực tuyến" : "Ngoại tuyến"}` : "";
  showMenu();
  sheet.el.hidden = false;
  document.body.style.overflow = "hidden";
  sheet.logsItem.focus();
}
function closeSheet(restoreFocus = true) {
  sheet.el.hidden = true;
  document.body.style.overflow = "";
  logReq++; // huỷ yêu cầu nhật ký đang chạy
  if (!restoreFocus) return;
  // Trả focus về tên thiết bị (nút có thể đã được vẽ lại do tự làm mới)
  const target = sheetReturnFocus?.isConnected ? sheetReturnFocus
    : document.querySelector(`.name[data-dev="${CSS.escape(logState.deviceId || "")}"]`);
  target?.focus();
}
function showMenu() {
  sheet.menu.hidden = false;
  sheet.logs.hidden = true;
  sheet.back.hidden = true;
  const dev = currentDevice();
  sheet.title.textContent = dev ? dev.name : "Thiết bị";
}
function showLogs() {
  sheet.menu.hidden = true;
  sheet.logs.hidden = false;
  sheet.back.hidden = false;
  sheet.title.textContent = "Nhật ký · " + (currentDevice()?.name || "");
  sheet.kinds.querySelector(".chip.active")?.focus();
  loadLogs(true);
}

const pad = (n) => String(n).padStart(2, "0");
function dayLabel(t) {
  const d = new Date(t), today = new Date();
  const yest = new Date(); yest.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Hôm nay";
  if (d.toDateString() === yest.toDateString()) return "Hôm qua";
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

function matchKind(e) {
  const k = logState.kind;
  if (k === "all") return true;
  if (k === "conn") return e.kind === "online" || e.kind === "offline";
  if (k === "switch") return e.kind === "switch" || e.kind === "command";
  return e.kind === k;
}

function showLogSkeleton() {
  sheet.list.innerHTML = "";
  const label = document.createElement("p");
  label.className = "visually-hidden";
  label.textContent = "Đang tải nhật ký…";
  sheet.list.appendChild(label);
  for (let i = 0; i < 6; i++) {
    const row = document.createElement("div");
    row.className = "log-row skeleton";
    row.setAttribute("aria-hidden", "true");
    row.innerHTML = '<span class="log-dot"></span><div class="log-main"><div class="sk sk-text"></div><div class="sk sk-src"></div></div><span class="sk sk-time"></span>';
    sheet.list.appendChild(row);
  }
}

function logMessage(text, retry) {
  sheet.list.innerHTML = "";
  const box = document.createElement("div");
  box.className = "log-empty";
  const p = document.createElement("p");
  p.textContent = text;
  box.appendChild(p);
  if (retry) {
    const b = document.createElement("button");
    b.className = "btn";
    b.type = "button";
    b.textContent = "⟳ Thử lại";
    b.onclick = () => loadLogs(true);
    box.appendChild(b);
  }
  sheet.list.appendChild(box);
}

function renderLogs() {
  const items = logState.entries.filter(matchKind);
  sheet.list.innerHTML = "";
  if (!items.length) {
    logMessage(logState.entries.length ? "Không có sự kiện nào thuộc loại này." : "Không có sự kiện nào trong khoảng thời gian này.");
  }
  let lastDay = "";
  for (const e of items) {
    const day = dayLabel(e.time);
    if (day !== lastDay) {
      const h = document.createElement("div");
      h.className = "log-day";
      h.textContent = day;
      sheet.list.appendChild(h);
      lastDay = day;
    }
    const row = document.createElement("div");
    row.className = "log-row " + (e.kind === "switch" ? (e.on ? "switch-on" : "switch-off") : e.kind);
    row.innerHTML = '<span class="log-dot"></span><div class="log-main"><div class="log-text"></div><div class="log-src"></div></div><span class="log-time"></span>';
    row.querySelector(".log-text").textContent = e.text;
    row.querySelector(".log-src").textContent = e.source || "";
    const d = new Date(e.time);
    row.querySelector(".log-time").textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    sheet.list.appendChild(row);
  }
  sheet.more.hidden = !logState.cursor;
}

async function loadLogs(reset) {
  if (!reset && logState.loading) return;
  if (reset) {
    resetLogsData();
    showLogSkeleton();
  }
  const req = logReq;
  logState.loading = true;
  sheet.list.setAttribute("aria-busy", "true");
  sheet.more.disabled = true;
  sheet.more.textContent = "Đang tải…";
  try {
    const r = await Api.getLogs(logState.deviceId, { days: Number(sheet.days.value), cursor: logState.cursor });
    if (req !== logReq) return; // đã đổi thiết bị / khoảng thời gian / đóng bảng
    logState.entries.push(...r.logs);
    logState.cursor = r.nextCursor;
    sheet.note.hidden = r.stored !== false;
    sheet.note.textContent = "Chưa có database lưu trữ: chỉ xem được tối đa 7 ngày gần nhất.";
    renderLogs();
  } catch (e) {
    if (req !== logReq) return;
    if (e instanceof Api.AuthError) return showLogin(e.message);
    if (logState.entries.length) toast("Không tải thêm được nhật ký: " + e.message, true);
    else logMessage("Không tải được nhật ký: " + e.message, true);
  } finally {
    if (req === logReq) {
      logState.loading = false;
      sheet.list.setAttribute("aria-busy", "false");
      sheet.more.disabled = false;
      sheet.more.textContent = "Tải thêm";
    }
  }
}
sheet.logsItem.onclick = showLogs;
sheet.back.onclick = () => { logReq++; showMenu(); sheet.logsItem.focus(); };
sheet.close.onclick = () => closeSheet();
sheet.el.addEventListener("click", (e) => { if (e.target === sheet.el) closeSheet(); });
sheet.more.onclick = () => loadLogs(false);
sheet.days.onchange = () => loadLogs(true);
sheet.kinds.addEventListener("click", (e) => {
  const b = e.target.closest("[data-kind]");
  if (!b) return;
  logState.kind = b.dataset.kind;
  sheet.kinds.querySelectorAll(".chip").forEach((c) => {
    c.classList.toggle("active", c === b);
    c.setAttribute("aria-pressed", String(c === b));
  });
  if (!logState.loading) renderLogs();
});

/* ---------- Bàn phím: Esc để đóng, giữ Tab trong hộp thoại đang mở ---------- */
function focusables(container) {
  return [...container.querySelectorAll("button, select, input, [href], [tabindex]:not([tabindex='-1'])")]
    .filter((el) => !el.disabled && !el.hidden && el.offsetParent !== null);
}
document.addEventListener("keydown", (e) => {
  const open = !confirmBox.el.hidden ? confirmBox.el : !sheet.el.hidden ? sheet.el : null;
  if (!open) return;
  if (e.key === "Escape") {
    e.preventDefault();
    if (open === confirmBox.el) closeConfirm(false); else closeSheet();
  } else if (e.key === "Tab") {
    const list = focusables(open);
    if (!list.length) return;
    const first = list[0], last = list[list.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    else if (!open.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
  }
});

/* ---------- Tự làm mới trạng thái ----------
 * Bắt thay đổi từ công tắc tay, app Smart Life, Google Home/Gemini.
 * Chỉ chạy khi tab đang mở trên màn hình, để không tốn lượt gọi API Tuya. */
const REFRESH_MS = 20_000;
let refreshing = false;

async function refresh() {
  if (refreshing || loading || pending > 0 || bulkBusy || verifyQueue.size || document.hidden || !login.box.hidden) return;
  refreshing = true;
  try {
    const list = await Api.getDevices();
    if (pending > 0 || bulkBusy || verifyQueue.size) return; // vừa có người bấm trong lúc chờ -> bỏ kết quả cũ
    if (JSON.stringify(list) !== JSON.stringify(state.devices)) {
      state.devices = list;
      renderRooms();
      renderGrid();
    }
    setConn(true);
  } catch (e) {
    if (e instanceof Api.AuthError) showLogin(e.message);
    else setConn(false);
  } finally {
    refreshing = false;
  }
}
setInterval(refresh, REFRESH_MS);
// Quay lại tab / mở lại điện thoại -> cập nhật ngay
document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });

start();

// Cho phép cài trang lên màn hình chính như ứng dụng (Android/iPhone)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}
