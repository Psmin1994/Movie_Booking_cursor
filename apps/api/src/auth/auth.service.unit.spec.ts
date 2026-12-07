/**
 * 테스트 의도
 * 분류: Unit
 * 검증 대상: `AuthService` (signup, login, getProfile)
 * 보호 계약: 계약
 * 검증 범위: Signup은 정규화한 email·name과 원문 비밀번호의 scrypt Hash를 저장하고, 중복(P2002)은 409로 바꾸며 다른 오류는 그대로 전파한다.
 *   Login 성공 응답에는 `passwordHash`가 없고 jti가 토큰과 일치한다. 틀린 비밀번호와 없는 email은 같은 401이고,
 *   계정 동시 시도가 한도를 넘으면 429 `RATE_LIMITED`다. 사용자가 없으면 getProfile은 401이다.
 * 검증 제외: 실제 DB의 Unique 제약과 `select` 동작 (Fake Prisma는 `select`만 따르고 오류는 직접 주입),
 *   계정 보호 지연 (지연 없는 clock으로 대체)
 */
import assert from "node:assert/strict";
import { before, describe, test } from "node:test";
import {
  ConflictException,
  HttpException,
  UnauthorizedException,
} from "@nestjs/common";
import { Prisma } from "@movie-booking/database-prisma";
import { AuthService } from "./auth.service.js";
import { createJwtService } from "./jwt.js";
import { LoginAttemptLimiter } from "./login-attempt-limiter.js";
import { createDummyPasswordHash, hashPassword, verifyPassword } from "./password.js";
import { RATE_LIMITED_BODY } from "./security-error.js";

const JWT_SECRET = "jwt-secret-for-tests-0123456789abcdef";
const CSRF_SECRET = "csrf-secret-for-tests-0123456789abcdef";
const PASSWORD = "correct horse battery staple";
const HASH_FORMAT =
  /^scrypt\$v=1\$N=32768,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{86}$/;

interface StoredUser {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
}

interface FakePrismaOptions {
  users?: StoredUser[];
  createError?: unknown;
  lookupGate?: Promise<void>;
}

function pick(row: StoredUser, select: Record<string, boolean>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(select)
      .filter((key) => select[key])
      .map((key) => [key, row[key as keyof StoredUser]]),
  );
}

// AuthService가 실행하는 user 쿼리 두 개만 대신하는 최소 in-memory Fake다.
// `select`는 따르지만 DB 제약은 흉내 내지 않으며, 오류는 명시적으로 주입한다.
function fakePrisma(options: FakePrismaOptions = {}) {
  const users = [...(options.users ?? [])];
  const prisma = {
    client: {
      user: {
        create: async (args: { data: Omit<StoredUser, "createdAt">; select: Record<string, boolean> }) => {
          if (options.createError !== undefined) throw options.createError;
          const row = { ...args.data, createdAt: new Date("2026-12-07T00:00:00.000Z") };
          users.push(row);
          return pick(row, args.select);
        },
        findUnique: async (args: {
          where: { email?: string; id?: string };
          select: Record<string, boolean>;
        }) => {
          await options.lookupGate;
          const row = users.find((user) =>
            args.where.email !== undefined ? user.email === args.where.email : user.id === args.where.id,
          );
          return row === undefined ? null : pick(row, args.select);
        },
      },
    },
  };
  return { prisma: prisma as never, users };
}

function immediateLimiter(): LoginAttemptLimiter {
  return new LoginAttemptLimiter(CSRF_SECRET, {
    now: () => Date.now(),
    sleep: async () => {},
    setTimer: () => () => {},
  });
}

let dummyHash: string;
let existingUser: StoredUser;

before(async () => {
  dummyHash = await createDummyPasswordHash();
  existingUser = {
    id: "ERERERERQRGBERERERERAQ",
    email: "user@example.com",
    name: "홍길동",
    passwordHash: await hashPassword(PASSWORD),
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
  };
});

function createService(options: FakePrismaOptions = {}) {
  const { prisma, users } = fakePrisma(options);
  const service = new AuthService(
    prisma,
    createJwtService({ jwtSecret: JWT_SECRET }),
    dummyHash,
    immediateLimiter(),
  );
  return { service, users };
}

function knownRequestError(code: string): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(`Simulated ${code}`, {
    code,
    clientVersion: "test",
  });
}

describe("AuthService.signup", () => {
  test("stores the normalized email and name with a scrypt hash of the unmodified password", async () => {
    const { service, users } = createService();
    const password = "  Pass word  ";

    const response = await service.signup({
      email: "  User.Name@Example.COM ",
      password,
      name: "  홍길동  ",
    });

    assert.equal(users.length, 1);
    const [stored] = users;
    assert.equal(stored.email, "user.name@example.com");
    assert.equal(stored.name, "홍길동");
    assert.match(stored.id, /^[A-Za-z0-9_-]{22}$/);
    assert.match(stored.passwordHash, HASH_FORMAT);
    assert.equal(await verifyPassword(password, stored.passwordHash), true);

    assert.deepEqual(response, {
      id: stored.id,
      email: "user.name@example.com",
      name: "홍길동",
      createdAt: stored.createdAt,
    });
  });

  test("maps a unique constraint violation (P2002) to 409 Conflict", async () => {
    const { service } = createService({ createError: knownRequestError("P2002") });

    await assert.rejects(
      service.signup({ email: "user@example.com", password: PASSWORD, name: "홍길동" }),
      (error) => error instanceof ConflictException && error.getStatus() === 409,
    );
  });

  test("propagates other persistence errors unchanged", async () => {
    for (const createError of [knownRequestError("P2003"), new Error("database unavailable")]) {
      const { service } = createService({ createError });
      await assert.rejects(
        service.signup({ email: "user@example.com", password: PASSWORD, name: "홍길동" }),
        (error) => error === createError,
      );
    }
  });
});

describe("AuthService.login", () => {
  test("returns the user without passwordHash and an access token whose jti matches", async () => {
    const { service } = createService({ users: [existingUser] });

    const result = await service.login({ email: " USER@Example.com ", password: PASSWORD });

    assert.deepEqual(result.user, {
      id: existingUser.id,
      email: existingUser.email,
      name: existingUser.name,
      createdAt: existingUser.createdAt,
    });
    assert.equal("passwordHash" in result.user, false);
    assert.deepEqual(await service.verifyAccessToken(result.accessToken), {
      id: existingUser.id,
      jti: result.accessTokenJti,
    });
  });

  test("rejects a wrong password and an unknown email with the same 401", async () => {
    const { service } = createService({ users: [existingUser] });
    const errors: unknown[] = [];
    for (const dto of [
      { email: existingUser.email, password: "wrong password" },
      { email: "nobody@example.com", password: PASSWORD },
    ]) {
      await assert.rejects(service.login(dto), (error) => {
        errors.push(error);
        return error instanceof UnauthorizedException && error.getStatus() === 401;
      });
    }
    const [wrongPassword, unknownEmail] = errors as UnauthorizedException[];
    assert.deepEqual(unknownEmail.getResponse(), wrongPassword.getResponse());
  });

  test("rejects with 429 RATE_LIMITED when the account already has the maximum concurrent attempts", async () => {
    let releaseLookups!: () => void;
    const lookupGate = new Promise<void>((resolve) => {
      releaseLookups = resolve;
    });
    const { service } = createService({ users: [existingUser], lookupGate });
    const dto = { email: existingUser.email, password: PASSWORD };

    // 하나는 검증 중, 둘은 대기 중이므로 네 번째 동시 시도는 거부된다.
    const accepted = [service.login(dto), service.login(dto), service.login(dto)];
    await assert.rejects(
      service.login(dto),
      (error) =>
        error instanceof HttpException &&
        error.getStatus() === 429 &&
        JSON.stringify(error.getResponse()) === JSON.stringify(RATE_LIMITED_BODY),
    );

    releaseLookups();
    await Promise.all(accepted);
  });
});

describe("AuthService.getProfile", () => {
  test("rejects with 401 when the user no longer exists", async () => {
    const { service } = createService({ users: [existingUser] });

    await assert.rejects(
      service.getProfile("unknown-user-id"),
      (error) => error instanceof UnauthorizedException && error.getStatus() === 401,
    );
  });
});
