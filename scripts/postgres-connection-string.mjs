const sslModesUsingVerifyFull = new Set(["prefer", "require", "verify-ca"]);

/** @param {string} connectionString */
export function normalizePostgresConnectionString(connectionString) {
  if (!/^postgres(?:ql)?:\/\//i.test(connectionString) || !URL.canParse(connectionString)) {
    return connectionString;
  }

  const url = new URL(connectionString);
  const sslMode = url.searchParams.getAll("sslmode").at(-1);
  const libpqCompatible = url.searchParams.getAll("uselibpqcompat").at(-1) === "true";

  // pg currently treats these aliases as verify-full unless libpq mode is explicit.
  if (libpqCompatible || !sslMode || !sslModesUsingVerifyFull.has(sslMode)) {
    return connectionString;
  }

  url.searchParams.set("sslmode", "verify-full");
  return url.toString();
}
