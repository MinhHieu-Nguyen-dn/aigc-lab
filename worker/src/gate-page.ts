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
<title>AIGC Lab — Access</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64' role='img' aria-label='AIGC Lab'%3E%3Crect width='64' height='64' rx='14' fill='%23ff6a00'/%3E%3Crect x='12' y='16' width='40' height='34' rx='7' fill='none' stroke='%23fff' stroke-width='4'/%3E%3Cpath d='M27 25 L42 33 L27 41 Z' fill='%23fff' stroke='%23fff' stroke-width='2' stroke-linejoin='round'/%3E%3Cpath d='M49 5 L51.4 12.6 L59 15 L51.4 17.4 L49 25 L46.6 17.4 L39 15 L46.6 12.6 Z' fill='%23fff' stroke='%23ff6a00' stroke-width='2.5' stroke-linejoin='round'/%3E%3C/svg%3E">
<style>
/* Same palette as public/styles.css; the gate cannot load it before sign-in. */
:root { --bg:#f5f5f5; --surface:#ffffff; --text:#181818; --muted:#666666; --border:#e0e0e0;
  --accent:#ff6a00; --accent-ink:#c24e00; --accent-ink-hover:#a84300; --danger:#c4314b; }
* { margin:0; padding:0; box-sizing:border-box; }
body { background:var(--bg); color:var(--text); font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;
  min-height:100vh; display:flex; align-items:center; justify-content:center; padding:16px; -webkit-font-smoothing:antialiased; }
.gate-card { background:var(--surface); border:1px solid var(--border); border-top:3px solid var(--accent); border-radius:10px;
  box-shadow:0 1px 2px rgba(16,24,40,.06),0 4px 16px rgba(16,24,40,.06); padding:40px 32px; width:100%; max-width:380px; text-align:center; }
.gate-mark { display:block; width:48px; height:48px; margin:0 auto 14px; }
.gate-title { font-size:22px; font-weight:700; letter-spacing:-0.02em; margin-bottom:6px; }
.gate-subtitle { font-size:14px; color:var(--muted); margin-bottom:28px; }
.gate-form { display:flex; flex-direction:column; gap:12px; }
.gate-input { width:100%; padding:12px 14px; background:var(--surface); border:1px solid #8c8c8c;
  border-radius:8px; color:var(--text); font-size:16px; }
.gate-input:focus-visible, .gate-btn:focus-visible { outline:2px solid var(--accent-ink); outline-offset:2px; }
.gate-btn { width:100%; padding:12px 14px; background:var(--accent-ink); color:#fff; border:none; border-radius:8px;
  font-size:15px; font-weight:600; cursor:pointer; }
.gate-btn:hover { background:var(--accent-ink-hover); }
.gate-error { color:var(--danger); font-size:13px; margin-top:4px; min-height:18px; }
.gate-footer { margin-top:20px; font-size:12px; color:var(--muted); }
</style>
</head>
<body>
<div class="gate-card">
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" class="gate-mark" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#ff6a00"/><rect x="12" y="16" width="40" height="34" rx="7" fill="none" stroke="#fff" stroke-width="4"/><path d="M27 25 L42 33 L27 41 Z" fill="#fff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/><path d="M49 5 L51.4 12.6 L59 15 L51.4 17.4 L49 25 L46.6 17.4 L39 15 L46.6 12.6 Z" fill="#fff" stroke="#ff6a00" stroke-width="2.5" stroke-linejoin="round"/></svg>
  <div class="gate-title">AIGC Lab</div>
  <div class="gate-subtitle">Enter password to access the studio</div>
  <form class="gate-form" method="POST" action="/__auth">
    <input type="hidden" name="next" value="__NEXT__">
    <input class="gate-input" type="password" name="password" placeholder="Password" aria-label="Password" autofocus required>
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
