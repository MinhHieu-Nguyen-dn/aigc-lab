# Image Model Lab

[English](README.md) · **Tiếng Việt**

Studio chạy local để so sánh các mô hình tạo ảnh cạnh nhau. Viết một prompt, chọn nhiều mô hình, rồi xem ảnh của từng mô hình cùng latency, kích thước, usage và chi phí ước tính. Hiện tại hỗ trợ các mô hình Qwen Image trên [Alibaba Cloud Model Studio](https://www.alibabacloud.com/help/en/model-studio/); các nhà cung cấp khác (OpenAI GPT Image, v.v.) nằm trong [roadmap](#roadmap).

Mọi thứ chạy trên máy bạn: server Bun chỉ lắng nghe `127.0.0.1`, một file SQLite, và giao diện JavaScript thuần, không cần build, không dùng CDN. Dữ liệu nằm trong `./images/` và không gửi đi đâu ngoài endpoint mô hình và endpoint Aidge mà bạn cấu hình.

![Một lần chạy so sánh ba mô hình Qwen Image, mỗi mô hình kèm latency, kích thước và chi phí](docs/screenshots/model-comparison.jpg)

## Tính năng

- **Project và task** để tổ chức thí nghiệm; mọi thứ được lưu lại sau khi khởi động lại.
- **Global settings** có hai tab. **Models** chứa model registry; **Credentials** chứa endpoint và key của Model Studio và Aidge, có kiểm tra kết nối không tốn phí khi lưu. Credentials Model Studio có thể ghi đè theo từng project. Xem [Credentials](#credentials) để biết mỗi giá trị lấy từ đâu.
- **So sánh song song**: một task chạy cùng input trên một hay nhiều mô hình cùng lúc. Một mô hình lỗi không ảnh hưởng các mô hình còn lại.
- **Thống kê theo mô hình**: latency, request id, kích thước thực, dung lượng file, số ảnh, seed, prompt đã được viết lại, usage thô và chi phí ước tính.
- **Ảnh tham chiếu có thứ tự** với `@` trong prompt, template chỉnh được (`image 1`, `image 2`, …) và bảng "View request" hiển thị đúng payload gửi đi.
- **Model registry** (Global settings → **Models**): mỗi loại mô hình một tab (Image generation, Video generation, Aidge translation). Mô hình được nhóm theo provider, và được thêm, sửa, nhân bản hoặc xoá qua form. Hiện chỉ có provider Alibaba Cloud Model Studio; provider mới cần có request adapter trước ([src/server/model-providers.ts](src/server/model-providers.ts)).
  - API: `GET /api/model-providers` liệt kê provider; `GET`/`PUT /api/catalog`, `/api/video-catalog` và `/api/translation-catalog` đọc và thay catalog của từng loại (body của translation là `{ models }`). Route: [src/server/routes/catalog-compile-run-routes.ts](src/server/routes/catalog-compile-run-routes.ts) và [worker/src/routes/catalog.ts](worker/src/routes/catalog.ts).
  - Một mô hình Aidge translation trỏ tới một operation của Aidge. Operation thêm vào phải nhận cùng tham số và trả về cùng dạng response với operation có sẵn (`ImageTranslationPro` hoặc `VideoTranslation`), vì phần xử lý request và kết quả dùng chung. Chi phí ước tính vẫn là của operation có sẵn ([src/server/translation-catalog-store.ts](src/server/translation-catalog-store.ts)).
- **History**: toàn bộ ảnh của mọi project, lọc theo project, task, model, prompt-extend và đánh giá; like/dislike (cũng bấm `l` / `k` trong trình xem); chuyển ảnh bằng phím mũi tên; tải một file ZIP chứa các ảnh đang lọc.
- **Video Lab**: task video chạy cùng một đầu vào trên nhiều model video của Model Studio. Prompt có thể chứa các tham chiếu `@image`, `@video`, `@audio` theo thứ tự. Chế độ được chọn tự động: chỉ có text → text-to-video, có tham chiếu `@` → reference-to-video, có khung đầu → image-to-video, khung đầu + cuối → keyframes. Model không hỗ trợ chế độ hoặc tham số sẽ bị làm mờ kèm lý do, và hiển thị chi phí ước tính.
  - Catalog mặc định (sửa được trong Global settings): Wan 3.0 Video / Video Prime, HappyWan / HappyWan Prime (`happywan`, `happywan-prime`; tối đa 45 giây; gửi theo định dạng request của Wan 3.0, chưa được kiểm chứng bằng lời gọi thật), PixVerse V6, Vidu Q3 Mix / Ad / Drama và Vidu Q2 Pro Fast. PixVerse và Vidu cần được kích hoạt trong console Model Studio trước.
  - Job chạy bất đồng bộ (submit rồi poll, tiếp tục sau khi khởi động lại); MP4 lưu trong `images/projects/…/runs/<runId>/` kèm latency, chi phí, request id và API request.
- **So sánh kết quả** (ảnh và video): bảng thống kê (nhanh nhất, rẻ nhất được tô sáng), focus mode 2–4 kết quả phát đồng bộ, blind mode ẩn tên model, like/dislike.
- **Leaderboard**: tỉ lệ like, tỉ lệ lỗi, latency và chi phí trung bình theo model, lọc theo tất cả, project hoặc task.
- **Công cụ dịch** (nhóm **Tools** ở sidebar, dùng Alibaba Cloud Aidge):
  - **Image Translation** (Aidge ImageTranslationPro): đồng bộ, có so sánh trước/sau giữa ảnh gốc và ảnh đã dịch.
  - **Video Translation** (Aidge VideoTranslation): bất đồng bộ; server tự poll kết quả và tiếp tục poll sau khi khởi động lại.
  - `POST /api/translations/image` và `/api/translations/video` nhận thêm key `model` (không bắt buộc) là tên một mô hình translation cùng loại; nếu không có, dùng mô hình đầu tiên ([src/server/translation-job-service.ts](src/server/translation-job-service.ts)).
  - Kết quả được tải về `images/translations/<jobId>/` (phục vụ qua `/files/translations/…`), nên vẫn còn sau khi link của Aidge hết hạn. Input phải là **URL công khai**: Aidge tự tải file về và không truy cập được `localhost`.

Catalog mặc định: Qwen Image 3.0, 3.0 Pro, 2.1 Pro và 2.1 Turbo. Sửa trong UI để thêm hoặc đổi tên mô hình.

| Soạn task: prompt, ảnh tham chiếu có thứ tự, chọn mô hình | History: số ảnh theo mô hình, bộ lọc, đánh giá, tải ZIP |
| --- | --- |
| ![Màn hình soạn task với prompt, ảnh tham chiếu và chọn mô hình](docs/screenshots/task-editor.jpg) | ![Màn hình History với số ảnh theo mô hình, bộ lọc và lưới ảnh](docs/screenshots/history.jpg) |

## Bắt đầu nhanh

Cần [Bun](https://bun.sh) 1.3 trở lên.

```bash
bun install
bun start
```

Mở <http://127.0.0.1:4173>, vào **Global settings** → **Credentials**, nhập endpoint và API key của Model Studio. Endpoint có thể là host trần như `ws-<id>.ap-southeast-1.maas.aliyuncs.com` hoặc base URL kết thúc bằng `/api/v1` hay `/compatible-mode/v1`; đường dẫn generation sẽ được tự thêm.

Chưa có key? Thử giao diện với mock server đi kèm:

```bash
bun run mock        # http://127.0.0.1:4199, API key: good-key
```

Sau đó đặt endpoint là `http://127.0.0.1:4199`.

Để dùng Image và Video Translation, thêm Aidge API key trong **Global settings** → **Credentials**. **Save & test** chạy một request kiểm tra không tốn phí trước khi bạn dịch.

## Cấu hình

| Biến         | Mặc định   | Ý nghĩa                              |
| ------------ | ---------- | ------------------------------------ |
| `PORT`       | `4173`     | Cổng trên `127.0.0.1`                |
| `IMAGES_DIR` | `./images` | Nơi lưu toàn bộ dữ liệu              |
| `PUBLIC_DIR` | `./public` | File giao diện được phục vụ cho UI   |
| `AIDGE_API_KEY` | không có | Aidge key dùng khi chưa lưu key (xem [Credentials](#credentials)) |
| `AIDGE_ENDPOINT` | `https://aidge.ap-southeast-1.aliyuncs.com` | Endpoint Aidge dùng khi chưa lưu endpoint |

Cấu trúc dữ liệu: `images/studio.db` (SQLite), `images/credentials.json` và `images/aidge-credentials.json` (đều mode `0600`), `images/projects/<project>/tasks/<task>/…` (ảnh tham chiếu và ảnh sinh ra), `images/translations/<jobId>/…` (ảnh và video đã dịch).

## Credentials

**App Bun chạy local.** Cả hai bộ credentials đều sửa được trong Global settings → Credentials.

- Model Studio: `images/credentials.json`, gồm một mục toàn cục và các mục ghi đè theo project (không bắt buộc). Không có fallback sang biến môi trường ([src/server/model-studio-auth-store.ts](src/server/model-studio-auth-store.ts)).
- Aidge: `images/aidge-credentials.json`. Nếu chưa lưu key, dùng `AIDGE_API_KEY`, nhưng chỉ khi endpoint đang dùng có cùng origin với `AIDGE_ENDPOINT` (hoặc endpoint mặc định), để key trong env không bị gửi tới host khác. Nếu chưa lưu endpoint, dùng `AIDGE_ENDPOINT`, nếu không có thì `https://aidge.ap-southeast-1.aliyuncs.com` ([src/server/aidge-auth-store.ts](src/server/aidge-auth-store.ts)).

**Cloudflare Worker.** Credentials chỉ lấy từ các Worker secret `MODEL_STUDIO_ENDPOINT`, `MODEL_STUDIO_API_KEY`, `AIDGE_ENDPOINT`, `AIDGE_API_KEY` và `AIDGE_AUTH_MODE` ([worker/src/context.ts](worker/src/context.ts)). Tab Credentials ở đó chỉ đọc và việc lưu bị từ chối ([worker/src/routes/credentials.ts](worker/src/routes/credentials.ts)). Đổi giá trị bằng `npx wrangler secret put <NAME>` trong `worker/`, hoặc chạy `node worker/scripts/set-secrets.mjs [imagesDir]` để chép giá trị toàn cục của Model Studio và Aidge từ app local vào các secret đó mà không in ra. Cách deploy Worker: xem [README tiếng Anh](README.md#deploy-to-cloudflare).

## Phát triển

```bash
bun test            # test API chạy với mock Model Studio trong cùng process
bun run typecheck
bun run mock:aidge  # mock Aidge tại http://127.0.0.1:4198, API key: good-aidge-key
```

Để thử các công cụ dịch với mock, chạy app với `AIDGE_ENDPOINT=http://127.0.0.1:4198` (hoặc đặt endpoint đó trong Global settings). Các điều kiện gây lỗi của mock được liệt kê ở phần đầu [scripts/mock-aidge.ts](scripts/mock-aidge.ts).

Code backend ở `src/server/`, frontend ở `public/`. Xem [CONTRIBUTING.md](CONTRIBUTING.md).

## Lưu ý bảo mật

App Bun là công cụ local cho một người dùng. Server chỉ lắng nghe loopback, từ chối `Host` và `Origin` lạ, và che API key trong mọi response. Key được lưu dạng văn bản thường trong `images/credentials.json` và `images/aidge-credentials.json` (chỉ bạn đọc được), nên đừng commit hay chia sẻ thư mục `images/`, và đừng mở cổng ra mạng. Cách báo lỗ hổng: xem [SECURITY.md](SECURITY.md).

## Roadmap

Mục tiêu tiếp theo là hỗ trợ nhiều nhà cung cấp sau một interface chung, để mọi task có thể so sánh mô hình giữa các hãng.

| Giai đoạn | Mục tiêu                                                                                      | Trạng thái |
| --------- | --------------------------------------------------------------------------------------------- | ---------- |
| 0         | Alibaba Cloud Model Studio (Qwen Image)                                                       | Xong       |
| 1         | Trừu tượng hoá provider: đưa Model Studio vào sau interface `ImageProvider`, không đổi hành vi | Dự kiến    |
| 2         | UI theo provider: credentials riêng từng provider, tham số theo khả năng của từng mô hình     | Dự kiến    |
| 3         | **OpenAI GPT Image** (generate và edit, kết quả base64, chi phí tính theo token)              | Dự kiến    |
| 4         | Thêm provider: Google Gemini image, ByteDance Seedream, Black Forest Labs FLUX, Stability AI, endpoint tương thích OpenAI bất kỳ | Ý tưởng    |
| 5         | Job bất đồng bộ, huỷ lượt chạy, chi phí theo token cho mọi provider, import/export            | Ý tưởng    |

Chi tiết thiết kế, interface đề xuất và kế hoạch di chuyển theo từng file nằm ở [docs/roadmap.md](docs/roadmap.md) (tiếng Anh). Rất hoan nghênh yêu cầu và đóng góp provider mới.

## Giấy phép

[MIT](LICENSE)
