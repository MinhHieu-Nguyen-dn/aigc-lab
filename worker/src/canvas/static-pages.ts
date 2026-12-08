/**
 * Static canvas pages through the Workers Static Assets binding: clean page names map to
 * their .html files, other assets pass through under /canvas/. Never an SPA fallback —
 * an unknown path is a JSON 404 so the canvas fetch helpers see a real error.
 */
import { errorResponse } from "../lib/http.ts";

const PAGES: Record<string, string> = { "": "index.html", "index.html": "index.html", presenter: "presenter.html", demos: "demos.html" };

/** GET /canvas/<sub>: pages by clean name, other assets as-is; dot/empty segments are refused. */
export async function serveCanvasStatic(req: Request, env: Env, sub: string): Promise<Response> {
  const target = PAGES[sub] ?? sub;
  if (target.split("/").some((s) => s === "" || s === "." || s === "..")) return errorResponse(404, "Not found");
  const url = new URL(req.url);
  url.pathname = "/canvas/" + target;
  url.search = "";
  const res = await env.ASSETS.fetch(new Request(url, { method: "GET" }));
  if (!res.ok) return errorResponse(404, "Not found");
  const out = new Response(res.body, res);
  out.headers.set("cache-control", "no-cache");
  return out;
}
