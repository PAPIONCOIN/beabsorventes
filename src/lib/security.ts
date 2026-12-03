import { createServerOnlyFn } from "@tanstack/react-start";

export const SITE_ORIGIN = "https://beabsorventes.com.br";

const ALLOWED_HOSTS = new Set([
  "beabsorventes.com.br",
  "www.beabsorventes.com.br",
]);

export function isProduction() {
  return process.env.NODE_ENV === "production";
}

export function publicOrigin() {
  const configured = process.env.SITE_URL?.trim().replace(/\/$/, "");
  if (configured) return configured;
  return SITE_ORIGIN;
}

export function adminPassword() {
  const password = process.env.ADMIN_PASSWORD?.trim() ?? "";
  return password.length >= 16 ? password : "";
}

export function adminEmail() {
  return (process.env.ADMIN_EMAIL?.trim() || "beabsorventes@gmail.com").toLowerCase();
}

export function sessionSecret() {
  const secret = process.env.SESSION_SECRET?.trim() ?? "";
  return secret.length >= 32 && secret !== adminPassword() ? secret : "";
}

export function sessionCookie(maxAge: number) {
  return {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isProduction(),
    maxAge,
  };
}

const attempts = new Map<string, { count: number; until: number }>();
let lastPruned = 0;

export function rateLimit(key: string, limit = 8, windowMs = 15 * 60 * 1000) {
  const now = Date.now();
  if (now - lastPruned > 60_000) {
    for (const [entry, attempt] of attempts) {
      if (attempt.until <= now) attempts.delete(entry);
    }
    lastPruned = now;
  }
  const current = attempts.get(key);
  if (!current || current.until < now) {
    if (attempts.size >= 10_000 && !current) {
      return { ok: false as const, message: "Muitas tentativas. Espere alguns minutos." };
    }
    attempts.set(key, { count: 1, until: now + windowMs });
    return { ok: true as const };
  }
  if (current.count >= limit) {
    return { ok: false as const, message: "Muitas tentativas. Espere alguns minutos." };
  }
  current.count += 1;
  return { ok: true as const };
}

let rateTableReady = false;

export async function sharedRateLimit(key: string, limit = 8, windowMs = 15 * 60 * 1000) {
  const safeKey = key.slice(0, 160);
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    if (!rateTableReady) {
      await sql`
        create table if not exists rate_limits (
          key text primary key,
          count integer not null,
          until_ms bigint not null
        )
      `;
      rateTableReady = true;
    }
    const now = Date.now();
    const until = now + windowMs;
    const rows = await sql<{ count: number }>`
      insert into rate_limits (key, count, until_ms)
      values (${safeKey}, 1, ${until})
      on conflict (key) do update set
        count = case when rate_limits.until_ms < ${now} then 1 else rate_limits.count + 1 end,
        until_ms = case when rate_limits.until_ms < ${now} then ${until} else rate_limits.until_ms end
      returning count
    `;
    if (Number(rows[0]?.count ?? 1) > limit) {
      return { ok: false as const, message: "Muitas tentativas. Espere alguns minutos." };
    }
    return { ok: true as const };
  } catch (error) {
    console.error("[rate]", error instanceof Error ? error.message : "falha");
    return rateLimit(safeKey, limit, windowMs);
  }
}

export function hostAllowed(host: string) {
  const name = host.split(":")[0]?.toLowerCase() ?? "";
  return ALLOWED_HOSTS.has(name);
}

export const clientIp = createServerOnlyFn(async () => {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const headers = getRequest().headers;
    const forwarded = process.env.VERCEL
      ? headers.get("x-vercel-forwarded-for")
      : headers.get("x-forwarded-for") || headers.get("x-real-ip");
    const address = forwarded?.split(",")[0]?.trim() ?? "";
    const { isIP } = await import("node:net");
    return isIP(address) ? address : "local";
  } catch {
    return "local";
  }
});

export async function clientRateKey(bucket: string) {
  return `${bucket}:${await clientIp()}`;
}

export function redactLog(value: string) {
  return value
    .replace(/bearer\s+\S+/gi, "Bearer [redigido]")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "[redigido]")
    .replace(/(token|secret|password|senha|authorization)(["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, "$1$2[redigido]")
    .slice(0, 240);
}
