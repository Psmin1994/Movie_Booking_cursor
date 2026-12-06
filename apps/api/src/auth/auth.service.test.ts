import "reflect-metadata";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ConflictException } from "@nestjs/common";
import { Prisma } from "@movie-booking/database-prisma";
import { isValidId } from "@movie-booking/shared";
import type { PrismaService } from "../database/prisma.service.js";
import { AuthService } from "./auth.service.js";
import { createJwtService } from "./jwt.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";
import { verifyPassword } from "./password.js";

interface UserCreateArgs {
  data: { id: string; email: string; name: string; passwordHash: string };
  select: Record<string, boolean>;
}

const CREATED_AT = new Date("2026-12-06T00:00:00.000Z");

function createService(create: (args: UserCreateArgs) => Promise<unknown>) {
  const calls: UserCreateArgs[] = [];
  const prisma = {
    client: {
      user: {
        create: async (args: UserCreateArgs) => {
          calls.push(args);
          return create(args);
        },
      },
    },
  };
  const jwtService = createJwtService({ jwtSecret: "test-jwt-secret-0123456789abcdef" });
  return {
    service: new AuthService(
      prisma as unknown as PrismaService,
      jwtService,
      "unused-dummy-hash",
      new LoginAttemptLimiter("test-csrf-secret-0123456789abcdef"),
    ),
    calls,
  };
}

// Mirrors Prisma: only the selected fields are returned.
function selectFields(args: UserCreateArgs): Record<string, unknown> {
  const row: Record<string, unknown> = { ...args.data, createdAt: CREATED_AT };
  return Object.fromEntries(
    Object.entries(args.select)
      .filter(([, selected]) => selected)
      .map(([key]) => [key, row[key]]),
  );
}

function knownRequestError(code: string) {
  return new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
    code,
    clientVersion: "test",
  });
}

describe("AuthService.signup", () => {
  it("creates a user and returns only the public profile", async () => {
    const { service, calls } = createService(async (args) => selectFields(args));

    const result = await service.signup({
      email: "user@example.com",
      password: "password1",
      name: "홍길동",
    });

    assert.equal(calls.length, 1);
    assert.deepEqual(result, {
      id: calls[0].data.id,
      email: "user@example.com",
      name: "홍길동",
      createdAt: CREATED_AT,
    });
    assert.equal("passwordHash" in result, false);
  });

  it("passes the expected data and select to Prisma", async () => {
    const { service, calls } = createService(async (args) => selectFields(args));

    await service.signup({ email: "user@example.com", password: "password1", name: "Kim" });

    const [{ data, select }] = calls;
    assert.deepEqual(Object.keys(data).sort(), ["email", "id", "name", "passwordHash"]);
    assert.equal(isValidId(data.id), true);
    assert.deepEqual(select, { id: true, email: true, name: true, createdAt: true });
  });

  it("normalizes email with trim and lowercase", async () => {
    const { service, calls } = createService(async (args) => selectFields(args));

    const result = await service.signup({
      email: "  User.Name@Example.COM ",
      password: "password1",
      name: "Kim",
    });

    assert.equal(calls[0].data.email, "user.name@example.com");
    assert.equal(result.email, "user.name@example.com");
  });

  it("trims the name", async () => {
    const { service, calls } = createService(async (args) => selectFields(args));

    await service.signup({ email: "a@b.com", password: "password1", name: "  홍 길동  " });

    assert.equal(calls[0].data.name, "홍 길동");
  });

  it("stores a scrypt hash of the unmodified password", async () => {
    const { service, calls } = createService(async (args) => selectFields(args));
    const password = "  Secret Pass  ";

    await service.signup({ email: "a@b.com", password, name: "Kim" });

    const { passwordHash } = calls[0].data;
    assert.notEqual(passwordHash, password);
    assert.equal(passwordHash.includes(password), false);
    assert.match(passwordHash, /^scrypt\$v=1\$N=32768,r=8,p=1\$/);
    assert.equal(await verifyPassword(password, passwordHash), true);
    assert.equal(await verifyPassword(password.trim(), passwordHash), false);
  });

  it("maps a Prisma P2002 error to 409 Conflict", async () => {
    const { service } = createService(async () => {
      throw knownRequestError("P2002");
    });

    await assert.rejects(
      service.signup({ email: "dup@example.com", password: "password1", name: "Kim" }),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        assert.equal(error.getStatus(), 409);
        assert.equal(error.message, "Email is already registered");
        return true;
      },
    );
  });

  it("propagates other Prisma known errors unchanged", async () => {
    const original = knownRequestError("P2003");
    const { service } = createService(async () => {
      throw original;
    });

    await assert.rejects(
      service.signup({ email: "a@b.com", password: "password1", name: "Kim" }),
      (error: unknown) => error === original,
    );
  });

  it("propagates unexpected errors unchanged", async () => {
    const original = new Error("connection lost");
    const { service } = createService(async () => {
      throw original;
    });

    await assert.rejects(
      service.signup({ email: "a@b.com", password: "password1", name: "Kim" }),
      (error: unknown) => error === original,
    );
  });
});
