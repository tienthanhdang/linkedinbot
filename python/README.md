# LinkedIn Bot – dùng API chính thức của LinkedIn

Claude soạn bài song ngữ Việt/Anh, bot đăng bài lên LinkedIn qua API chính thức (không qua Taplio), chạy tự động bằng Windows Task Scheduler.

## 1. Tạo LinkedIn app (5 phút, làm 1 lần)
1. Vào https://www.linkedin.com/developers/apps → **Create app** (cần gắn với 1 LinkedIn Company Page, có thể dùng trang TeamWork).
2. Tab **Products** → bấm Request access cho **Sign In with LinkedIn using OpenID Connect** và **Share on LinkedIn** (được duyệt ngay).
3. Tab **Auth** → thêm Redirect URL: `http://localhost:8765/callback`. Copy **Client ID** và **Client Secret**.

## 2. Lấy Anthropic API key
https://console.anthropic.com → API Keys → Create key.

## 3. Cài đặt
Giải nén thư mục, double-click **`setup_windows.bat`**:
- Lần 1: tự mở file `.env` → dán Client ID, Client Secret, API key → lưu → chạy lại `setup_windows.bat`.
- Lần 2: mở trình duyệt để đăng nhập LinkedIn → tạo lịch **Thứ 2/4/6 lúc 08:45**.

## 4. Hằng ngày
- Bot tự soạn bài vào `queue\drafts\`. Mở file `.md`, sửa nếu cần.
- Muốn đăng bài nào → **chuyển file sang `queue\approved\`**. Mỗi lần chạy, bot đăng 1 bài, sau đó chuyển bài đó sang `queue\posted\`.
- Không muốn duyệt nữa → đặt `AUTO_PUBLISH=true` trong `.env`.
- Sửa chủ đề trong `topics.txt`. Xem log trong `bot.log`.

## Lệnh thủ công
```
.venv\Scripts\python linkedin_bot.py generate -n 3    # soạn 3 bài ngay
.venv\Scripts\python linkedin_bot.py publish --dry-run  # xem trước bài sẽ đăng
.venv\Scripts\python linkedin_bot.py publish            # đăng ngay 1 bài đã duyệt
.venv\Scripts\python linkedin_bot.py status
```

## Lưu ý
- Token LinkedIn hết hạn sau **60 ngày** → chạy lại `linkedin_bot.py auth`.
- Máy phải bật vào giờ chạy (Task Scheduler bỏ qua nếu máy tắt).
- Nếu lỗi `LinkedIn API 426` (phiên bản API cũ) → đổi `LINKEDIN_API_VERSION` sang tháng gần nhất, ví dụ `202612`.
- API cá nhân của LinkedIn chỉ cho **đăng bài**; đọc thống kê, bình luận, gửi kết nối cần quyền Partner, nên bot không làm các việc này.
