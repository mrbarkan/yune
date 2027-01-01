// Leituras e gravações do Firestore que não fingem: sem internet, o SDK devolve listas vazias (o cache é só de memória)
// e as gravações nunca terminam. Aqui a leitura falha e a gravação avisa.
import {
  addDoc as fsAddDoc, deleteDoc as fsDeleteDoc, getDocsFromServer, setDoc as fsSetDoc, updateDoc as fsUpdateDoc,
  type CollectionReference, type DocumentReference,
} from "firebase/firestore";

export const WRITE_TIMEOUT_MS = 12_000;

export class OfflineError extends Error {
  constructor() {
    super("Sem conexão. Tente de novo quando a internet voltar.");
    this.name = "OfflineError";
  }
}

/** Mensagem para a tela: a falta de conexão tem texto próprio; o resto fica com `fallback`. */
export const saveError = (err: unknown, fallback: string) => (err instanceof OfflineError ? err.message : fallback);

/** Direto do servidor: sem internet rejeita, em vez de parecer uma coleção vazia. */
export const getDocs = getDocsFromServer;

function checkOnline() {
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new OfflineError();
}

function timed<T>(p: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new OfflineError()), WRITE_TIMEOUT_MS);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

async function write<T>(start: () => Promise<T>): Promise<T> {
  checkOnline();
  return timed(start());
}

// Registros novos que passaram do tempo: o SDK ainda vai enviá-los quando a rede voltar. Salvar o mesmo de novo
// espera esse envio, em vez de criar outro igual.
const waiting = new Map<string, Promise<DocumentReference>>();

/** Mesmo conteúdo = mesma chave; o instante da gravação (created_at e quem for igual a ele) não conta. */
function addKey(ref: CollectionReference, data: Record<string, unknown>) {
  const content = Object.entries(data).map(([k, v]) => [k, v === data.created_at ? "agora" : v]);
  return `${ref.path} ${JSON.stringify(content)}`;
}

export async function addDoc(ref: CollectionReference, data: Record<string, unknown>): Promise<DocumentReference> {
  const key = addKey(ref, data);
  const queued = waiting.get(key);
  if (queued) return timed(queued);
  checkOnline();
  const sent = fsAddDoc(ref, data);
  waiting.set(key, sent);
  const done = () => void waiting.delete(key);
  sent.then(done, done);
  return timed(sent);
}

export const setDoc = ((...args: Parameters<typeof fsSetDoc>) => write(() => fsSetDoc(...args))) as typeof fsSetDoc;
export const updateDoc = ((...args: Parameters<typeof fsUpdateDoc>) => write(() => fsUpdateDoc(...args))) as typeof fsUpdateDoc;
export const deleteDoc = (ref: DocumentReference) => write(() => fsDeleteDoc(ref));
