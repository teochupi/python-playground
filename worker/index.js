import { maxSnippetBytes, snippetIdPattern } from "../shared/share-policy.js";

const expirationDurations = new Map([
  ["never", null],
  ["hour", 60 * 60 * 1000],
  ["day", 24 * 60 * 60 * 1000],
  ["week", 7 * 24 * 60 * 60 * 1000],
]);

function isAllowedOrigin(origin, env) {
  return origin === env.SITE_ORIGIN || /^http:\/\/(?:localhost|127\.0\.0\.1):\d+$/.test(origin ?? "");
}

async function readSource(request) {
  if (Number(request.headers.get("Content-Length")) > maxSnippetBytes) return null;
  if (!request.body) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  const reader = request.body.getReader();
  let bytes = 0;
  let source = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return source + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxSnippetBytes) return null;
      source += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function newId() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(9))))
    .replaceAll("+", "-").replaceAll("/", "_");
}

async function handle(request, env) {
  const { pathname, searchParams } = new URL(request.url);
  const origin = request.headers.get("Origin");
  const allowedOrigin = isAllowedOrigin(origin, env);
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    Vary: "Origin",
  });
  if (allowedOrigin) headers.set("Access-Control-Allow-Origin", origin);

  const error = (status) => new Response(null, { status, headers });
  if (pathname === "/snippets" && request.method === "OPTIONS") {
    if (!allowedOrigin) return error(403);
    headers.set("Access-Control-Allow-Methods", "POST");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    return new Response(null, { status: 204, headers });
  }

  if (pathname === "/snippets" && request.method === "POST") {
    if (!allowedOrigin) return error(403);
    const duration = expirationDurations.get(searchParams.get("expiration") ?? "never");
    if (duration === undefined) return error(400);
    const type = request.headers.get("Content-Type")?.split(";")[0].trim();
    if (type !== "text/plain") return error(415);
    const { success } = await env.WRITE_LIMIT.limit({
      key: request.headers.get("CF-Connecting-IP") ?? "local",
    });
    if (!success) return error(429);

    let source;
    try {
      source = await readSource(request);
    } catch {
      return error(400);
    }
    if (source === null) return error(413);
    const expiresAt = duration === null ? null : Date.now() + duration;
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = newId();
      const result = await env.DB.prepare(
        "INSERT INTO snippets (id, code, expires_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING",
      ).bind(id, source, expiresAt).run();
      if (result.meta.changes === 1) {
        return Response.json({ id }, { status: 201, headers });
      }
    }
    return error(503);
  }

  const id = pathname.slice("/snippets/".length);
  if (request.method === "GET" && pathname.startsWith("/snippets/") && snippetIdPattern.test(id)) {
    const row = await env.DB.prepare(
      "SELECT code FROM snippets WHERE id = ? AND (expires_at IS NULL OR expires_at > ?)",
    ).bind(id, Date.now()).first();
    if (!row) return error(404);
    headers.set("Content-Type", "text/plain; charset=utf-8");
    return new Response(row.code, { headers });
  }
  return error(404);
}

async function removeExpiredSnippets(controller, env) {
  const result = await env.DB.prepare(
    "DELETE FROM snippets WHERE expires_at <= ?",
  ).bind(controller.scheduledTime).run();
  console.log("Expired snippets deleted:", result.meta.changes);
}

export default { fetch: handle, scheduled: removeExpiredSnippets };
