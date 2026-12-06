/**
 * Lossless 22-character Base64URL IDs from UUID v4 (128-bit).
 * Uses Web Crypto and btoa/atob so the same module works in Node and browsers.
 */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export class IdError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "IdError";
  }
}

function uuidToBytes(uuid: string): Uint8Array {
  const hex = uuid.replaceAll("-", "").toLowerCase();
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function bytesToUuid(bytes: Uint8Array): string {
  if (bytes.length !== 16) {
    throw new IdError("UUID byte length must be 16");
  }

  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

function base64UrlToBytes(id: string): Uint8Array {
  const padded = `${id.replaceAll("-", "+").replaceAll("_", "/")}==`;
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    throw new IdError("ID is not valid Base64URL");
  }

  if (binary.length !== 16) {
    throw new IdError("Decoded ID must be exactly 16 bytes");
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function assertUuidV4(bytes: Uint8Array): void {
  const version = (bytes[6]! >> 4) & 0x0f;
  if (version !== 4) {
    throw new IdError("UUID version must be 4");
  }

  const variant = (bytes[8]! >> 6) & 0x03;
  if (variant !== 0b10) {
    throw new IdError("UUID variant must be RFC 4122");
  }
}

/** Create a new 22-character Base64URL ID from a UUID v4. */
export function createId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi === undefined) {
    throw new IdError("Web Crypto API is not available");
  }

  if (typeof cryptoApi.randomUUID !== "function") {
    throw new IdError("crypto.randomUUID is not available");
  }

  let uuid: string;
  try {
    uuid = cryptoApi.randomUUID();
  } catch (error) {
    const detail = error instanceof Error ? error.message : "unknown error";
    throw new IdError(`Failed to generate UUID v4 (${detail})`, { cause: error });
  }

  const bytes = uuidToBytes(uuid);
  assertUuidV4(bytes);
  return bytesToBase64Url(bytes);
}

/** Encode a hyphenated UUID string into a 22-character Base64URL ID. */
export function encodeUuid(uuid: string): string {
  if (typeof uuid !== "string" || !UUID_PATTERN.test(uuid)) {
    throw new IdError("UUID must be an 8-4-4-4-12 hexadecimal string");
  }

  return bytesToBase64Url(uuidToBytes(uuid));
}

/** Decode a 22-character Base64URL ID into a lowercase hyphenated UUID. */
export function decodeId(id: string): string {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) {
    throw new IdError("ID must be a 22-character Base64URL string");
  }

  const bytes = base64UrlToBytes(id);
  const canonical = bytesToBase64Url(bytes);
  if (canonical !== id) {
    throw new IdError("ID is not a canonical Base64URL encoding");
  }

  return bytesToUuid(bytes);
}

/** Return true when value is a canonical 22-character Base64URL ID. */
export function isValidId(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }

  try {
    decodeId(value);
    return true;
  } catch {
    return false;
  }
}
