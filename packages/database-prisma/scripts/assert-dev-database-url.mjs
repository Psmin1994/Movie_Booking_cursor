/**
 * Asserts DATABASE_URL targets the approved C02 development database only.
 * Never logs credentials, full URLs, or query strings.
 *
 * Approved: host 127.0.0.1|localhost, port 5433, database movie_dev.
 */

function fail(reason) {
  console.error(`assert-dev-database-url: ${reason}`);
  process.exit(1);
}

const raw = process.env.DATABASE_URL;

if (raw === undefined || raw.trim() === "") {
  fail("DATABASE_URL is missing or empty");
}

let parsed;
try {
  parsed = new URL(raw);
} catch {
  fail("DATABASE_URL is not a valid URL");
}

const protocol = parsed.protocol.replace(/:$/, "");
if (protocol !== "postgresql" && protocol !== "postgres") {
  fail("DATABASE_URL protocol must be postgresql or postgres");
}

const hostname = parsed.hostname;
if (hostname !== "127.0.0.1" && hostname !== "localhost") {
  fail("DATABASE_URL host must be 127.0.0.1 or localhost");
}

// Omitted port defaults to 5432 for postgres URLs — that is legacy and must fail.
const port = parsed.port;
if (port !== "5433") {
  fail("DATABASE_URL port must be 5433");
}

const database = parsed.pathname.replace(/^\//, "");
if (database !== "movie_dev") {
  fail("DATABASE_URL database must be movie_dev");
}

console.log(
  "assert-dev-database-url: OK (dev database host/port/name constraints passed)",
);
process.exit(0);
