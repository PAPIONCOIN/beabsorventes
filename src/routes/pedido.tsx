import { useEffect, useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { BrandMark } from "@/components/logo";
import { useCartStore } from "@/lib/cart-store";
import { readLastOrder, type LastOrder } from "@/lib/orders";
import { getOrderPaymentState } from "@/lib/shop-orders";
import { formatBRL } from "@/lib/utils";

export const Route = createFileRoute("/pedido")({
  validateSearch: (search: Record<string, unknown>) => ({
    status: typeof search.status === "string" ? search.status : undefined,
    collection_status:
      typeof search.collection_status === "string" ? search.collection_status : undefined,
    pedido:
      typeof search.pedido === "string"
        ? search.pedido
        : typeof search.external_reference === "string"
          ? search.external_reference
          : undefined,
  }),
  component: Pedido,
});

type RemoteState = "loading" | "paid" | "pending" | "cancelled" | "missing" | "unknown";

function Pedido() {
  const { pedido } = Route.useSearch();
  const clear = useCartStore((s) => s.clear);
  const [order, setOrder] = useState<LastOrder | null>(null);
  const [remote, setRemote] = useState<RemoteState>("loading");

  useEffect(() => {
    const stored = readLastOrder();
    const orderId = (pedido || stored?.orderId || "").trim();
    const local =
      stored && (!pedido || stored.orderId.toUpperCase() === pedido.toUpperCase()) ? stored : null;
    setOrder(local);
    if (!orderId) {
      setRemote("missing");
      return;
    }
    let cancelled = false;
    let timer = 0;
    let tries = 0;
    const pull = () => {
      getOrderPaymentState({ data: { orderId } })
        .then((result) => {
          if (cancelled) return;
          if (!result.ok) {
            setRemote("missing");
            return;
          }
          if (result.status === "paid" || result.status === "posted" || result.status === "delivered") {
            setRemote("paid");
            return;
          }
          if (result.status === "cancelled" || result.status === "canceled") {
            setRemote("cancelled");
            return;
          }
          if (tries < 4) {
            tries += 1;
            setRemote("pending");
            timer = window.setTimeout(pull, 4000);
            return;
          }
          setRemote("pending");
        })
        .catch(() => {
          if (!cancelled) setRemote("unknown");
        });
    };
    pull();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [pedido]);

  useEffect(() => {
    if (remote === "paid") clear();
  }, [remote, clear]);

  const title =
    remote === "paid"
      ? "Obrigada"
      : remote === "pending"
        ? "Pagamento em análise"
        : remote === "cancelled"
          ? "Pagamento não confirmado"
          : remote === "loading" || remote === "unknown"
            ? "Confirmando"
            : "Pedido";
  const copy =
    remote === "paid"
      ? "Pagamento confirmado. O tempo de confecção é de 5 dias."
      : remote === "pending"
        ? "Assim que o pagamento confirmar, o pedido entra em confecção. O tempo de confecção é de 5 dias."
        : remote === "cancelled"
          ? "Este pagamento não foi aprovado. Se o valor saiu da conta, ele volta automaticamente."
          : remote === "loading" || remote === "unknown"
            ? "Estamos conferindo o pagamento. A compra só fica confirmada depois que o Mercado Pago aprova."
            : "Se você acabou de pagar, aguarde a confirmação. O comprovante não depende só do endereço desta página.";

  return (
    <div className="mx-auto max-w-lg px-4 py-16 text-center sm:px-6">
      <BrandMark className="mx-auto mb-6 size-32" />
      <p className="text-xs font-medium tracking-wide text-primary uppercase">
        Pedido
      </p>
      <h1 className="mt-3 font-display text-4xl italic">{title}</h1>
      <p className="mt-4 leading-relaxed text-muted">{copy}</p>
      {order ? (
        <div className="mt-8 rounded-xl bg-bg-warm p-6">
          <p className="text-sm text-muted">Número</p>
          <p className="font-medium tabular-nums">{order.orderId}</p>
          <p className="mt-4 text-sm text-muted">{order.name}</p>
          <p className="text-sm text-muted">{order.email}</p>
          <p className="mt-4 text-lg tabular-nums">{formatBRL(order.totals.total)}</p>
        </div>
      ) : pedido ? (
        <div className="mt-8 rounded-xl bg-bg-warm p-6">
          <p className="text-sm text-muted">Número</p>
          <p className="font-medium tabular-nums">{pedido}</p>
        </div>
      ) : null}
      <div className="mt-8 flex flex-col items-center gap-3 sm:flex-row sm:justify-center">
        <Button asChild>
          <Link to="/compras">Compras</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/rastreio">Rastrear pedido</Link>
        </Button>
        <Button asChild variant="outline">
          <Link to="/loja">Voltar à loja</Link>
        </Button>
      </div>
    </div>
  );
}
