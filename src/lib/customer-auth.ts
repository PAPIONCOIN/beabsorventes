import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql } from "@/lib/db";
import { isAdmin } from "@/lib/customers";
import { clientRateKey, publicOrigin, sharedRateLimit } from "@/lib/security";
import { recoveryMailAvailable, sendRecoveryMail } from "@/lib/send-mail";
import { hexEqual, randomHex, scryptHash, scryptSalt, sha256Hex } from "@/lib/hmac";
import { recordAccess } from "@/lib/access-log";

export async function hashPassword(password: string) {
  const salt = await scryptSalt();
  const hash = await scryptHash(password, salt);
  return `${salt}:${hash}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const derived = await scryptHash(password, salt);
  return hexEqual(derived, hash);
}

export async function getPasswordHash(email: string) {
  const sql = await getSql();
  const rows = await sql<{ password_hash: string }>`
    select password_hash from customers where email = ${email.trim().toLowerCase()} limit 1
  `;
  return rows[0]?.password_hash ?? "";
}

export async function setPasswordForEmail(email: string, password: string, currentHash: string) {
  const sql = await getSql();
  const hash = await hashPassword(password);
  const updated = await sql<{ id: number }>`
    update customers set
      password_hash = ${hash}, reset_token_hash = '', reset_expires = null, updated_at = now()
    where email = ${email} and password_hash = ${currentHash}
    returning id
  `;
  return updated.length ? hash : "";
}

async function resetTokenHash(token: string) {
  return sha256Hex(`bea-reset-v2:${token}`);
}

async function issueRecoveryLink(email: string) {
  const token = await randomHex(24);
  const tokenHash = await resetTokenHash(token);
  const sql = await getSql();
  const updated = await sql<{ id: number }>`
    update customers set reset_token_hash = ${tokenHash}, reset_expires = now() + interval '30 minutes'
    where email = ${email}
    returning id
  `;
  return updated.length ? `${publicOrigin()}/conta/redefinir?token=${token}` : "";
}

export const requestPasswordReset = createServerFn({ method: "POST" })
  .validator(z.object({ email: z.string().trim().email().max(120) }))
  .handler(async ({ data }) => {
    if (!recoveryMailAvailable()) return { available: false as const };
    const byIp = await sharedRateLimit(await clientRateKey("reset"), 15, 30 * 60 * 1000);
    if (!byIp.ok) return { available: true as const };
    const email = data.email.toLowerCase();
    const byEmail = await sharedRateLimit(`reset-email:${email}`, 5, 30 * 60 * 1000);
    if (!byEmail.ok) return { available: true as const };
    try {
      const link = await issueRecoveryLink(email);
      if (link) await sendRecoveryMail(email, link);
    } catch {
      console.error("[auth] falha no envio de recuperação");
    }
    return { available: true as const };
  });

export const adminCreateRecoveryLink = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ data }) => {
    if (!(await isAdmin())) return { ok: false as const, message: "Entre de novo." };
    try {
      const sql = await getSql();
      const [customer] = await sql<{ email: string }>`select email from customers where id = ${data.id}`;
      if (!customer) return { ok: false as const, message: "Cadastro não encontrado." };
      const link = await issueRecoveryLink(customer.email);
      if (!link) return { ok: false as const, message: "Cadastro não encontrado." };
      await recordAccess({ action: "admin.recuperacao", outcome: "ok", actor: "admin", detail: `cliente ${data.id}` });
      return { ok: true as const, link };
    } catch {
      return { ok: false as const, message: "Não foi possível gerar o link agora." };
    }
  });

export const resetPasswordWithToken = createServerFn({ method: "POST" })
  .validator(
    z.object({
      token: z.string().regex(/^[0-9a-f]{48}$/),
      password: z.string().min(10).max(72),
    }),
  )
  .handler(async ({ data }) => {
    const limited = await sharedRateLimit(await clientRateKey("reset-use"), 20, 30 * 60 * 1000);
    if (!limited.ok) return { ok: false as const, message: limited.message };
    const tokenHash = await resetTokenHash(data.token);
    const sql = await getSql();
    const passwordHash = await hashPassword(data.password);
    const updated = await sql<{ email: string }>`
      update customers set
        password_hash = ${passwordHash}, reset_token_hash = '', reset_expires = null, updated_at = now()
      where reset_token_hash = ${tokenHash} and reset_expires > now()
      returning email
    `;
    if (!updated[0]) return { ok: false as const, message: "Este link expirou ou já foi usado. Peça um novo." };
    await recordAccess({ action: "conta.reset", outcome: "ok", actor: updated[0].email });
    return { ok: true as const };
  });
