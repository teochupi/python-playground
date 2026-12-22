import { maxSnippetBytes, snippetIdPattern } from "../shared/share-policy.js";

const maxPayloadLength = 32_000;
const maxLegacySourceBytes = 256 * 1024;
const rawPrefix = "#py=";
const compressedPrefix = "#z=";
const storedPrefix = "#s=";
const shareApi = import.meta.env.VITE_SHARE_API ?? "http://127.0.0.1:8787";
const encoder = new TextEncoder();

export async function encodeShareHash(source, expiration) {
  const bytes = encoder.encode(source);
  if (bytes.length > maxSnippetBytes) return null;
  const query = new URLSearchParams({ expiration });
  const response = await fetch(shareApi + "/snippets?" + query, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8" },
    body: bytes,
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 413) return null;
  if (response.status === 429) throw new Error("Too many shares", { cause: 429 });
  if (!response.ok) throw new Error("Could not save snippet");
  const { id } = await response.json();
  if (typeof id !== "string" || !snippetIdPattern.test(id)) throw new Error("Invalid snippet ID");
  return storedPrefix + id;
}

export async function decodeShareHash(hash, signal) {
  if (hash.startsWith(storedPrefix)) {
    const id = hash.slice(storedPrefix.length);
    if (!snippetIdPattern.test(id)) throw new Error("Invalid link", { cause: 404 });
    const response = await fetch(shareApi + "/snippets/" + id, { signal });
    if (response.status === 404) throw new Error("Snippet not found", { cause: 404 });
    if (response.status === 410) throw new Error("Snippet expired", { cause: 410 });
    if (!response.ok) throw new Error("Could not load snippet");
    const bytes = await response.arrayBuffer();
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  }
  const compressed = hash.startsWith(compressedPrefix);
  if (!compressed && !hash.startsWith(rawPrefix)) return null;

  const payload = hash.slice(compressed ? compressedPrefix.length : rawPrefix.length);
  if (payload.length > maxPayloadLength || !/^[\w-]*$/.test(payload)) {
    throw new Error("Invalid link");
  }
  const bytes = Uint8Array.from(atob(payload.replaceAll("-", "+").replaceAll("_", "/")),
    (character) => character.charCodeAt(0));
  const decoder = new TextDecoder("utf-8", { fatal: true });
  if (!compressed) return decoder.decode(bytes);

  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  let source = "";
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return source + decoder.decode();
      size += value.byteLength;
      if (size > maxLegacySourceBytes) throw new Error("Shared code exceeds size limit");
      source += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
