import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql } from "@/lib/db";
import {
  getCustomerByEmail,
  isAdmin,
  upsertCustomer,
  type Customer,
} from "@/lib/customers";
import { digitsOnly } from "@/lib/utils";
import { getPasswordHash, setPasswordForEmail, verifyPassword } from "@/lib/customer-auth";
import { createMelhorEnvioShipment, fetchMelhorEnvioTracking, getMelhorEnvioAccount, listMelhorEnvioShipments, safeTrackingUrl, trackingLink } from "@/lib/melhor-envio";
import { clientRateKey, sharedRateLimit, sessionCookie } from "@/lib/security";
import { recordAccess } from "@/lib/access-log";
import { hexEqual } from "@/lib/hmac";
import { readShopSession, sessionFingerprint, writeShopSession } from "@/lib/shop-session";

const COOKIE = "bea_conta";

export type ShopOrder = {
  orderId: string;
  email: string;
  name: string;
  phone: string;
  status: string;
  payment: string;
  items: Array<{ slug?: string; name: string; size?: string; qty: number; unitCents: number }>;
  totals: { subtotal: number; discount: number; shipping: number; total: number };
  address: {
    cep: string;
    street: string;
    number: string;
    complement?: string;
    neighborhood: string;
    city: string;
    state: string;
  };
  shippingLabel: string;
  tracking: string;
  trackingUrl: string;
  shippingServiceId: number;
  meUuid: string;
  document: string;
  createdAt: string;
};

export type PersistOrderInput = {
  orderId: string;
  email: string;
  name: string;
  phone?: string;
  status: string;
  payment: string;
  items: ShopOrder["items"];
  totals: ShopOrder["totals"];
  address: ShopOrder["address"];
  shippingLabel?: string;
  shippingServiceId?: number;
  document?: string;
};

const profileSchema = z.object({
  name: z.string().trim().min(2),
  phone: z.string().trim().optional().default(""),
  cep: z.string().trim().optional().default(""),
  street: z.string().trim().optional().default(""),
  number: z.string().trim().optional().default(""),
  complement: z.string().trim().optional().default(""),
  neighborhood: z.string().trim().optional().default(""),
  city: z.string().trim().optional().default(""),
  state: z.string().trim().optional().default(""),
  document: z.string().trim().optional().default(""),
});

async function sessionEmail() {
  const session = await readShopSession(COOKIE);
  if (!session) return "";
  try {
    const hash = await getPasswordHash(session.email);
    if (!hash) return "";
    const version = await sessionFingerprint(COOKIE, hash);
    return version && (await hexEqual(session.version, version)) ? session.email : "";
  } catch {
    return "";
  }
}

async function openCustomerSession(email: string, hash: string) {
  const version = await sessionFingerprint(COOKIE, hash);
  return writeShopSession(COOKIE, email, version, 60 * 60 * 24 * 14);
}

function asJson<T>(value: unknown, fallback: T): T {
  if (value && typeof value === "object") return value as T;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function mapOrder(row: {
  order_id: string;
  email: string;
  name: string;
  phone: string;
  status: string;
  payment: string;
  items: unknown;
  totals: unknown;
  address: unknown;
  shipping_label: string;
  tracking: string;
  tracking_url: string;
  shipping_service_id?: number;
  me_uuid?: string;
  customer_document?: string;
  document?: string;
  created_at: string | Date;
}): ShopOrder {
  return {
    orderId: row.order_id,
    email: row.email,
    name: row.name,
    phone: row.phone,
    status: row.status,
    payment: row.payment,
    items: asJson(row.items, []),
    totals: asJson(row.totals, { subtotal: 0, discount: 0, shipping: 0, total: 0 }),
    address: asJson(row.address, {
      cep: "",
      street: "",
      number: "",
      neighborhood: "",
      city: "",
      state: "",
    }),
    shippingLabel: row.shipping_label,
    tracking: row.tracking,
    trackingUrl: row.tracking_url,
    shippingServiceId: row.shipping_service_id ?? 0,
    meUuid: row.me_uuid ?? "",
    document: digitsOnly(row.document || row.customer_document || ""),
    createdAt: typeof row.created_at === "string" ? row.created_at : row.created_at.toISOString(),
  };
}

function mappedMeStatus(status: string, fallback: string) {
  const key = status.replace(/^order\./, "").toLowerCase();
  if (fallback === "delivered" || fallback === "cancelled" || fallback === "canceled") return fallback;
  if (key === "delivered") return "delivered";
  if (key === "posted") return "posted";
  if (key === "cancelled" || key === "canceled") return "cancelled";
  return fallback;
}

export function orderStatusLabel(status: string) {
  const map: Record<string, string> = {
    pending: "Aguardando pagamento",
    paid: "Pagamento aprovado",
    posted: "Enviado",
    delivered: "Entregue",
    cancelled: "Cancelado",
    canceled: "Cancelado",
    demo: "Registrado",
  };
  return map[status] ?? status;
}

export async function persistOrder(input: PersistOrderInput) {
  try {
    const sql = await getSql();
    const rows = await sql<{ order_id: string }>`
      insert into orders (
        order_id, email, name, phone, document, status, payment, items, totals, address, shipping_label, shipping_service_id, updated_at
      ) values (
        ${input.orderId},
        ${input.email.trim().toLowerCase()},
        ${input.name},
        ${input.phone ?? ""},
        ${digitsOnly(input.document ?? "")},
        ${input.status},
        ${input.payment},
        ${JSON.stringify(input.items)}::jsonb,
        ${JSON.stringify(input.totals)}::jsonb,
        ${JSON.stringify(input.address)}::jsonb,
        ${input.shippingLabel ?? ""},
        ${input.shippingServiceId ?? 0},
        now()
      )
      on conflict (order_id) do nothing
      returning order_id
    `;
    if (!rows.length) throw new Error("Identificador do pedido já existe.");
  } catch (error) {
    console.error("[orders] persist", error);
    throw error;
  }
}

export async function getOrder(orderId: string) {
  if (!orderId) return null;
  const sql = await getSql();
  const rows = await sql<Parameters<typeof mapOrder>[0]>`
    select * from orders where upper(order_id) = ${orderId.trim().toUpperCase()} limit 1
  `;
  return rows[0] ? mapOrder(rows[0]) : null;
}

export async function markOrderPaid(orderId: string, paymentId: string) {
  const sql = await getSql();
  const rows = await sql<{ order_id: string }>`
    update orders set status = 'paid', payment_reference = ${paymentId}, updated_at = now()
    where order_id = ${orderId} and payment_reference = ''
      and status in ('pending', 'demo', 'cancelled', 'canceled')
    returning order_id
  `;
  return rows.length > 0;
}

export async function cancelRefundedOrder(orderId: string, paymentId: string) {
  const sql = await getSql();
  await sql`
    update orders set status = 'cancelled', updated_at = now()
    where order_id = ${orderId} and payment_reference = ${paymentId} and status = 'paid'
  `;
}

export async function updateOrderStatus(
  orderId: string,
  status: string,
  extra?: { tracking?: string; trackingUrl?: string },
) {
  if (!orderId) return;
  try {
    const sql = await getSql();
    const tracking = extra?.tracking ?? "";
    const trackingUrl = extra?.trackingUrl ?? "";
    await sql`
      update orders set
        status = ${status},
        tracking = case when ${tracking} = '' then tracking else ${tracking} end,
        tracking_url = case when ${trackingUrl} = '' then tracking_url else ${trackingUrl} end,
        updated_at = now()
      where order_id = ${orderId}
        and (
          ${status} <> 'paid'
          or status in ('pending', 'demo')
        )
    `;
  } catch (error) {
    console.error("[orders] status", error);
  }
}

export async function updateOrderTracking(update: {
  orderId?: string | null;
  tracking?: string | null;
  trackingUrl?: string | null;
  status: string;
}) {
  const statusKey = update.status.replace(/^order\./, "").toLowerCase();
  const mapped =
    statusKey === "delivered"
      ? "delivered"
      : statusKey === "posted"
        ? "posted"
        : statusKey === "cancelled" || statusKey === "canceled"
          ? "cancelled"
          : "";
  try {
    const sql = await getSql();
    const tracking = (update.tracking ?? "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 30).toUpperCase();
    const trackingUrl = safeTrackingUrl(update.trackingUrl ?? "") || (tracking ? trackingLink(tracking) : "");
    const orderId = (update.orderId ?? "").trim().slice(0, 40);
    if (orderId) {
      await sql`
        update orders set
          status = case when status in ('delivered', 'cancelled', 'canceled') or ${mapped} = '' then status else ${mapped} end,
          tracking = case when ${tracking} = '' then tracking else ${tracking} end,
          tracking_url = case when ${trackingUrl} = '' then tracking_url else ${trackingUrl} end,
          updated_at = now()
        where order_id = ${orderId}
      `;
      return;
    }
    if (tracking) {
      await sql`
        update orders set
          status = case when status in ('delivered', 'cancelled', 'canceled') or ${mapped} = '' then status else ${mapped} end,
          tracking = ${tracking},
          tracking_url = case when ${trackingUrl} = '' then tracking_url else ${trackingUrl} end,
          updated_at = now()
        where upper(tracking) = ${tracking}
      `;
    }
  } catch (error) {
    console.error("[orders] tracking", error);
  }
}

async function loadAccount(email: string) {
  const customer = await getCustomerByEmail(email);
  const sql = await getSql();
  const rows = await sql<Parameters<typeof mapOrder>[0]>`
    select * from orders where lower(email) = ${email} order by created_at desc
  `;
  return { customer, orders: rows.map(mapOrder) };
}

export const openAccount = createServerFn({ method: "POST" })
  .validator(z.object({ email: z.string().trim().email().max(120), password: z.string().min(1).max(72) }))
  .handler(async ({ data }) => {
    const email = data.email.toLowerCase();
    const byIp = await sharedRateLimit(await clientRateKey("login"), 25);
    if (!byIp.ok) return { ok: false as const, message: byIp.message };
    const limited = await sharedRateLimit(`login:${email}`, 10);
    if (!limited.ok) return { ok: false as const, message: limited.message };
    try {
      const hash = await getPasswordHash(email);
      if (!hash || !(await verifyPassword(data.password, hash))) {
        await recordAccess({ action: "conta.login", outcome: "falha", actor: email });
        return { ok: false as const, message: "E-mail ou senha incorretos. Se ainda não criou uma senha, solicite um link de acesso." };
      }
      const account = await loadAccount(email);
      if (!(await openCustomerSession(email, hash))) {
        return { ok: false as const, message: "O acesso à conta está indisponível." };
      }
      await recordAccess({ action: "conta.login", outcome: "ok", actor: email });
      return { ok: true as const, ...account, hasPassword: true };
    } catch {
      return { ok: false as const, message: "Não foi possível entrar agora." };
    }
  });

export const getAccount = createServerFn({ method: "GET" }).handler(async () => {
  const email = await sessionEmail();
  const signedOut = { ok: false as const, customer: null, orders: [] as ShopOrder[], hasPassword: false };
  if (!email) return signedOut;
  try {
    return { ok: true as const, ...await loadAccount(email), hasPassword: true };
  } catch {
    return signedOut;
  }
});

export const getShopSession = createServerFn({ method: "GET" }).handler(async () => {
  const email = await sessionEmail();
  if (!email) return { ok: false as const, name: "", email: "" };
  try {
    const customer = await getCustomerByEmail(email);
    return { ok: true as const, name: customer?.name || "", email };
  } catch {
    return { ok: true as const, name: "", email };
  }
});

export const closeAccount = createServerFn({ method: "POST" }).handler(async () => {
  const { setCookie } = await import("@tanstack/react-start/server");
  setCookie(COOKIE, "", sessionCookie(0));
  return { ok: true as const };
});

export const updateAccount = createServerFn({ method: "POST" })
  .validator(profileSchema)
  .handler(async ({ data }) => {
    const email = await sessionEmail();
    if (!email) return { ok: false as const, message: "Entre de novo para salvar." };
    try {
      const customer = await upsertCustomer({ ...data, email, source: "cadastro" }, { overwrite: true });
      return { ok: true as const, customer };
    } catch (error) {
      console.error("[conta] update", error);
      return { ok: false as const, message: "Não foi possível salvar agora." };
    }
  });

export const changeAccountPassword = createServerFn({ method: "POST" })
  .validator(
    z.object({
      current: z.string().min(1).max(72),
      password: z.string().min(10).max(72),
    }),
  )
  .handler(async ({ data }) => {
    const email = await sessionEmail();
    if (!email) return { ok: false as const, message: "Entre de novo para salvar." };
    const limited = await sharedRateLimit(`account-password:${email}`, 8);
    if (!limited.ok) return { ok: false as const, message: limited.message };
    try {
      const stored = await getPasswordHash(email);
      if (!stored || !(await verifyPassword(data.current, stored))) {
        await recordAccess({ action: "conta.senha", outcome: "falha", actor: email });
        return { ok: false as const, message: "A senha atual não confere." };
      }
      const hash = await setPasswordForEmail(email, data.password, stored);
      if (!hash) return { ok: false as const, message: "A senha foi alterada. Entre de novo." };
      await openCustomerSession(email, hash);
      await recordAccess({ action: "conta.senha", outcome: "ok", actor: email });
      return { ok: true as const };
    } catch (error) {
      console.error("[conta] password", error);
      return { ok: false as const, message: "Não foi possível salvar a senha." };
    }
  });

export const listAdminOrders = createServerFn({ method: "GET" }).handler(async () => {
  if (!(await isAdmin())) {
    return { ok: false as const, orders: [] as ShopOrder[] };
  }
  try {
    const sql = await getSql();
    const rows = await sql<Parameters<typeof mapOrder>[0]>`
      select o.*, coalesce(nullif(o.document, ''), c.document, '') as customer_document
      from orders o
      left join customers c on lower(c.email) = o.email
      order by o.created_at desc, o.id desc
    `;
    return { ok: true as const, orders: rows.map(mapOrder) };
  } catch (error) {
    console.error("[orders] admin list", error);
    return { ok: true as const, orders: [] as ShopOrder[] };
  }
});

export const adminDeleteOrder = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().min(1) }))
  .handler(async ({ data }) => {
    if (!(await isAdmin())) {
      return { ok: false as const, message: "Entre de novo." };
    }
    try {
      const sql = await getSql();
      await sql`delete from orders where order_id = ${data.orderId}`;
      return { ok: true as const };
    } catch (error) {
      console.error("[orders] delete", error);
      return { ok: false as const, message: "Não foi possível excluir esta compra." };
    }
  });

export async function sendPaidOrderToMelhorEnvio(orderId: string, extraDocument = "") {
  try {
    const { ensureCatalog } = await import("@/lib/catalog");
    await ensureCatalog();
    const sql = await getSql();
    const rows = await sql<Parameters<typeof mapOrder>[0]>`
      select * from orders where order_id = ${orderId} limit 1
    `;
    const order = rows[0] ? mapOrder(rows[0]) : null;
    if (!order) return { ok: false as const, message: "Pedido não encontrado." };
    if (order.meUuid) return { ok: true as const, uuid: order.meUuid };
    if (order.status !== "paid") return { ok: false as const, message: "O envio fica disponível após o pagamento." };
    let document = digitsOnly(extraDocument);
    if (!document) {
      const customer = await getCustomerByEmail(order.email).catch(() => null);
      document = digitsOnly(order.document || customer?.document || "");
    }
    if (document.length !== 11) {
      return {
        ok: false as const,
        message: "Cadastre o CPF do cliente para gerar a etiqueta.",
      };
    }
    const result = await createMelhorEnvioShipment({
      orderId: order.orderId,
      serviceId: order.shippingServiceId,
      name: order.name,
      email: order.email,
      phone: order.phone,
      address: order.address,
      items: order.items,
      document,
    });
    if (!result.ok) return result;
    await sql`
      update orders set
        me_uuid = ${result.uuid},
        tracking = case when ${result.tracking} = '' then tracking else ${result.tracking} end,
        tracking_url = case when ${result.trackingUrl} = '' then tracking_url else ${result.trackingUrl} end,
        updated_at = now()
      where order_id = ${orderId}
    `;
    return result;
  } catch (error) {
    console.error("[orders] melhor-envio", error);
    return { ok: false as const, message: "Não foi possível enviar ao Melhor Envio." };
  }
}

export const getMelhorEnvioStatus = createServerFn({ method: "GET" }).handler(async () => {
  if (!(await isAdmin())) return { ready: false, name: "", email: "" };
  return getMelhorEnvioAccount();
});

export const adminSendToMelhorEnvio = createServerFn({ method: "POST" })
  .validator(
    z.object({
      orderId: z.string().min(3),
      document: z.string().optional().default(""),
    }),
  )
  .handler(async ({ data }) => {
    if (!(await isAdmin())) {
      return { ok: false as const, message: "Entre de novo." };
    }
    return sendPaidOrderToMelhorEnvio(data.orderId, data.document);
  });

export const adminSetTracking = createServerFn({ method: "POST" })
  .validator(
    z.object({
      orderId: z.string().min(3),
      tracking: z.string().trim().min(5),
    }),
  )
  .handler(async ({ data }) => {
    if (!(await isAdmin())) {
      return { ok: false as const, message: "Entre de novo." };
    }
    const tracking = data.tracking.replace(/\s/g, "").toUpperCase();
    await updateOrderStatus(data.orderId, "posted", {
      tracking,
      trackingUrl: trackingLink(tracking),
    });
    return { ok: true as const, tracking, trackingUrl: trackingLink(tracking) };
  });

export const refreshOrderTracking = createServerFn({ method: "POST" })
  .validator(z.object({ orderId: z.string().trim().min(3).max(40) }))
  .handler(async ({ data }) => {
    try {
      const admin = await isAdmin();
      const email = admin ? "" : await sessionEmail();
      if (!admin && !email) return { ok: false as const, message: "Entre na conta para atualizar." };
      const sql = await getSql();
      const rows = await sql<Parameters<typeof mapOrder>[0]>`
        select o.*, coalesce(nullif(o.document, ''), c.document, '') as customer_document
        from orders o
        left join customers c on lower(c.email) = o.email
        where o.order_id = ${data.orderId} and (${admin} or lower(o.email) = ${email})
        limit 1
      `;
      const order = rows[0] ? mapOrder(rows[0]) : null;
      if (!order) return { ok: false as const, message: "Pedido não encontrado." };
      if (!order.meUuid) {
        const listed = await listMelhorEnvioShipments();
        const match = listed.find(
          (item) => item.orderTag === order.orderId.toUpperCase(),
        );
        if (match?.id) {
          await sql`
            update orders set me_uuid = ${match.id}, updated_at = now()
            where order_id = ${order.orderId}
          `;
          order.meUuid = match.id;
          if (match.tracking) {
            await updateOrderStatus(order.orderId, mappedMeStatus(match.status, order.status), {
              tracking: match.tracking,
              trackingUrl: match.trackingUrl,
            });
            return {
              ok: true as const,
              tracking: match.tracking,
              trackingUrl: match.trackingUrl,
              status: mappedMeStatus(match.status, order.status),
            };
          }
        }
      }
      if (!order.meUuid) {
        return {
          ok: false as const,
          message: "Gere o envio no Melhor Envio para obter o rastreio.",
        };
      }
      const info = await fetchMelhorEnvioTracking(order.meUuid);
      if (!info.ok || !info.tracking) {
        return {
          ok: false as const,
          message: "Ainda não há código de rastreio neste envio.",
        };
      }
      const mapped = mappedMeStatus(info.status, order.status);
      await updateOrderStatus(order.orderId, mapped, {
        tracking: info.tracking,
        trackingUrl: info.trackingUrl,
      });
      return {
        ok: true as const,
        tracking: info.tracking,
        trackingUrl: info.trackingUrl,
        status: mapped,
      };
    } catch (error) {
      console.error("[orders] refresh tracking", error);
      return { ok: false as const, message: "Não foi possível consultar o rastreio." };
    }
  });

export const getOrderPaymentState = createServerFn({ method: "GET" })
  .validator(z.object({ orderId: z.string().trim().regex(/^BEA-[A-HJ-NP-Z2-9]{8}$/i) }))
  .handler(async ({ data }) => {
    try {
      const order = await getOrder(data.orderId.trim());
      if (!order) return { ok: false as const, status: "" };
      if (order.status === "pending" || order.status === "demo") {
        const { confirmPendingOrder } = await import("@/lib/mp-confirm");
        await confirmPendingOrder(order.orderId);
        const fresh = await getOrder(order.orderId);
        return { ok: true as const, status: fresh?.status || order.status, orderId: order.orderId };
      }
      return { ok: true as const, status: order.status, orderId: order.orderId };
    } catch {
      return { ok: false as const, status: "" };
    }
  });

export const lookupPublicTracking = createServerFn({ method: "POST" })
  .validator(
    z.object({
      query: z.string().trim().min(4).max(40),
      email: z.string().trim().email().max(120),
    }),
  )
  .handler(async ({ data }) => {
    const query = data.query.trim();
    const email = data.email.trim().toLowerCase();
    if (!email) {
      return { ok: false as const, message: "Informe o e-mail da compra." };
    }
    const byIp = await sharedRateLimit(await clientRateKey("tracking"), 30);
    if (!byIp.ok) return { ok: false as const, message: byIp.message };
    const limited = await sharedRateLimit(`track:${email}`, 12, 15 * 60 * 1000);
    if (!limited.ok) {
      return { ok: false as const, message: limited.message };
    }
    try {
      const sql = await getSql();
      const rows = await sql<Parameters<typeof mapOrder>[0]>`
        select * from orders
        where lower(email) = ${email}
          and (upper(order_id) = ${query.toUpperCase()} or upper(tracking) = ${query.toUpperCase()})
        order by created_at desc
        limit 5
      `;
      const order = rows[0] ? mapOrder(rows[0]) : null;
      if (!order) {
        return { ok: false as const, message: "Não encontramos este pedido." };
      }
      return {
        ok: true as const,
        orderId: order.orderId,
        status: order.status,
        statusLabel: orderStatusLabel(order.status),
        tracking: order.tracking,
        trackingUrl: order.trackingUrl,
        shippingLabel: order.shippingLabel,
        createdAt: order.createdAt,
        items: order.items.map((item) => `${item.qty}× ${item.name}`),
      };
    } catch (error) {
      console.error("[orders] lookup tracking", error);
      return { ok: false as const, message: "Não foi possível consultar agora." };
    }
  });

export const pullFromMelhorEnvio = createServerFn({ method: "POST" }).handler(async () => {
  if (!(await isAdmin())) {
    return { ok: false as const, message: "Entre de novo.", updated: 0 };
  }
  try {
    const shipments = await listMelhorEnvioShipments();
    const sql = await getSql();
    const rows = await sql<Parameters<typeof mapOrder>[0]>`
      select o.*, coalesce(nullif(o.document, ''), c.document, '') as customer_document
      from orders o
      left join customers c on lower(c.email) = o.email
      order by o.created_at desc
    `;
    const orders = rows.map(mapOrder);
    let updated = 0;
    for (const shipment of shipments) {
      const match =
        orders.find((order) => order.meUuid && order.meUuid === shipment.id) ??
        orders.find((order) => !order.meUuid && shipment.orderTag && order.orderId.toUpperCase() === shipment.orderTag) ??
        orders.find(
          (order) => !order.meUuid && shipment.tracking && order.tracking === shipment.tracking,
        );
      if (!match) continue;
      await sql`
        update orders set
          me_uuid = case when ${shipment.id} = '' then me_uuid else ${shipment.id} end,
          tracking = case when ${shipment.tracking} = '' then tracking else ${shipment.tracking} end,
          tracking_url = case when ${shipment.trackingUrl} = '' then tracking_url else ${shipment.trackingUrl} end,
          status = case
            when ${mappedMeStatus(shipment.status, "")} = '' then status
            else ${mappedMeStatus(shipment.status, match.status)}
          end,
          updated_at = now()
        where order_id = ${match.orderId}
      `;
      match.meUuid = shipment.id || match.meUuid;
      if (shipment.tracking) match.tracking = shipment.tracking;
      updated += 1;
    }
    return { ok: true as const, updated, found: shipments.length };
  } catch (error) {
    console.error("[orders] pull melhor-envio", error);
    return { ok: false as const, message: "Não foi possível puxar o Melhor Envio.", updated: 0 };
  }
});
