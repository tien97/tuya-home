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

## Nối với Tuya thật
Xem chú thích đầu file `js/api.js`. Cần một backend riêng giữ Access Secret;
GitHub Pages chỉ phục vụ file tĩnh nên không chạy được backend.
