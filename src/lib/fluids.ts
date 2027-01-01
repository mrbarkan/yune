import type { FoodItem, RecipeUnit } from "./firebase";
import type { Food } from "./foods";
import { norm } from "./norm";
import { fmtLiters } from "./time";

const ALCOHOL = new RegExp(
  "\\b(cervejas?|chopes?|chopps?|vinhos?|espumantes?|champanhes?|champagnes?|sidras?|saques?|aguardente|cachaca|pinga|vodka|vodcas?|" +
    "whiske?y|uisques?|conhaques?|licor|licores|gin|rum|tequila|drinks?|caipirinhas?|caipiroskas?|caipiroscas?)\\b",
);

// Sólidos que citam café/chá/leite ("Bolo de café", "Doce de leite"); só no começo, para "Café doce" contar.
const SOLID = /^(bolos?|sorvetes?|pudins?|pudim|biscoitos?|bolachas?|balas?|doces?)\b/;

// Ingrediente de outra coisa ("Cereal com leite", "Torta de leite ninho"): só conta com um recipiente antes ("Copo de leite").
const INSIDE = "(?:com|ao|de|do|da|no|na|e) ";
const VESSEL = /\b(copos?|xicaras?|canecas?|garrafas?|caixinhas?|doses?|goles?|jarras?|ml|litros?)\b/;
const opens = (word: string): RegExp => new RegExp(`(?<!\\b${INSIDE})\\b${word}\\b`);

/** Bebida pelo nome: [palavra que conta, exceções]. */
const DRINKS: [RegExp, RegExp?][] = [
  [opens("sucos?"), /\bconcentrad/],
  [/\brefrigerantes?\b/],
  [opens("cafe"), /\btorrado\b|\bcafe da manha\b/],
  [opens("cha")],
  [opens("leite"), /\bcondensado\b|\bem po\b|\bpudim\b|chocolate ao leite|doce de leite|creme de leite|pao de leite|\bbolo\b|\bmingau\b|arroz doce|\bcanjica\b|\bde coco\b/],
  [/\bagua de coco\b/],
  [/\bbebida\b/],
  [/\bshakes?\b|\bmilk ?shakes?\b/],
  [/\bchocolate quente\b/],
  // "Vitamina C", "Vitamina D3", "Vitamina B12" são suplemento; "Vitamina de banana" conta.
  [/\bvitamina\b/, /\bvitamina [a-ek]\d*\b|mistura para vitamina|\bvitamina do complexo\b/],
  [/\bisotonic/],
  [/\bkombucha\b/],
  [/\bcapp?uccino\b/],
  [/\bcaldo de cana\b|\bcana caldo\b/],
  [opens("limonada")],
  [opens("mate")],
  [opens("achocolatado")],
  [/\biogurte liquido\b|\bbebida lactea\b/],
];

export const isAlcohol = (name: string) => ALCOHOL.test(norm(name));

/** Nome de bebida que conta como líquido; pó ("Café, pó") e álcool não. */
export function isDrinkName(name: string): boolean {
  const n = norm(name);
  if (/\bpo\b/.test(n) || ALCOHOL.test(n) || SOLID.test(n)) return false;
  const inVessel = VESSEL.test(n) ? n.replace(new RegExp(`\\b${INSIDE}`, "g"), " ") : n;
  return DRINKS.some(([yes, no]) => yes.test(inVessel) && !no?.test(n));
}

/** Quanto do item conta como líquido (ml = g), ou null se não é bebida. */
export function drinkMl(food: Pick<Food, "name" | "drink" | "source"> & { unit?: RecipeUnit }, grams: number): number | null {
  if (isAlcohol(food.name)) return null;
  if (food.drink) return Math.round(grams);
  // Suplemento é pó para misturar: só conta o que já vem pronto para beber.
  if (food.source === "suplemento") return /\b(shakes?|bebida)\b/.test(norm(food.name)) ? Math.round(grams) : null;
  const drink = (food.source === "receita" && food.unit === "ml") || isDrinkName(food.name);
  return drink ? Math.round(grams) : null;
}

export const mealDrinkMl = (items: FoodItem[] | null | undefined) => (items ?? []).reduce((s, it) => s + (it.ml ?? 0), 0);

/** "1,6 L · 1,1 L de água"; só "1,6 L" quando os dois arredondam igual. */
export function fluidLabel(totalMl: number, waterMl: number): string {
  const total = fmtLiters(totalMl);
  const water = fmtLiters(waterMl);
  return total === water ? `${total} L` : `${total} L · ${water} L de água`;
}
