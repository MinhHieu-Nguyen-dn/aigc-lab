# Deploy to Cloudflare

A Cloudflare Workers port lives in [`worker/`](../worker/) and runs on the **Workers Free plan**
(no containers). It serves the same `public/` UI behind a password gate, keeps all state in
**D1** and every file in **R2**, and reuses the pure server modules (payload builders, mode
detection, validation, prompt compiler, cost math) from `src/server`.

**Resources** (names used by [`worker/wrangler.jsonc`](../worker/wrangler.jsonc)):

| Resource | Name | Purpose |
|---|---|---|
| Worker | `aigc-lab` | gate + API + static assets + every-minute cron |
| D1 database | `aigc-lab-db` | projects, tasks, refs, runs, ratings, settings, translation jobs |
| R2 bucket | `aigc-lab-media` | `assets/` (8-day retention) and `demos/` (permanent) |
| Custom domain | `aigc-lab.aisa-vnm-ali.hieunm.fyi` | TLS + DNS created by the Workers custom-domain route |

**Secrets** (names only — values are never committed or printed): `ACCESS_PASSWORD` for
the gate, set with `npx wrangler secret put ACCESS_PASSWORD` from `worker/`, plus the upstream
credential secrets described in [Credentials](reference.md#credentials). No endpoint ever returns a key.

**Deploy** (Wrangler 4.x, logged in):

```sh
cd worker
npm install
npx wrangler d1 create aigc-lab-db          # put the returned database_id in wrangler.jsonc
npx wrangler r2 bucket create aigc-lab-media
npx wrangler r2 bucket lifecycle add aigc-lab-media expire-assets-8d assets/ --expire-days 8 --abort-multipart-days 1
# only when upgrading a bucket made before the 8-day rule (errors on a new bucket): drop the old 3-day rule, or it still wins
npx wrangler r2 bucket lifecycle remove aigc-lab-media --name expire-assets-72h
npx wrangler d1 migrations apply aigc-lab-db --remote
# set the secrets listed above, then:
npx wrangler deploy
node scripts/seed-demos.mjs                 # uploads recorded canvas runs to r2://aigc-lab-media/demos/
```

Local Worker development: `npm run dev` (uses `worker/.dev.vars`, gitignored);
runtime tests: `npm test` (vitest + workerd, upstreams mocked — no paid calls);
typecheck: `npm run typecheck`. The Bun app is unchanged: `bun test` and
`bun run typecheck` stay green at the repo root.

**HTTPS only, no version URLs.** The Worker redirects plain HTTP to HTTPS before the password
gate and sends HSTS (loopback hosts are exempt; `dev.host` in `wrangler.jsonc` keeps local
development on `localhost`). `preview_urls` is `false`, so old versions have no public URL of
their own; keep it that way, because each one would run old code against the live data and keys.

**Releasing an update.** Run `npm run typecheck && npm test`, apply any new migration (export
the database first with `npx wrangler d1 export aigc-lab-db --remote --output=<path outside
the repo>`), note the live version from `npx wrangler deployments list`, then
`npx wrangler deploy --tag <short-sha> --message "<summary>"`. Check that `/` answers 403 with
the login page, `/api/capabilities` answers 401 without a session, and `http://` redirects.
To undo, `npx wrangler rollback <version-id>`: it restores code only, not D1 or R2. Never
roll back to a version that predates the login throttle; one that predates the HTTPS redirect
serves plain HTTP again until you redeploy.

**Retention (8 days).** An R2 lifecycle rule deletes everything under `assets/` — uploaded
references, generated images/videos, translation outputs and canvas run files — **8 days**
after creation. Seeded demos under `demos/` never expire. D1 rows survive their files: the
UI then shows a clean "expired" placeholder (an SVG for images, a note for videos) instead
of breaking. Eight days covers a share link of the longest lifetime (168 h) made the day
a result was created; the share dialogs warn when older media would expire before the link.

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
  silently resubmitted, so a cut-off invocation cannot cause a duplicate paid call. The one
  deliberate resubmit is a video create call that Model Studio answered with 429 or 5xx: the
  result goes back to pending and a later step or cron tick retries it after a backoff.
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
- **Slowed video edits** (`/api/capabilities` → `slowDownEdit: true`): the Worker only stores
  files, the browser changes the speed. `POST /api/tasks/:tid/slow-input?refId=&factor=` takes the
  slowed reference before the run, and `POST /api/runs/:rid/results/:modelKey/final?durationSec=`
  takes the restored video afterwards (raw bodies, ≤ 100 MB each). A result nobody reopens stays
  unrestored, and cannot be restored once the 8-day lifecycle removed its files. Share links skip
  such results and never include the slow version
  ([worker/src/routes/video-slow-down.ts](../worker/src/routes/video-slow-down.ts)).
- Translation jobs use the same step + cron pattern; Aidge inputs must be public URLs.
- **Translation file upload** (`/api/capabilities` → `translationUpload: "raw"`,
  `translationUploadMaxMb`): the picker posts the raw file to
  `POST /api/translation-uploads/image|video?filename=…` (behind the gate), which stores it in
  R2 under `assets/translation-inputs/<uuid>.<ext>` (8-day lifecycle) and returns a signed
  link `/shared/<uuid>.<ext>?exp=…&sig=…` on the Worker's own host. That path skips the
  access gate (as do task share links, below), because Aidge must download it: it serves GET/HEAD for
  that prefix only, verifies an HMAC-SHA256 of the name and expiry keyed by `ACCESS_PASSWORD`
  (timing-safe, ≤ 72 h), and answers every failure (bad/expired/missing signature, unknown
  object) with a uniform 404. Rotating `ACCESS_PASSWORD` therefore also revokes all issued
  links. Limits on this plan: images ≤ 10 MB, videos ≤ 100 MB (the request-body cap; the Bun
  app allows 200 MB). Videos stream into R2 after a magic-byte check of the first 64 KB;
  content that fails the check leaves no object behind.
- **Task share links** (`/api/capabilities` → `taskShare: true`, Worker only): the task's
  "Chia sẻ" dialog posts `POST /api/tasks/:tid/shares` with the chosen fields (prompt, model,
  params, refs, timing, cost) and up to 50 results. The Worker freezes a snapshot of only those
  fields into D1 table `task_shares` (migration `0004`), stores the SHA-256 of a 256-bit random
  token, and returns `https://<host>/?share=<token>` once. Without a cookie, `/?share=` serves the
  read-only viewer (`public/share-view/`, plus an allowlist of shared modules), and
  `/s/<token>` / `/s/<token>/m/<n>` serve the snapshot JSON and its media by index, so no
  internal path leaves the Worker. The dialog's "Hiệu lực (giờ)" field sets the
  lifetime: `hours` in the POST body, a whole number from 1 to 168, default 72 (anything else is
  a 400). "Sửa hạn" calls `PATCH /api/shares/:id {hours}` to change an active link's lifetime,
  counted from its creation, without changing the URL; the new expiry must still be in the
  future, and revoked or expired links answer 404
  ([worker/src/store/share-expiry.ts](../worker/src/store/share-expiry.ts)).
  `DELETE /api/shares/:id` revokes one at once. Unknown, tampered, revoked and expired tokens
  all get the same 404; responses are `private, no-store`, `no-referrer`, `noindex`. Every other
  path, `/?share=` without a value included, still goes through the gate
  ([worker/src/lib/share-public-route.ts](../worker/src/lib/share-public-route.ts),
  [worker/src/routes/task-shares.ts](../worker/src/routes/task-shares.ts)).
- **Project share links** (`projectShare: true`, Worker only): the project header's "Chia sẻ"
  dialog posts `POST /api/projects/:pid/shares` with up to 20 tasks. Each task has its own field
  choice and up to 50 results, with at most 200 results per link. The snapshot (version 2: project
  name plus one section per task) goes into D1 table `project_shares` (migration `0005`) under
  the same token, lifetime (1–168 h, editable) and 404 rules as task links, and is served at the same
  `/?share=` and `/s/<token>` paths. The viewer shows a task sidebar, which becomes a dropdown
  below 900 px. `GET /api/projects/:pid/shares` lists active links without tokens, and
  `DELETE /api/shares/:id` revokes either kind. Creating a link uses a fixed number of D1 queries
  whatever the task count, to stay within the free plan's per-request limits
  ([worker/src/routes/project-shares.ts](../worker/src/routes/project-shares.ts)).
- **Editing a share link's content** (`shareContentEdit: true`, Worker only): "Sửa nội dung" on an
  active link of either kind reads `GET /api/shares/:id/content` and saves with
  `PUT /api/shares/:id/content`, whose body has the same `tasks` as creating a project link. Saving
  freezes the current data of the selected tasks again; the URL and expiry do not change. Tasks must
  belong to the link's project, and revoked or expired links answer 404. A task link that ends up
  with other tasks is shown like a project link, project name included, but is still listed under,
  and deleted with, the task it was created for. The selection is stored in the `selection` column
  of both share tables (migration `0006`, which must be applied before deploying this version).
  For older links it is recovered from the snapshot; tasks or results that were deleted or cannot
  be identified are returned in `missing`, and the dialog warns that saving drops them
  ([worker/src/lib/share-selection.ts](../worker/src/lib/share-selection.ts)).
- **Access gate.** Sessions are HMAC tokens with a server-side **7-day expiry** (rotating
  `ACCESS_PASSWORD` revokes every session). Failed logins are throttled per IP in D1:
  **10 failures in 15 minutes lock the IP out for 15 minutes**, with the same response as a
  wrong password. Post-login redirects are restricted to same-origin paths.
