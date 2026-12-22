const maxPayloadLength = 32_000;
const maxSourceBytes = 256 * 1024;
const rawPrefix = "#py=";
const compressedPrefix = "#z=";
const encoder = new TextEncoder();

function toBase64Url(bytes) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export async function encodeShareHash(source) {
  const bytes = encoder.encode(source);
  if (bytes.length > maxSourceBytes) return null;

  const raw = bytes.length <= maxPayloadLength * 3 / 4
    ? rawPrefix + toBase64Url(bytes)
    : null;
  if (typeof CompressionStream === "undefined") return raw;

  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
  if (compressed.length > maxPayloadLength * 3 / 4) return raw;

  const hash = compressedPrefix + toBase64Url(compressed);
  return raw && raw.length <= hash.length ? raw : hash;
}

export async function decodeShareHash(hash) {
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
      if (size > maxSourceBytes) throw new Error("Shared code exceeds size limit");
      source += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
