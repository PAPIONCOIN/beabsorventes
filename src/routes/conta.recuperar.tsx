import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BrandMark } from "@/components/logo";
import { requestPasswordReset } from "@/lib/customer-auth";

export const Route = createFileRoute("/conta/recuperar")({ component: Recuperar });

function Recuperar() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<"sent" | "support" | null>(null);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      const response = await requestPasswordReset({ data: { email } });
      setResult(response.available ? "sent" : "support");
    } catch {
      setResult("support");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <BrandMark className="mb-6 size-24" />
      <p className="text-xs font-medium tracking-wide text-primary uppercase">Minha conta</p>
      <h1 className="mt-3 font-display text-4xl italic">Criar ou recuperar senha</h1>
      {result ? (
        <p className="mt-4 text-sm leading-relaxed text-muted" role="status">
          {result === "sent"
            ? "Se houver uma conta com este e-mail, você receberá um link válido por 30 minutos. Confira também a caixa de spam."
            : "Peça um link de acesso pelo atendimento da loja usando o e-mail do cadastro."}
        </p>
      ) : (
        <form onSubmit={onSubmit} className="mt-8 space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="recuperar-email">E-mail usado no cadastro ou na compra</Label>
            <Input
              id="recuperar-email"
              type="email"
              autoComplete="email"
              required
              maxLength={120}
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </div>
          <Button type="submit" className="w-full" size="lg" disabled={busy}>
            {busy ? "Solicitando…" : "Solicitar link"}
          </Button>
        </form>
      )}
      <Link to="/contato" className="mt-6 inline-block text-sm text-fg underline-offset-2 hover:underline">
        Falar com o atendimento
      </Link>
    </div>
  );
}
