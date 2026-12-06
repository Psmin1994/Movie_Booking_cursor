-- Convert UUID TEXT PK/FK values to canonical Base64URL VARCHAR(22).
-- Preserves rows via ON UPDATE CASCADE. Does not modify _prisma_migrations.
-- Requires explicit BEGIN/COMMIT for atomicity under Prisma 7.10.x statement splitting.

BEGIN;

-- Helper: UUID hyphenated text -> Base64URL 22 (same byte order as Shared encodeUuid).
CREATE OR REPLACE FUNCTION "_c02_uuid_to_b64url"(uuid_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
STRICT
AS $$
  SELECT translate(
    rtrim(encode(decode(replace(uuid_text, '-', ''), 'hex'), 'base64'), '='),
    '+/',
    '-_'
  );
$$;

-- Snapshot row counts (no hardcoded expected counts; empty tables allowed).
CREATE TEMP TABLE "_c02_id_row_counts" (
  "table_name" text PRIMARY KEY,
  "row_count" bigint NOT NULL
);

INSERT INTO "_c02_id_row_counts" ("table_name", "row_count")
VALUES
  ('User', (SELECT COUNT(*) FROM "User")),
  ('Movie', (SELECT COUNT(*) FROM "Movie")),
  ('Screen', (SELECT COUNT(*) FROM "Screen")),
  ('Seat', (SELECT COUNT(*) FROM "Seat")),
  ('Screening', (SELECT COUNT(*) FROM "Screening")),
  ('ScreeningSeat', (SELECT COUNT(*) FROM "ScreeningSeat"));

-- Pre-check: every existing PK/FK id must be hyphenated UUID 8-4-4-4-12.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "User"
    WHERE "id" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) THEN
    RAISE EXCEPTION 'User.id contains a non-UUID value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Movie"
    WHERE "id" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) THEN
    RAISE EXCEPTION 'Movie.id contains a non-UUID value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screen"
    WHERE "id" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) THEN
    RAISE EXCEPTION 'Screen.id contains a non-UUID value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Seat"
    WHERE "id" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR "screenId" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) THEN
    RAISE EXCEPTION 'Seat.id or Seat.screenId contains a non-UUID value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screening"
    WHERE "id" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR "movieId" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR "screenId" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) THEN
    RAISE EXCEPTION 'Screening id/movieId/screenId contains a non-UUID value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat"
    WHERE "id" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR "screeningId" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
       OR "seatId" !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat id/screeningId/seatId contains a non-UUID value';
  END IF;
END $$;

-- Pre-check: encode result is canonical Base64URL 22 with trailing A/Q/g/w.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "User"
      UNION ALL
      SELECT "_c02_uuid_to_b64url"("id") FROM "Movie"
      UNION ALL
      SELECT "_c02_uuid_to_b64url"("id") FROM "Screen"
      UNION ALL
      SELECT "_c02_uuid_to_b64url"("id") FROM "Seat"
      UNION ALL
      SELECT "_c02_uuid_to_b64url"("id") FROM "Screening"
      UNION ALL
      SELECT "_c02_uuid_to_b64url"("id") FROM "ScreeningSeat"
    ) e
    WHERE e.encoded IS NULL
       OR char_length(e.encoded) <> 22
       OR e.encoded !~ '^[A-Za-z0-9_-]{21}[AQgw]$'
  ) THEN
    RAISE EXCEPTION 'UUID encoding produced a non-canonical Base64URL id';
  END IF;
END $$;

-- Pre-check: encoded PK values collide within a table.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "User" GROUP BY 1 HAVING COUNT(*) > 1
    ) x
  ) THEN
    RAISE EXCEPTION 'User encoded id collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "Movie" GROUP BY 1 HAVING COUNT(*) > 1
    ) x
  ) THEN
    RAISE EXCEPTION 'Movie encoded id collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "Screen" GROUP BY 1 HAVING COUNT(*) > 1
    ) x
  ) THEN
    RAISE EXCEPTION 'Screen encoded id collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "Seat" GROUP BY 1 HAVING COUNT(*) > 1
    ) x
  ) THEN
    RAISE EXCEPTION 'Seat encoded id collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "Screening" GROUP BY 1 HAVING COUNT(*) > 1
    ) x
  ) THEN
    RAISE EXCEPTION 'Screening encoded id collision';
  END IF;

  IF EXISTS (
    SELECT 1 FROM (
      SELECT "_c02_uuid_to_b64url"("id") AS encoded FROM "ScreeningSeat" GROUP BY 1 HAVING COUNT(*) > 1
    ) x
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat encoded id collision';
  END IF;
END $$;

-- Pre-check: no orphan FK rows before conversion.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Seat" s
    LEFT JOIN "Screen" sc ON sc."id" = s."screenId"
    WHERE sc."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Seat.screenId orphan detected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screening" g
    LEFT JOIN "Movie" m ON m."id" = g."movieId"
    WHERE m."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Screening.movieId orphan detected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screening" g
    LEFT JOIN "Screen" sc ON sc."id" = g."screenId"
    WHERE sc."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Screening.screenId orphan detected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat" ss
    LEFT JOIN "Screening" g ON g."id" = ss."screeningId"
    WHERE g."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat.screeningId orphan detected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat" ss
    LEFT JOIN "Seat" st ON st."id" = ss."seatId"
    WHERE st."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat.seatId orphan detected';
  END IF;
END $$;

-- Convert PK values only (FK values follow via ON UPDATE CASCADE).
UPDATE "User" SET "id" = "_c02_uuid_to_b64url"("id");
UPDATE "Movie" SET "id" = "_c02_uuid_to_b64url"("id");
UPDATE "Screen" SET "id" = "_c02_uuid_to_b64url"("id");
UPDATE "Seat" SET "id" = "_c02_uuid_to_b64url"("id");
UPDATE "Screening" SET "id" = "_c02_uuid_to_b64url"("id");
UPDATE "ScreeningSeat" SET "id" = "_c02_uuid_to_b64url"("id");

-- Post-update: FK values must already be canonical 22-char ids (CASCADE only).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "Seat"
    WHERE "screenId" !~ '^[A-Za-z0-9_-]{21}[AQgw]$'
  ) THEN
    RAISE EXCEPTION 'Seat.screenId was not cascade-updated to Base64URL';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screening"
    WHERE "movieId" !~ '^[A-Za-z0-9_-]{21}[AQgw]$'
       OR "screenId" !~ '^[A-Za-z0-9_-]{21}[AQgw]$'
  ) THEN
    RAISE EXCEPTION 'Screening FK columns were not cascade-updated to Base64URL';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat"
    WHERE "screeningId" !~ '^[A-Za-z0-9_-]{21}[AQgw]$'
       OR "seatId" !~ '^[A-Za-z0-9_-]{21}[AQgw]$'
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat FK columns were not cascade-updated to Base64URL';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Seat" s
    LEFT JOIN "Screen" sc ON sc."id" = s."screenId"
    WHERE sc."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Seat.screenId orphan after PK conversion';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screening" g
    LEFT JOIN "Movie" m ON m."id" = g."movieId"
    WHERE m."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Screening.movieId orphan after PK conversion';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Screening" g
    LEFT JOIN "Screen" sc ON sc."id" = g."screenId"
    WHERE sc."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Screening.screenId orphan after PK conversion';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat" ss
    LEFT JOIN "Screening" g ON g."id" = ss."screeningId"
    WHERE g."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat.screeningId orphan after PK conversion';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat" ss
    LEFT JOIN "Seat" st ON st."id" = ss."seatId"
    WHERE st."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat.seatId orphan after PK conversion';
  END IF;
END $$;

-- Drop FKs before narrowing column types (TEXT vs VARCHAR(22) are incompatible for FK).
ALTER TABLE "Seat" DROP CONSTRAINT "Seat_screenId_fkey";
ALTER TABLE "Screening" DROP CONSTRAINT "Screening_movieId_fkey";
ALTER TABLE "Screening" DROP CONSTRAINT "Screening_screenId_fkey";
ALTER TABLE "ScreeningSeat" DROP CONSTRAINT "ScreeningSeat_screeningId_fkey";
ALTER TABLE "ScreeningSeat" DROP CONSTRAINT "ScreeningSeat_seatId_fkey";

-- Narrow all 11 id columns to VARCHAR(22). Unique indexes are kept and rewritten by PostgreSQL.
ALTER TABLE "User" ALTER COLUMN "id" TYPE VARCHAR(22);
ALTER TABLE "Movie" ALTER COLUMN "id" TYPE VARCHAR(22);
ALTER TABLE "Screen" ALTER COLUMN "id" TYPE VARCHAR(22);
ALTER TABLE "Seat" ALTER COLUMN "id" TYPE VARCHAR(22);
ALTER TABLE "Seat" ALTER COLUMN "screenId" TYPE VARCHAR(22);
ALTER TABLE "Screening" ALTER COLUMN "id" TYPE VARCHAR(22);
ALTER TABLE "Screening" ALTER COLUMN "movieId" TYPE VARCHAR(22);
ALTER TABLE "Screening" ALTER COLUMN "screenId" TYPE VARCHAR(22);
ALTER TABLE "ScreeningSeat" ALTER COLUMN "id" TYPE VARCHAR(22);
ALTER TABLE "ScreeningSeat" ALTER COLUMN "screeningId" TYPE VARCHAR(22);
ALTER TABLE "ScreeningSeat" ALTER COLUMN "seatId" TYPE VARCHAR(22);

-- Restore FKs with original names and actions.
ALTER TABLE "Seat"
  ADD CONSTRAINT "Seat_screenId_fkey"
  FOREIGN KEY ("screenId") REFERENCES "Screen"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Screening"
  ADD CONSTRAINT "Screening_movieId_fkey"
  FOREIGN KEY ("movieId") REFERENCES "Movie"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Screening"
  ADD CONSTRAINT "Screening_screenId_fkey"
  FOREIGN KEY ("screenId") REFERENCES "Screen"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ScreeningSeat"
  ADD CONSTRAINT "ScreeningSeat_screeningId_fkey"
  FOREIGN KEY ("screeningId") REFERENCES "Screening"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "ScreeningSeat"
  ADD CONSTRAINT "ScreeningSeat_seatId_fkey"
  FOREIGN KEY ("seatId") REFERENCES "Seat"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Canonical Base64URL CHECKs (length 22, alphabet, trailing A/Q/g/w).
ALTER TABLE "User"
  ADD CONSTRAINT "User_id_b64url_check"
  CHECK ("id" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Movie"
  ADD CONSTRAINT "Movie_id_b64url_check"
  CHECK ("id" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Screen"
  ADD CONSTRAINT "Screen_id_b64url_check"
  CHECK ("id" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Seat"
  ADD CONSTRAINT "Seat_id_b64url_check"
  CHECK ("id" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Seat"
  ADD CONSTRAINT "Seat_screenId_b64url_check"
  CHECK ("screenId" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Screening"
  ADD CONSTRAINT "Screening_id_b64url_check"
  CHECK ("id" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Screening"
  ADD CONSTRAINT "Screening_movieId_b64url_check"
  CHECK ("movieId" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "Screening"
  ADD CONSTRAINT "Screening_screenId_b64url_check"
  CHECK ("screenId" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "ScreeningSeat"
  ADD CONSTRAINT "ScreeningSeat_id_b64url_check"
  CHECK ("id" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "ScreeningSeat"
  ADD CONSTRAINT "ScreeningSeat_screeningId_b64url_check"
  CHECK ("screeningId" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

ALTER TABLE "ScreeningSeat"
  ADD CONSTRAINT "ScreeningSeat_seatId_b64url_check"
  CHECK ("seatId" ~ '^[A-Za-z0-9_-]{21}[AQgw]$');

-- Final integrity checks.
DO $$
BEGIN
  IF (SELECT "row_count" FROM "_c02_id_row_counts" WHERE "table_name" = 'User')
     <> (SELECT COUNT(*) FROM "User") THEN
    RAISE EXCEPTION 'User row count changed during id migration';
  END IF;
  IF (SELECT "row_count" FROM "_c02_id_row_counts" WHERE "table_name" = 'Movie')
     <> (SELECT COUNT(*) FROM "Movie") THEN
    RAISE EXCEPTION 'Movie row count changed during id migration';
  END IF;
  IF (SELECT "row_count" FROM "_c02_id_row_counts" WHERE "table_name" = 'Screen')
     <> (SELECT COUNT(*) FROM "Screen") THEN
    RAISE EXCEPTION 'Screen row count changed during id migration';
  END IF;
  IF (SELECT "row_count" FROM "_c02_id_row_counts" WHERE "table_name" = 'Seat')
     <> (SELECT COUNT(*) FROM "Seat") THEN
    RAISE EXCEPTION 'Seat row count changed during id migration';
  END IF;
  IF (SELECT "row_count" FROM "_c02_id_row_counts" WHERE "table_name" = 'Screening')
     <> (SELECT COUNT(*) FROM "Screening") THEN
    RAISE EXCEPTION 'Screening row count changed during id migration';
  END IF;
  IF (SELECT "row_count" FROM "_c02_id_row_counts" WHERE "table_name" = 'ScreeningSeat')
     <> (SELECT COUNT(*) FROM "ScreeningSeat") THEN
    RAISE EXCEPTION 'ScreeningSeat row count changed during id migration';
  END IF;

  IF EXISTS (
    SELECT 1 FROM "Seat" s
    LEFT JOIN "Screen" sc ON sc."id" = s."screenId"
    WHERE sc."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Seat.screenId orphan after type change';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Screening" g
    LEFT JOIN "Movie" m ON m."id" = g."movieId"
    WHERE m."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Screening.movieId orphan after type change';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "Screening" g
    LEFT JOIN "Screen" sc ON sc."id" = g."screenId"
    WHERE sc."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'Screening.screenId orphan after type change';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat" ss
    LEFT JOIN "Screening" g ON g."id" = ss."screeningId"
    WHERE g."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat.screeningId orphan after type change';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "ScreeningSeat" ss
    LEFT JOIN "Seat" st ON st."id" = ss."seatId"
    WHERE st."id" IS NULL
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat.seatId orphan after type change';
  END IF;

  -- Unique indexes: name, table, uniqueness, validity, column order (catalog-based).
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class iclass ON iclass.oid = idx.indexrelid
    JOIN pg_class tclass ON tclass.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tclass.relnamespace
    WHERE nsp.nspname = 'public'
      AND iclass.relname = 'User_email_key'
      AND tclass.relname = 'User'
      AND idx.indisunique
      AND idx.indisvalid
      AND idx.indisready
      AND idx.indpred IS NULL
      AND idx.indexprs IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY x.ord)
        FROM unnest(idx.indkey) WITH ORDINALITY AS x(attnum, ord)
        JOIN pg_attribute a
          ON a.attrelid = idx.indrelid
         AND a.attnum = x.attnum
      ) = ARRAY['email']::text[]
  ) THEN
    RAISE EXCEPTION 'Unique index User_email_key missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class iclass ON iclass.oid = idx.indexrelid
    JOIN pg_class tclass ON tclass.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tclass.relnamespace
    WHERE nsp.nspname = 'public'
      AND iclass.relname = 'Screen_number_key'
      AND tclass.relname = 'Screen'
      AND idx.indisunique
      AND idx.indisvalid
      AND idx.indisready
      AND idx.indpred IS NULL
      AND idx.indexprs IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY x.ord)
        FROM unnest(idx.indkey) WITH ORDINALITY AS x(attnum, ord)
        JOIN pg_attribute a
          ON a.attrelid = idx.indrelid
         AND a.attnum = x.attnum
      ) = ARRAY['number']::text[]
  ) THEN
    RAISE EXCEPTION 'Unique index Screen_number_key missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class iclass ON iclass.oid = idx.indexrelid
    JOIN pg_class tclass ON tclass.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tclass.relnamespace
    WHERE nsp.nspname = 'public'
      AND iclass.relname = 'Seat_screenId_row_number_key'
      AND tclass.relname = 'Seat'
      AND idx.indisunique
      AND idx.indisvalid
      AND idx.indisready
      AND idx.indpred IS NULL
      AND idx.indexprs IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY x.ord)
        FROM unnest(idx.indkey) WITH ORDINALITY AS x(attnum, ord)
        JOIN pg_attribute a
          ON a.attrelid = idx.indrelid
         AND a.attnum = x.attnum
      ) = ARRAY['screenId', 'row', 'number']::text[]
  ) THEN
    RAISE EXCEPTION 'Unique index Seat_screenId_row_number_key missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class iclass ON iclass.oid = idx.indexrelid
    JOIN pg_class tclass ON tclass.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tclass.relnamespace
    WHERE nsp.nspname = 'public'
      AND iclass.relname = 'Screening_screenId_startAt_key'
      AND tclass.relname = 'Screening'
      AND idx.indisunique
      AND idx.indisvalid
      AND idx.indisready
      AND idx.indpred IS NULL
      AND idx.indexprs IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY x.ord)
        FROM unnest(idx.indkey) WITH ORDINALITY AS x(attnum, ord)
        JOIN pg_attribute a
          ON a.attrelid = idx.indrelid
         AND a.attnum = x.attnum
      ) = ARRAY['screenId', 'startAt']::text[]
  ) THEN
    RAISE EXCEPTION 'Unique index Screening_screenId_startAt_key missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_index idx
    JOIN pg_class iclass ON iclass.oid = idx.indexrelid
    JOIN pg_class tclass ON tclass.oid = idx.indrelid
    JOIN pg_namespace nsp ON nsp.oid = tclass.relnamespace
    WHERE nsp.nspname = 'public'
      AND iclass.relname = 'ScreeningSeat_screeningId_seatId_key'
      AND tclass.relname = 'ScreeningSeat'
      AND idx.indisunique
      AND idx.indisvalid
      AND idx.indisready
      AND idx.indpred IS NULL
      AND idx.indexprs IS NULL
      AND (
        SELECT array_agg(a.attname::text ORDER BY x.ord)
        FROM unnest(idx.indkey) WITH ORDINALITY AS x(attnum, ord)
        JOIN pg_attribute a
          ON a.attrelid = idx.indrelid
         AND a.attnum = x.attnum
      ) = ARRAY['screeningId', 'seatId']::text[]
  ) THEN
    RAISE EXCEPTION 'Unique index ScreeningSeat_screeningId_seatId_key missing or redefined';
  END IF;

  -- FK constraints: structural catalog checks (not pg_get_constraintdef string equality).
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN pg_class tgt ON tgt.oid = con.confrelid
    JOIN pg_attribute sa
      ON sa.attrelid = con.conrelid
     AND sa.attnum = con.conkey[1]
    JOIN pg_attribute ta
      ON ta.attrelid = con.confrelid
     AND ta.attnum = con.confkey[1]
    WHERE nsp.nspname = 'public'
      AND con.contype = 'f'
      AND con.conname = 'Seat_screenId_fkey'
      AND src.relname = 'Seat'
      AND tgt.relname = 'Screen'
      AND sa.attname = 'screenId'
      AND ta.attname = 'id'
      AND array_length(con.conkey, 1) = 1
      AND array_length(con.confkey, 1) = 1
      AND con.confdeltype = 'r'
      AND con.confupdtype = 'c'
      AND con.convalidated
  ) THEN
    RAISE EXCEPTION 'Seat_screenId_fkey missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN pg_class tgt ON tgt.oid = con.confrelid
    JOIN pg_attribute sa
      ON sa.attrelid = con.conrelid
     AND sa.attnum = con.conkey[1]
    JOIN pg_attribute ta
      ON ta.attrelid = con.confrelid
     AND ta.attnum = con.confkey[1]
    WHERE nsp.nspname = 'public'
      AND con.contype = 'f'
      AND con.conname = 'Screening_movieId_fkey'
      AND src.relname = 'Screening'
      AND tgt.relname = 'Movie'
      AND sa.attname = 'movieId'
      AND ta.attname = 'id'
      AND array_length(con.conkey, 1) = 1
      AND array_length(con.confkey, 1) = 1
      AND con.confdeltype = 'r'
      AND con.confupdtype = 'c'
      AND con.convalidated
  ) THEN
    RAISE EXCEPTION 'Screening_movieId_fkey missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN pg_class tgt ON tgt.oid = con.confrelid
    JOIN pg_attribute sa
      ON sa.attrelid = con.conrelid
     AND sa.attnum = con.conkey[1]
    JOIN pg_attribute ta
      ON ta.attrelid = con.confrelid
     AND ta.attnum = con.confkey[1]
    WHERE nsp.nspname = 'public'
      AND con.contype = 'f'
      AND con.conname = 'Screening_screenId_fkey'
      AND src.relname = 'Screening'
      AND tgt.relname = 'Screen'
      AND sa.attname = 'screenId'
      AND ta.attname = 'id'
      AND array_length(con.conkey, 1) = 1
      AND array_length(con.confkey, 1) = 1
      AND con.confdeltype = 'r'
      AND con.confupdtype = 'c'
      AND con.convalidated
  ) THEN
    RAISE EXCEPTION 'Screening_screenId_fkey missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN pg_class tgt ON tgt.oid = con.confrelid
    JOIN pg_attribute sa
      ON sa.attrelid = con.conrelid
     AND sa.attnum = con.conkey[1]
    JOIN pg_attribute ta
      ON ta.attrelid = con.confrelid
     AND ta.attnum = con.confkey[1]
    WHERE nsp.nspname = 'public'
      AND con.contype = 'f'
      AND con.conname = 'ScreeningSeat_screeningId_fkey'
      AND src.relname = 'ScreeningSeat'
      AND tgt.relname = 'Screening'
      AND sa.attname = 'screeningId'
      AND ta.attname = 'id'
      AND array_length(con.conkey, 1) = 1
      AND array_length(con.confkey, 1) = 1
      AND con.confdeltype = 'r'
      AND con.confupdtype = 'c'
      AND con.convalidated
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat_screeningId_fkey missing or redefined';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint con
    JOIN pg_class src ON src.oid = con.conrelid
    JOIN pg_namespace nsp ON nsp.oid = src.relnamespace
    JOIN pg_class tgt ON tgt.oid = con.confrelid
    JOIN pg_attribute sa
      ON sa.attrelid = con.conrelid
     AND sa.attnum = con.conkey[1]
    JOIN pg_attribute ta
      ON ta.attrelid = con.confrelid
     AND ta.attnum = con.confkey[1]
    WHERE nsp.nspname = 'public'
      AND con.contype = 'f'
      AND con.conname = 'ScreeningSeat_seatId_fkey'
      AND src.relname = 'ScreeningSeat'
      AND tgt.relname = 'Seat'
      AND sa.attname = 'seatId'
      AND ta.attname = 'id'
      AND array_length(con.conkey, 1) = 1
      AND array_length(con.confkey, 1) = 1
      AND con.confdeltype = 'r'
      AND con.confupdtype = 'c'
      AND con.convalidated
  ) THEN
    RAISE EXCEPTION 'ScreeningSeat_seatId_fkey missing or redefined';
  END IF;
END $$;

DROP FUNCTION "_c02_uuid_to_b64url"(text);

COMMIT;
