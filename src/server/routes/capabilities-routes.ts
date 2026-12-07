/**
 * Deployment capabilities: tells the UI how runs are driven and whether credentials are
 * server-managed. The Bun server runs models in background pollers ("server"); the Cloudflare
 * Worker port uses client-driven steps ("client"). The UI only calls step endpoints when
 * `runDriver` is "client", so both deployments share one frontend.
 */
import { json } from "../http-utils.ts";
import type { Router } from "../router.ts";

export interface Capabilities {
  deployment: "bun" | "workers";
  runDriver: "server" | "client";
  credentialsManaged: boolean;
}

export function registerCapabilitiesRoutes(router: Router): void {
  router.add("GET", "/api/capabilities", () =>
    json({ deployment: "bun", runDriver: "server", credentialsManaged: false } satisfies Capabilities));
}
