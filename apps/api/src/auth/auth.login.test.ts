import "reflect-metadata";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { before, describe, it } from "node:test";
import { UnauthorizedException } from "@nestjs/common";
import type { PrismaService } from "../database/prisma.service.js";
import { AuthService } from "./auth.service.js";
import { createJwtService } from "./jwt.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";
import { createDummyPasswordHash, hashPassword, parsePasswordHash } from "./password.js";

const JWT_SECRET = "test-jwt-secret-0123456789abcdef";
const PASSWORD = "  Correct Horse 1  ";
const CREATED_AT = new Date("2026-12-06T00:00:00.000Z");

interface StoredUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
}

interface FindUniqueArgs {
  where: { email: string };
  select: Record<string, boolean>;
}

let storedHash: string;
let dummyHash: string;

before(async () => {
  storedHash = await hashPassword(PASSWORD);
  dummyHash = await createDummyPasswordHash();
});

function createService(
  findUnique: (args: FindUniqueArgs) => Promise<StoredUser | null>,
) {
  const calls: FindUniqueArgs[] = [];
  const prisma = {
    client: {
      user: {
        findUnique: async (args: FindUniqueArgs) => {
          calls.push(args);
          return findUnique(args);
        },
      },
    },
  };
  const jwtService = createJwtService({ jwtSecret: JWT_SECRET });
  const service = new AuthService(
    prisma as unknown as PrismaService,
    jwtService,
    dummyHash,
    new LoginAttemptLimiter("test-csrf-secret-0123456789abcdef"),
  );
  return { service, calls };
}

function storedUser(overrides: Partial<StoredUser> = {}): StoredUser {
  return {
    id: "ERERERERQRGBERERERERAQ",
    email: "user@example.com",
    name: "Kim",
    passwordHash: storedHash,
    createdAt: CREATED_AT,
    ...overrides,
  };
}

async function captureUnauthorized(promise: Promise<unknown>): Promise<UnauthorizedException> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof UnauthorizedException);
    return error;
  }
  assert.fail("expected UnauthorizedException");
}

describe("AuthService.login", () => {
  it("returns the public profile and an access token on success", async () => {
    const { service } = createService(async () => storedUser());

    const result = await service.login({ email: "user@example.com", password: PASSWORD });

    assert.deepEqual(result.user, {
      id: "ERERERERQRGBERERERERAQ",
      email: "user@example.com",
      name: "Kim",
      createdAt: CREATED_AT,
    });
    assert.equal("passwordHash" in result.user, false);
    assert.equal(typeof result.accessToken, "string");
    const subject = await service.verifyAccessToken(result.accessToken);
    assert.equal(subject?.id, "ERERERERQRGBERERERERAQ");
  });

  it("queries by the normalized email and selects the hash only for verification", async () => {
    const { service, calls } = createService(async () => storedUser());

    await service.login({ email: "  User@Example.COM ", password: PASSWORD });

    assert.deepEqual(calls[0].where, { email: "user@example.com" });
    assert.deepEqual(calls[0].select, {
      id: true,
      email: true,
      name: true,
      createdAt: true,
      passwordHash: true,
    });
  });

  it("does not trim or alter the password", async () => {
    const { service } = createService(async () => storedUser());

    await captureUnauthorized(service.login({ email: "user@example.com", password: PASSWORD.trim() }));
    await captureUnauthorized(
      service.login({ email: "user@example.com", password: PASSWORD.toLowerCase() }),
    );
  });

  it("rejects a wrong password with the generic 401", async () => {
    const { service } = createService(async () => storedUser());

    const error = await captureUnauthorized(
      service.login({ email: "user@example.com", password: "wrong password" }),
    );
    assert.equal(error.getStatus(), 401);
    assert.equal(error.message, "Invalid email or password");
  });

  it("rejects an unknown email with the same 401 as a wrong password", async () => {
    const known = createService(async () => storedUser()).service;
    const unknown = createService(async () => null).service;

    const wrongPassword = await captureUnauthorized(
      known.login({ email: "user@example.com", password: "wrong password" }),
    );
    const unknownEmail = await captureUnauthorized(
      unknown.login({ email: "nobody@example.com", password: "wrong password" }),
    );

    assert.equal(unknownEmail.getStatus(), wrongPassword.getStatus());
    assert.equal(unknownEmail.message, wrongPassword.message);
    assert.deepEqual(unknownEmail.getResponse(), wrongPassword.getResponse());
  });

  it("verifies unknown emails against the startup dummy hash with one scrypt call", async (t) => {
    const { service } = createService(async () => null);
    const scrypt = t.mock.method(crypto, "scrypt");

    await captureUnauthorized(service.login({ email: "nobody@example.com", password: PASSWORD }));

    assert.equal(scrypt.mock.callCount(), 1);
    const [, salt, keyLength, options] = scrypt.mock.calls[0].arguments as unknown as [
      unknown,
      Buffer,
      number,
      crypto.ScryptOptions,
    ];
    assert.deepEqual(salt, parsePasswordHash(dummyHash).salt);
    assert.equal(keyLength, 64);
    assert.equal(options.N, 32768);
  });

  it("performs one scrypt call for a wrong password as well", async (t) => {
    const { service } = createService(async () => storedUser());
    const scrypt = t.mock.method(crypto, "scrypt");

    await captureUnauthorized(service.login({ email: "user@example.com", password: "wrong password" }));

    assert.equal(scrypt.mock.callCount(), 1);
  });

  it("treats a corrupted stored hash as invalid credentials", async () => {
    for (const passwordHash of ["", "garbage", "scrypt$v=1$N=1048576,r=8,p=1$x$y"]) {
      const { service } = createService(async () => storedUser({ passwordHash }));
      const error = await captureUnauthorized(
        service.login({ email: "user@example.com", password: PASSWORD }),
      );
      assert.equal(error.message, "Invalid email or password");
    }
  });

  it("propagates unexpected errors from the user lookup", async () => {
    const original = new Error("connection lost");
    const { service } = createService(async () => {
      throw original;
    });

    await assert.rejects(
      service.login({ email: "user@example.com", password: PASSWORD }),
      (error: unknown) => error === original,
    );
  });
});
