import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { cartTotals, type CartLine } from "@/lib/cart-store";
import { upsertCustomer } from "@/lib/customers";
import { shippingPayable } from "@/lib/melhor-envio";
import { sendOrderMail } from "@/lib/order-mail";
import { getProduct, PRINTS, type PrintId, type SizeId } from "@/lib/products";
import { clientRateKey, publicOrigin, sharedRateLimit } from "@/lib/security";
import { fetchShippingQuotes } from "@/lib/shipping";
import { persistOrder, updateOrderStatus } from "@/lib/shop-orders";
import { isValidCpf } from "@/lib/utils";

const itemSchema = z.object({
  slug: z.string().min(1).max(40),
  printId: z.string().min(1).max(20),
  size: z.string().min(1).max(20),
  qty: z.number().int().positive().max(20),
});

const checkoutSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  cep: z.string().regex(/^\d{8}$/),
  street: z.string().trim().min(2).max(120),
  number: z.string().trim().min(1).max(20),
  complement: z.string().trim().max(80).optional().default(""),
  neighborhood: z.string().trim().min(2).max(80),
  city: z.string().trim().min(2).max(80),
  state: z.string().trim().min(2).max(2),
  payment: z.enum(["pix", "card"]),
  phone: z.string().regex(/^\d{10,11}$/),
  document: z.string().regex(/^\d{11}$/).refine(isValidCpf, "CPF inválido"),
  items: z.array(itemSchema).min(1).max(20),
  shippingServiceId: z.number().int().positive(),
});

export type CheckoutInput = z.infer<typeof checkoutSchema>;

function newOrderId() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let suffix = "";
  for (const byte of crypto.getRandomValues(new Uint8Array(8))) {
    suffix += alphabet[byte % alphabet.length];
  }
  return `BEA-${suffix}`;
}

function mpPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 10) return undefined;
  return { area_code: digits.slice(0, 2), number: digits.slice(2) };
}

function mpStreetNumber(value: string) {
  const n = Number.parseInt(value.replace(/\D/g, ""), 10);
  return Number.isFinite(n) ? n : undefined;
}

async function requestOrigin() {
  return publicOrigin();
}

function isMercadoPagoUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    const host = url.hostname.toLowerCase();
    return (
      host === "www.mercadopago.com.br" ||
      host.endsWith(".mercadopago.com") ||
      host.endsWith(".mercadopago.com.br") ||
      host.endsWith(".mercadopago.com.ar")
    );
  } catch {
    return false;
  }
}

type PricedLine = {
  slug: string;
  name: string;
  printId: string;
  printName: string;
  size: string;
  qty: number;
  unitCents: number;
};

function checkoutLines(items: CheckoutInput["items"]) {
  const merged = new Map<string, PricedLine>();
  for (const item of items) {
    const product = getProduct(item.slug);
    if (!product) return null;
    if (!product.prints.includes(item.printId as PrintId)) return null;
    if (!product.sizes.includes(item.size as SizeId)) return null;
    const print = PRINTS[item.printId as PrintId];
    const key = `${product.slug}|${item.printId}|${item.size}`;
    const qty = (merged.get(key)?.qty ?? 0) + item.qty;
    if (qty > 20) return null;
    merged.set(key, {
      slug: product.slug,
      name: product.name,
      printId: item.printId,
      printName: print?.name ?? item.printId,
      size: item.size,
      qty,
      unitCents: product.priceCents,
    });
  }
  return [...merged.values()];
}

async function resolveShipping(
  items: CartLine[],
  cep: string,
  serviceId: number | undefined,
) {
  const subtotal = cartTotals(items, "card", 0).subtotal;
  const { quotes } = await fetchShippingQuotes(cep, items);
  const chosen = quotes.find((quote) => quote.serviceId === serviceId);
  if (!chosen) return null;
  return {
    cents: shippingPayable(subtotal, chosen.priceCents),
    label: `${chosen.company} ${chosen.name} · ${chosen.days} dia${chosen.days === 1 ? "" : "s"} úteis`,
    serviceId: chosen.serviceId,
  };
}

async function notifyMerchant(input: {
  orderId: string;
  name: string;
  email: string;
  phone?: string;
  payment: "pix" | "card";
  items: PricedLine[];
  totals: ReturnType<typeof cartTotals>;
  shippingLabel: string;
  address: {
    cep: string;
    street: string;
    number: string;
    complement: string;
    neighborhood: string;
    city: string;
    state: string;
  };
  status: string;
}) {
  try {
    await sendOrderMail({
      orderId: input.orderId,
      status: input.status,
      name: input.name,
      email: input.email,
      phone: input.phone,
      payment: input.payment,
      items: input.items,
      shippingLabel: input.shippingLabel,
      totals: input.totals,
      address: input.address,
    });
  } catch (error) {
    console.error("[order-notify]", error);
  }
}

export const getMercadoPagoStatus = createServerFn({ method: "GET" }).handler(
  async () => {
    return { ready: Boolean(process.env.MERCADOPAGO_ACCESS_TOKEN) };
  },
);

export const createMpCheckout = createServerFn({ method: "POST" })
  .validator(checkoutSchema)
  .handler(async ({ data }) => {
    const limited = await sharedRateLimit(await clientRateKey("checkout"), 20, 15 * 60 * 1000);
    if (!limited.ok) {
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId: newOrderId(),
        items: [],
        totals: cartTotals([], data.payment, 0),
        message: limited.message,
      };
    }
    const byEmail = await sharedRateLimit(`checkout:${data.email.toLowerCase()}`, 8, 15 * 60 * 1000);
    if (!byEmail.ok) {
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId: newOrderId(),
        items: [],
        totals: cartTotals([], data.payment, 0),
        message: byEmail.message,
      };
    }
    const { ensureCatalog } = await import("@/lib/catalog");
    await ensureCatalog();
    const lines = checkoutLines(data.items);
    if (!lines) {
      return {
        ok: false as const,
        reason: "empty" as const,
        orderId: newOrderId(),
        items: [],
        totals: cartTotals([], data.payment, 0),
        message: "Sua sacola tem peças que saíram do catálogo. Volte à loja e escolha de novo.",
      };
    }
    const cartLines: CartLine[] = lines.map((item) => ({
      slug: item.slug,
      printId: item.printId,
      size: item.size,
      qty: item.qty,
    }));
    const shipping = await resolveShipping(cartLines, data.cep, data.shippingServiceId);
    if (!shipping) {
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId: newOrderId(),
        items: lines,
        totals: cartTotals(cartLines, data.payment, 0),
        message: "Não foi possível cotar o frete para este CEP. Confira o número e tente de novo.",
      };
    }
    const totals = cartTotals(cartLines, data.payment, shipping.cents);
    const orderId = newOrderId();
    const address = {
      cep: data.cep,
      street: data.street,
      number: data.number,
      complement: data.complement,
      neighborhood: data.neighborhood,
      city: data.city,
      state: data.state.trim().toUpperCase(),
    };
    const token = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
    if (!token) {
      return {
        ok: false as const,
        reason: "missing_token" as const,
        orderId,
        items: lines,
        totals,
        shippingLabel: shipping.label,
        message: "O pagamento ainda não está disponível. Tente de novo em alguns minutos.",
      };
    }
    try {
      await upsertCustomer({
        name: data.name,
        email: data.email,
        phone: data.phone ?? "",
        document: data.document ?? "",
        cep: data.cep,
        street: data.street,
        number: data.number,
        complement: data.complement,
        neighborhood: data.neighborhood,
        city: data.city,
        state: address.state,
        source: "checkout",
      });
    } catch (error) {
      console.error("[customers] checkout upsert", error);
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId,
        items: lines,
        totals,
        shippingLabel: shipping.label,
        message: "Não foi possível gravar os dados do pedido agora. Tente de novo em alguns minutos.",
      };
    }

    const orderRecord = {
      orderId,
      email: data.email,
      name: data.name,
      phone: data.phone ?? "",
      payment: data.payment,
      items: lines.map((item) => ({
        slug: item.slug,
        name: item.name,
        size: item.size,
        qty: item.qty,
        unitCents: item.unitCents,
      })),
      totals,
      address,
      shippingLabel: shipping.label,
      shippingServiceId: shipping.serviceId,
      document: data.document ?? "",
    };
    try {
      await persistOrder({ ...orderRecord, status: "pending" });
    } catch (error) {
      console.error("[orders] checkout persist", error);
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId,
        items: lines,
        totals,
        shippingLabel: shipping.label,
        message: "Não foi possível gravar o pedido agora. Tente de novo em alguns minutos.",
      };
    }

    const origin = await requestOrigin();
    const itemSummary = lines
      .map((item) => `${item.qty}× ${item.name}`)
      .join(", ");
    const preference = {
      external_reference: orderId,
      items: [
        {
          id: orderId,
          title: `Pedido Beabsorventes ${orderId}`,
          description: itemSummary.slice(0, 250),
          quantity: 1,
          currency_id: "BRL",
          unit_price: Number((totals.total / 100).toFixed(2)),
        },
      ],
      payer: {
        name: data.name,
        email: data.email,
        identification: {
          type: "CPF",
          number: data.document,
        },
        phone: mpPhone(data.phone),
        address: {
          zip_code: data.cep.replace(/\D/g, ""),
          street_name: [data.street, data.number].filter(Boolean).join(", "),
          street_number: mpStreetNumber(data.number),
        },
      },
      notification_url: `${origin}/api/webhooks/mercadopago`,
      back_urls: {
        success: `${origin}/pedido?status=success&pedido=${encodeURIComponent(orderId)}`,
        pending: `${origin}/pedido?status=pending&pedido=${encodeURIComponent(orderId)}`,
        failure: `${origin}/checkout`,
      },
      auto_return: "approved",
      binary_mode: data.payment !== "pix",
      statement_descriptor: "BEABSORVENTES",
      payment_methods:
        data.payment === "pix"
          ? {
              excluded_payment_types: [
                { id: "credit_card" },
                { id: "debit_card" },
                { id: "ticket" },
                { id: "atm" },
              ],
            }
          : {
              excluded_payment_types: [
                { id: "ticket" },
                { id: "atm" },
                { id: "bank_transfer" },
              ],
            },
      metadata: {
        orderId,
        name: data.name,
        email: data.email,
        phone: data.phone ?? "",
        payment: data.payment,
        items: itemSummary,
        street: data.street,
        number: data.number,
        complement: data.complement,
        neighborhood: data.neighborhood,
        city: data.city,
        state: address.state,
        cep: data.cep,
        shipping: shipping.label,
        subtotal: String(totals.subtotal),
        discount: String(totals.discount),
        freight: String(totals.shipping),
        total: String(totals.total),
      },
    };

    const response = await fetch(
      "https://api.mercadopago.com/checkout/preferences",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "X-Idempotency-Key": orderId,
        },
        body: JSON.stringify(preference),
        signal: AbortSignal.timeout(8000),
      },
    ).catch(() => null);

    if (!response?.ok) {
      console.error("[mercadopago] preference failed", response?.status ?? "indisponível");
      if (response && response.status < 500) await updateOrderStatus(orderId, "cancelled");
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId,
        items: lines,
        totals,
        message:
          "Não foi possível abrir o Mercado Pago agora. Tente de novo em alguns minutos.",
      };
    }

    const body = (await response.json()) as {
      init_point?: string;
      sandbox_init_point?: string;
    };
    const url = body.init_point || body.sandbox_init_point;
    if (!url || !isMercadoPagoUrl(url)) {
      await updateOrderStatus(orderId, "cancelled");
      return {
        ok: false as const,
        reason: "gateway" as const,
        orderId,
        items: lines,
        totals,
        message: "O Mercado Pago não devolveu um endereço de pagamento.",
      };
    }

    await notifyMerchant({
      orderId,
      name: data.name,
      email: data.email,
      phone: data.phone,
      payment: data.payment,
      items: lines,
      totals,
      address,
      shippingLabel: shipping.label,
      status: "Aguardando pagamento",
    });

    return {
      ok: true as const,
      orderId,
      url,
      items: lines,
      totals,
      shippingLabel: shipping.label,
    };
  });
