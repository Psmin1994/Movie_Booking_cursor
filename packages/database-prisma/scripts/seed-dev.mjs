/**
 * Idempotent development seed for movie_dev only.
 * Inserts missing rows only; never removes or resets data.
 * Does not create Screening / ScreeningSeat.
 *
 * Requires package build so that ../dist/index.js (official export) exists.
 * db:seed:dev builds @movie-booking/shared before running this script.
 * Never logs DATABASE_URL, passwords, or connection strings.
 */

import { createId, encodeUuid } from "@movie-booking/shared";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../dist/index.js";

const MOVIES = [
  {
    id: encodeUuid("11111111-1111-4111-8111-111111111101"),
    title: "Neon Horizon",
    description: "SF test movie for catalog APIs.",
    posterUrl: null,
    runtime: 128,
    releaseDate: new Date(Date.UTC(2025, 2, 15)),
  },
  {
    id: encodeUuid("11111111-1111-4111-8111-111111111102"),
    title: "Quiet Harbor",
    description: "Drama test movie for catalog APIs.",
    posterUrl: null,
    runtime: 104,
    releaseDate: new Date(Date.UTC(2024, 10, 2)),
  },
  {
    id: encodeUuid("11111111-1111-4111-8111-111111111103"),
    title: "Midnight Circuit",
    description: "Thriller test movie for catalog APIs.",
    posterUrl: null,
    runtime: 116,
    releaseDate: new Date(Date.UTC(2026, 0, 20)),
  },
  {
    id: encodeUuid("11111111-1111-4111-8111-111111111104"),
    title: "Summer Archive",
    description: "Comedy test movie for catalog APIs.",
    posterUrl: null,
    runtime: 98,
    releaseDate: new Date(Date.UTC(2023, 6, 8)),
  },
];

const SCREENS = [
  {
    id: encodeUuid("22222222-2222-4222-8222-222222222201"),
    number: 1,
    floor: 1,
    screenType: "STANDARD",
  },
  {
    id: encodeUuid("22222222-2222-4222-8222-222222222202"),
    number: 2,
    floor: 1,
    screenType: "STANDARD",
  },
  {
    id: encodeUuid("22222222-2222-4222-8222-222222222203"),
    number: 3,
    floor: 2,
    screenType: "IMAX",
  },
];

/** @type {{ row: string, number: number, seatType: string }[]} */
const SEAT_LAYOUT = [
  { row: "A", number: 1, seatType: "STANDARD" },
  { row: "A", number: 2, seatType: "STANDARD" },
  { row: "A", number: 3, seatType: "STANDARD" },
  { row: "A", number: 4, seatType: "STANDARD" },
  { row: "A", number: 5, seatType: "PREMIUM" },
  { row: "A", number: 6, seatType: "PREMIUM" },
  { row: "B", number: 1, seatType: "STANDARD" },
  { row: "B", number: 2, seatType: "STANDARD" },
  { row: "B", number: 3, seatType: "STANDARD" },
  { row: "B", number: 4, seatType: "STANDARD" },
  { row: "B", number: 5, seatType: "STANDARD" },
  { row: "B", number: 6, seatType: "STANDARD" },
];

function fail(reason) {
  console.error(`seed-dev: ${reason}`);
  process.exit(1);
}

function assertDevDatabaseUrlShape() {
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

  if (parsed.port !== "5433") {
    fail("DATABASE_URL port must be 5433");
  }

  const database = parsed.pathname.replace(/^\//, "");
  if (database !== "movie_dev") {
    fail("DATABASE_URL database must be movie_dev");
  }
}

async function assertConnectedDatabaseIsMovieDev(prisma) {
  const rows = await prisma.$queryRaw`SELECT current_database() AS name`;
  const name = rows[0]?.name;
  if (name !== "movie_dev") {
    fail(`connected database must be movie_dev (got unexpected name)`);
  }
}

/**
 * @param {import("../dist/index.js").PrismaClient} tx
 */
async function assertMovieConflicts(tx) {
  for (const movie of MOVIES) {
    const existing = await tx.movie.findUnique({
      where: { id: movie.id },
      select: { id: true, title: true },
    });

    if (existing !== null && existing.title !== movie.title) {
      throw new Error(
        `Movie id ${movie.id} exists with a different title; refusing to continue`,
      );
    }
  }
}

/**
 * @param {import("../dist/index.js").PrismaClient} tx
 */
async function assertScreenConflicts(tx) {
  for (const screen of SCREENS) {
    const byId = await tx.screen.findUnique({
      where: { id: screen.id },
      select: { id: true, number: true },
    });

    if (byId !== null && byId.number !== screen.number) {
      throw new Error(
        `Screen id ${screen.id} exists with a different number; refusing to continue`,
      );
    }

    const byNumber = await tx.screen.findUnique({
      where: { number: screen.number },
      select: { id: true, number: true },
    });

    if (byNumber !== null && byNumber.id !== screen.id) {
      throw new Error(
        `Screen.number ${screen.number} is already used by a different id; refusing to continue`,
      );
    }
  }
}

/**
 * @param {import("../dist/index.js").PrismaClient} tx
 */
async function seedMovies(tx) {
  for (const movie of MOVIES) {
    await tx.movie.upsert({
      where: { id: movie.id },
      update: {},
      create: movie,
    });
  }
}

/**
 * @param {import("../dist/index.js").PrismaClient} tx
 */
async function seedScreens(tx) {
  for (const screen of SCREENS) {
    await tx.screen.upsert({
      where: { id: screen.id },
      update: {},
      create: screen,
    });
  }
}

/**
 * @param {import("../dist/index.js").PrismaClient} tx
 */
async function seedSeats(tx) {
  let created = 0;
  let skipped = 0;

  for (const screen of SCREENS) {
    for (const seat of SEAT_LAYOUT) {
      const existing = await tx.seat.findUnique({
        where: {
          screenId_row_number: {
            screenId: screen.id,
            row: seat.row,
            number: seat.number,
          },
        },
        select: { id: true },
      });

      if (existing !== null) {
        skipped += 1;
        continue;
      }

      await tx.seat.create({
        data: {
          id: createId(),
          screenId: screen.id,
          row: seat.row,
          number: seat.number,
          seatType: seat.seatType,
        },
      });
      created += 1;
    }
  }

  return { created, skipped };
}

async function main() {
  assertDevDatabaseUrlShape();

  const adapter = new PrismaPg({
    connectionString: process.env.DATABASE_URL,
  });
  const prisma = new PrismaClient({ adapter });

  try {
    await prisma.$connect();
    await assertConnectedDatabaseIsMovieDev(prisma);

    const seatStats = await prisma.$transaction(async (tx) => {
      await assertMovieConflicts(tx);
      await assertScreenConflicts(tx);
      await seedMovies(tx);
      await seedScreens(tx);
      return seedSeats(tx);
    });

    console.log(`seed-dev: movies ready (${MOVIES.length})`);
    console.log(`seed-dev: screens ready (${SCREENS.length})`);
    console.log(
      `seed-dev: seats ready (created=${seatStats.created}, skipped_existing=${seatStats.skipped}, layout_per_screen=${SEAT_LAYOUT.length})`,
    );
    console.log("seed-dev: OK");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "unknown error";
  console.error(`seed-dev: failed (${message})`);
  process.exit(1);
});
