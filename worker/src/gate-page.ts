/**
 * The login page: template, HTML escaping and the post-login redirect validation.
 * Untrusted text is NEVER used as a String.replace replacement string (`$'`, `$&`, `` $` ``
 * would inject template parts or attacker HTML), and `next` must be a same-origin path.
 */

const GATE_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Image Model Lab — Access</title>
<style>
:root { --bg:#0a0c11; --accent:#4f8cff; --text:#e9ecf3; --muted:#8b9bb4; --border:rgba(255,255,255,0.08); }
* { margin:0; padding:0; box-sizing:border-box; }
body { background:var(--bg); color:var(--text); font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;
  min-height:100vh; display:flex; align-items:center; justify-content:center; -webkit-font-smoothing:antialiased; }
.gate-card { background:linear-gradient(180deg,rgba(79,140,255,0.05) 0%,rgba(255,255,255,0.02) 100%);
  border:1px solid var(--border); border-radius:14px; padding:48px 40px; width:100%; max-width:400px; text-align:center; }
.gate-title { font-size:22px; font-weight:700; letter-spacing:-0.02em; margin-bottom:6px; }
.gate-subtitle { font-size:14px; color:var(--muted); margin-bottom:32px; }
.gate-form { display:flex; flex-direction:column; gap:12px; }
.gate-input { width:100%; padding:14px 16px; background:rgba(255,255,255,0.04); border:1px solid var(--border);
  border-radius:10px; color:var(--text); font-size:15px; outline:none; }
.gate-input:focus { border-color:var(--accent); }
.gate-btn { width:100%; padding:14px 16px; background:var(--accent); color:#fff; border:none; border-radius:10px;
  font-size:15px; font-weight:600; cursor:pointer; }
.gate-btn:hover { opacity:0.9; }
.gate-error { color:#ff5d5d; font-size:13px; margin-top:4px; min-height:18px; }
.gate-footer { margin-top:24px; font-size:12px; color:var(--muted); opacity:0.6; }
</style>
</head>
<body>
<div class="gate-card">
  <div class="gate-title">Image Model Lab</div>
  <div class="gate-subtitle">Enter password to access the studio</div>
  <form class="gate-form" method="POST" action="/__auth">
    <input type="hidden" name="next" value="__NEXT__">
    <input class="gate-input" type="password" name="password" placeholder="Password" autofocus required>
    <button class="gate-btn" type="submit">Enter</button>
    <div class="gate-error">__ERROR__</div>
  </form>
  <div class="gate-footer">Restricted access · Authorized personnel only</div>
</div>
</body>
</html>`;

/** Escapes every HTML-significant character so a value is safe in attributes and text. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/**
 * Only same-origin relative paths are honored as post-login redirects: a single leading
 * "/", no "//" or "/\" (WHATWG URL parsing treats "\" as "/", enabling off-site redirects),
 * no backslash or control character anywhere, bounded length. Everything else falls back to "/".
 */
export function safeNext(value: unknown): string {
  const s = typeof value === "string" ? value : "";
  if (s.length > 2048) return "/";
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\")) return "/";
  if (/[\u0000-\u001f\u007f\\]/.test(s)) return "/";
  return s;
}

export function gatePage(error: string, next: string): Response {
  // Function replacers: the escaped values must never be interpreted as replacement patterns.
  const html = GATE_HTML
    .replace("__ERROR__", () => escapeHtml(error))
    .replace("__NEXT__", () => escapeHtml(safeNext(next)));
  return new Response(html, { status: 403, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}
