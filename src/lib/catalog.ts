import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { getSql } from "@/lib/db";
import {
  PRODUCTS,
  setLiveProducts,
  type Category,
  type FlowId,
  type Product,
} from "@/lib/products";

export type CatalogProduct = Product & { active: boolean };

const FLOWS = ["leve", "medio", "intenso", "noturno", "kit", "diario"] as const;
const CATEGORIES = ["pad", "kit", "liner"] as const;

const saveSchema = z.object({
  slug: z.string().trim().toLowerCase().max(40).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  sku: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{3,20}$/),
  name: z.string().trim().min(2).max(80),
  priceCents: z.number().int().min(100).max(200_000),
  category: z.enum(CATEGORIES),
  flow: z.enum(FLOWS),
  description: z.string().trim().min(10).max(600),
  details: z.array(z.string().trim().min(1).max(140)).min(1).max(8),
  image: z.string().trim().max(180),
  featured: z.boolean(),
  active: z.boolean(),
});

let memo: { at: number; products: CatalogProduct[] } | null = null;

function withActive(product: Product, active = true): CatalogProduct {
  return { ...product, gallery: [...product.gallery], details: [...product.details], active };
}

function safeImage(value: string) {
  if (value.startsWith("/images/") && !value.includes("..") && !value.includes("\\")) return value;
  try {
    const url = new URL(value);
    if (url.protocol === "https:") return url.toString();
  } catch {
    /* ignore */
  }
  return "";
}

function asProduct(value: unknown, base?: Product): CatalogProduct | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<Product> & { active?: boolean };
  const slug = typeof row.slug === "string" ? row.slug : base?.slug;
  if (!slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return null;
  const image = safeImage(typeof row.image === "string" ? row.image : base?.image ?? "");
  if (!image) return null;
  const price = Number(row.priceCents ?? base?.priceCents);
  if (!Number.isInteger(price) || price < 100 || price > 200_000) return null;
  const name = (typeof row.name === "string" && row.name.trim()) || base?.name || "";
  if (name.length < 2) return null;
  const category = CATEGORIES.includes(row.category as Category)
    ? (row.category as Category)
    : base?.category ?? "pad";
  const flow = FLOWS.includes(row.flow as FlowId) ? (row.flow as FlowId) : base?.flow ?? "leve";
  const details = Array.isArray(row.details)
    ? row.details.filter((item): item is string => typeof item === "string" && item.trim().length > 0).slice(0, 8)
    : base?.details ?? [];
  return {
    slug,
    sku: (typeof row.sku === "string" && row.sku.trim()) || base?.sku || slug.slice(0, 12).toUpperCase(),
    name: name.slice(0, 80),
    shortName: name.slice(0, 80),
    priceCents: price,
    flow,
    lengthCm: base?.lengthCm ?? null,
    layers: base?.layers ?? null,
    sizes: base?.sizes ?? ["Único"],
    prints: base?.prints ?? ["padrao"],
    image,
    gallery: [image, ...(base?.gallery ?? []).filter((item) => item !== image)].slice(0, 4),
    category,
    featured: Boolean(row.featured),
    leadDays: base?.leadDays ?? 5,
    contents: base?.contents,
    description: (typeof row.description === "string" ? row.description : base?.description ?? "").slice(0, 600),
    details,
    active: row.active !== false,
  };
}

async function readRows() {
  const sql = await getSql();
  await sql`
    create table if not exists catalog_products (
      slug text primary key,
      active boolean not null default true,
      data jsonb not null,
      updated_at timestamptz not null default now()
    )
  `;
  return sql<{ slug: string; active: boolean; data: unknown }>`
    select slug, active, data from catalog_products
  `;
}

export async function readCatalog() {
  const map = new Map(PRODUCTS.map((product) => [product.slug, withActive(product)]));
  try {
    const rows = await readRows();
    for (const row of rows) {
      const data = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
      const base = PRODUCTS.find((product) => product.slug === row.slug);
      const parsed = asProduct({ ...(data as object), active: row.active, slug: row.slug }, base);
      if (parsed) map.set(parsed.slug, parsed);
    }
  } catch (error) {
    console.error("[catalog] read", error instanceof Error ? error.message : "falha");
  }
  return [...map.values()];
}

export async function ensureCatalog(force = false) {
  if (!force && memo && Date.now() - memo.at < 5_000) {
    setLiveProducts(memo.products.filter((product) => product.active));
    return memo.products.filter((product) => product.active);
  }
  const products = await readCatalog();
  memo = { at: Date.now(), products };
  const visible = products.filter((product) => product.active);
  setLiveProducts(visible);
  return visible;
}

export const getPublicCatalog = createServerFn({ method: "GET" }).handler(() => ensureCatalog());

export const listAdminCatalog = createServerFn({ method: "GET" }).handler(async () => {
  const { isAdmin } = await import("@/lib/customers");
  if (!(await isAdmin())) return { ok: false as const, products: [] as CatalogProduct[] };
  const products = await readCatalog();
  memo = { at: Date.now(), products };
  return { ok: true as const, products };
});

export const saveCatalogProduct = createServerFn({ method: "POST" })
  .validator(saveSchema)
  .handler(async ({ data }) => {
    const { isAdmin } = await import("@/lib/customers");
    if (!(await isAdmin())) {
      return { ok: false as const, message: "Entre na administração." };
    }
    const image = safeImage(data.image);
    if (!image) {
      return { ok: false as const, message: "Use uma imagem da loja (/images/...) ou um link https." };
    }
    const current = await readCatalog();
    const skuTaken = current.some((product) => product.sku === data.sku && product.slug !== data.slug);
    if (skuTaken) return { ok: false as const, message: "Esse SKU já está em outra peça." };
    const base = current.find((product) => product.slug === data.slug) ?? PRODUCTS.find((product) => product.slug === data.slug);
    const product = asProduct({ ...data, image, shortName: data.name }, base);
    if (!product) return { ok: false as const, message: "Não foi possível salvar esta peça." };
    const { active, ...stored } = product;
    try {
      const sql = await getSql();
      await sql`
        insert into catalog_products (slug, active, data)
        values (${product.slug}, ${active}, ${JSON.stringify(stored)}::jsonb)
        on conflict (slug) do update set
          active = excluded.active,
          data = excluded.data,
          updated_at = now()
      `;
      memo = null;
      await ensureCatalog(true);
      return { ok: true as const };
    } catch (error) {
      console.error("[catalog] save", error instanceof Error ? error.message : "falha");
      return { ok: false as const, message: "Não foi possível salvar agora." };
    }
  });
