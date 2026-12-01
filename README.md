# LinkedIn Bot

Claude soạn bài LinkedIn song ngữ Việt/Anh (SAP IBP, S/4HANA, chuỗi cung ứng), anh duyệt trên trang web, bot tự đăng qua **API chính thức của LinkedIn**. Không qua Taplio hay dịch vụ trung gian.

| Thư mục | Chạy ở đâu |
|---|---|
| `/` (src/, wrangler.toml) | **Cloudflare Workers**: chạy 24/7, không cần bật máy (khuyên dùng) |
| `python/` | Máy Windows + Task Scheduler (bản dự phòng) |

## Hoạt động thế nào
- **Thứ 2, 4, 6 lúc 08:45 (giờ VN)**: Cron Trigger chạy → nếu còn ít hơn 2 bài chờ, Claude soạn thêm → đăng **1 bài đã duyệt** lên LinkedIn.
- **Trang quản trị** (`https://linkedin-bot.<tên-anh>.workers.dev`): xem, sửa, ✅ Duyệt, 🚀 Đăng ngay, ✍️ Soạn thêm, xem nhật ký.
- `AUTO_PUBLISH = "true"` trong `wrangler.toml` → bỏ bước duyệt.

---

## Cài đặt trên Cloudflare (khoảng 15 phút, làm 1 lần)

### Bước 1 – Deploy từ GitHub
1. Vào https://dash.cloudflare.com → **Workers & Pages** → **Create** → **Import a repository**.
2. Kết nối GitHub, chọn repo **`linkedinbot`** → **Deploy** (để mặc định mọi thiết lập).
3. Sau khi deploy xong, ghi lại URL dạng `https://linkedin-bot.<tên-anh>.workers.dev`.

> Từ nay mỗi lần đẩy code lên nhánh `main`, Cloudflare tự deploy lại.
> Nếu bước deploy báo lỗi KV thiếu `id`: vào **Storage & Databases → KV → Create** tên `linkedin-bot-BOT`, copy ID, thêm dòng `id = "<ID>"` dưới `binding = "BOT"` trong `wrangler.toml`, rồi đẩy code lên lại.

### Bước 2 – Tạo LinkedIn app
1. https://www.linkedin.com/developers/apps → **Create app** (gắn với Company Page, ví dụ TeamWork).
2. Tab **Products** → Request access: **Sign In with LinkedIn using OpenID Connect** và **Share on LinkedIn**.
3. Tab **Auth** → *Authorized redirect URLs* → thêm:
   `https://linkedin-bot.<tên-anh>.workers.dev/auth/callback`
4. Copy **Client ID** và **Primary Client Secret**.

### Bước 3 – Khai báo secrets trên Cloudflare
Worker `linkedin-bot` → **Settings → Variables and Secrets** → **Add**, chọn kiểu **Secret**:

| Tên | Giá trị |
|---|---|
| `LINKEDIN_CLIENT_ID` | từ bước 2 |
| `LINKEDIN_CLIENT_SECRET` | từ bước 2 |
| `ANTHROPIC_API_KEY` | https://console.anthropic.com → API Keys |
| `ADMIN_PASSWORD` | mật khẩu tự đặt để vào trang quản trị |

### Bước 4 – Đăng nhập LinkedIn
Mở URL của worker → trình duyệt hỏi đăng nhập (tên đăng nhập gõ bất kỳ, mật khẩu = `ADMIN_PASSWORD`) → bấm **Đăng nhập LinkedIn** → cho phép.
Xong. Bấm **✍️ Soạn thêm 1 bài** để thử ngay.

---

## Lưu ý
- Token LinkedIn hết hạn sau **60 ngày**: trang quản trị hiện ngày hết hạn, khi đó bấm **Đăng nhập lại**.
- Lỗi `LinkedIn API 426` → đổi `LINKEDIN_API_VERSION` trong `wrangler.toml` sang tháng gần nhất (ví dụ `202612`).
- Đổi chủ đề trong `src/topics.js`; đổi phong cách viết trong `systemPrompt()` ở `src/lib.js`.
- API LinkedIn cho tài khoản cá nhân chỉ cho phép **đăng bài**. Đọc thống kê, trả lời bình luận, gửi lời mời kết nối cần quyền Partner nên bot không làm.

## Phát triển
```
npm install
npm test          # test với KV/LinkedIn/Anthropic giả lập
npx wrangler dev  # chạy thử local (đặt secrets trong file .dev.vars)
```
