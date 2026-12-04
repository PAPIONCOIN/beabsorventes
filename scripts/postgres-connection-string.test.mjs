import assert from "node:assert/strict";
import test from "node:test";
import { normalizePostgresConnectionString } from "./postgres-connection-string.mjs";

const databaseUrl = "postgresql://user:test%40pass%3F@db.example.test/store";

test("expresses node-postgres TLS aliases as verify-full and preserves other settings", () => {
  for (const sslMode of ["prefer", "require", "verify-ca"]) {
    assert.equal(
      normalizePostgresConnectionString(`${databaseUrl}?sslmode=${sslMode}&channel_binding=require`),
      `${databaseUrl}?sslmode=verify-full&channel_binding=require`,
    );
  }
});

test("leaves explicit libpq modes, other TLS settings and non-URL inputs alone", () => {
  for (const connectionString of [
    databaseUrl,
    `${databaseUrl}?sslmode=verify-full`,
    `${databaseUrl}?sslmode=disable`,
    `${databaseUrl}?sslmode=require&uselibpqcompat=true`,
    `${databaseUrl}?sslmode=require&sslmode=no-verify`,
    "/var/run/postgresql store",
    "postgresql://[invalid",
  ]) {
    assert.equal(normalizePostgresConnectionString(connectionString), connectionString);
  }
});
