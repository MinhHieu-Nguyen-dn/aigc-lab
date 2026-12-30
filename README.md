# AIGC Lab

**English** · [Tiếng Việt](README.vi.md)

Run the same input on several image or video models and compare the results, with latency, cost and your own ratings. Uses [Alibaba Cloud Model Studio](https://www.alibabacloud.com/help/en/model-studio/) and Aidge. Runs locally with Bun, or on Cloudflare Workers.

![One run compared across three Qwen Image models, each with its own latency, size and cost](docs/screenshots/model-comparison.jpg)

## Features

- **Image and Video Lab:** one task, many models, with `@` references in the prompt. Video mode (text, image, keyframes or reference to video) follows from the inputs.
- **Compare:** stats table, side-by-side focus, blind mode, like/dislike and a leaderboard.
- **Model registry:** add, edit and set default models in the UI.
- **Translation:** image and video translation through Aidge, from a public URL or, locally, an [uploaded file](docs/reference.md#translation-file-upload) (needs your own Cloudflare R2 bucket).
- **Image checks:** a transparency check (real alpha, fake checkerboard, leftover haze) and a pixel diff (heatmap, slider, PSNR, transparency of the after image). Open them from the sidebar or a result card; images stay in the browser.
- **Ad canvas:** from a product brief to a video ad on a node canvas.
- **Share a task** (deployed site): a read-only link to the chosen inputs and results, with no password, valid 72 hours by default (1 to 168, editable after creation) and revocable. A project can also be shared as one link covering up to 20 of its tasks. The tasks, results and fields of an active link can be changed without changing its URL.
- **History:** every image across projects, with filters, ratings and ZIP export.

Details are in the [reference](docs/reference.md).

## Quick start

Requires [Bun](https://bun.sh) 1.3 or newer.

```bash
bun install
bun start
```

Open <http://127.0.0.1:4173> and add your endpoint and API key under **Global settings** → **Credentials**.

No key yet? Run the mock server, then use `http://127.0.0.1:4199` as the endpoint and `good-key` as the key:

```bash
bun run mock
```

Data stays in `./images/`. Ports, environment variables and credential rules are in the [reference](docs/reference.md#configuration).

## Deploy to Cloudflare

The app also runs on the Workers Free plan behind a password, with D1 for data and R2 for files (uploads and results are kept for 8 days; the local app's optional R2 bucket keeps them 3). The canvas cannot split or merge clips there. See the [deployment guide](docs/cloudflare-deployment.md).

## Development

```bash
bun test
bun run typecheck
```

Server code is in `src/server/`, the UI in `public/`, the Worker in `worker/`. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [roadmap](docs/roadmap.md).

## Security

The local app is single-user and listens on loopback only. API keys are stored in plain text under `images/`, so never commit or share that folder. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
