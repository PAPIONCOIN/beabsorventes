import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql } from "@/lib/db";
import { adminEmail, adminPassword, sharedRateLimit, sessionCookie, sessionSecret } from "@/lib/security";
import { hmacDigestEqual, hmacHex } from "@/lib/hmac";
import { recordAccess } from "@/lib/access-log";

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

function expectedPassword() {
  return adminPassword();
}

function expectedEmail() {
  return adminEmail();
}

function cookieSecret() {
  return sessionSecret() || expectedPassword();
}

async function signedToken() {
  return hmacHex(cookieSecret(), "admin-ok");
}

async function equal(a: string, b: string) {
  return hmacDigestEqual(cookieSecret(), a, b);
}

async function cookieValue() {
  const { getRequest } = await import("@tanstack/react-start/server");
  const raw = getRequest().headers.get("cookie") ?? "";
  const match = raw.split(/;\s*/).find((part) => part.startsWith(`${COOKIE}=`));
  return match ? decodeURIComponent(match.slice(COOKIE.length + 1)) : "";
}

async function isAdmin() {
  if (!cookieSecret()) return false;
  const value = await cookieValue();
  return Boolean(value) && (await equal(value, await signedToken()));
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
  options?: { overwrite?: boolean },
) {
  const data = customerSchema.parse(input);
  const overwrite = Boolean(options?.overwrite);
  const sql = await getSql();
  await sql`
    create table if not exists customers (
      id serial primary key,
      email text not null unique,
      name text not null,
      phone text not null default '',
      cep text not null default '',
      street text not null default '',
      number text not null default '',
      complement text not null default '',
      neighborhood text not null default '',
      city text not null default '',
      state text not null default '',
      source text not null default 'cadastro',
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    )
  `;
  await sql`alter table customers add column if not exists password_hash text not null default ''`;
  await sql`alter table customers add column if not exists reset_token_hash text not null default ''`;
  await sql`alter table customers add column if not exists reset_expires timestamptz`;
  await sql`alter table customers add column if not exists document text not null default ''`;
  const rows = await sql<Parameters<typeof mapRow>[0]>`
    insert into customers (
      email, name, phone, document, cep, street, number, complement, neighborhood, city, state, source, updated_at
    ) values (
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
      now()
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
  .validator(customerSchema)
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    const limited = await sharedRateLimit(`register:${email}`, 8, 60 * 60 * 1000);
    if (!limited.ok) {
      return { ok: false as const, customer: null, message: limited.message };
    }
    try {
      const existing = await getCustomerByEmail(email);
      if (existing) {
        const { getPasswordHash } = await import("@/lib/customer-auth");
        const hash = await getPasswordHash(email);
        return {
          ok: false as const,
          customer: null,
          message: hash
            ? "Este e-mail já tem cadastro. Entre ou recupere a senha."
            : "Este e-mail já está na loja. Entre com o WhatsApp e o CEP do primeiro acesso.",
        };
      }
      const customer = await upsertCustomer({ ...data, email, source: "cadastro" });
      if (!customer) {
        return { ok: false as const, customer: null, message: "Não foi possível gravar o cadastro." };
      }
      if (data.password) {
        const { setPasswordForEmail } = await import("@/lib/customer-auth");
        await setPasswordForEmail(email, data.password);
      }
      return { ok: true as const, customer };
    } catch (error) {
      console.error("[customers] register", error);
      return { ok: false as const, customer: null, message: "Não foi possível gravar o cadastro." };
    }
  });

export const saveCheckoutCustomer = createServerFn({ method: "POST" })
  .validator(customerSchema.omit({ password: true }))
  .handler(async () => {
    return { ok: false as const, message: "Os dados da compra são gravados no checkout." };
  });

export const adminLogin = createServerFn({ method: "POST" })
  .validator(
    z.object({
      email: z.string().trim().email(),
      password: z.string().min(1),
    }),
  )
  .handler(async ({ data }) => {
    const email = data.email.trim().toLowerCase();
    const limited = await sharedRateLimit(`admin:${email}`);
    if (!limited.ok) {
      await recordAccess({ action: "admin.login", outcome: "bloqueio", actor: email, detail: "muitas tentativas" });
      return { ok: false as const, message: limited.message };
    }
    const password = expectedPassword();
    if (!password) {
      return { ok: false as const, message: "Senha da administração ainda não foi configurada." };
    }
    const emailOk = await equal(email, expectedEmail());
    const passwordOk = await equal(data.password, password);
    if (!emailOk || !passwordOk) {
      await recordAccess({ action: "admin.login", outcome: "falha", actor: email });
      return { ok: false as const, message: "E-mail ou senha incorretos." };
    }
    const { setCookie } = await import("@tanstack/react-start/server");
    setCookie(COOKIE, await signedToken(), sessionCookie(60 * 60 * 24 * 7));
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
