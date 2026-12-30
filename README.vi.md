# AIGC Lab

[English](README.md) · **Tiếng Việt**

Chạy cùng một đầu vào trên nhiều model tạo ảnh hoặc video rồi so sánh kết quả, kèm latency, chi phí và đánh giá của bạn. Dùng [Alibaba Cloud Model Studio](https://www.alibabacloud.com/help/en/model-studio/) và Aidge. Chạy local bằng Bun, hoặc trên Cloudflare Workers.

![Một lần chạy so sánh ba mô hình Qwen Image, mỗi mô hình kèm latency, kích thước và chi phí](docs/screenshots/model-comparison.jpg)

## Tính năng

- **Image và Video Lab:** một task, nhiều model, dùng `@` để tham chiếu trong prompt. Chế độ video (text, ảnh, keyframe hoặc tham chiếu thành video) được chọn theo đầu vào.
- **So sánh:** bảng thống kê, xem cạnh nhau, blind mode, like/dislike và leaderboard.
- **Model registry:** thêm, sửa và đặt model mặc định ngay trên giao diện.
- **Dịch:** dịch ảnh và video qua Aidge, từ URL công khai hoặc, khi chạy local, từ [file tải lên](docs/reference.md#translation-file-upload) (cần bucket Cloudflare R2 của bạn).
- **Kiểm tra ảnh:** kiểm tra trong suốt (alpha thật, nền ca-rô giả, vệt mờ sót lại) và so pixel (heatmap, thanh trượt, PSNR). Mở từ sidebar hoặc từ thẻ kết quả; ảnh không rời khỏi trình duyệt.
- **Ad canvas:** biến brief sản phẩm thành video quảng cáo trên node canvas.
- **History:** toàn bộ ảnh của mọi project, có bộ lọc, đánh giá và tải ZIP.

Chi tiết xem [tài liệu tham chiếu](docs/reference.md) (tiếng Anh).

## Bắt đầu nhanh

Cần [Bun](https://bun.sh) 1.3 trở lên.

```bash
bun install
bun start
```

Mở <http://127.0.0.1:4173>, rồi nhập endpoint và API key trong **Global settings** → **Credentials**.

Chưa có key? Chạy mock server, rồi đặt endpoint là `http://127.0.0.1:4199` và key là `good-key`:

```bash
bun run mock
```

Dữ liệu nằm trong `./images/`. Cổng, biến môi trường và quy tắc credentials xem [tài liệu tham chiếu](docs/reference.md#configuration).

## Deploy lên Cloudflare

App cũng chạy được trên gói Workers Free, có mật khẩu bảo vệ, dùng D1 cho dữ liệu và R2 cho file (file tải lên và kết quả được giữ 72 giờ). Trên đó canvas không tách hoặc ghép clip được. Xem [hướng dẫn deploy](docs/cloudflare-deployment.md) (tiếng Anh).

## Phát triển

```bash
bun test
bun run typecheck
```

Code server ở `src/server/`, giao diện ở `public/`, Worker ở `worker/`. Xem [CONTRIBUTING.md](CONTRIBUTING.md) và [roadmap](docs/roadmap.md).

## Bảo mật

App local chỉ dành cho một người dùng và chỉ lắng nghe loopback. API key lưu dạng văn bản thường trong `images/`, nên đừng commit hay chia sẻ thư mục đó. Xem [SECURITY.md](SECURITY.md).

## Giấy phép

[MIT](LICENSE)
