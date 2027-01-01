import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionReference } from "firebase/firestore";

const adds: { data: unknown; resolve: (v: unknown) => void; reject: (e: unknown) => void }[] = [];
const deletes: unknown[] = [];
vi.mock("firebase/firestore", () => ({
  addDoc: (_ref: unknown, data: unknown) => new Promise((resolve, reject) => void adds.push({ data, resolve, reject })),
  deleteDoc: (ref: unknown) => { deletes.push(ref); return new Promise(() => {}); },
  setDoc: async () => {}, updateDoc: async () => {}, getDocsFromServer: async () => ({ docs: [] }),
}));
import { addDoc, deleteDoc, OfflineError, saveError, WRITE_TIMEOUT_MS } from "./store";

const water = { path: "users/u/water" } as CollectionReference;
const cup = (at: string, ml = 200) => ({ ml, drank_at: at, created_at: at });

beforeEach(() => { adds.length = 0; deletes.length = 0; vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("gravações", () => {
  it("sem internet avisa na hora e não enfileira", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await expect(addDoc(water, cup("a"))).rejects.toBeInstanceOf(OfflineError);
    await expect(deleteDoc("x" as never)).rejects.toBeInstanceOf(OfflineError);
    expect(adds).toHaveLength(0);
    expect(deletes).toHaveLength(0);
  });

  it("salvar de novo depois do tempo esgotado espera o mesmo envio, sem duplicar", async () => {
    const first = addDoc(water, cup("t1"));
    const failed = expect(first).rejects.toBeInstanceOf(OfflineError);
    await vi.advanceTimersByTimeAsync(WRITE_TIMEOUT_MS);
    await failed;
    const second = addDoc(water, cup("t2"));
    expect(adds).toHaveLength(1);
    adds[0]!.resolve({ id: "novo" });
    await expect(second).resolves.toEqual({ id: "novo" });
    // Já gravado: o próximo copo igual é outro registro.
    const third = addDoc(water, cup("t3"));
    expect(adds).toHaveLength(2);
    adds[1]!.resolve({ id: "outro" });
    await third;
  });

  it("conteúdo ou horário escolhido diferente é outro registro", async () => {
    const all = [addDoc(water, cup("t1")), addDoc(water, cup("t2", 300)), addDoc(water, { ml: 200, drank_at: "ontem", created_at: "t3" })];
    expect(adds).toHaveLength(3);
    adds.forEach((a, i) => a.resolve({ id: String(i) }));
    await Promise.all(all);
  });

  it("recusa do servidor sobe como veio e não prende a próxima tentativa", async () => {
    const p = addDoc(water, cup("t1"));
    adds[0]!.reject(new Error("permission-denied"));
    await expect(p).rejects.toThrow("permission-denied");
    const again = addDoc(water, cup("t2"));
    expect(adds).toHaveLength(2);
    adds[1]!.resolve({ id: "ok" });
    await again;
  });

  it("saveError: só a falta de conexão troca o texto", () => {
    expect(saveError(new OfflineError(), "Quantidade inválida.")).toContain("Sem conexão");
    expect(saveError(new Error("x"), "Quantidade inválida.")).toBe("Quantidade inválida.");
  });
});
