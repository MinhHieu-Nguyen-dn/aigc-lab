/**
 * Deployment capabilities for the shared frontend: the Worker drives runs with client steps
 * (Free plan has no long-lived background pollers), manages credentials as Worker secrets and
 * builds History ZIPs in the browser (the 10 ms CPU budget cannot cover server-side zipping).
 */
import { json } from "./lib/http.ts";
import type { Router } from "../../src/server/router.ts";
import type { WorkerContext } from "./context.ts";
import { WORKER_TRANSLATION_UPLOAD_MAX_BYTES } from "./translation/input-upload.ts";

export function registerCapabilitiesRoutes(router: Router<WorkerContext>): void {
  router.add("GET", "/api/capabilities", () =>
    json({ deployment: "workers", runDriver: "client", credentialsManaged: true, historyZip: "client", refUpload: "raw", taskShare: true, projectShare: true, shareContentEdit: true,
      slowDownEdit: true,
      // Raw-body upload of translation inputs; the Free plan's 100 MB request cap bounds videos.
      translationUpload: "raw", translationUploadMaxMb: { image: WORKER_TRANSLATION_UPLOAD_MAX_BYTES.image / 1024 / 1024, video: WORKER_TRANSLATION_UPLOAD_MAX_BYTES.video / 1024 / 1024 } }));
}
