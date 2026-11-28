import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listAdminCatalog, saveCatalogProduct, type CatalogProduct } from "@/lib/catalog";
import { formatBRL } from "@/lib/utils";

const EMPTY = {
  slug: "",
  sku: "",
  name: "",
  price: "",
  category: "pad" as CatalogProduct["category"],
  flow: "leve" as CatalogProduct["flow"],
  description: "",
  details: "",
  image: "/images/products/ciclo-intimo.jpg",
  featured: false,
  active: true,
};

function reaisToCents(value: string) {
  const clean = value.trim();
  const normalized = clean.includes(",") ? clean.replace(/\./g, "").replace(",", ".") : clean;
  const amount = Number(normalized);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100);
}

export function ProductEditor() {
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function load() {
    const result = await listAdminCatalog();
    if (result.ok) setProducts(result.products);
  }

  useEffect(() => {
    void load();
  }, []);

  function edit(product: CatalogProduct) {
    setEditing(true);
    setMessage("");
    setForm({
      slug: product.slug,
      sku: product.sku,
      name: product.name,
      price: (product.priceCents / 100).toFixed(2).replace(".", ","),
      category: product.category,
      flow: product.flow,
      description: product.description,
      details: product.details.join("\n"),
      image: product.image,
      featured: Boolean(product.featured),
      active: product.active,
    });
  }

  async function save() {
    setBusy(true);
    setMessage("");
    const details = form.details
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const result = await saveCatalogProduct({
      data: {
        slug: form.slug,
        sku: form.sku,
        name: form.name,
        priceCents: reaisToCents(form.price),
        category: form.category,
        flow: form.flow,
        description: form.description,
        details,
        image: form.image,
        featured: form.featured,
        active: form.active,
      },
    });
    setBusy(false);
    if (!result.ok) {
      setMessage(result.message);
      return;
    }
    setMessage(editing ? "Peça atualizada." : "Peça adicionada.");
    setEditing(false);
    setForm(EMPTY);
    await load();
  }

  return (
    <section className="mt-10">
      <h2 className="font-display text-2xl italic">Produtos</h2>
      <p className="mt-1 text-sm text-muted">
        O preço salvo é o que o checkout cobra. Desativar tira a peça da loja sem apagar pedidos.
      </p>
      <ul className="mt-4 divide-y divide-border rounded-xl border border-border bg-surface">
        {products.map((product) => (
          <li key={product.slug} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div>
              <p className="font-medium">
                {product.name}{" "}
                {!product.active ? <span className="text-primary">· oculta</span> : null}
              </p>
              <p className="text-muted">
                {formatBRL(product.priceCents)} · {product.slug}
              </p>
            </div>
            <Button type="button" variant="outline" onClick={() => edit(product)}>
              Editar
            </Button>
          </li>
        ))}
      </ul>
      <form
        className="mt-4 grid gap-3 rounded-xl border border-border bg-surface p-4 sm:grid-cols-2"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div>
          <Label htmlFor="prod-name">Nome</Label>
          <Input id="prod-name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required />
        </div>
        <div>
          <Label htmlFor="prod-price">Preço (R$)</Label>
          <Input id="prod-price" inputMode="decimal" value={form.price} onChange={(event) => setForm({ ...form, price: event.target.value })} required />
        </div>
        <div>
          <Label htmlFor="prod-slug">Endereço</Label>
          <Input
            id="prod-slug"
            value={form.slug}
            disabled={editing}
            placeholder="ciclo-novo"
            onChange={(event) => setForm({ ...form, slug: event.target.value.toLowerCase() })}
            required
          />
        </div>
        <div>
          <Label htmlFor="prod-sku">SKU</Label>
          <Input id="prod-sku" value={form.sku} onChange={(event) => setForm({ ...form, sku: event.target.value.toUpperCase() })} required />
        </div>
        <div>
          <Label htmlFor="prod-cat">Tipo</Label>
          <select
            id="prod-cat"
            className="h-11 w-full rounded-md border border-border bg-surface px-3"
            value={form.category}
            onChange={(event) => setForm({ ...form, category: event.target.value as CatalogProduct["category"] })}
          >
            <option value="pad">Absorvente</option>
            <option value="liner">Protetor</option>
            <option value="kit">Kit</option>
          </select>
        </div>
        <div>
          <Label htmlFor="prod-flow">Fluxo</Label>
          <select
            id="prod-flow"
            className="h-11 w-full rounded-md border border-border bg-surface px-3"
            value={form.flow}
            onChange={(event) => setForm({ ...form, flow: event.target.value as CatalogProduct["flow"] })}
          >
            <option value="leve">Leve</option>
            <option value="medio">Moderado</option>
            <option value="intenso">Intenso</option>
            <option value="noturno">Noite</option>
            <option value="diario">Diário</option>
            <option value="kit">Kit</option>
          </select>
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="prod-image">Imagem</Label>
          <Input id="prod-image" value={form.image} onChange={(event) => setForm({ ...form, image: event.target.value })} required />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="prod-desc">Descrição</Label>
          <textarea
            id="prod-desc"
            className="min-h-24 w-full rounded-md border border-border bg-surface px-3 py-2"
            value={form.description}
            onChange={(event) => setForm({ ...form, description: event.target.value })}
            required
          />
        </div>
        <div className="sm:col-span-2">
          <Label htmlFor="prod-details">Detalhes, um por linha</Label>
          <textarea
            id="prod-details"
            className="min-h-24 w-full rounded-md border border-border bg-surface px-3 py-2"
            value={form.details}
            onChange={(event) => setForm({ ...form, details: event.target.value })}
            required
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.featured} onChange={(event) => setForm({ ...form, featured: event.target.checked })} />
          Destaque na home
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={form.active} onChange={(event) => setForm({ ...form, active: event.target.checked })} />
          À venda
        </label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit" disabled={busy}>
            {editing ? "Salvar peça" : "Adicionar peça"}
          </Button>
          {editing ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setEditing(false);
                setForm(EMPTY);
                setMessage("");
              }}
            >
              Cancelar
            </Button>
          ) : null}
          {message ? <p className="text-sm text-muted">{message}</p> : null}
        </div>
      </form>
    </section>
  );
}
