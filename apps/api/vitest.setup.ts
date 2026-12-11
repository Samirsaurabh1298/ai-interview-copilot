import crypto from "node:crypto";
import { beforeAll, afterAll } from "vitest";
import pg from "pg";
import { closeDatabase } from "./src/db/connection.js";

const originalDatabaseUrl = process.env.DATABASE_URL;
const originalApiLockKey = process.env.API_LOCK_KEY;

// Give each test file its own PostgreSQL advisory lock key in NODE_ENV=test so separate test DBs
// do not contend on the global key, while multiple buildApp calls within one test file still collide.
if (!process.env.API_LOCK_KEY) {
  process.env.API_LOCK_KEY = String(43_000_000 + crypto.randomInt(500_000_000));
}

let createdTestDbName: string | null = null;
let adminUrlForCleanup: string | null = null;

beforeAll(async () => {
  const url = process.env.DATABASE_URL;
  if (url && (url.startsWith("postgres://") || url.startsWith("postgresql://"))) {
    const dbName = `test_${crypto.randomBytes(6).toString("hex")}`;
    const parsed = new URL(url);
    adminUrlForCleanup = parsed.toString();

    const adminPool = new pg.Pool({
      connectionString: adminUrlForCleanup,
      max: 2,
      connectionTimeoutMillis: 10000,
    });
    try {
      await adminPool.query(`CREATE DATABASE "${dbName}"`);
      createdTestDbName = dbName;
      parsed.pathname = `/${dbName}`;
      process.env.DATABASE_URL = parsed.toString();
    } finally {
      await adminPool.end();
    }
  }
}, 30000);

afterAll(async () => {
  await closeDatabase();
  if (createdTestDbName && adminUrlForCleanup) {
    const adminPool = new pg.Pool({
      connectionString: adminUrlForCleanup,
      max: 2,
      connectionTimeoutMillis: 10000,
    });
    try {
      await adminPool.query(`DROP DATABASE IF EXISTS "${createdTestDbName}" WITH (FORCE)`);
    } catch {
      // Best-effort cleanup
    } finally {
      await adminPool.end();
    }
  }
  if (originalDatabaseUrl === undefined) {
    delete process.env.DATABASE_URL;
  } else {
    process.env.DATABASE_URL = originalDatabaseUrl;
  }
  if (originalApiLockKey === undefined) {
    delete process.env.API_LOCK_KEY;
  } else {
    process.env.API_LOCK_KEY = originalApiLockKey;
  }
}, 30000);
