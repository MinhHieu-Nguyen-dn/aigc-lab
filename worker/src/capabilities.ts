/**
 * Deployment capabilities for the shared frontend: the Worker drives runs with client steps
 * (Free plan has no long-lived background pollers), manages credentials as Worker secrets and
 * builds History ZIPs in the browser (the 10 ms CPU budget cannot cover server-side zipping).
 */
import { json } from "./lib/http.ts";
import type { Router } from "../../src/server/router.ts";
import type { WorkerContext } from "./context.ts";

export function registerCapabilitiesRoutes(router: Router<WorkerContext>): void {
  router.add("GET", "/api/capabilities", () =>
    json({ deployment: "workers", runDriver: "client", credentialsManaged: true, historyZip: "client", refUpload: "raw" }));
}
