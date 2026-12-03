import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql } from "@/lib/db";
import { adminEmail, adminPassword, clientRateKey, sharedRateLimit, sessionCookie, sessionSecret } from "@/lib/security";
import { hexEqual, hmacDigestEqual } from "@/lib/hmac";
import { recordAccess } from "@/lib/access-log";
import { readShopSession, sessionFingerprint, writeShopSession } from "@/lib/shop-session";

const COOKIE = "bea_admin";

export type Customer = {
  id: number;
  email: string;
  name: string;
  phone: string;
  document: string;
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  source: string;
  createdAt: string;
  updatedAt: string;
};

const customerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  phone: z.string().trim().max(20).optional().default(""),
  document: z.string().trim().max(20).optional().default(""),
  cep: z.string().trim().max(12).optional().default(""),
  street: z.string().trim().max(120).optional().default(""),
  number: z.string().trim().max(20).optional().default(""),
  complement: z.string().trim().max(80).optional().default(""),
  neighborhood: z.string().trim().max(80).optional().default(""),
  city: z.string().trim().max(80).optional().default(""),
  state: z.string().trim().max(2).optional().default(""),
  source: z.enum(["cadastro", "checkout"]).optional().default("cadastro"),
  password: z.string().min(6).max(72).optional(),
});

async function isAdmin() {
  const password = adminPassword();
  if (!password) return false;
  const session = await readShopSession(COOKIE);
  if (!session || session.email !== adminEmail()) return false;
  const version = await sessionFingerprint(COOKIE, password);
  return Boolean(version) && (await hexEqual(session.version, version));
}

export { isAdmin };

function mapRow(row: {
  id: number;
  email: string;
  name: string;
  phone: string;
  document?: string;
  cep: string;
  street: string;
  number: string;
  complement: string;
  neighborhood: string;
  city: string;
  state: string;
  source: string;
  created_at: string | Date;
  updated_at: string | Date;
}): Customer {
  return {
    id: Number(row.id),
    email: row.email,
    name: row.name,
    phone: row.phone,
    document: row.document ?? "",
    cep: row.cep,
    street: row.street,
    number: row.number,
    complement: row.complement,
    neighborhood: row.neighborhood,
    city: row.city,
    state: row.state,
    source: row.source,
    createdAt: typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString(),
    updatedAt: typeof row.updated_at === "string" ? row.updated_at : row.updated_at.toISOString(),
  };
}

export async function upsertCustomer(
  input: z.infer<typeof customerSchema>,
  options?: { overwrite?: boolean; createOnly?: boolean; passwordHash?: string },
) {
  const data = customerSchema.parse(input);
  const overwrite = Boolean(options?.overwrite);
  const createOnly = Boolean(options?.createOnly);
  const passwordHash = options?.passwordHash ?? "";
  const sql = await getSql();
  const rows = await sql<Parameters<typeof mapRow>[0]>`
    insert into customers (
      email, name, phone, document, cep, street, number, complement, neighborhood, city, state, source, password_hash, updated_at
    ) select
      ${data.email.toLowerCase()},
      ${data.name},
      ${data.phone},
      ${data.document.replace(/\D/g, "").slice(0, 11)},
      ${data.cep.replace(/\D/g, "").slice(0, 8)},
      ${data.street},
      ${data.number},
      ${data.complement},
      ${data.neighborhood},
      ${data.city},
      ${data.state.toUpperCase().slice(0, 2)},
      ${data.source},
      ${passwordHash},
      now()
    where ${passwordHash} = '' or not exists (
      select 1 from orders where lower(email) = ${data.email.toLowerCase()}
    )
    on conflict (email) do update set
      name = case
        when ${overwrite} then excluded.name
        when customers.password_hash <> '' then customers.name
        else excluded.name
      end,
      phone = case
        when ${overwrite} and excluded.phone <> '' then excluded.phone
        when ${overwrite} then customers.phone
        when customers.phone <> '' then customers.phone
        when excluded.phone = '' then customers.phone
        else excluded.phone
      end,
      document = case
        when ${overwrite} and excluded.document <> '' then excluded.document
        when ${overwrite} then customers.document
        when customers.document <> '' then customers.document
        when excluded.document = '' then customers.document
        else excluded.document
      end,
      cep = case
        when ${overwrite} and excluded.cep <> '' then excluded.cep
        when ${overwrite} then customers.cep
        when customers.cep <> '' then customers.cep
        when excluded.cep = '' then customers.cep
        else excluded.cep
      end,
      street = case
        when ${overwrite} and excluded.street <> '' then excluded.street
        when not ${overwrite} and customers.password_hash <> '' then customers.street
        when excluded.street = '' then customers.street
        else excluded.street
      end,
      number = case
        when ${overwrite} and excluded.number <> '' then excluded.number
        when not ${overwrite} and customers.password_hash <> '' then customers.number
        when excluded.number = '' then customers.number
        else excluded.number
      end,
      complement = case
        when ${overwrite} then excluded.complement
        when customers.password_hash <> '' then customers.complement
        else excluded.complement
      end,
      neighborhood = case
        when ${overwrite} and excluded.neighborhood <> '' then excluded.neighborhood
        when not ${overwrite} and customers.password_hash <> '' then customers.neighborhood
        when excluded.neighborhood = '' then customers.neighborhood
        else excluded.neighborhood
      end,
      city = case
        when ${overwrite} and excluded.city <> '' then excluded.city
        when not ${overwrite} and customers.password_hash <> '' then customers.city
        when excluded.city = '' then customers.city
        else excluded.city
      end,
      state = case
        when ${overwrite} and excluded.state <> '' then excluded.state
        when not ${overwrite} and customers.password_hash <> '' then customers.state
        when excluded.state = '' then customers.state
        else excluded.state
      end,
      source = customers.source,
      updated_at = now()
    where not ${createOnly}
    returning *
  `;
  const row = rows[0];
  return row ? mapRow(row) : null;
}

export async function getCustomerByEmail(email: string) {
  const sql = await getSql();
  const rows = await sql<Parameters<typeof mapRow>[0]>`
    select * from customers where email = ${email.trim().toLowerCase()} limit 1
  `;
  return rows[0] ? mapRow(rows[0]) : null;
}

export const registerCustomer = createServerFn({ method: "POST" })
  .validator(customerSchema.extend({ password: z.string().min(10).max(72) }))
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    const byIp = await sharedRateLimit(await clientRateKey("register"), 20, 60 * 60 * 1000);
    if (!byIp.ok) return { ok: false as const, customer: null, message: byIp.message };
    const limited = await sharedRateLimit(`register:${email}`, 8, 60 * 60 * 1000);
    if (!limited.ok) {
      return { ok: false as const, customer: null, message: limited.message };
    }
    try {
      const { hashPassword } = await import("@/lib/customer-auth");
      const passwordHash = await hashPassword(data.password);
      const customer = await upsertCustomer(
        { ...data, email, source: "cadastro" },
        { createOnly: true, passwordHash },
      );
      if (!customer) {
        return { ok: false as const, customer: null, message: "Se já usou este e-mail na loja, entre ou solicite um link para criar uma senha." };
      }
      return { ok: true as const, customer };
    } catch (error) {
      console.error("[customers] register", error);
      return { ok: false as const, customer: null, message: "Não foi possível gravar o cadastro." };
    }
  });

export const adminCreateCustomer = createServerFn({ method: "POST" })
  .validator(customerSchema.omit({ password: true }))
  .handler(async ({ data }) => {
    if (!(await isAdmin())) return { ok: false as const, message: "Entre de novo." };
    try {
      const customer = await upsertCustomer({ ...data, source: "cadastro" }, { createOnly: true });
      return customer
        ? { ok: true as const, customer }
        : { ok: false as const, message: "Este e-mail já está em outro cadastro." };
    } catch {
      return { ok: false as const, message: "Não foi possível salvar este cliente." };
    }
  });

export const adminLogin = createServerFn({ method: "POST" })
  .validator(
    z.object({
      email: z.string().trim().email().max(120),
      password: z.string().min(1).max(128),
    }),
  )
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    const secret = sessionSecret();
    const password = adminPassword();
    if (!secret || !password) {
      return { ok: false as const, message: "O acesso administrativo está indisponível." };
    }
    const limited = await sharedRateLimit(await clientRateKey("admin"));
    if (!limited.ok) {
      await recordAccess({ action: "admin.login", outcome: "bloqueio", actor: email, detail: "muitas tentativas" });
      return { ok: false as const, message: limited.message };
    }
    const emailOk = await hmacDigestEqual(secret, email, adminEmail());
    const passwordOk = await hmacDigestEqual(secret, data.password, password);
    if (!emailOk || !passwordOk) {
      await recordAccess({ action: "admin.login", outcome: "falha", actor: email });
      return { ok: false as const, message: "E-mail ou senha incorretos." };
    }
    const version = await sessionFingerprint(COOKIE, password);
    const opened = await writeShopSession(COOKIE, email, version, 60 * 60 * 8);
    if (!opened) return { ok: false as const, message: "O acesso administrativo está indisponível." };
    await recordAccess({ action: "admin.login", outcome: "ok", actor: email });
    return { ok: true as const };
  });

export const adminLogout = createServerFn({ method: "POST" }).handler(async () => {
  const { setCookie } = await import("@tanstack/react-start/server");
  setCookie(COOKIE, "", sessionCookie(0));
  await recordAccess({ action: "admin.logout", outcome: "ok", actor: "admin" });
  return { ok: true as const };
});

export const getAdminSession = createServerFn({ method: "GET" }).handler(async () => {
  return { ok: await isAdmin() };
});

export const listCustomers = createServerFn({ method: "GET" }).handler(async () => {
  if (!(await isAdmin())) {
    return { ok: false as const, customers: [] as Customer[] };
  }
  try {
    const sql = await getSql();
    const rows = await sql<Parameters<typeof mapRow>[0]>`
      select * from customers order by created_at desc, id desc
    `;
    return { ok: true as const, customers: rows.map(mapRow) };
  } catch (error) {
    console.error("[customers] list", error);
    return { ok: true as const, customers: [] as Customer[] };
  }
});

export const adminUpdateCustomer = createServerFn({ method: "POST" })
  .validator(
    customerSchema.extend({
      id: z.number().int().positive(),
    }),
  )
  .handler(async ({ data }) => {
    if (!(await isAdmin())) {
      return { ok: false as const, message: "Entre de novo." };
    }
    try {
      const sql = await getSql();
      const email = data.email.trim().toLowerCase();
      const taken = await sql<{ id: number }>`
        select id from customers where email = ${email} and id <> ${data.id} limit 1
      `;
      if (taken[0]) {
        return { ok: false as const, message: "Este e-mail já está em outro cadastro." };
      }
      const rows = await sql<Parameters<typeof mapRow>[0]>`
        update customers set
          name = ${data.name},
          reset_token_hash = case when email = ${email} then reset_token_hash else '' end,
          reset_expires = case when email = ${email} then reset_expires else null end,
          email = ${email},
          phone = ${data.phone},
          document = ${data.document.replace(/\D/g, "").slice(0, 11)},
          cep = ${data.cep.replace(/\D/g, "").slice(0, 8)},
          street = ${data.street},
          number = ${data.number},
          complement = ${data.complement},
          neighborhood = ${data.neighborhood},
          city = ${data.city},
          state = ${data.state.toUpperCase().slice(0, 2)},
          updated_at = now()
        where id = ${data.id}
        returning *
      `;
      const row = rows[0];
      if (!row) return { ok: false as const, message: "Cliente não encontrado." };
      return { ok: true as const, customer: mapRow(row) };
    } catch (error) {
      console.error("[customers] update", error);
      return { ok: false as const, message: "Não foi possível salvar este cadastro." };
    }
  });

export const adminDeleteCustomer = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ data }) => {
    if (!(await isAdmin())) {
      return { ok: false as const, message: "Entre de novo." };
    }
    try {
      const sql = await getSql();
      await sql`delete from customers where id = ${data.id}`;
      return { ok: true as const };
    } catch (error) {
      console.error("[customers] delete", error);
      return { ok: false as const, message: "Não foi possível excluir este cadastro." };
    }
  });

export const getCustomerStoreStatus = createServerFn({ method: "GET" }).handler(
  async () => {
    if (!(await isAdmin())) return { postgres: false };
    return { postgres: Boolean(process.env.DATABASE_URL?.trim()) };
  },
);
