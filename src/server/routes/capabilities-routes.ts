/**
 * Deployment capabilities: tells the UI how runs are driven and whether credentials are
 * server-managed. The Bun server runs models in background pollers ("server"); the Cloudflare
 * Worker port uses client-driven steps ("client"). The UI only calls step endpoints when
 * `runDriver` is "client", so both deployments share one frontend. `historyZip` tells the UI
 * where the History archive is built: Bun streams it ("server"); Workers Free cannot spare
 * the CPU, so the browser zips the per-file URLs ("client").
 */
import { json } from "../http-utils.ts";
import type { Router } from "../router.ts";

export interface Capabilities {
  deployment: "bun" | "workers";
  runDriver: "server" | "client";
  credentialsManaged: boolean;
  historyZip: "server" | "client";
  /** Raw-body streaming upload (Workers) vs multipart (Bun). */
  refUpload: "multipart" | "raw";
}

export function registerCapabilitiesRoutes(router: Router): void {
  router.add("GET", "/api/capabilities", () =>
    json({ deployment: "bun", runDriver: "server", credentialsManaged: false, historyZip: "server", refUpload: "multipart" } satisfies Capabilities));
}
