import { createFileRoute } from "@tanstack/react-router";
import { mpSignatureValid } from "@/lib/mp-signature";
import { settleMercadoPagoPayment, type MpPayment } from "@/lib/mp-confirm";
import { recordAccess } from "@/lib/access-log";
import { redactLog } from "@/lib/security";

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
        const queryDataId = new URL(request.url).searchParams.get("data.id");
        const webhookSecret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
        if (webhookSecret) {
          const signed = await mpSignatureValid({
            secret: webhookSecret,
            signatureHeader: request.headers.get("x-signature"),
            requestId: request.headers.get("x-request-id"),
            dataId: (queryDataId || String(paymentId)).trim(),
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
        const settled = await settleMercadoPagoPayment(payment);
        if ("error" in settled) {
          return Response.json({ ok: false, error: settled.error }, { status: 409 });
        }
        return Response.json(settled);
}
