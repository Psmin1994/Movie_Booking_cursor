import crypto from "node:crypto";

const ALGORITHM = "scrypt";
const FORMAT_VERSION = 1;

export const SCRYPT_N = 32768;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;
export const SCRYPT_KEY_LENGTH = 64;
export const SCRYPT_SALT_LENGTH = 16;
export const SCRYPT_MAXMEM = 64 * 1024 * 1024;

// Stored parameters are honored only within these bounds so that a corrupted
// or tampered hash cannot force an expensive or memory-exhausting derivation.
const MIN_STORED_N = 16384;
const MAX_STORED_N = SCRYPT_N;
const ALLOWED_STORED_R = SCRYPT_R;
const ALLOWED_STORED_P = SCRYPT_P;

const BASE64URL_SALT_LENGTH = 22;
const BASE64URL_KEY_LENGTH = 86;

const HASH_PATTERN = new RegExp(
  `^${ALGORITHM}\\$v=(\\d{1,3})\\$N=(\\d{1,10}),r=(\\d{1,3}),p=(\\d{1,3})` +
    `\\$([A-Za-z0-9_-]{${BASE64URL_SALT_LENGTH}})` +
    `\\$([A-Za-z0-9_-]{${BASE64URL_KEY_LENGTH}})$`,
);

export interface ParsedPasswordHash {
  readonly version: number;
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly salt: Buffer;
  readonly key: Buffer;
}

export class PasswordHashFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordHashFormatError";
  }
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(SCRYPT_SALT_LENGTH);
  const key = await deriveKey(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return formatPasswordHash({
    version: FORMAT_VERSION,
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    salt,
    key,
  });
}

// Malformed or out-of-bounds stored hashes are treated as a mismatch.
export async function verifyPassword(
  password: string,
  storedHash: string,
): Promise<boolean> {
  let parsed: ParsedPasswordHash;
  try {
    parsed = parsePasswordHash(storedHash);
  } catch (error) {
    if (error instanceof PasswordHashFormatError) {
      return false;
    }
    throw error;
  }

  const derived = await deriveKey(
    password,
    parsed.salt,
    parsed.N,
    parsed.r,
    parsed.p,
  );
  return crypto.timingSafeEqual(derived, parsed.key);
}

export function createDummyPasswordHash(): Promise<string> {
  return hashPassword(crypto.randomBytes(32).toString("base64url"));
}

// Error messages must not echo the stored hash.
export function parsePasswordHash(storedHash: string): ParsedPasswordHash {
  const match = typeof storedHash === "string" ? HASH_PATTERN.exec(storedHash) : null;
  if (match === null) {
    throw new PasswordHashFormatError("Unrecognized password hash format");
  }
  const [, versionText, nText, rText, pText, saltText, keyText] = match;

  const version = parseCanonicalInt(versionText);
  if (version !== FORMAT_VERSION) {
    throw new PasswordHashFormatError("Unsupported password hash version");
  }

  const N = parseCanonicalInt(nText);
  const r = parseCanonicalInt(rText);
  const p = parseCanonicalInt(pText);
  if (
    N === null ||
    !isPowerOfTwo(N) ||
    N < MIN_STORED_N ||
    N > MAX_STORED_N ||
    r !== ALLOWED_STORED_R ||
    p !== ALLOWED_STORED_P
  ) {
    throw new PasswordHashFormatError("Unsupported password hash parameters");
  }

  const salt = decodeCanonicalBase64Url(saltText, SCRYPT_SALT_LENGTH);
  const key = decodeCanonicalBase64Url(keyText, SCRYPT_KEY_LENGTH);

  return { version, N, r, p, salt, key };
}

export function formatPasswordHash(hash: ParsedPasswordHash): string {
  return (
    `${ALGORITHM}$v=${hash.version}$N=${hash.N},r=${hash.r},p=${hash.p}` +
    `$${hash.salt.toString("base64url")}$${hash.key.toString("base64url")}`
  );
}

function deriveKey(
  password: string,
  salt: Buffer,
  N: number,
  r: number,
  p: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      SCRYPT_KEY_LENGTH,
      { N, r, p, maxmem: SCRYPT_MAXMEM },
      (error, key) => {
        if (error) {
          reject(error);
        } else {
          resolve(key);
        }
      },
    );
  });
}

function parseCanonicalInt(text: string): number | null {
  const value = Number(text);
  return Number.isSafeInteger(value) && String(value) === text ? value : null;
}

function isPowerOfTwo(value: number): boolean {
  return value > 1 && (value & (value - 1)) === 0;
}

function decodeCanonicalBase64Url(text: string, expectedLength: number): Buffer {
  const bytes = Buffer.from(text, "base64url");
  if (bytes.length !== expectedLength || bytes.toString("base64url") !== text) {
    throw new PasswordHashFormatError("Invalid password hash encoding");
  }
  return bytes;
}
