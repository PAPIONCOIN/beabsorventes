import { createFileRoute } from "@tanstack/react-router";
import { mpSignatureValid } from "@/lib/mp-signature";
import { settleMercadoPagoPayment, type MpPayment } from "@/lib/mp-confirm";

export const Route = createFileRoute("/api/webhooks/mercadopago")({
  server: {
    handlers: {
      POST: async ({ request }) => handleMercadoPago(request),
    },
  },
});

async function handleMercadoPago(request: Request) {
  const token = process.env.MERCADOPAGO_ACCESS_TOKEN?.trim();
  const secret = process.env.MERCADOPAGO_WEBHOOK_SECRET?.trim();
  if (!token || !secret) return Response.json({ ok: false }, { status: 503 });

  const { searchParams } = new URL(request.url);
  const topic = searchParams.get("type") ?? searchParams.get("topic");
  const paymentId = searchParams.get("data.id") ?? "";
  if ((topic && topic !== "payment") || !/^\d{1,20}$/.test(paymentId)) {
    return Response.json({ ok: true, ignored: true });
  }
  const signed = await mpSignatureValid({
    secret,
    signatureHeader: request.headers.get("x-signature"),
    requestId: request.headers.get("x-request-id"),
    dataId: paymentId,
  });
  if (!signed) return Response.json({ ok: false }, { status: 401 });

  try {
    const response = await fetch(`https://api.mercadopago.com/v1/payments/${paymentId}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
    if (response.status === 404) return Response.json({ ok: true, ignored: true });
    if (!response.ok) {
      console.error("[mp-webhook] payment", response.status);
      return Response.json({ ok: false }, { status: 502 });
    }
    const payment = (await response.json()) as MpPayment;
    if (String(payment.id) !== paymentId) return Response.json({ ok: false }, { status: 502 });
    const settled = await settleMercadoPagoPayment(payment);
    if ("error" in settled) return Response.json({ ok: false, error: settled.error }, { status: 409 });
    return Response.json(settled);
  } catch {
    console.error("[mp-webhook] falha ao reconciliar pagamento");
    return Response.json({ ok: false }, { status: 502 });
  }
}
