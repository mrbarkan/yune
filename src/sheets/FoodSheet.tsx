import { useEffect, useMemo, useRef, useState } from "react";
import { Segmented, Sheet } from "@/components/Sheet";
import { COMMON, SUPPLEMENTS, TACO, fromHistory, fromServing, norm, nutrition, parseQuery, pickPortion, searchFoods, type Food, type Portion } from "@/lib/foods";
import { compressImage } from "@/lib/image";
import { markAiConsentRequired, useAiConsent } from "@/lib/useAiConsent";
import { dietWarnings, mealFor, optionKcal } from "@/lib/diet";
import { limit, orderBy, query as q } from "firebase/firestore";
import { addDoc, getDocs, saveError, updateDoc } from "@/lib/store";
import { PrivateImage } from "@/components/PrivateImage";
import { deleteObject, ref, uploadBytes } from "firebase/storage";
import { estimateFood, row, rows, storage, table, type CustomFood, type DietPlan, type FoodItem, type Meal, type Place, type Profile, type Recipe } from "@/lib/firebase";
import { amountToGrams, fmtYield, recipeFood } from "@/lib/recipes";
import { drinkMl } from "@/lib/fluids";
import { rescale, SCALE_LABEL, SCALES, type Scale } from "@/lib/plate";
import { BatchCard, type BatchResult } from "./BatchCard";
import { backfillAt, fmtNum, fmtShortDay, fmtTime, fromLocalInput, sameDay, toLocalInput } from "@/lib/time";
import { mealName } from "@/lib/slots";
import { mealFields } from "@/lib/quickLog";

export { mealName } from "@/lib/slots";

export type PlateItem = { id: string; food: Food; portion: Portion; qty: number; ai?: boolean };
export type PlateLine = PlateItem & { n: ReturnType<typeof nutrition> };
type Photo = { blob: Blob; base64: string; preview: string };
type Label = { name: string; brand: string; serving_label: string; serving_g: number; kcal: number; protein_g: number; carbs_g: number; fat_g: number; notes: string };

const PLACES: { value: Place; label: string }[] = [
  { value: "casa", label: "Casa" },
  { value: "restaurante", label: "Restaurante" },
  { value: "delivery", label: "Delivery" },
];

const lastPlace = (): Place => {
  try {
    return (localStorage.getItem("yune:place") as Place) || "casa";
  } catch {
    return "casa";
  }
};

let seq = 0;
const newId = () => `p${++seq}`;

/** Itens de uma refeição salva → prato editável. Registros antigos sem itens viram um item só. */
function plateFromMeal(m: Meal): PlateItem[] {
  return plateFromItems(m.items?.length ? m.items : [{
    name: m.description, quantity: "porção", grams: 100, kcal: m.kcal, protein_g: m.protein_g ?? 0, carbs_g: m.carbs_g ?? 0, fat_g: m.fat_g ?? 0,
  }]);
}

const plateFromItems = (items: FoodItem[]): PlateItem[] =>
  items.map((it) => ({ id: newId(), food: fromAiItem(it), portion: { label: it.quantity, g: it.grams || 100 }, qty: 1 }));

function fromAiItem(it: FoodItem): Food {
  const [f] = fromHistory([{ ...it, grams: it.grams || 100 }]);
  // Porção de receita (editar, Repetir) continua ligada à receita.
  return { ...f, key: `ai:${newId()}`, source: "recente", ...(it.recipe_id ? { recipe_id: it.recipe_id } : {}) };
}

/** Nova refeição, a refeição `meal` já salva para corrigir, ou os ingredientes da receita `recipe`. */
export function FoodSheet({ profile, plan, dietOn, meal, recipe, day, initialAt, onClose, onSaved, onSavedRecipe, onProfile }: {
  profile: Profile;
  plan: DietPlan | null;
  dietOn: boolean;
  meal?: Meal;
  /** Edita só os ingredientes; as refeições já registradas não mudam. */
  recipe?: Recipe;
  /** Dia visto em Hoje: uma refeição nova num dia anterior começa nessa data. */
  day?: Date;
  /** Horário inicial de uma refeição nova (vence `day`), como o "Outro…" do lanche. */
  initialAt?: Date;
  onClose: () => void;
  /** `eatenAt`: horário salvo da refeição (só ao salvar uma refeição). */
  onSaved: (eatenAt?: string) => void;
  onSavedRecipe?: () => void;
  /** Recarrega o perfil (depois de autorizar a IA). */
  onProfile?: () => void;
}) {
  const [at, setAt] = useState(() => toLocalInput(meal ? new Date(meal.eaten_at) : initialAt ?? backfillAt(day ?? new Date(), new Date())));
  const [place, setPlace] = useState<Place>(() => meal?.place ?? lastPlace());
  const [query, setQuery] = useState("");
  const [plate, setPlate] = useState<PlateItem[]>(() => (recipe ? plateFromItems(recipe.items) : meal ? plateFromMeal(meal) : []));
  const [open, setOpen] = useState<string | null>(null);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [label, setLabel] = useState<Label | null>(null);
  const [batch, setBatch] = useState(false);
  // Tamanho do prato inteiro; volta a 1 quando entra ou sai item, para não escalar o novo.
  const [scale, setScale] = useState<Scale>(1);
  const [busy, setBusy] = useState<"" | "ai" | "label" | "save">("");
  const [err, setErr] = useState("");
  const [notes, setNotes] = useState("");
  const [recentMeals, setRecentMeals] = useState<Meal[]>([]);
  const [allMeals, setAllMeals] = useState<Meal[]>([]);
  const [custom, setCustom] = useState<Food[]>([]);
  const [recipes, setRecipes] = useState<Food[]>([]);
  const [history, setHistory] = useState<{ foods: Food[]; counts: Map<string, number> }>({ foods: [], counts: new Map() });
  const photoInput = useRef<HTMLInputElement>(null);
  // Foto já enviada numa tentativa de salvar que falhou: a próxima usa a mesma.
  const uploaded = useRef<{ blob: Blob; path: string } | null>(null);
  const labelInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getDocs(q(table("meals"), orderBy("eaten_at", "desc"), limit(80))).then((snap) => {
      const meals = rows<Meal>(snap);
      setAllMeals(meals);
      const seen = new Set<string>();
      setRecentMeals(meals.filter((m) => m.items?.length && !seen.has(norm(m.description)) && seen.add(norm(m.description))).slice(0, 5));
      // Porção de receita aparece pela receita, não como item do histórico.
      const items = meals.flatMap((m) => m.items ?? []).filter((it) => !it.recipe_id);
      const counts = new Map<string, number>();
      for (const it of items) counts.set(norm(it.name), (counts.get(norm(it.name)) ?? 0) + 1);
      setHistory({ foods: fromHistory(items), counts });
    }).catch(() => {}); // sem histórico, a busca local continua
    getDocs(q(table("custom_foods"), orderBy("created_at", "desc"))).then((snap) =>
      setCustom(rows<CustomFood>(snap).map((c) => fromServing(`meu:${c.id}`, "meu", { ...c, brand: c.brand ?? "" }))),
    ).catch(() => {});
    getDocs(q(table("recipes"), orderBy("updated_at", "desc"))).then((snap) =>
      // Na edição de uma receita, ela mesma não entra como ingrediente.
      setRecipes(rows<Recipe>(snap).filter((r) => r.id !== recipe?.id).flatMap((r) => {
        try {
          return [recipeFood(r)];
        } catch {
          return []; // rendimento inválido
        }
      })),
    ).catch(() => {});
  }, []);

  // Com menos de 2 itens não há o que separar: o cartão fecha.
  useEffect(() => {
    if (plate.length < 2) setBatch(false);
  }, [plate.length]);

  const pool = useMemo(() => [...custom, ...recipes, ...history.foods, ...SUPPLEMENTS, ...COMMON, ...TACO], [custom, recipes, history.foods]);
  const parsed = useMemo(() => parseQuery(query), [query]);
  const results = useMemo(() => searchFoods(parsed.text, pool), [parsed, pool]);
  const frequent = useMemo(
    () => [...history.foods].sort((a, b) => (history.counts.get(norm(b.name)) ?? 0) - (history.counts.get(norm(a.name)) ?? 0)).slice(0, 8),
    [history],
  );
  const quickKcal = /^\d{1,4}$/.test(query.trim()) ? Number(query.trim()) : null;

  const add = (food: Food, opts: Partial<PlateItem> = {}) => {
    const id = newId();
    setPlate((p) => [...p, { id, food, portion: food.portions[0], qty: 1, ...opts }]);
    setScale(1);
    setOpen(id);
    setQuery("");
    navigator.vibrate?.(6);
  };

  const consent = useAiConsent(profile, onProfile);

  async function estimate(description: string, image?: Photo | null) {
    setBusy("ai");
    setErr("");
    const data = await estimateFood<{ items?: FoodItem[]; notes: string }>({
      mode: "meal", description, image: image ? { data: image.base64, media_type: "image/jpeg" } : undefined,
    });
    setBusy("");
    if (data.consent === "required") {
      markAiConsentRequired(profile.id);
      return consent.ask(() => estimate(description, image));
    }
    if (data.error) return setErr(data.error);
    const items = (data.items ?? []) as FoodItem[];
    setNotes(items.length ? "" : data.notes);
    setPlate((p) => [...p, ...items.map((it) => ({ id: newId(), food: fromAiItem(it), portion: { label: it.quantity, g: it.grams || 100 }, qty: 1, ai: true }))]);
    setScale(1);
    setOpen(null);
    setQuery("");
  }

  // A foto fica na refeição mesmo sem a IA; só a estimativa pede consentimento.
  async function onPhoto(file?: File) {
    if (!file) return;
    try {
      const img = await compressImage(file);
      setPhoto(img);
      const description = query.trim();
      consent.ask(() => estimate(description, img));
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  async function onLabel(file?: File) {
    if (!file) return;
    setBusy("label");
    setErr("");
    try {
      const img = await compressImage(file, 1600, 0.88);
      const data = await estimateFood<Label>({
        mode: "label", description: query.trim(), image: { data: img.base64, media_type: "image/jpeg" },
      });
      if (data.consent === "required") {
        markAiConsentRequired(profile.id);
        return consent.ask(() => onLabel(file));
      }
      if (data.error) throw new Error(data.error);
      setLabel(data as Label);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function saveLabel() {
    if (!label || busy) return;
    setBusy("save");
    setErr("");
    const fields: Omit<CustomFood, "id"> = {
      name: label.name, brand: label.brand || null, serving_label: label.serving_label, serving_g: label.serving_g,
      kcal: label.kcal, protein_g: label.protein_g, carbs_g: label.carbs_g, fat_g: label.fat_g,
    };
    let c: CustomFood;
    try {
      const doc = await addDoc(table("custom_foods"), { ...fields, created_at: new Date().toISOString() });
      c = { ...fields, id: doc.id };
    } catch (x) {
      return setErr(saveError(x, "Confira os valores do rótulo."));
    } finally {
      setBusy("");
    }
    const food = fromServing(`meu:${c.id}`, "meu", { ...c, brand: c.brand ?? "" });
    setCustom((list) => [food, ...list]);
    setLabel(null);
    add(food);
  }

  const lines: PlateLine[] = plate.map((p) => ({ ...p, n: nutrition(p.food, p.portion.g * p.qty) }));
  const total = lines.reduce((s, l) => s + l.n.kcal, 0);
  const drinks = lines.reduce((s, l) => s + (drinkMl(l.food, l.portion.g * l.qty) ?? 0), 0);

  // Salva o preparo como receita e troca os itens marcados pela porção comida.
  async function saveBatch(r: BatchResult) {
    // Trava o Salvar principal: no meio do caminho ele registraria o preparo inteiro.
    setBusy("save");
    setErr("");
    const used = lines.filter((l) => r.picked.includes(l.id));
    const now = new Date().toISOString();
    const fields = { name: r.name, items: used.map(itemOf), yield_amount: r.yield_amount, yield_unit: r.yield_unit, created_at: now, updated_at: now };
    let saved: Recipe;
    try {
      const doc = await addDoc(table("recipes"), fields);
      saved = { ...fields, id: doc.id };
    } catch (x) {
      return setErr(saveError(x, "Não foi possível salvar a receita."));
    } finally {
      setBusy("");
    }
    const food = recipeFood(saved);
    const portion = { label: fmtYield(r.eaten, r.yield_unit), g: amountToGrams(saved, r.eaten) };
    const ai = used.some((l) => l.ai) || undefined;
    setPlate((p) => [...p.filter((x) => !r.picked.includes(x.id)), { id: newId(), food, portion, qty: 1, ai }]);
    setRecipes((list) => [food, ...list]);
    setScale(1);
    setOpen(null);
    setBatch(false);
  }

  async function saveRecipe(r: Recipe) {
    setBusy("save");
    setErr("");
    const error = await updateDoc(row("recipes", r.id), { items: lines.map(itemOf), updated_at: new Date().toISOString() })
      .then(() => null, (x) => saveError(x, "Não foi possível salvar a receita."));
    setBusy("");
    if (error) return setErr(error);
    (onSavedRecipe ?? onSaved)();
  }

  async function save() {
    if (recipe) return saveRecipe(recipe);
    setBusy("save");
    setErr("");
    let photo_path: string | null = meal?.photo_path ?? null;
    if (photo && uploaded.current?.blob === photo.blob) photo_path = uploaded.current.path;
    else if (photo && navigator.onLine) {
      const path = `meal-photos/${profile.id}/${crypto.randomUUID()}.jpg`;
      const ok = await uploadBytes(ref(storage, path), photo.blob, { contentType: "image/jpeg" }).then(() => true, () => false);
      if (ok) {
        photo_path = path;
        uploaded.current = { blob: photo.blob, path };
      }
    }
    const source = meal?.source === "ai" || plate.some((p) => p.ai) ? "ai" : "manual";
    const fields = mealFields(lines.map(itemOf), fromLocalInput(at), place, source, photo_path);
    const error = await (meal ? updateDoc(row("meals", meal.id), fields) : addDoc(table("meals"), { ...fields, created_at: new Date().toISOString() }))
      .then(() => null, (x) => saveError(x, "Não foi possível salvar."));
    setBusy("");
    if (error) return setErr(error);
    // Foto trocada na edição: a anterior sai do Storage.
    if (meal?.photo_path && photo_path !== meal.photo_path) await deleteObject(ref(storage, meal.photo_path)).catch(() => {});
    try {
      localStorage.setItem("yune:place", place);
    } catch {
      /* armazenamento indisponível */
    }
    onSaved(fields.eaten_at);
  }

  const when = new Date(at);
  const dietMeal = plan && dietOn && !recipe ? mealFor(plan, when, mealName(when)) : null;
  const warnings = plan && dietOn && !recipe && plate.length
    ? dietWarnings(
        plan,
        allMeals.filter((m) => m.id !== meal?.id && sameDay(new Date(m.eaten_at), when)).flatMap((m) => m.items ?? []),
        lines.map((l) => ({ name: l.food.name, grams: l.portion.g * l.qty, times: l.qty })),
      )
    : [];

  const update = (id: string, patch: Partial<PlateItem>) => setPlate((p) => p.map((x) => (x.id === id ? { ...x, ...patch } : x)));
  const remove = (id: string) => {
    setPlate((p) => p.filter((x) => x.id !== id));
    setScale(1);
  };
  const resize = (to: Scale) => {
    setPlate((p) => {
      const qtys = rescale(p.map((x) => x.qty), scale, to);
      return p.map((x, i) => ({ ...x, qty: qtys[i] }));
    });
    setScale(to);
  };
  const step = (qty: number, d: number) => Math.round((qty + d) * 100) / 100;
  const addResult = (f: Food) => add(f, { portion: pickPortion(f, parsed), qty: parsed.qty });

  return (
    <Sheet title={recipe ? recipe.name : mealName(when)} accent="food" onClose={onClose}>
      {!recipe && (
        <div className="food-meta">
          <label className="time-pill">
            <span>{!sameDay(when, new Date()) && <small>{fmtShortDay(when)}</small>}{fmtTime(when)}</span>
            <input type="datetime-local" value={at} onChange={(e) => e.target.value && setAt(e.target.value)} aria-label="Horário" />
          </label>
          <Segmented value={place} onChange={setPlace} options={PLACES} />
        </div>
      )}

      <div className="search">
        <input className="search-input" value={query} maxLength={600} placeholder="Buscar ou descrever…"
          onChange={(e) => setQuery(e.target.value)} enterKeyHint="search"
          onKeyDown={(e) => {
            if (e.key !== "Enter" || busy) return;
            if (results.length) addResult(results[0]);
            else if (query.trim().length > 2) consent.ask(() => estimate(query.trim()));
          }} />
        {!recipe && (
          <button className="cam" onClick={() => photoInput.current?.click()} aria-label="Foto do prato" disabled={!!busy}>
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden><path d="M4 8h3l2-2.5h6L17 8h3v11H4z" /><circle cx="12" cy="13.5" r="3.6" /></svg>
          </button>
        )}
        <input ref={photoInput} type="file" accept="image/*" hidden onChange={(e) => { onPhoto(e.target.files?.[0]); e.target.value = ""; }} />
        <input ref={labelInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; consent.ask(() => onLabel(f)); e.target.value = ""; }} />
      </div>

      {busy === "ai" && <p className="thinking"><span className="pulse">Olhando o prato</span></p>}
      {busy === "label" && <p className="thinking"><span className="pulse">Lendo o rótulo</span></p>}

      {query.trim() ? (
        <ul className="results">
          {quickKcal !== null && (
            <li><button onClick={() => add({ key: `kcal:${newId()}`, name: "Lançamento rápido", source: "recente", kcal: quickKcal, protein: 0, carbs: 0, fat: 0, portions: [{ label: "porção", g: 100 }], search: "" })}>
              <span><b>{fmtNum(quickKcal)} kcal</b><small>só as calorias</small></span><em>+</em>
            </button></li>
          )}
          {results.map((f) => {
            const portion = pickPortion(f, parsed);
            return (
              <li key={f.key}>
                <button onClick={() => addResult(f)}>
                  <span><b>{f.name}</b><small>{f.brand ? `${f.brand} · ` : ""}{qtyLabel(parsed.qty, { ...portion, label: portionLabel(portion) })}{f.source === "meu" ? " · meu item" : f.source === "receita" ? " · receita" : ""}</small></span>
                  <em>{fmtNum(nutrition(f, portion.g * parsed.qty).kcal)}</em>
                </button>
              </li>
            );
          })}
          {query.trim().length > 2 && (
            <li className="ai-row">
              <button onClick={() => consent.ask(() => estimate(query.trim()))} disabled={!!busy}>
                <span><b>Calcular “{query.trim().length > 40 ? query.trim().slice(0, 38) + "…" : query.trim()}”</b><small>estimativa automática, item por item</small></span><em>✦</em>
              </button>
            </li>
          )}
          {!recipe && (
            <li className="ai-row">
              <button onClick={() => labelInput.current?.click()} disabled={!!busy}>
                <span><b>Fotografar o rótulo</b><small>suplementos e industrializados — fica salvo para a próxima</small></span><em>▦</em>
              </button>
            </li>
          )}
        </ul>
      ) : plate.length === 0 && !label ? (
        <div className="shortcuts">
          {dietMeal && dietMeal.options.some((o) => o.items.length) && (
            <div>
              <p className="eyebrow">Pela dieta · {dietMeal.name}</p>
              <div className="chips">
                {dietMeal.options.filter((o) => o.items.length).map((o, i) => {
                  const names = o.items.map((it) => it.name).join(", ");
                  return (
                    <button key={i} className="chip" onClick={() => {
                      o.items.forEach((it) => add(fromAiItem(it), { portion: { label: it.quantity, g: it.grams || 100 } }));
                      setOpen(null);
                    }}>
                      {names.length > 30 ? names.slice(0, 28) + "…" : names} <em>{fmtNum(optionKcal(o))}</em>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {recentMeals.length > 0 && !recipe && (
            <div>
              <p className="eyebrow">Repetir</p>
              <div className="chips">
                {recentMeals.map((m) => (
                  <button key={m.id} className="chip" onClick={() => {
                    m.items!.forEach((it) => add(fromAiItem(it), { portion: { label: it.quantity, g: it.grams || 100 } }));
                    if (m.place) setPlace(m.place);
                  }}>
                    {m.description.length > 30 ? m.description.slice(0, 28) + "…" : m.description} <em>{fmtNum(m.kcal)}</em>
                  </button>
                ))}
              </div>
            </div>
          )}
          {(frequent.length > 0 || custom.length > 0 || recipes.length > 0) && (
            <div>
              <p className="eyebrow">Frequentes</p>
              <div className="chips">
                {[...recipes.slice(0, 3), ...custom.slice(0, 4), ...frequent].map((f) => (
                  <button key={f.key} className="chip" onClick={() => add(f)}>{f.name}</button>
                ))}
              </div>
            </div>
          )}
          {!recipe && (
            <div className="shortcut-actions">
              <button className="btn ghost" onClick={() => photoInput.current?.click()}>Foto do prato</button>
              <button className="btn ghost" onClick={() => labelInput.current?.click()}>Ler rótulo</button>
            </div>
          )}
        </div>
      ) : null}

      {label && (
        <div className="label-card">
          <p className="eyebrow">Novo item · confira</p>
          <div className="row">
            <label className="field"><span>Produto</span>
              <input value={label.name} onChange={(e) => setLabel({ ...label, name: e.target.value })} /></label>
            <label className="field"><span>Marca</span>
              <input value={label.brand} onChange={(e) => setLabel({ ...label, brand: e.target.value })} /></label>
          </div>
          <div className="row three">
            <label className="field"><span>Porção</span>
              <input value={label.serving_label} onChange={(e) => setLabel({ ...label, serving_label: e.target.value })} /></label>
            <label className="field"><span>Gramas</span>
              <input inputMode="decimal" value={label.serving_g} onChange={(e) => setLabel({ ...label, serving_g: Number(e.target.value.replace(",", ".")) || 0 })} /></label>
            <label className="field"><span>kcal</span>
              <input inputMode="decimal" value={label.kcal} onChange={(e) => setLabel({ ...label, kcal: Number(e.target.value.replace(",", ".")) || 0 })} /></label>
          </div>
          <p className="note">P {label.protein_g} g · C {label.carbs_g} g · G {label.fat_g} g{label.notes ? ` — ${label.notes}` : ""}</p>
          <div className="row">
            <button className="btn ghost" onClick={() => setLabel(null)}>Descartar</button>
            <button className="btn primary" disabled={!!busy || !label.name || !label.serving_g} onClick={saveLabel}>Salvar e adicionar</button>
          </div>
        </div>
      )}

      {(plate.length > 0 || photo) && (
        <div className="plate">
          {photo ? <img className="plate-photo" src={photo.preview} alt="Foto do prato" /> : meal?.photo_path ? <PrivateImage path={meal.photo_path} className="plate-photo" alt="Foto do prato" /> : null}
          {plate.length > 1 && (
            <div className="chips plate-scale" role="group" aria-label="Tamanho do prato">
              {SCALES.map((s) => (
                <button key={s} className={s === scale ? "chip on" : "chip"} aria-pressed={s === scale} onClick={() => resize(s)}>{SCALE_LABEL[s]}</button>
              ))}
            </div>
          )}
          <ul>
            {lines.map((l) => (
              <li key={l.id}>
                <button className="plate-name" onClick={() => setOpen(open === l.id ? null : l.id)} aria-expanded={open === l.id}>
                  <b>{l.food.name}</b>
                  <small>{portionLabel(l.portion)}</small>
                </button>
                <div className="stepper">
                  <button onClick={() => (l.qty <= 0.5 ? remove(l.id) : update(l.id, { qty: step(l.qty, -0.5) }))}
                    aria-label="Menos">{l.qty <= 0.5 ? "×" : "−"}</button>
                  <span>{String(l.qty).replace(".", ",")}</span>
                  <button onClick={() => update(l.id, { qty: step(l.qty, 0.5) })} aria-label="Mais">+</button>
                </div>
                <span className="num">{fmtNum(l.n.kcal)}</span>
                {open === l.id && (
                  <p className="plate-macros">
                    {fmtG(l.portion.g * l.qty)} g · P {fmtG(l.n.protein_g)} g · C {fmtG(l.n.carbs_g)} g · G {fmtG(l.n.fat_g)} g
                  </p>
                )}
                {open === l.id && <PortionPicker item={l} onPick={(portion, qty = l.qty) => update(l.id, { portion, qty })} />}
              </li>
            ))}
          </ul>
          {batch ? (
            <BatchCard items={lines} onCancel={() => setBatch(false)} onSave={saveBatch} />
          ) : plate.length >= 2 && !recipe && (
            <button className="link" onClick={() => setBatch(true)}>Fiz mais do que comi</button>
          )}
          {plate.length > 0 && <Facts lines={lines} estimated={plate.some((p) => p.ai)} />}
          {!recipe && drinks > 0 && <p className="note">Conta como {fmtNum(drinks)} ml de líquido</p>}
          {notes && <p className="note">{notes}</p>}
        </div>
      )}

      {warnings.map((w, i) => <p key={i} className="diet-warn">{w.text}</p>)}
      {err && <p className="note err">{err}</p>}

      {plate.length > 0 && (
        <div className="actions sticky">
          <button className="btn primary" disabled={!!busy} onClick={save}>
            {busy === "save" ? "Salvando…" : `${recipe ? "Salvar receita" : meal ? "Salvar alterações" : "Salvar"} · ${fmtNum(total)} kcal`}
          </button>
        </div>
      )}
      {consent.sheet}
    </Sheet>
  );
}

/** Linha do prato → item salvo na refeição (e nos ingredientes de uma receita). */
function itemOf(l: PlateLine): FoodItem {
  const ml = drinkMl(l.food, l.portion.g * l.qty);
  return {
    name: l.food.name,
    quantity: qtyLabel(l.qty, l.portion),
    grams: Math.round(l.portion.g * l.qty),
    ...l.n,
    ...(l.food.recipe_id ? { recipe_id: l.food.recipe_id } : {}),
    ...(ml ? { ml } : {}),
  };
}

const portionLabel = (p: Portion) => (/\d/.test(p.label) ? p.label : `${p.label} · ${fmtNum(p.g)} g`);
const qtyLabel = (qty: number, p: Portion) => (qty === 1 ? p.label : `${String(qty).replace(".", ",")} × ${p.label}`);
const same = (a: Portion, b: Portion) => a.label === b.label && a.g === b.g;
const fmtG = (g: number) => g.toLocaleString("pt-BR", { maximumFractionDigits: g < 10 ? 1 : 0 });

/** Tabela nutricional do prato: soma dos itens, com a parte de cada macro nas calorias. */
function Facts({ lines, estimated }: { lines: { portion: Portion; qty: number; n: ReturnType<typeof nutrition> }[]; estimated: boolean }) {
  const sum = (f: (l: (typeof lines)[number]) => number) => lines.reduce((s, l) => s + f(l), 0);
  const kcal = sum((l) => l.n.kcal);
  const macros = [
    ["Proteína", sum((l) => l.n.protein_g), 4],
    ["Carboidrato", sum((l) => l.n.carbs_g), 4],
    ["Gordura", sum((l) => l.n.fat_g), 9],
  ] as const;
  return (
    <section className="facts" aria-label="Tabela nutricional">
      <header>
        <p className="eyebrow">{estimated ? "Tabela nutricional · estimativa" : "Tabela nutricional"}</p>
        <span>{fmtG(sum((l) => l.portion.g * l.qty))} g</span>
      </header>
      <dl>
        <div><dt>Calorias</dt><dd>{fmtNum(kcal)} kcal</dd></div>
        {macros.map(([name, g, perG]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{fmtG(g)} g{kcal > 0 && <small>{Math.round((g * perG * 100) / kcal)}%</small>}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Medidas caseiras do alimento em botões, mais um campo para quem pesou. */
function PortionPicker({ item, onPick }: { item: PlateItem; onPick: (p: Portion, qty?: number) => void }) {
  const [grams, setGrams] = useState("");
  const options = item.food.portions.some((p) => same(p, item.portion)) ? item.food.portions : [item.portion, ...item.food.portions];
  const weighed = () => {
    const g = Number(grams.replace(",", "."));
    // Peso digitado é o total: a quantidade volta para 1.
    if (g > 0 && g <= 5000) onPick({ label: `${fmtNum(g)} g`, g }, 1);
  };
  return (
    <div className="portion-pick">
      <div className="chips">
        {options.map((p, i) => (
          <button key={i} className={same(p, item.portion) ? "chip on" : "chip"} onClick={() => onPick(p)}>{portionLabel(p)}</button>
        ))}
      </div>
      <label className="grams">
        <input inputMode="decimal" placeholder="pesei" value={grams} onChange={(e) => setGrams(e.target.value)}
          onBlur={weighed} onKeyDown={(e) => e.key === "Enter" && weighed()} aria-label="Gramas" />
        <span>g</span>
      </label>
    </div>
  );
}
