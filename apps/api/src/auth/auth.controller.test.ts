import "reflect-metadata";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import { Global, Module, ValidationPipe, type INestApplication } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { PrismaService } from "../database/prisma.service.js";
import { AuthModule } from "./auth.module.js";
import { hashPassword } from "./password.js";

const ENV_KEYS = ["NODE_ENV", "JWT_SECRET", "CSRF_SECRET", "WEB_ORIGINS"] as const;
const PASSWORD = "correct password";
const CREATED_AT = new Date("2026-12-06T00:00:00.000Z");

let passwordHash: string;

before(async () => {
  passwordHash = await hashPassword(PASSWORD);
});

async function startApp(nodeEnv: "test" | "production") {
  const saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = nodeEnv;
  process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef";
  process.env.CSRF_SECRET = "test-csrf-secret-0123456789abcdef";
  process.env.WEB_ORIGINS = "http://localhost:3000";

  const fakePrisma = {
    client: {
      user: {
        findUnique: async ({ where }: { where: { email: string } }) =>
          where.email === "user@example.com"
            ? { id: "ERERERERQRGBERERERERAQ", email: "user@example.com", name: "Kim", passwordHash, createdAt: CREATED_AT }
            : null,
      },
    },
  };

  @Global()
  @Module({ providers: [{ provide: PrismaService, useValue: fakePrisma }], exports: [PrismaService] })
  class FakeDatabaseModule {}

  @Module({ imports: [FakeDatabaseModule, AuthModule] })
  class TestAppModule {}

  let app: INestApplication;
  try {
    app = await NestFactory.create(TestAppModule, { logger: false });
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
  app.setGlobalPrefix("api");
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }));
  await app.listen(0, "127.0.0.1");
  const { port } = app.getHttpServer().address() as AddressInfo;

  const login = (body: object) =>
    fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { app, login };
}

function parseSetCookie(header: string): { name: string; value: string; attributes: Map<string, string> } {
  const [pair, ...rest] = header.split(";").map((part) => part.trim());
  const separator = pair.indexOf("=");
  const attributes = new Map<string, string>();
  for (const attribute of rest) {
    const [key, value = ""] = attribute.split("=");
    attributes.set(key.toLowerCase(), value);
  }
  return { name: pair.slice(0, separator), value: pair.slice(separator + 1), attributes };
}

describe("POST /api/auth/login (development/test)", () => {
  let ctx: Awaited<ReturnType<typeof startApp>>;
  before(async () => {
    ctx = await startApp("test");
  });
  after(async () => {
    await ctx.app.close();
  });

  it("returns 200 with the user profile and sets only the access token cookie", async () => {
    const response = await ctx.login({ email: " User@Example.com ", password: PASSWORD });
    assert.equal(response.status, 200);

    const body = (await response.json()) as Record<string, unknown>;
    assert.deepEqual(body, {
      user: {
        id: "ERERERERQRGBERERERERAQ",
        email: "user@example.com",
        name: "Kim",
        createdAt: CREATED_AT.toISOString(),
      },
    });

    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    const cookie = parseSetCookie(cookies[0]);
    assert.equal(cookie.name, "access_token");
    assert.equal(cookie.value.split(".").length, 3);
    assert.equal(JSON.stringify(body).includes(cookie.value), false);
    assert.equal(cookie.attributes.get("max-age"), "3600");
    assert.equal(cookie.attributes.get("path"), "/");
    assert.equal(cookie.attributes.get("samesite"), "Lax");
    assert.equal(cookie.attributes.has("httponly"), true);
    assert.equal(cookie.attributes.has("secure"), false);
    assert.equal(cookie.attributes.has("domain"), false);
  });

  it("returns the same 401 body for a wrong password and an unknown email without a cookie", async () => {
    const wrongPassword = await ctx.login({ email: "user@example.com", password: "wrong password" });
    const unknownEmail = await ctx.login({ email: "nobody@example.com", password: "wrong password" });

    assert.equal(wrongPassword.status, 401);
    assert.equal(unknownEmail.status, 401);
    const wrongBody = await wrongPassword.json();
    assert.deepEqual(await unknownEmail.json(), wrongBody);
    assert.equal((wrongBody as { message: string }).message, "Invalid email or password");
    assert.deepEqual(wrongPassword.headers.getSetCookie(), []);
    assert.deepEqual(unknownEmail.headers.getSetCookie(), []);
  });

  it("returns 400 for an invalid payload", async () => {
    for (const body of [{ email: "bad", password: PASSWORD }, { email: "user@example.com", password: "" }, {}]) {
      assert.equal((await ctx.login(body)).status, 400, JSON.stringify(body));
    }
  });
});

describe("POST /api/auth/login (production)", () => {
  let ctx: Awaited<ReturnType<typeof startApp>>;
  before(async () => {
    ctx = await startApp("production");
  });
  after(async () => {
    await ctx.app.close();
  });

  it("sets the __Host- prefixed cookie with Secure", async () => {
    const response = await ctx.login({ email: "user@example.com", password: PASSWORD });
    assert.equal(response.status, 200);

    const cookies = response.headers.getSetCookie();
    assert.equal(cookies.length, 1);
    const cookie = parseSetCookie(cookies[0]);
    assert.equal(cookie.name, "__Host-access_token");
    assert.equal(cookie.attributes.has("secure"), true);
    assert.equal(cookie.attributes.has("httponly"), true);
    assert.equal(cookie.attributes.get("path"), "/");
    assert.equal(cookie.attributes.get("samesite"), "Lax");
    assert.equal(cookie.attributes.get("max-age"), "3600");
    assert.equal(cookie.attributes.has("domain"), false);
  });
});
