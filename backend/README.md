# Backend – Cloudflare Worker

- Đăng nhập bằng mật khẩu (token ký HMAC, hiệu lực 30 ngày, giới hạn 5 lần thử/phút/IP).
- Điều khiển công tắc qua Tuya Cloud OpenAPI (chỉ cho phép lệnh bật/tắt `switch`, `switch_1..8`, `switch_led`).

| Đường dẫn | Mô tả |
|---|---|
| `POST /api/login` `{ "password": "..." }` | Trả về `{ token, expiresAt }` |
| `GET /api/me` (header `Authorization: Bearer <token>`) | Kiểm tra phiên |
| `GET /api/devices` | Danh sách công tắc thật từ Tuya |
| `POST /api/devices/:id/commands` `{ "code": "switch_1", "value": true }` | Bật/tắt một nút |

## Bí mật cần đặt (không bao giờ ghi vào code / GitHub)
- `APP_PASSWORD` – mật khẩu đăng nhập trang. Nên dài, khó đoán.
- `SESSION_SECRET` – chuỗi ngẫu nhiên ≥ 32 ký tự. Đổi chuỗi này = đăng xuất mọi thiết bị.
- `TUYA_ACCESS_ID`, `TUYA_ACCESS_SECRET` – khoá của Cloud Project trên iot.tuya.com.

Trung tâm dữ liệu Tuya đặt bằng `TUYA_REGION` trong `wrangler.toml`
(`sg`, `us`, `ueaz`, `eu`, `weaz`, `in`, `cn`).

## Cách 1 – Triển khai bằng giao diện Cloudflare (không cần cài gì)
1. Đăng nhập https://dash.cloudflare.com → **Workers & Pages** → **Create** → **Import a repository**.
2. Chọn repo `tuya-home`, đặt **Root directory** = `backend`, bấm Deploy.
   Từ đó mỗi lần đẩy code lên `main`, Cloudflare tự triển khai lại.
3. Vào Worker vừa tạo → **Settings → Variables and Secrets** → thêm 2 mục kiểu **Secret**:
   `APP_PASSWORD`, `SESSION_SECRET`.
4. Ghi lại địa chỉ Worker (dạng `https://tuya-home.<tên>.workers.dev`).

## Cách 2 – Dòng lệnh
```bash
cd backend
npm install
npx wrangler login
npx wrangler secret put APP_PASSWORD
npx wrangler secret put SESSION_SECRET
npx wrangler deploy
```

## Chạy thử trên máy
```bash
cp .dev.vars.example .dev.vars   # sửa mật khẩu trong đó
npm install
npm run dev     # http://localhost:8787
npm test
```

## Nối giao diện
Trong `js/api.js` ở thư mục gốc, đặt `API_URL` = địa chỉ Worker.
Nếu giao diện chạy ở địa chỉ khác, thêm địa chỉ đó vào `ALLOWED_ORIGINS` trong `wrangler.toml`.
