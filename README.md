# Nhà Thông Minh – Điều khiển công tắc Tuya

Giao diện web tĩnh (HTML/CSS/JS) để điều khiển các công tắc Tuya trong nhà.
Hiện đang chạy ở **chế độ demo** (dữ liệu giả lập, lưu trong trình duyệt).

## Chạy thử trên máy
```bash
python3 -m http.server 8000
```
Mở http://localhost:8000

## Đưa lên GitHub Pages
Settings → Pages → Source: *Deploy from a branch* → Branch: `main` / `(root)` → Save.
Trang sẽ có địa chỉ `https://<tên-tài-khoản>.github.io/<tên-repo>/`.

## Backend & đăng nhập
Backend chạy trên Cloudflare Workers, nằm trong thư mục [`backend/`](backend/README.md).
Khi `API_URL` trong `js/api.js` được đặt, trang sẽ yêu cầu đăng nhập.
Để trống thì trang chạy demo, không cần đăng nhập.
