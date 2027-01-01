import { useEffect, useState } from "react";
import { Sheet } from "@/components/Sheet";
import { limit, orderBy, query, where } from "firebase/firestore";
import { addDoc, getDocs, updateDoc } from "@/lib/store";
import { saveError } from "@/lib/store";
import { row, rows, table, type Sleep } from "@/lib/firebase";
import { addDays, fmtDuration, fmtTime, fromLocalInput, sameDay, startOfDay, toLocalInput } from "@/lib/time";

const at = (base: Date, h: number, m = 0) => new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m);

const MAX_SLEEP_MIN = 20 * 60;

/** Nova noite (ou dormir/acordar agora), ou a noite `sleep` já salva para corrigir. Num dia anterior (`day`), a noite sugerida é a que termina nele. */
export function SleepSheet({ sleep, day, onClose, onSaved }: { sleep?: Sleep; day?: Date; onClose: () => void; onSaved: () => void }) {
  // Dia anterior: só a noite daquele dia; "Vou dormir agora" / "Acordei" mexem no registro de agora.
  const past = !!day && !sameDay(day, new Date());
  const live = !sleep && !past;
  const wakeDay = startOfDay(past ? day : new Date());
  const [open, setOpen] = useState<Sleep | null>();
  // undefined = ainda procurando um sono aberto; sem saber, não oferece "Vou dormir agora" (criaria um segundo).
  const [unknown, setUnknown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [bed, setBed] = useState(() => toLocalInput(sleep ? new Date(sleep.bed_at) : at(addDays(wakeDay, -1), 23)));
  // Registro aberto (dormindo agora): sugere acordar agora.
  const [wake, setWake] = useState(() => toLocalInput(sleep ? (sleep.wake_at ? new Date(sleep.wake_at) : new Date()) : at(wakeDay, 7)));
  const [err, setErr] = useState("");
  const minutes = (new Date(wake).getTime() - new Date(bed).getTime()) / 60_000;

  useEffect(() => {
    if (!live) return;
    const since = new Date(Date.now() - 20 * 3_600_000).toISOString();
    getDocs(query(table("sleep"), where("wake_at", "==", null), where("bed_at", ">=", since), orderBy("bed_at", "desc"), limit(1)))
      .then((snap) => setOpen(rows<Sleep>(snap)[0] ?? null), () => setUnknown(true));
  }, [live]);

  // As regras do Firestore recusam horários inválidos (acordar antes de deitar, mais de 20 h).
  async function run(save: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      await save();
    } catch (x) {
      setBusy(false);
      return setErr(saveError(x, "Confira os horários."));
    }
    onSaved();
  }

  const insert = (bed_at: string, wake_at: string | null) => addDoc(table("sleep"), { bed_at, wake_at, created_at: new Date().toISOString() });

  return (
    <Sheet title="Sono" accent="sleep" onClose={onClose}>
      {!live ? null : open ? (
        <div className="sleep-now">
          <p className="lede">Dormindo desde <b>{fmtTime(open.bed_at)}</b></p>
          <button className="btn primary huge" disabled={busy} onClick={() => run(() => updateDoc(row("sleep", open.id), { wake_at: new Date().toISOString() }))}>
            Acordei
          </button>
        </div>
      ) : unknown ? (
        <p className="note err">Não foi possível ver se há um sono em curso. Confira a conexão.</p>
      ) : (
        <button className="btn ghost huge" disabled={busy || open === undefined} onClick={() => run(() => insert(new Date().toISOString(), null))}>
          Vou dormir agora
        </button>
      )}

      {live && <p className="divider"><span>ou registre a noite</span></p>}

      <div className="row dates">
        <label className="field">
          <span>Deitei</span>
          <input type="datetime-local" value={bed} onChange={(e) => setBed(e.target.value)} />
        </label>
        <label className="field">
          <span>Acordei</span>
          <input type="datetime-local" value={wake} onChange={(e) => setWake(e.target.value)} />
        </label>
      </div>
      {err && <p className="note err">{err}</p>}
      <div className="actions">
        <button className="btn primary" disabled={busy || !(minutes > 0 && minutes < MAX_SLEEP_MIN)}
          onClick={() => run(() => sleep
            ? updateDoc(row("sleep", sleep.id), { bed_at: fromLocalInput(bed), wake_at: fromLocalInput(wake) })
            : insert(fromLocalInput(bed), fromLocalInput(wake)))}>
          {sleep ? "Salvar alterações" : "Salvar"} · {minutes > 0 && minutes < MAX_SLEEP_MIN ? fmtDuration(minutes) : "—"}
        </button>
      </div>
    </Sheet>
  );
}
