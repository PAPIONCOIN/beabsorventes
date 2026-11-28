import { ORIGIN_CEP, ORIGIN_CEP_LABEL } from "./origin-cep.ts";
import { FREE_SHIPPING_FROM } from "./utils.ts";

export const PRODUCTION_DAYS = 5;

export const SHIPPING_RULES = {
  originCep: ORIGIN_CEP,
  originLabel: ORIGIN_CEP_LABEL,
  originCity: "Praia Grande/SP",
  freeAboveCents: FREE_SHIPPING_FROM,
  productionDays: PRODUCTION_DAYS,
  services: ["PAC", "SEDEX"] as const,
};

export function isPacName(name: string) {
  const value = name.trim().toLowerCase();
  return value === "pac" || value.startsWith("pac ");
}

export function isSedexName(name: string) {
  const value = name.trim().toLowerCase();
  return value === "sedex" || value.startsWith("sedex ");
}

export function selectCorreiosQuotes<T extends { name: string; priceCents: number }>(
  quotes: T[],
): T[] {
  const cheapest = (match: (name: string) => boolean) =>
    quotes
      .filter((quote) => match(quote.name))
      .sort((a, b) => a.priceCents - b.priceCents)[0];
  return [cheapest(isPacName), cheapest(isSedexName)].filter((quote): quote is T =>
    Boolean(quote),
  );
}
