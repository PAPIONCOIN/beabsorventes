import { createFileRoute } from "@tanstack/react-router";
import { mpSignatureValid } from "@/lib/mp-signature";
import { sendOrderMail } from "@/lib/order-mail";
import { redactLog } from "@/lib/security";
import { recordAccess } from "@/lib/access-log";
import { getOrder, sendPaidOrderToMelhorEnvio, updateOrderStatus } from "@/lib/shop-orders";

type MpPayment = {
  id?: number;
  status?: string;
  status_detail?: string;
  external_reference?: string;
  transaction_amount?: number;
  payment_type_id?: string;
  payment_method_id?: string;
  metadata?: Record<string, string | undefined>;
  payer?: {
    email?: string;
    first_name?: string;
    last_name?: string;
  };
};

async function paymentIdFrom(request: Request) {
  const url = new URL(request.url);
  const topic = url.searchParams.get("topic") || url.searchParams.get("type");
  if (topic === "merchant_order") return null;
  const queryId =
    (topic === "payment" ? url.searchParams.get("id") : null) ||
    url.searchParams.get("data.id") ||
    url.searchParams.get("id");

  const raw = await request.text();
  if (!raw) return queryId;
  try {
    const body = JSON.parse(raw) as {
      type?: string;
      topic?: string;
      action?: string;
      data?: { id?: string };
    };
    if (body.type === "merchant_order" || body.topic === "merchant_order") {
      return null;
    }
    return body.data?.id ?? queryId;
  } catch {
    return queryId;
  }
}

export const Route = createFileRoute("/api/webhooks/mercadopago")({
  server: {
    handlers: {
      GET: async ({ request }) => handleMercadoPago(request),
      POST: async ({ request }) => handleMercadoPago(request),
    },
  },
});

async function handleMercadoPago(request: Request) {
        const token = process.env.MERCADOPAGO_ACCESS_TOKEN;
        if (!token) {
          return Response.json({ ok: false }, { status: 503 });
        }
        const paymentId = await paymentIdFrom(request);
        if (!paymentId || !/^\d{1,20}$/.test(String(paymentId))) {
          return Response.json({ ok: true, ignored: true });
        }
        const webhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
        if (webhookSecret) {
          const signed = await mpSignatureValid({
            secret: webhookSecret,
            signatureHeader: request.headers.get("x-signature"),
            requestId: request.headers.get("x-request-id"),
            dataId: String(paymentId),
          });
          if (!signed) {
            await recordAccess({ action: "webhook.pagamento", outcome: "falha", actor: "mercadopago", detail: "assinatura" });
            return Response.json({ ok: false }, { status: 401 });
          }
        }

        const response = await fetch(
          `https://api.mercadopago.com/v1/payments/${paymentId}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (!response.ok) {
          const detail = await response.text();
          if (response.status === 404) {
            return Response.json({ ok: true, ignored: true, reason: "payment_not_found" });
          }
          console.error("[mp-webhook] payment", response.status, redactLog(detail));
          return Response.json({ ok: false }, { status: 502 });
        }
        const payment = (await response.json()) as MpPayment;
        const orderId = payment.external_reference || payment.metadata?.orderId || "";
        if (!orderId) {
          return Response.json({ ok: true, ignored: true });
        }

        const existing = await getOrder(orderId);
        if (!existing) {
          console.error("[mp-webhook] unknown order", orderId);
          return Response.json({ ok: true, ignored: true, reason: "unknown_order" });
        }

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
          return Response.json({ ok: true, status: payment.status });
        }

        const paidCents = Math.round((payment.transaction_amount ?? 0) * 100);
        const expected = existing.totals?.total ?? 0;
        if (expected <= 0 || Math.abs(paidCents - expected) > 1) {
          console.error("[mp-webhook] amount mismatch", orderId, paidCents, expected);
          await recordAccess({
            action: "webhook.pagamento",
            outcome: "falha",
            actor: "mercadopago",
            detail: `valor ${orderId}`,
          });
          return Response.json({ ok: false, error: "amount_mismatch" }, { status: 409 });
        }

        const alreadyPaid = existing.status === "paid" || existing.status === "posted" || existing.status === "delivered";
        await updateOrderStatus(orderId, alreadyPaid ? existing?.status || "paid" : "paid");
        if (!alreadyPaid) {
          await recordAccess({
            action: "webhook.pagamento",
            outcome: "ok",
            actor: existing.email,
            detail: orderId,
          });
        }

        if (!alreadyPaid) {
          try {
            await sendPaidOrderToMelhorEnvio(orderId);
          } catch (error) {
            console.error("[mp-webhook] melhor-envio", error);
          }
        }

        if (alreadyPaid) {
          return Response.json({ ok: true, status: "approved", duplicate: true });
        }

        const meta = payment.metadata ?? {};
        const cents = (value: string | undefined, fallback: number) => {
          const n = Number(value);
          return Number.isFinite(n) ? n : fallback;
        };
        const total = Math.round((payment.transaction_amount ?? 0) * 100);

        try {
          await sendOrderMail({
            orderId,
            status: "Pagamento aprovado",
            name:
              meta.name ||
              existing?.name ||
              [payment.payer?.first_name, payment.payer?.last_name]
                .filter(Boolean)
                .join(" ") ||
              "Cliente",
            email: meta.email || existing?.email || payment.payer?.email || "",
            phone: meta.phone || existing?.phone,
            payment: (meta.payment as "pix" | "card") || "card",
            items: existing?.items?.length
              ? existing.items.map((item) => ({
                  name: item.name,
                  size: item.size ?? "",
                  qty: item.qty,
                  unitCents: item.unitCents,
                }))
              : meta.items
                ? [{ name: meta.items, size: "", qty: 1, unitCents: total }]
                : [{ name: "Pedido beabsorventes", size: "", qty: 1, unitCents: total }],
            shippingLabel: meta.shipping || existing?.shippingLabel || "Correios",
            totals: existing?.totals ?? {
              subtotal: cents(meta.subtotal, total),
              discount: cents(meta.discount, 0),
              shipping: cents(meta.freight, 0),
              total: cents(meta.total, total),
            },
            address: existing?.address ?? {
              cep: meta.cep || "",
              street: meta.street || "",
              number: meta.number || "",
              complement: meta.complement,
              neighborhood: meta.neighborhood || "",
              city: meta.city || "",
              state: meta.state || "",
            },
          });
        } catch (error) {
          console.error("[mp-webhook] mail", error);
        }

        return Response.json({ ok: true, status: "approved" });
}
