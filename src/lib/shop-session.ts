import { jwtVerify, SignJWT } from "jose";
import { createServerOnlyFn } from "@tanstack/react-start";
import { hmacHex, randomHex } from "@/lib/hmac";
import { sessionCookie, sessionSecret } from "@/lib/security";

type SessionCookie = "bea_admin" | "bea_conta";
const ISSUER = "beabsorventes";

export const sessionFingerprint = createServerOnlyFn(async (scope: SessionCookie, value: string) => {
  const secret = sessionSecret();
  return secret ? hmacHex(secret, `session:${scope}:${value}`) : "";
});

export const writeShopSession = createServerOnlyFn(async (
  name: SessionCookie,
  email: string,
  version: string,
  maxAge: number,
) => {
  const secret = sessionSecret();
  if (!secret || !version) return false;
  const token = await new SignJWT({ version })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(ISSUER)
    .setAudience(name)
    .setSubject(email)
    .setIssuedAt()
    .setJti(await randomHex(16))
    .setExpirationTime(`${maxAge}s`)
    .sign(new TextEncoder().encode(secret));

  const { setCookie } = await import("@tanstack/react-start/server");
  setCookie(name, token, sessionCookie(maxAge));
  return true;
});

export const readShopSession = createServerOnlyFn(async (name: SessionCookie) => {
  const secret = sessionSecret();
  if (!secret) return null;
  try {
    const { getCookie } = await import("@tanstack/react-start/server");
    const token = getCookie(name);
    if (!token || token.length > 4096) return null;
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret), {
      algorithms: ["HS256"],
      issuer: ISSUER,
      audience: name,
      requiredClaims: ["sub", "exp", "iat", "jti"],
    });
    return payload.sub && typeof payload.version === "string"
      ? { email: payload.sub, version: payload.version }
      : null;
  } catch {
    return null;
  }
});
