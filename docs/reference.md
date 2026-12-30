# Reference

Details behind the [README](../README.md).

## Features

- **Projects and tasks** to organise experiments; everything persists across restarts.
- **Global settings** has two tabs. **Models** holds the model registry; **Credentials** holds the Model Studio and Aidge endpoints and keys, with a no-cost connection test on save. Model Studio credentials can be overridden per project. See [Credentials](#credentials) for where each value comes from.
- **Side-by-side comparison**: one task runs the same inputs on one or more models in parallel. A failure on one model never affects the others.
- **Per-model stats**: latency, request id, actual size, file size, image count, seed, rewritten prompt, raw usage and estimated cost.
- **API request per result**: a collapsible "API request" block (method, URL, headers with the key hidden, JSON body) under each result, also in the image viewer (press `r`) and in History.
- **Ordered reference images** with `@` mentions in the prompt, an editable template (`image 1`, `image 2`, …) and a "View request" panel that shows the exact payload.
- **Model registry** (Global settings → **Models**): one tab per model type (Image generation, Video generation, Aidge translation). Models are grouped by provider, and each one is added, edited, duplicated or deleted through a form. **Make default** moves a model to the front: new tasks preselect the first image or video model, and each translation tool preselects the first operation of its kind. Alibaba Cloud Model Studio is the only provider today; a new provider needs a request adapter first ([src/server/model-providers.ts](../src/server/model-providers.ts)).
  - API: `GET /api/model-providers` lists providers; `GET`/`PUT /api/catalog`, `/api/video-catalog` and `/api/translation-catalog` read and replace each type's catalog (the translation body is `{ models }`). Routes: [src/server/routes/catalog-compile-run-routes.ts](../src/server/routes/catalog-compile-run-routes.ts) and [worker/src/routes/catalog.ts](../worker/src/routes/catalog.ts).
  - An Aidge translation model names an Aidge operation. An added operation must accept the same parameters and return the same response shape as the built-in one (`ImageTranslationPro` or `VideoTranslation`), because the request and result handling are shared. Cost estimates stay those of the built-in operations ([src/server/translation-catalog-store.ts](../src/server/translation-catalog-store.ts)).
- **History**: every image across projects, filterable by project, task, model, prompt-extend and rating; like/dislike (also with `l` / `k` in the viewer); arrow-key navigation; one-click ZIP of the filtered images.
- **Video Lab**: video tasks run one input on several Model Studio video models at once. The prompt can hold ordered `@image`, `@video` and `@audio` references. The mode is picked from the inputs and the **Task type**. With task type Auto: text only → text-to-video, `@` references → reference-to-video, one frame → image-to-video (a last frame alone runs on HappyWan only), first + last frame → keyframes. Task type **Edit** rewrites the first `@` reference video (for example a face or outfit swap from a reference image); it keeps the source framing and length, so ratio and duration are ignored. Task type **Extend** continues one reference video, or bridges two. Models that cannot run the detected mode, resolution, duration, ratio or reference count are greyed out with the reason, and each shows its estimated cost.
  - HappyWan options: **Smart duration** (duration -1, the model picks the length; cost is known only after the run), **Return last frame** (the result card shows the clip's last frame to reuse as the next shot's first frame) and **Output format** MP4 or MOV. Models without a feature get it listed under "Omitted params". Seed and prompt rewriting are not sent to HappyWan, which does not document them.
  - HappyWan bills input video seconds and output seconds at separate prices, so the estimate for edit, extend and reference video runs measures the reference videos in the browser first. Only one HappyWan task runs at a time per workspace; the rest wait in the queue.
  - **Slow down the source video** (task type Edit only, off by default; 1.25×, 1.5×, 1.75× or 2×) gives the model more frames of fast motion. The browser rewrites the time tables of the reference video without re-encoding, uploads the slow copy and starts the run. HappyWan rejects input below 24 frames a second, so when the frames alone would drop under that (30 fps at 1.5× would be 20 fps) the browser instead repeats frames and encodes the slow copy again as H.264 ([public/modules/video-slow-encode.js](../public/modules/video-slow-encode.js)); this needs WebCodecs (current Chrome or Edge) and an H.264 or HEVC source; when the edit is done, the browser brings it back to the source's length and adds the source's audio ([public/modules/video-retime.js](../public/modules/video-retime.js)). It needs exactly one reference video, in MP4 or MOV. Billed input and output seconds are multiplied by the factor, and the estimate includes that. Keep the page open until the final video is saved; if it was closed, the restore continues when the task is opened again. The model's slow output stays under a collapsed "Slowed version" in the result card; downloads, comparison and share links use only the final video.
  - Above 20 s (or with smart duration) the editor suggests the long-form prompt structure (summary, global setup with prohibitions, timed segments) and can insert a template.
  - References per video task: up to 50 images, 10 videos and 10 audio clips (HappyWan limits). Reference videos may be up to 200 MB locally; the hosted Worker caps uploads at 100 MB.
  - Default video catalog (editable in Global settings): Wan 3.0 Video and Video Prime, HappyWan and HappyWan Prime (`happywan`, `happywan-prime`; 2-45 s or smart duration; t2v, i2v, kf2v, r2v, edit and extend; the request format was checked with real text-to-video calls)., PixVerse V6 (t2v, it2v, kf2v, r2v), Vidu Q3 Mix / Ad / Drama (r2v) and Vidu Q2 Pro Fast (i2v). PixVerse and Vidu must be activated in the Model Studio console first. A catalog saved before HappyWan edit/extend existed gets the new modes and flags filled in on load. Saved HappyWan models are also upgraded once to the current reference limits (50 images, 10 videos, 10 audio) and prompt templates; edits made after that upgrade are kept.
  - Jobs are submitted asynchronously and polled; polling resumes after a restart. Local references reach the API as base64 (images for Wan models that take at most 10 images) or through a DashScope temporary upload (`oss://`). Reference files are snapshotted into `runs/<runId>/inputs/` when the run starts, so editing refs while models wait does not change that run. Each MP4 is saved under `images/projects/…/runs/<runId>/` with its latency, cost, request id and API request.
  - A create call answered with 429 or 5xx is retried with exponential backoff, for a limited number of attempts and time ([src/server/video-task-client.ts](../src/server/video-task-client.ts)). A create call that times out is not retried, because the task may already exist and be billed: check the Model Studio console before running it again.
  - The temporary upload asks the saved endpoint's own host for its policy first. Only intl/Singapore (`ap-southeast-1`) endpoints fall back to `dashscope-intl.aliyuncs.com`, because an uploaded file cannot be read from another region ([src/server/upload-policy.ts](../src/server/upload-policy.ts)).
- **Compare view** (image and video runs): a sortable stats table with the fastest and cheapest results highlighted; focus mode for 2–4 results side by side with synced play, seek, restart and mute; blind mode that hides model names as "Model A/B/…" until you reveal them; like/dislike on images and videos.
- **Leaderboard**: per-model like rate, failure rate, average latency and average cost for image or video runs, scoped to all projects, the current project or the current task.
- **Translation tools** (sidebar **Tools** group, backed by Alibaba Cloud Aidge):
  - **Image Translation** (Aidge ImageTranslationPro): asynchronous, with a before/after comparison of the original and translated image. The Cloudflare Worker build still calls it synchronously.
  - **Video Translation** (Aidge VideoTranslation): asynchronous.
  - For both, the server polls for the result and resumes polling after a restart ([src/server/translation-task-poller.ts](../src/server/translation-task-poller.ts)).
  - `POST /api/translations/image` and `/api/translations/video` accept an optional `model` key naming a translation model of that kind; without it, the first one is used ([src/server/translation-job-service.ts](../src/server/translation-job-service.ts)).
  - Results are downloaded to `images/translations/<jobId>/` (served under `/files/translations/…`), so they outlive Aidge's expiring links. Inputs must be **public URLs**: Aidge downloads them itself and cannot reach `localhost`. For a file on your computer, set up [translation file upload](#translation-file-upload).
- **Ad canvas** (sidebar **Tools** → **Ad canvas**, `/canvas/`): a node canvas that turns a product brief into a finished video ad (concept → assets → storyboard → shots → edit → final cut).
  - It calls Model Studio through the server proxy `/canvas/proxy/*` with the credentials saved in **Global settings**; the browser never holds the key. Only the chat, AIGC, task, model-list and upload paths are forwarded.
  - Settings pick a preset; the default **Product ads** reproduces a recorded run, and the other recorded runs are selectable presets.
  - Run files go to `images/canvas/<runId>/` (served at `/canvas/output/<runId>/<file>`). Splitting and merging clips need `ffmpeg` and `ffprobe` on `PATH` (`brew install ffmpeg`).
  - `/canvas/demos` is a gallery of saved runs and `/canvas/presenter` replays one. Seed recorded runs with `bun scripts/seed-canvas-demos.ts <recordings/output> [--force]` (honours `IMAGES_DIR`).

Default image catalog: Qwen Image 3.0, 3.0 Pro, 2.1 Pro, 2.1 Turbo, 3.5 and 3.5 Fast. Edit it in the UI to add or rename models. A catalog you have already saved does not gain new defaults; add them in the registry.

Optional image model settings, for Qwen Image 3.5. An unset one is not sent, so other models are unaffected:

| Field | API parameter | Sent when |
| --- | --- | --- |
| `promptExtendMode` (`agent` or `direct`) | `prompt_extend_mode` | the task has prompt extend on |
| `enableThinking` | `enable_thinking` | the task has prompt extend on |
| `forceRgba` (transparent output) | `force_rgba` | it is on; cannot be combined with `consistentEdit` |
| `consistentEdit` | `consistent_edit` | it is on and the task has reference images; otherwise listed under "Omitted params" |

`qwen-image-3.5-fast` is the same API model with `direct` rewriting and thinking off. For transparent images, duplicate an entry and turn on **Transparent output**. `inputPricePerImage` adds the price of each reference image to the estimated cost, once per request. The default 3.0 entries leave it unset, so their estimates cover output only.

| Task editor: prompt, ordered reference images, model picker | History: counts by model, filters, ratings, ZIP export |
| --- | --- |
| ![Task editor with prompt, reference images and model selection](screenshots/task-editor.jpg) | ![History view with per-model counts, filters and image grid](screenshots/history.jpg) |

## Configuration

| Variable     | Default    | Meaning                          |
| ------------ | ---------- | -------------------------------- |
| `PORT`       | `4173`     | Port on `127.0.0.1`              |
| `IMAGES_DIR` | `./images` | Where all data is stored         |
| `PUBLIC_DIR` | `./public` | Frontend files served to the UI  |
| `AIDGE_API_KEY` | none | Aidge key used when none is saved (see [Credentials](#credentials)) |
| `AIDGE_ENDPOINT` | `https://aidge.ap-southeast-1.aliyuncs.com` | Aidge endpoint used when none is saved |

Data layout: `images/studio.db` (SQLite), `images/credentials.json` and `images/aidge-credentials.json` (both mode `0600`), `images/r2-credentials.json` (only for [translation file upload](#translation-file-upload)), `images/projects/<project>/tasks/<task>/…` (reference and generated images), `images/translations/<jobId>/…` (translated images and videos).

## Credentials

**Local Bun app.** Both sets of credentials are editable in Global settings → Credentials.

- Model Studio: `images/credentials.json`, with a global entry and optional per-project overrides. There is no environment-variable fallback ([src/server/model-studio-auth-store.ts](../src/server/model-studio-auth-store.ts)).
- Aidge: `images/aidge-credentials.json`. Without a saved key, `AIDGE_API_KEY` is used, but only when the effective endpoint has the same origin as `AIDGE_ENDPOINT` (or the default endpoint), so the env key is never sent to a different host. Without a saved endpoint, `AIDGE_ENDPOINT` is used, else `https://aidge.ap-southeast-1.aliyuncs.com` ([src/server/aidge-auth-store.ts](../src/server/aidge-auth-store.ts)).

**Cloudflare Worker.** Credentials come only from the Worker secrets `MODEL_STUDIO_ENDPOINT`, `MODEL_STUDIO_API_KEY`, `AIDGE_ENDPOINT`, `AIDGE_API_KEY` and `AIDGE_AUTH_MODE` ([worker/src/context.ts](../worker/src/context.ts)). The Credentials tab is read-only there and saving is refused ([worker/src/routes/credentials.ts](../worker/src/routes/credentials.ts)). Change a value with `npx wrangler secret put <NAME>` from `worker/`, or run `node worker/scripts/set-secrets.mjs [imagesDir]`, which copies the local app's global Model Studio and Aidge values into those secrets without printing them.

## Translation file upload

Optional. Available on the local Bun app (needs your own R2 credentials) and on the deployed Worker (uses its R2 binding, no extra setup; see [cloudflare-deployment.md](cloudflare-deployment.md)). Both translation forms always take a URL. With your own Cloudflare R2 bucket set up, they also offer **Upload a file…**: the server stores the file in the private bucket under a random name in `assets/translation-inputs/`, signs a download link that works for 72 hours, and puts it in the URL field. Submitting is then the same as with a pasted URL.

Setup:

1. Create an R2 bucket and leave public access off.
2. Add an object lifecycle rule that deletes objects with the prefix `assets/` after 3 days. The app never deletes uploads itself.
3. Create an R2 API token with **Object Read & Write**, limited to that bucket.
4. Create `r2-credentials.json` in `IMAGES_DIR` (`images/` by default), then reload the page:

```json
{
  "endpoint": "https://<account-id>.r2.cloudflarestorage.com",
  "bucket": "<bucket name>",
  "accessKeyId": "<access key id>",
  "secretAccessKey": "<secret access key>"
}
```

The app sets the file to mode `0600` the first time it uses it.

- Limits: PNG, JPEG, BMP or WEBP images up to 10 MB and 4000 px per side; MP4 or MOV videos up to 200 MB. Aidge's 3-minute video limit is not checked before upload.
- Uploading is refused while `AWS_SESSION_TOKEN` or `S3_SESSION_TOKEN` is set where the server was started, because Bun would copy that token into the link.
- Anyone who has the link can download the file until the link expires. The link contains the access key ID (not the secret), is sent to Aidge, is saved with the job in `studio.db` and appears in its **API request** block.
- After 72 hours the job's original image or video no longer loads. Translated results are saved locally and stay.
- Aidge has accepted such a link for both image and video translation. The video test covered speech translation of one 15-second MP4.
- API: `POST /api/translation-uploads/image` or `/video` (multipart `file`) returns `{ url, expiresAt }`; `GET /api/capabilities` reports `translationUpload` ([src/server/routes/translation-upload-routes.ts](../src/server/routes/translation-upload-routes.ts), [src/server/r2-media-storage.ts](../src/server/r2-media-storage.ts)).
- Worker: same endpoints, but the body is the raw file with `?filename=` (`translationUpload: "raw"`), videos are capped at 100 MB, and the link is a signed `/shared/…` URL on the Worker host ([worker/src/translation/input-upload.ts](../worker/src/translation/input-upload.ts), [worker/src/lib/shared-input-route.ts](../worker/src/lib/shared-input-route.ts)).

## Endpoints and mocks

The Model Studio endpoint can be a bare host such as `ws-<id>.ap-southeast-1.maas.aliyuncs.com` or a base URL ending in `/api/v1` or `/compatible-mode/v1`; the generation path is added for you. For translation, add an Aidge API key under **Global settings** → **Credentials**; **Save & test** runs a no-cost probe.

`bun run mock:aidge` starts a mock Aidge on `http://127.0.0.1:4198` (API key `good-aidge-key`). Start the app with `AIDGE_ENDPOINT=http://127.0.0.1:4198`, or set that endpoint in Global settings. The mock's failure triggers are listed in the header of [scripts/mock-aidge.ts](../scripts/mock-aidge.ts).
