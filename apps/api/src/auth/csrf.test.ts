import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import {
  CSRF_ANON_TTL_SECONDS,
  CSRF_AUTH_TTL_SECONDS,
  createCsrfBinding,
  createCsrfToken,
  isValidCsrfBinding,
  verifyCsrfToken,
} from "./csrf.js";

const SECRET = "test-csrf-secret-0123456789abcdef";
const OTHER_SECRET = "other-csrf-secret-0123456789abcdef";
const NOW = 1_800_000_000;
const JTI = "AbCdEfGhIjKlMnOpQrStUv";

function replacePart(token: string, index: number, value: string): string {
  const parts = token.split(".");
  parts[index] = value;
  return parts.join(".");
}

describe("CSRF binding", () => {
  it("creates 32-byte base64url bindings that are unique per call", () => {
    const bindings = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      const binding = createCsrfBinding();
      assert.match(binding, /^[A-Za-z0-9_-]{43}$/);
      assert.equal(Buffer.from(binding, "base64url").length, 32);
      assert.equal(isValidCsrfBinding(binding), true);
      bindings.add(binding);
    }
    assert.equal(bindings.size, 100);
  });

  it("rejects malformed bindings including the shared 'anon' string", () => {
    const valid = createCsrfBinding();
    for (const value of ["", "anon", valid.slice(1), `${valid}A`, `${valid.slice(0, -1)}+`, `${valid.slice(0, -1)}B`, 42, undefined, null]) {
      assert.equal(isValidCsrfBinding(value), false, String(value));
    }
  });
});

describe("CSRF token", () => {
  it("serializes as v1.kind.iat.nonce.mac", () => {
    const token = createCsrfToken(SECRET, "anon", createCsrfBinding(), NOW);
    assert.match(token, /^v1\.anon\.1800000000\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
  });

  it("does not embed the binding in the token", () => {
    const binding = createCsrfBinding();
    assert.equal(createCsrfToken(SECRET, "anon", binding, NOW).includes(binding), false);
    assert.equal(createCsrfToken(SECRET, "auth", JTI, NOW).includes(JTI), false);
  });

  it("uses a fresh nonce for every token", () => {
    const binding = createCsrfBinding();
    const first = createCsrfToken(SECRET, "anon", binding, NOW);
    const second = createCsrfToken(SECRET, "anon", binding, NOW);
    assert.notEqual(first.split(".")[3], second.split(".")[3]);
  });

  it("signs version, kind, binding, iat, and nonce with HMAC-SHA256", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    const [, , iat, nonce, mac] = token.split(".");
    const expected = createHmac("sha256", SECRET)
      .update(`csrf.v1.anon.${binding}.${iat}.${nonce}`)
      .digest("base64url");
    assert.equal(mac, expected);
  });

  it("verifies anonymous and authenticated tokens", () => {
    const binding = createCsrfBinding();
    assert.deepEqual(verifyCsrfToken(SECRET, createCsrfToken(SECRET, "anon", binding, NOW), "anon", binding, NOW), { valid: true });
    assert.deepEqual(verifyCsrfToken(SECRET, createCsrfToken(SECRET, "auth", JTI, NOW), "auth", JTI, NOW), { valid: true });
  });

  it("rejects a different secret, binding, or jti", () => {
    const binding = createCsrfBinding();
    const anon = createCsrfToken(SECRET, "anon", binding, NOW);
    const auth = createCsrfToken(SECRET, "auth", JTI, NOW);

    assert.deepEqual(verifyCsrfToken(OTHER_SECRET, anon, "anon", binding, NOW), { valid: false, reason: "invalid" });
    assert.deepEqual(verifyCsrfToken(SECRET, anon, "anon", createCsrfBinding(), NOW), { valid: false, reason: "invalid" });
    assert.deepEqual(verifyCsrfToken(SECRET, auth, "auth", "ZyXwVuTsRqPoNmLkJiHgFe", NOW), { valid: false, reason: "invalid" });
  });

  it("rejects a kind mismatch even when the binding value is the same", () => {
    const binding = createCsrfBinding();
    const anon = createCsrfToken(SECRET, "anon", binding, NOW);
    const auth = createCsrfToken(SECRET, "auth", binding, NOW);

    assert.deepEqual(verifyCsrfToken(SECRET, anon, "auth", binding, NOW), { valid: false, reason: "invalid" });
    assert.deepEqual(verifyCsrfToken(SECRET, auth, "anon", binding, NOW), { valid: false, reason: "invalid" });
    assert.deepEqual(
      verifyCsrfToken(SECRET, replacePart(anon, 1, "auth"), "auth", binding, NOW),
      { valid: false, reason: "invalid" },
    );
  });

  it("rejects tampered fields and MACs", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    const [, , , nonce, mac] = token.split(".");
    const flippedMac = `${mac[0] === "A" ? "B" : "A"}${mac.slice(1)}`;
    const flippedNonce = `${nonce[0] === "A" ? "B" : "A"}${nonce.slice(1)}`;

    for (const tampered of [
      replacePart(token, 4, flippedMac),
      replacePart(token, 3, flippedNonce),
      replacePart(token, 2, String(NOW - 1)),
      replacePart(token, 4, `${mac.slice(0, -1)}B`),
    ]) {
      assert.deepEqual(verifyCsrfToken(SECRET, tampered, "anon", binding, NOW), { valid: false, reason: "invalid" }, tampered);
    }
  });

  it("rejects malformed tokens, unsupported versions, and bad numbers", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    for (const malformed of [
      "",
      "garbage",
      token.split(".").slice(0, 4).join("."),
      `${token}.extra`,
      ` ${token}`,
      replacePart(token, 0, "v2"),
      replacePart(token, 0, "V1"),
      replacePart(token, 1, "admin"),
      replacePart(token, 2, "01800000000"),
      replacePart(token, 2, "-1"),
      replacePart(token, 2, "1.5"),
      replacePart(token, 2, "1e9"),
      replacePart(token, 2, "9".repeat(13)),
      replacePart(token, 3, "short"),
      replacePart(token, 4, "short"),
      Buffer.from(token).toString("base64url"),
    ]) {
      assert.deepEqual(verifyCsrfToken(SECRET, malformed, "anon", binding, NOW), { valid: false, reason: "invalid" }, malformed);
    }
    for (const nonString of [undefined, null, 1, ["a"], {}]) {
      assert.deepEqual(verifyCsrfToken(SECRET, nonString, "anon", binding, NOW), { valid: false, reason: "invalid" });
    }
  });

  it("rejects verification against a malformed binding", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", "anon", NOW), { valid: false, reason: "invalid" });
    assert.throws(() => createCsrfToken(SECRET, "anon", "anon", NOW));
  });

  it("enforces the 24 hour anonymous TTL boundary", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW);
    assert.equal(CSRF_ANON_TTL_SECONDS, 86_400);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW + 86_399), { valid: true });
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW + 86_400), { valid: false, reason: "expired" });
  });

  it("enforces the 60 minute authenticated TTL boundary", () => {
    const token = createCsrfToken(SECRET, "auth", JTI, NOW);
    assert.equal(CSRF_AUTH_TTL_SECONDS, 3_600);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "auth", JTI, NOW + 3_599), { valid: true });
    assert.deepEqual(verifyCsrfToken(SECRET, token, "auth", JTI, NOW + 3_600), { valid: false, reason: "expired" });
  });

  it("rejects tokens issued in the future", () => {
    const binding = createCsrfBinding();
    const token = createCsrfToken(SECRET, "anon", binding, NOW + 1);
    assert.deepEqual(verifyCsrfToken(SECRET, token, "anon", binding, NOW), { valid: false, reason: "invalid" });
  });

  it("reports an expired forgery as invalid, not expired", () => {
    const binding = createCsrfBinding();
    const forged = createCsrfToken(OTHER_SECRET, "anon", binding, NOW - CSRF_ANON_TTL_SECONDS * 2);
    assert.deepEqual(verifyCsrfToken(SECRET, forged, "anon", binding, NOW), { valid: false, reason: "invalid" });
  });
});
