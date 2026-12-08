# Image Model Lab

**English** · [Tiếng Việt](README.vi.md)

A local studio for comparing image-generation models side by side. Write one prompt, pick several models, and see each model's images next to its latency, size, usage and estimated cost. Today it talks to the Qwen Image models on [Alibaba Cloud Model Studio](https://www.alibabacloud.com/help/en/model-studio/); more providers (OpenAI GPT Image and others) are on the [roadmap](#roadmap).

Everything runs on your machine: a Bun server bound to `127.0.0.1`, a SQLite file, and a vanilla-JS UI with no build step and no CDN. Your data lives in `./images/` and nothing is sent anywhere except to the model and Aidge endpoints you configure.

![One run compared across three Qwen Image models, each with its own latency, size and cost](docs/screenshots/model-comparison.jpg)

## Features

- **Projects and tasks** to organise experiments; everything persists across restarts.
- **Global settings** has two tabs. **Models** holds the model registry; **Credentials** holds the Model Studio and Aidge endpoints and keys, with a no-cost connection test on save. Model Studio credentials can be overridden per project. See [Credentials](#credentials) for where each value comes from.
- **Side-by-side comparison**: one task runs the same inputs on one or more models in parallel. A failure on one model never affects the others.
- **Per-model stats**: latency, request id, actual size, file size, image count, seed, rewritten prompt, raw usage and estimated cost.
- **API request per result**: a collapsible "API request" block (method, URL, headers with the key hidden, JSON body) under each result, also in the image viewer (press `r`) and in History.
- **Ordered reference images** with `@` mentions in the prompt, an editable template (`image 1`, `image 2`, …) and a "View request" panel that shows the exact payload.
- **Model registry** (Global settings → **Models**): one tab per model type (Image generation, Video generation, Aidge translation). Models are grouped by provider, and each one is added, edited, duplicated or deleted through a form. **Make default** moves a model to the front: new tasks preselect the first image or video model, and each translation tool preselects the first operation of its kind. Alibaba Cloud Model Studio is the only provider today; a new provider needs a request adapter first ([src/server/model-providers.ts](src/server/model-providers.ts)).
  - API: `GET /api/model-providers` lists providers; `GET`/`PUT /api/catalog`, `/api/video-catalog` and `/api/translation-catalog` read and replace each type's catalog (the translation body is `{ models }`). Routes: [src/server/routes/catalog-compile-run-routes.ts](src/server/routes/catalog-compile-run-routes.ts) and [worker/src/routes/catalog.ts](worker/src/routes/catalog.ts).
  - An Aidge translation model names an Aidge operation. An added operation must accept the same parameters and return the same response shape as the built-in one (`ImageTranslationPro` or `VideoTranslation`), because the request and result handling are shared. Cost estimates stay those of the built-in operations ([src/server/translation-catalog-store.ts](src/server/translation-catalog-store.ts)).
- **History**: every image across projects, filterable by project, task, model, prompt-extend and rating; like/dislike (also with `l` / `k` in the viewer); arrow-key navigation; one-click ZIP of the filtered images.
- **Video Lab**: video tasks run one input on several Model Studio video models at once. The prompt can hold ordered `@image`, `@video` and `@audio` references. The mode is picked from the inputs: text only → text-to-video, `@` references → reference-to-video, a first frame → image-to-video, first + last frame → keyframes. Models that cannot run the detected mode, resolution, duration, ratio or reference count are greyed out with the reason, and each shows its estimated cost.
  - Default video catalog (editable in Global settings): Wan 3.0 Video and Video Prime, HappyWan and HappyWan Prime (`happywan`, `happywan-prime`; up to 45 s; sent in the Wan 3.0 request format, which has not yet been verified with a real call), PixVerse V6 (t2v, it2v, kf2v, r2v), Vidu Q3 Mix / Ad / Drama (r2v) and Vidu Q2 Pro Fast (i2v). PixVerse and Vidu must be activated in the Model Studio console first.
  - Jobs are submitted asynchronously and polled; polling resumes after a restart. Local references reach the API as base64 (Wan images) or through a DashScope temporary upload (`oss://`). Reference files are snapshotted into `runs/<runId>/inputs/` when the run starts, so editing refs while models wait does not change that run. Each MP4 is saved under `images/projects/…/runs/<runId>/` with its latency, cost, request id and API request.
- **Compare view** (image and video runs): a sortable stats table with the fastest and cheapest results highlighted; focus mode for 2–4 results side by side with synced play, seek, restart and mute; blind mode that hides model names as "Model A/B/…" until you reveal them; like/dislike on images and videos.
- **Leaderboard**: per-model like rate, failure rate, average latency and average cost for image or video runs, scoped to all projects, the current project or the current task.
- **Translation tools** (sidebar **Tools** group, backed by Alibaba Cloud Aidge):
  - **Image Translation** (Aidge ImageTranslationPro): synchronous, with a before/after comparison of the original and translated image.
  - **Video Translation** (Aidge VideoTranslation): asynchronous; the server polls for the result and resumes polling after a restart.
  - `POST /api/translations/image` and `/api/translations/video` accept an optional `model` key naming a translation model of that kind; without it, the first one is used ([src/server/translation-job-service.ts](src/server/translation-job-service.ts)).
  - Results are downloaded to `images/translations/<jobId>/` (served under `/files/translations/…`), so they outlive Aidge's expiring links. Inputs must be **public URLs**: Aidge downloads them itself and cannot reach `localhost`.
- **Ad canvas** (sidebar **Tools** → **Ad canvas**, `/canvas/`): a node canvas that turns a product brief into a finished video ad (concept → assets → storyboard → shots → edit → final cut).
  - It calls Model Studio through the server proxy `/canvas/proxy/*` with the credentials saved in **Global settings**; the browser never holds the key. Only the chat, AIGC, task, model-list and upload paths are forwarded.
  - Settings pick a preset; the default **Product ads** reproduces a recorded run, and the other recorded runs are selectable presets.
  - Run files go to `images/canvas/<runId>/` (served at `/canvas/output/<runId>/<file>`). Splitting and merging clips need `ffmpeg` and `ffprobe` on `PATH` (`brew install ffmpeg`).
  - `/canvas/demos` is a gallery of saved runs and `/canvas/presenter` replays one. Seed recorded runs with `bun scripts/seed-canvas-demos.ts <recordings/output> [--force]` (honours `IMAGES_DIR`).

Default catalog: Qwen Image 3.0, 3.0 Pro, 2.1 Pro and 2.1 Turbo. Edit it in the UI to add or rename models.

| Task editor: prompt, ordered reference images, model picker | History: counts by model, filters, ratings, ZIP export |
| --- | --- |
| ![Task editor with prompt, reference images and model selection](docs/screenshots/task-editor.jpg) | ![History view with per-model counts, filters and image grid](docs/screenshots/history.jpg) |

## Quick start

Requires [Bun](https://bun.sh) 1.3 or newer.

```bash
bun install
bun start
```

Open <http://127.0.0.1:4173>, open **Global settings** → **Credentials**, and enter your Model Studio endpoint and API key. The endpoint can be a bare host such as `ws-<id>.ap-southeast-1.maas.aliyuncs.com` or a base URL ending in `/api/v1` or `/compatible-mode/v1`; the generation path is added for you.

No key yet? Try the UI against the bundled mock server:

```bash
bun run mock        # http://127.0.0.1:4199, API key: good-key
```

Then set the endpoint to `http://127.0.0.1:4199`.

For Image and Video Translation, add an Aidge API key in **Global settings** → **Credentials**. **Save & test** runs a no-cost probe request before you translate anything.

## Configuration

| Variable     | Default    | Meaning                          |
| ------------ | ---------- | -------------------------------- |
| `PORT`       | `4173`     | Port on `127.0.0.1`              |
| `IMAGES_DIR` | `./images` | Where all data is stored         |
| `PUBLIC_DIR` | `./public` | Frontend files served to the UI  |
| `AIDGE_API_KEY` | none | Aidge key used when none is saved (see [Credentials](#credentials)) |
| `AIDGE_ENDPOINT` | `https://aidge.ap-southeast-1.aliyuncs.com` | Aidge endpoint used when none is saved |

Data layout: `images/studio.db` (SQLite), `images/credentials.json` and `images/aidge-credentials.json` (both mode `0600`), `images/projects/<project>/tasks/<task>/…` (reference and generated images), `images/translations/<jobId>/…` (translated images and videos).

## Credentials

**Local Bun app.** Both sets of credentials are editable in Global settings → Credentials.

- Model Studio: `images/credentials.json`, with a global entry and optional per-project overrides. There is no environment-variable fallback ([src/server/model-studio-auth-store.ts](src/server/model-studio-auth-store.ts)).
- Aidge: `images/aidge-credentials.json`. Without a saved key, `AIDGE_API_KEY` is used, but only when the effective endpoint has the same origin as `AIDGE_ENDPOINT` (or the default endpoint), so the env key is never sent to a different host. Without a saved endpoint, `AIDGE_ENDPOINT` is used, else `https://aidge.ap-southeast-1.aliyuncs.com` ([src/server/aidge-auth-store.ts](src/server/aidge-auth-store.ts)).

**Cloudflare Worker.** Credentials come only from the Worker secrets `MODEL_STUDIO_ENDPOINT`, `MODEL_STUDIO_API_KEY`, `AIDGE_ENDPOINT`, `AIDGE_API_KEY` and `AIDGE_AUTH_MODE` ([worker/src/context.ts](worker/src/context.ts)). The Credentials tab is read-only there and saving is refused ([worker/src/routes/credentials.ts](worker/src/routes/credentials.ts)). Change a value with `npx wrangler secret put <NAME>` from `worker/`, or run `node worker/scripts/set-secrets.mjs [imagesDir]`, which copies the local app's global Model Studio and Aidge values into those secrets without printing them.

## Development

```bash
bun test            # API tests run against an in-process mock of Model Studio
bun run typecheck
bun run mock:aidge  # mock Aidge on http://127.0.0.1:4198, API key: good-aidge-key
```

To try the translation tools against the mock, start the app with `AIDGE_ENDPOINT=http://127.0.0.1:4198` (or set that endpoint in Global settings). The mock's failure triggers are listed in the header of [scripts/mock-aidge.ts](scripts/mock-aidge.ts).

Backend code is in `src/server/`, the frontend in `public/`. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Security notes

The Bun app is a single-user local tool. It only listens on loopback, rejects foreign `Host` and `Origin` headers, and masks API keys in every response. Keys are stored in plain text in `images/credentials.json` and `images/aidge-credentials.json` (readable only by you), so do not commit or share the `images/` folder, and do not expose the port to a network. To report a vulnerability see [SECURITY.md](SECURITY.md).

## Deploy to Cloudflare

A Cloudflare Workers port lives in [`worker/`](worker/) and runs on the **Workers Free plan**
(no containers). It serves the same `public/` UI behind a password gate, keeps all state in
**D1** and every file in **R2**, and reuses the pure server modules (payload builders, mode
detection, validation, prompt compiler, cost math) from `src/server`.

**Resources** (names used by [`worker/wrangler.jsonc`](worker/wrangler.jsonc)):

| Resource | Name | Purpose |
|---|---|---|
| Worker | `aigc-lab` | gate + API + static assets + every-minute cron |
| D1 database | `aigc-lab-db` | projects, tasks, refs, runs, ratings, settings, translation jobs |
| R2 bucket | `aigc-lab-media` | `assets/` (72 h retention) and `demos/` (permanent) |
| Custom domain | `aigc-lab.aisa-vnm-ali.hieunm.fyi` | TLS + DNS created by the Workers custom-domain route |

**Secrets** (names only — values are never committed or printed): `ACCESS_PASSWORD` for
the gate, set with `npx wrangler secret put ACCESS_PASSWORD` from `worker/`, plus the upstream
credential secrets described in [Credentials](#credentials). No endpoint ever returns a key.

**Deploy** (Wrangler 4.x, logged in):

```sh
cd worker
npm install
npx wrangler d1 create aigc-lab-db          # put the returned database_id in wrangler.jsonc
npx wrangler r2 bucket create aigc-lab-media
npx wrangler r2 bucket lifecycle add aigc-lab-media expire-assets-72h assets/ --expire-days 3 --abort-multipart-days 1
npx wrangler d1 migrations apply aigc-lab-db --remote
# set the secrets listed above, then:
npx wrangler deploy
node scripts/seed-demos.mjs                 # uploads recorded canvas runs to r2://aigc-lab-media/demos/
```

Local Worker development: `npm run dev` (uses `worker/.dev.vars`, gitignored);
runtime tests: `npm test` (vitest + workerd, upstreams mocked — no paid calls);
typecheck: `npm run typecheck`. The Bun app is unchanged: `bun test` and
`bun run typecheck` stay green at the repo root.

**Retention (72 h).** An R2 lifecycle rule deletes everything under `assets/` — uploaded
references, generated images/videos, translation outputs and canvas run files — **3 days**
after creation. Seeded demos under `demos/` never expire. D1 rows survive their files: the
UI then shows a clean "expired" placeholder (an SVG for images, a note for videos) instead
of breaking.

**Limitations on Workers Free**

- **No ffmpeg.** The canvas split/merge steps are disabled (`/canvas/local/status` reports
  `ffmpegUnavailable`, the UI shows a note, the endpoints answer 501). Recorded demos still
  play; live runs stop at individual shot clips.
- **Run driving.** No long-lived background pollers: the browser drives one model per
  `POST /api/runs/:rid/step` while a task is open (`/api/capabilities` → `runDriver: "client"`),
  and a **1-minute cron** plus poll-on-read advance runs when the tab is closed. Video task
  status therefore updates at up to ~1-minute granularity without an open tab. Each result
  is leased with an owner token (release/commit are compare-and-set), the cron visits
  least-recently-touched runs first under a shared external-subrequest budget, and a result
  whose executor died mid-call is recovered as an explicit "interrupted" error — never
  silently resubmitted, so a cut-off invocation cannot cause a duplicate paid call.
- **No server-side image resizing** (sharp does not run on Workers). Reference images must
  already fit Model Studio's input limits (≤ 7 MB, ≤ 8000 px per side, ≤ 10:1 aspect);
  oversized uploads are refused with an actionable message.
- **Free-plan budgets:** 10 ms CPU per request (I/O wait is free), 50 external + 1000
  Cloudflare-internal subrequests per invocation, 100 MB request bodies, 128 MB memory.
  The **History ZIP is built in the browser** (`/api/capabilities` → `historyZip: "client"`):
  the page fetches the filtered images and zips them locally; the Bun app keeps its server
  ZIP. **Reference uploads stream**: the UI posts the raw file body (`refUpload: "raw"`),
  which goes straight into R2 with a known length while the first chunks validate the magic
  bytes — a 100 MB video ref no longer double-buffers in the isolate (multipart stays
  available for compat). Reference data URIs use native base64. Large downloads stream into
  R2 with a known length or a multipart fallback. JSON bodies are capped at 2 MB.
- Translation jobs use the same step + cron pattern; Aidge inputs must be public URLs.
- **Access gate.** Sessions are HMAC tokens with a server-side **7-day expiry** (rotating
  `ACCESS_PASSWORD` revokes every session). Failed logins are throttled per IP in D1:
  **10 failures in 15 minutes lock the IP out for 15 minutes**, with the same response as a
  wrong password. Post-login redirects are restricted to same-origin paths.

## Roadmap

The next goal is to support more providers behind a single interface, so any task can compare models across vendors.

| Phase | Goal                                                                                          | Status  |
| ----- | --------------------------------------------------------------------------------------------- | ------- |
| 0     | Alibaba Cloud Model Studio (Qwen Image)                                                       | Done    |
| 1     | Provider abstraction: move Model Studio behind an `ImageProvider` interface, no behaviour change | Planned |
| 2     | Provider-aware UI: credentials per provider, parameters driven by each model's capabilities   | Planned |
| 3     | **OpenAI GPT Image** (generate and edit, base64 results, token-based cost)                    | Planned |
| 4     | More providers: Google Gemini image models, ByteDance Seedream, Black Forest Labs FLUX, Stability AI, any OpenAI-compatible endpoint | Ideas   |
| 5     | Async jobs (done for video), cancel a run, token-based cost for every provider, import/export                  | Ideas   |

Design details, the proposed interface and the file-by-file migration plan are in [docs/roadmap.md](docs/roadmap.md). Provider requests and contributions are welcome.

## License

[MIT](LICENSE)
