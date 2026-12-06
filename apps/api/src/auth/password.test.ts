import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it, mock } from "node:test";
import {
  PasswordHashFormatError,
  SCRYPT_KEY_LENGTH,
  SCRYPT_N,
  SCRYPT_P,
  SCRYPT_R,
  SCRYPT_SALT_LENGTH,
  createDummyPasswordHash,
  formatPasswordHash,
  hashPassword,
  parsePasswordHash,
  verifyPassword,
} from "./password.js";

const HASH_PATTERN =
  /^scrypt\$v=1\$N=32768,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/;

function replaceSegment(hash: string, index: number, value: string): string {
  const segments = hash.split("$");
  segments[index] = value;
  return segments.join("$");
}

describe("password hashing", () => {
  it("hashes in the stored format and verifies the same password", async () => {
    const hash = await hashPassword("correct horse battery");
    assert.match(hash, HASH_PATTERN);
    assert.equal(await verifyPassword("correct horse battery", hash), true);
  });

  it("rejects a different password", async () => {
    const hash = await hashPassword("correct horse battery");
    assert.equal(await verifyPassword("correct horse batterY", hash), false);
    assert.equal(await verifyPassword("", hash), false);
  });

  it("does not trim or normalize passwords", async () => {
    const hash = await hashPassword(" pass word ");
    assert.equal(await verifyPassword("pass word", hash), false);

    const composed = "caf\u00e9-password";
    const decomposed = "cafe\u0301-password";
    const composedHash = await hashPassword(composed);
    assert.equal(await verifyPassword(composed, composedHash), true);
    assert.equal(await verifyPassword(decomposed, composedHash), false);
  });

  it("uses a different random salt for each hash", async () => {
    const first = await hashPassword("same-password");
    const second = await hashPassword("same-password");
    assert.notEqual(first, second);
    assert.notDeepEqual(parsePasswordHash(first).salt, parsePasswordHash(second).salt);
  });

  it("compares derived keys with timingSafeEqual", async (t) => {
    const hash = await hashPassword("timing-password");
    const spy = t.mock.method(crypto, "timingSafeEqual");
    assert.equal(await verifyPassword("timing-password", hash), true);
    assert.equal(await verifyPassword("wrong-password!", hash), false);
    assert.equal(spy.mock.callCount(), 2);
    for (const call of spy.mock.calls) {
      const [a, b] = call.arguments as [Buffer, Buffer];
      assert.equal(a.length, SCRYPT_KEY_LENGTH);
      assert.equal(b.length, SCRYPT_KEY_LENGTH);
    }
  });

  it("creates a dummy hash with the real parameters and a random salt", async () => {
    const first = await createDummyPasswordHash();
    const second = await createDummyPasswordHash();
    assert.match(first, HASH_PATTERN);
    assert.notEqual(first, second);
    assert.equal(await verifyPassword("any-password", first), false);
  });
});

describe("parsePasswordHash", () => {
  it("parses the stored parameters, salt, and key", async () => {
    const hash = await hashPassword("parse-me-please");
    const parsed = parsePasswordHash(hash);
    assert.equal(parsed.version, 1);
    assert.equal(parsed.N, SCRYPT_N);
    assert.equal(parsed.r, SCRYPT_R);
    assert.equal(parsed.p, SCRYPT_P);
    assert.equal(parsed.salt.length, SCRYPT_SALT_LENGTH);
    assert.equal(parsed.key.length, SCRYPT_KEY_LENGTH);
    assert.equal(formatPasswordHash(parsed), hash);
  });

  it("verifies with the stored parameters rather than the current defaults", async () => {
    const password = "lower-cost-password";
    const salt = crypto.randomBytes(SCRYPT_SALT_LENGTH);
    const key = crypto.scryptSync(password, salt, SCRYPT_KEY_LENGTH, {
      N: 16384,
      r: 8,
      p: 1,
      maxmem: 64 * 1024 * 1024,
    });
    const stored = formatPasswordHash({ version: 1, N: 16384, r: 8, p: 1, salt, key });
    assert.equal(parsePasswordHash(stored).N, 16384);
    assert.equal(await verifyPassword(password, stored), true);
    assert.equal(await verifyPassword("other-password", stored), false);
  });

  it("rejects malformed formats with PasswordHashFormatError", async () => {
    const valid = await hashPassword("format-check-pw");
    const malformed = [
      "",
      "not-a-hash",
      "bcrypt$2b$10$abcdefghijklmnopqrstuv",
      valid.replace("scrypt$", "SCRYPT$"),
      `${valid}$extra`,
      valid.slice(0, -1),
      `${valid}A`,
      replaceSegment(valid, 2, "N=32768,r=8"),
      replaceSegment(valid, 2, "N=32768;r=8;p=1"),
      replaceSegment(valid, 3, "short"),
      replaceSegment(valid, 3, "+".repeat(22)),
      replaceSegment(valid, 4, "=".repeat(86)),
      ` ${valid}`,
    ];
    for (const value of malformed) {
      assert.throws(() => parsePasswordHash(value), PasswordHashFormatError);
    }
  });

  it("rejects unsupported versions", async () => {
    const valid = await hashPassword("version-check-pw");
    for (const version of ["v=0", "v=2", "v=01"]) {
      assert.throws(
        () => parsePasswordHash(replaceSegment(valid, 1, version)),
        PasswordHashFormatError,
      );
    }
  });

  it("rejects parameters outside the allowed bounds", async () => {
    const valid = await hashPassword("params-check-pw");
    for (const params of [
      "N=65536,r=8,p=1",
      "N=1048576,r=8,p=1",
      "N=8192,r=8,p=1",
      "N=30000,r=8,p=1",
      "N=0,r=8,p=1",
      "N=032768,r=8,p=1",
      "N=32768,r=16,p=1",
      "N=32768,r=8,p=2",
      "N=32768,r=8,p=0",
      "N=9999999999,r=8,p=1",
    ]) {
      assert.throws(
        () => parsePasswordHash(replaceSegment(valid, 2, params)),
        PasswordHashFormatError,
      );
    }
  });

  it("rejects non-canonical base64url salt and key encodings", async () => {
    const valid = await hashPassword("encoding-check-pw");
    const [, , , salt, key] = valid.split("$");
    // The final character of both encodings carries 4 unused bits; "B" sets one of them.
    const mutatedSalt = `${salt.slice(0, -1)}B`;
    const mutatedKey = `${key.slice(0, -1)}B`;

    assert.throws(
      () => parsePasswordHash(replaceSegment(valid, 3, mutatedSalt)),
      PasswordHashFormatError,
    );
    assert.throws(
      () => parsePasswordHash(replaceSegment(valid, 4, mutatedKey)),
      PasswordHashFormatError,
    );
  });

  it("does not echo the stored hash in error messages", async () => {
    const valid = await hashPassword("no-echo-password");
    const broken = replaceSegment(valid, 2, "N=65536,r=8,p=1");
    assert.throws(
      () => parsePasswordHash(broken),
      (error: unknown) =>
        error instanceof PasswordHashFormatError && !error.message.includes(broken.split("$")[4]),
    );
  });
});

describe("verifyPassword with corrupted stored hashes", () => {
  it("returns false without deriving a key for malformed hashes", async () => {
    const valid = await hashPassword("corrupted-hash-pw");
    const scryptSpy = mock.method(crypto, "scrypt");
    try {
      for (const stored of [
        "",
        "garbage",
        replaceSegment(valid, 2, "N=1048576,r=8,p=1"),
        replaceSegment(valid, 2, "N=32768,r=8,p=64"),
        replaceSegment(valid, 1, "v=9"),
      ]) {
        assert.equal(await verifyPassword("corrupted-hash-pw", stored), false);
      }
      assert.equal(scryptSpy.mock.callCount(), 0);
    } finally {
      scryptSpy.mock.restore();
    }
  });

  it("returns false for non-string stored values", async () => {
    assert.equal(await verifyPassword("whatever-pw", null as unknown as string), false);
    assert.equal(await verifyPassword("whatever-pw", undefined as unknown as string), false);
  });
});
