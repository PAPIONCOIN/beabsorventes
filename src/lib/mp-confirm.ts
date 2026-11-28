import { recordAccess } from "@/lib/access-log";
import { sendOrderMail } from "@/lib/order-mail";
import { redactLog, sharedRateLimit } from "@/lib/security";
import { getOrder, sendPaidOrderToMelhorEnvio, updateOrderStatus } from "@/lib/shop-orders";

export type MpPayment = {
  id?: number;
  status?: string;
  external_reference?: string;
  transaction_amount?: number;
  metadata?: Record<string, string | undefined>;
  payer?: {
    email?: string;
    first_name?: string;
    last_name?: string;
  };
};

export async function settleMercadoPagoPayment(payment: MpPayment) {
  const orderId = payment.external_reference || payment.metadata?.orderId || "";
  if (!orderId) return { ok: true as const, ignored: true };
  const existing = await getOrder(orderId);
  if (!existing) return { ok: true as const, ignored: true, reason: "unknown_order" as const };

  if (payment.status !== "approved") {
    const rejected =
      payment.status === "rejected" ||
      payment.status === "cancelled" ||
      payment.status === "canceled";
    const reversed = payment.status === "refunded" || payment.status === "charged_back";
    if (rejected && (existing.status === "pending" || existing.status === "demo")) {
      await updateOrderStatus(existing.orderId, "cancelled");
    } else if (
      reversed &&
      (existing.status === "pending" || existing.status === "paid" || existing.status === "demo")
    ) {
      await updateOrderStatus(existing.orderId, "cancelled");
    }
    return { ok: true as const, status: payment.status ?? "" };
  }

  const paidCents = Math.round((payment.transaction_amount ?? 0) * 100);
  const expected = existing.totals?.total ?? 0;
  if (expected <= 0 || Math.abs(paidCents - expected) > 1) {
    console.error("[mp] amount mismatch", existing.orderId, paidCents, expected);
    await recordAccess({
      action: "webhook.pagamento",
      outcome: "falha",
      actor: "mercadopago",
      detail: `valor ${existing.orderId}`,
    });
    return { ok: false as const, error: "amount_mismatch" as const };
  }

  const alreadyPaid =
    existing.status === "paid" || existing.status === "posted" || existing.status === "delivered";
  await updateOrderStatus(existing.orderId, alreadyPaid ? existing.status : "paid");
  if (alreadyPaid) return { ok: true as const, status: "approved", duplicate: true };

  await recordAccess({
    action: "webhook.pagamento",
    outcome: "ok",
    actor: existing.email,
    detail: existing.orderId,
  });
  try {
    await sendPaidOrderToMelhorEnvio(existing.orderId);
  } catch (error) {
    console.error("[mp] melhor-envio", error instanceof Error ? error.message : "falha");
  }

  const meta = payment.metadata ?? {};
  const cents = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  };
  const total = paidCents;
  try {
    await sendOrderMail({
      orderId: existing.orderId,
      status: "Pagamento aprovado",
      name:
        meta.name ||
        existing.name ||
        [payment.payer?.first_name, payment.payer?.last_name].filter(Boolean).join(" ") ||
        "Cliente",
      email: meta.email || existing.email || payment.payer?.email || "",
      phone: meta.phone || existing.phone,
      payment: existing.payment === "pix" || meta.payment === "pix" ? "pix" : "card",
      items: existing.items?.length
        ? existing.items.map((item) => ({
            name: item.name,
            size: item.size ?? "",
            qty: item.qty,
            unitCents: item.unitCents,
          }))
        : [{ name: "Pedido beabsorventes", size: "", qty: 1, unitCents: total }],
      shippingLabel: meta.shipping || existing.shippingLabel || "Correios",
      totals: existing.totals ?? {
        subtotal: cents(meta.subtotal, total),
        discount: cents(meta.discount, 0),
        shipping: cents(meta.freight, 0),
        total: cents(meta.total, total),
      },
      address: existing.address,
    });
  } catch (error) {
    console.error("[mp] mail", error instanceof Error ? error.message : "falha");
  }
  return { ok: true as const, status: "approved" };
}

export async function confirmPendingOrder(orderId: string) {
  const limited = await sharedRateLimit(`mp-sync:${orderId}`, 6, 10 * 60 * 1000);
  if (!limited.ok) return;
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
  if (!token) return;
  const order = await getOrder(orderId);
  if (!order || (order.status !== "pending" && order.status !== "demo")) return;
  const url = new URL("https://api.mercadopago.com/v1/payments/search");
  url.searchParams.set("sort", "date_created");
  url.searchParams.set("criteria", "desc");
  url.searchParams.set("external_reference", order.orderId);
  try {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) {
      console.error("[mp] search", response.status, redactLog(await response.text()));
      return;
    }
    const body = (await response.json()) as { results?: MpPayment[] };
    const results = (body.results ?? []).filter(
      (item) => (item.external_reference || "").toUpperCase() === order.orderId.toUpperCase(),
    );
    const approved = results.find((item) => item.status === "approved");
    if (approved) {
      await settleMercadoPagoPayment(approved);
      return;
    }
    const latest = results[0];
    if (
      latest?.status &&
      latest.status !== "pending" &&
      latest.status !== "in_process" &&
      latest.status !== "authorized"
    ) {
      await settleMercadoPagoPayment(latest);
    }
  } catch (error) {
    console.error("[mp] search", error instanceof Error ? error.message : "falha");
  }
}
