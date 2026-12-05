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
    card.querySelector(".name").textContent = dev.name;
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
