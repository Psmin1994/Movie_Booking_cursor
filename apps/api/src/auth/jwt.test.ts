import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import type { PrismaService } from "../database/prisma.service.js";
import { AuthService } from "./auth.service.js";
import { createJwtService } from "./jwt.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";

const JWT_SECRET = "test-jwt-secret-0123456789abcdef";
const OTHER_SECRET = "other-jwt-secret-0123456789abcdef";
const USER_ID = "ERERERERQRGBERERERERAQ";

function createService(secret = JWT_SECRET): AuthService {
  return new AuthService(
    {} as PrismaService,
    createJwtService({ jwtSecret: secret }),
    "unused",
    new LoginAttemptLimiter("test-csrf-secret-0123456789abcdef"),
  );
}

function decodeSegment(segment: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
}

function encodeSegment(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function signManually(
  header: object,
  payload: object,
  secret: string,
  digest: "sha256" | "sha384" | "sha512" = "sha256",
): string {
  const data = `${encodeSegment(header)}.${encodeSegment(payload)}`;
  const signature = crypto.createHmac(digest, secret).update(data).digest("base64url");
  return `${data}.${signature}`;
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

describe("access token issuance", () => {
  it("issues an HS256 JWT with only sub, jti, iat, exp", async () => {
    const token = await createService().issueAccessToken(USER_ID);
    const [headerPart, payloadPart, signature] = token.split(".");

    assert.deepEqual(decodeSegment(headerPart), { alg: "HS256", typ: "JWT" });
    const payload = decodeSegment(payloadPart);
    assert.deepEqual(Object.keys(payload).sort(), ["exp", "iat", "jti", "sub"]);
    assert.equal(payload.sub, USER_ID);
    assert.ok(signature.length > 0);
  });

  it("sets exp to 60 minutes after iat", async () => {
    const before = nowSeconds();
    const token = await createService().issueAccessToken(USER_ID);
    const after = nowSeconds();
    const payload = decodeSegment(token.split(".")[1]);

    assert.equal(typeof payload.iat, "number");
    assert.ok((payload.iat as number) >= before && (payload.iat as number) <= after);
    assert.equal((payload.exp as number) - (payload.iat as number), 3600);
  });

  it("generates a unique random jti per token", async () => {
    const service = createService();
    const jtis = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const payload = decodeSegment((await service.issueAccessToken(USER_ID)).split(".")[1]);
      assert.match(payload.jti as string, /^[A-Za-z0-9_-]{22}$/);
      jtis.add(payload.jti as string);
    }
    assert.equal(jtis.size, 200);
  });

  it("does not include personal or credential data", async () => {
    const token = await createService().issueAccessToken(USER_ID);
    const payload = decodeSegment(token.split(".")[1]);
    for (const key of ["email", "name", "password", "passwordHash", "createdAt"]) {
      assert.equal(key in payload, false);
    }
    assert.equal(token.includes(JWT_SECRET), false);
  });
});

describe("access token verification", () => {
  it("returns the subject id and jti for a valid token", async () => {
    const service = createService();
    const token = await service.issueAccessToken(USER_ID);
    const payload = decodeSegment(token.split(".")[1]);

    assert.deepEqual(await service.verifyAccessToken(token), { id: USER_ID, jti: payload.jti });
  });

  it("rejects a token signed with a different secret", async () => {
    const token = await createService(OTHER_SECRET).issueAccessToken(USER_ID);
    assert.equal(await createService().verifyAccessToken(token), null);
  });

  it("rejects algorithms other than HS256", async () => {
    const payload = { sub: USER_ID, jti: "j", iat: nowSeconds(), exp: nowSeconds() + 600 };
    const service = createService();

    for (const [alg, digest] of [
      ["HS384", "sha384"],
      ["HS512", "sha512"],
    ] as const) {
      const token = signManually({ alg, typ: "JWT" }, payload, JWT_SECRET, digest);
      assert.equal(await service.verifyAccessToken(token), null, alg);
    }

    const unsigned = `${encodeSegment({ alg: "none", typ: "JWT" })}.${encodeSegment(payload)}.`;
    assert.equal(await service.verifyAccessToken(unsigned), null);

    const mislabeled = signManually({ alg: "RS256", typ: "JWT" }, payload, JWT_SECRET);
    assert.equal(await service.verifyAccessToken(mislabeled), null);
  });

  it("accepts a manually signed HS256 token with the required claims", async () => {
    const payload = { sub: USER_ID, jti: "manual", iat: nowSeconds(), exp: nowSeconds() + 600 };
    const token = signManually({ alg: "HS256", typ: "JWT" }, payload, JWT_SECRET);
    assert.deepEqual(await createService().verifyAccessToken(token), { id: USER_ID, jti: "manual" });
  });

  it("rejects tokens missing exp, sub, or jti", async () => {
    const service = createService();
    const base = { sub: USER_ID, jti: "j", iat: nowSeconds(), exp: nowSeconds() + 600 };
    for (const omit of ["exp", "sub", "jti"] as const) {
      const payload: Record<string, unknown> = { ...base };
      delete payload[omit];
      const token = signManually({ alg: "HS256", typ: "JWT" }, payload, JWT_SECRET);
      assert.equal(await service.verifyAccessToken(token), null, omit);
    }
    for (const invalid of [{ sub: "" }, { jti: "" }, { sub: 123 }, { jti: 456 }]) {
      const token = signManually({ alg: "HS256", typ: "JWT" }, { ...base, ...invalid }, JWT_SECRET);
      assert.equal(await service.verifyAccessToken(token), null, JSON.stringify(invalid));
    }
  });

  it("rejects an expired token without clock tolerance", async () => {
    const service = createService();
    const expired = signManually(
      { alg: "HS256", typ: "JWT" },
      { sub: USER_ID, jti: "j", iat: nowSeconds() - 3601, exp: nowSeconds() - 1 },
      JWT_SECRET,
    );
    assert.equal(await service.verifyAccessToken(expired), null);
  });

  it("expires exactly 60 minutes after issuance", async (t) => {
    const start = Date.UTC(2026, 11, 6, 0, 0, 0);
    t.mock.timers.enable({ apis: ["Date"], now: start });
    const service = createService();
    const token = await service.issueAccessToken(USER_ID);

    t.mock.timers.setTime(start + 3599 * 1000);
    assert.notEqual(await service.verifyAccessToken(token), null);

    t.mock.timers.setTime(start + 3600 * 1000);
    assert.equal(await service.verifyAccessToken(token), null);
  });

  it("rejects tampered and malformed tokens", async () => {
    const service = createService();
    const token = await service.issueAccessToken(USER_ID);
    const [header, , signature] = token.split(".");
    const forgedPayload = encodeSegment({ sub: "attacker", jti: "j", iat: nowSeconds(), exp: nowSeconds() + 600 });

    assert.equal(await service.verifyAccessToken(`${header}.${forgedPayload}.${signature}`), null);
    for (const malformed of ["", "abc", "a.b", "a.b.c", `${token}x`]) {
      assert.equal(await service.verifyAccessToken(malformed), null, malformed);
    }
  });
});
