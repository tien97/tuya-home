const state = { devices: [], room: "Tất cả", query: "" };
// Số lệnh bật/tắt đang gửi: khi > 0 thì tạm dừng tự làm mới để không ghi đè trạng thái
let pending = 0;

const $ = (id) => document.getElementById(id);
const els = {
  grid: $("grid"), rooms: $("rooms"), empty: $("empty"), summary: $("summary"),
  search: $("search"), toast: $("toast"), conn: $("conn"), tpl: $("cardTpl"),
};

/* ---------- Thông báo ---------- */
let toastTimer;
function toast(msg, isError = false) {
  els.toast.textContent = msg;
  els.toast.classList.toggle("error", isError);
  els.toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2200);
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
  els.rooms.innerHTML = "";
  rooms.forEach((r) => {
    const b = document.createElement("button");
    b.className = "chip" + (r === state.room ? " active" : "");
    b.textContent = r;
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

function renderGrid() {
  const list = visibleDevices();
  els.grid.innerHTML = "";
  els.empty.hidden = list.length > 0;
  els.empty.textContent = state.devices.length
    ? "Không có thiết bị nào khớp."
    : "Chưa có thiết bị nào. Hãy kiểm tra đã liên kết app Smart Life với Cloud Project trên iot.tuya.com.";

  list.forEach((dev) => {
    const card = els.tpl.content.firstElementChild.cloneNode(true);
    card.classList.toggle("offline", !dev.online);
    const nameBtn = card.querySelector(".name");
    nameBtn.textContent = dev.name;
    nameBtn.onclick = () => openSheet(dev.id);
    card.querySelector(".meta").textContent =
      `${dev.room} · ${dev.gangs.length} nút`;

    const status = card.querySelector(".status");
    status.textContent = dev.online ? "Trực tuyến" : "Ngoại tuyến";
    status.classList.toggle("off", !dev.online);

    const gangsEl = card.querySelector(".gangs");
    dev.gangs.forEach((g) => {
      const row = document.createElement("div");
      row.className = "gang" + (g.value ? " on" : "");
      row.innerHTML = `
        <span class="gang-label"><span class="bulb">💡</span><span></span></span>
        <label class="toggle">
          <input type="checkbox" ${g.value ? "checked" : ""} ${dev.online ? "" : "disabled"} />
          <span class="slider"></span>
        </label>`;
      row.querySelector(".gang-label span:last-child").textContent = g.name;
      const input = row.querySelector("input");
      input.setAttribute("aria-label", `${dev.name} – ${g.name}`);
      input.onchange = () => toggleGang(dev, g, input.checked, row);
      gangsEl.appendChild(row);
    });

    els.grid.appendChild(card);
  });
  renderSummary();
}

/* ---------- Hành động ---------- */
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
    toast(`${gang.name}: ${value ? "BẬT" : "TẮT"}`);
  } catch (e) {
    input.checked = !value; // hoàn tác
    if (e instanceof Api.AuthError) return showLogin(e.message);
    toast(e.message, true);
  } finally {
    toggle.classList.remove("busy");
    pending--;
    input.disabled = !dev.online;
    renderSummary();
  }
}

async function setAll(value) {
  const targets = visibleDevices()
    .filter((d) => d.online)
    .flatMap((d) => d.gangs.filter((g) => g.value !== value).map((g) => [d, g]));
  if (!targets.length) return toast("Không có gì cần thay đổi");
  pending++;
  const results = await Promise.allSettled(
    targets.map(([d, g]) => Api.setSwitch(d.id, g.code, value).then(() => (g.value = value)))
  ).finally(() => pending--);
  const fail = results.filter((r) => r.status === "rejected").length;
  renderGrid();
  toast(fail ? `${fail} thao tác thất bại` : `Đã ${value ? "bật" : "tắt"} ${targets.length} nút`, !!fail);
}

async function load() {
  try {
    state.devices = await Api.getDevices();
    setConn(true);
    renderRooms();
    renderGrid();
  } catch (e) {
    if (e instanceof Api.AuthError) return showLogin(e.message);
    els.summary.textContent = "Không tải được thiết bị";
    setConn(false);
    els.grid.innerHTML = "";
    els.empty.hidden = false;
    els.empty.textContent = "Không tải được thiết bị: " + e.message;
    toast(e.message, true);
  }
}

/* ---------- Đăng nhập ---------- */
const login = { box: $("login"), form: $("loginForm"), pw: $("password"), btn: $("btnLogin"), err: $("loginError") };

function showLogin(message = "") {
  if (!sheet.el.hidden) closeSheet();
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
$("btnRefresh").onclick = load;
$("btnAllOn").onclick = () => setAll(true);
$("btnAllOff").onclick = () => setAll(false);

/* ---------- Bảng chức năng thiết bị ---------- */
const sheet = {
  el: $("sheet"), title: $("sheetTitle"), sub: $("sheetSub"), back: $("sheetBack"),
  menu: $("sheetMenu"), logs: $("sheetLogs"), list: $("logList"), more: $("logMore"),
  days: $("logDays"), kinds: $("logKinds"),
};
const logState = { deviceId: null, entries: [], cursor: null, kind: "all", loading: false };

function currentDevice() {
  return state.devices.find((d) => d.id === logState.deviceId);
}

function openSheet(deviceId) {
  logState.deviceId = deviceId;
  const dev = currentDevice();
  sheet.title.textContent = dev ? dev.name : "Thiết bị";
  sheet.sub.textContent = dev ? `${dev.room} · ${dev.online ? "Trực tuyến" : "Ngoại tuyến"}` : "";
  showMenu();
  sheet.el.hidden = false;
  document.body.style.overflow = "hidden";
}
function closeSheet() {
  sheet.el.hidden = true;
  document.body.style.overflow = "";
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

function renderLogs() {
  const items = logState.entries.filter(matchKind);
  sheet.list.innerHTML = "";
  if (!items.length && !logState.loading) {
    const p = document.createElement("p");
    p.className = "log-empty";
    p.textContent = logState.entries.length ? "Không có sự kiện nào thuộc loại này." : "Không có sự kiện nào trong khoảng thời gian này.";
    sheet.list.appendChild(p);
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
  if (logState.loading) return;
  if (reset) { logState.entries = []; logState.cursor = null; }
  logState.loading = true;
  sheet.more.disabled = true;
  if (reset) sheet.list.innerHTML = '<p class="log-empty">Đang tải nhật ký…</p>';
  const id = logState.deviceId;
  try {
    const r = await Api.getLogs(id, { days: Number(sheet.days.value), cursor: logState.cursor });
    if (id !== logState.deviceId) return; // đã chuyển sang thiết bị khác
    logState.entries.push(...r.logs);
    logState.cursor = r.nextCursor;
    const note = $("logNote");
    note.hidden = r.stored !== false;
    note.textContent = "Chưa có database lưu trữ: chỉ xem được tối đa 7 ngày gần nhất.";
  } catch (e) {
    if (e instanceof Api.AuthError) { closeSheet(); return showLogin(e.message); }
    sheet.list.innerHTML = "";
    const p = document.createElement("p");
    p.className = "log-empty";
    p.textContent = "Không tải được nhật ký: " + e.message;
    sheet.list.appendChild(p);
    return;
  } finally {
    logState.loading = false;
    sheet.more.disabled = false;
  }
  renderLogs();
}

sheet.menu.querySelector('[data-action="logs"]').onclick = showLogs;
sheet.back.onclick = showMenu;
$("sheetClose").onclick = closeSheet;
sheet.el.addEventListener("click", (e) => { if (e.target === sheet.el) closeSheet(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !sheet.el.hidden) closeSheet(); });
sheet.more.onclick = () => loadLogs(false);
sheet.days.onchange = () => loadLogs(true);
sheet.kinds.addEventListener("click", (e) => {
  const b = e.target.closest("[data-kind]");
  if (!b) return;
  logState.kind = b.dataset.kind;
  sheet.kinds.querySelectorAll(".chip").forEach((c) => c.classList.toggle("active", c === b));
  renderLogs();
});

/* ---------- Tự làm mới trạng thái ----------
 * Bắt thay đổi từ công tắc tay, app Smart Life, Google Home/Gemini.
 * Chỉ chạy khi tab đang mở trên màn hình, để không tốn lượt gọi API Tuya. */
const REFRESH_MS = 20_000;
let refreshing = false;

async function refresh() {
  if (refreshing || pending > 0 || document.hidden || !login.box.hidden) return;
  refreshing = true;
  try {
    const list = await Api.getDevices();
    if (pending > 0) return; // vừa có người bấm trong lúc chờ -> bỏ kết quả cũ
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
