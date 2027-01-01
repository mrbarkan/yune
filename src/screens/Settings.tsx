import { useCallback, useEffect, useRef, useState } from "react";
import { AboutSheet } from "@/sheets/AboutSheet";
import { AccountSection } from "@/components/AccountSection";
import { RecipesSection } from "@/components/RecipesSection";
import { suggestedGoal } from "@/lib/activity";
import { disablePush, disablePushQuietly, enablePush, isIOS, pushState, type PushState } from "@/lib/push";
import { signOut } from "firebase/auth";
import { getDoc } from "firebase/firestore";
import { deleteDoc, getDocs, setDoc, updateDoc } from "@/lib/store";
import { deleteObject, ref, uploadBytes } from "firebase/storage";
import { deleteHealthFile } from "@/lib/bodycomp";
import { compressImage } from "@/lib/image";
import {
  auth, createPortal, DEFAULT_REMINDERS, importDietPlan, profileDoc, remindersDoc, row, rows, storage, table, type DietPlan, type Entitlements, type Profile, type Reminders,
} from "@/lib/firebase";
import { fmtLiters, fmtNum } from "@/lib/time";
import { goalsValid } from "@/lib/profileDefaults";
import { grantAiConsent, markAiConsentRequired, resetAiConsentSession, revokeAiConsent, useAiConsent, useAiConsentOn } from "@/lib/useAiConsent";
import { PRO_OPEN, proStatus, proStatusLine } from "@/lib/pro";

type DietProps = { allowed: boolean; plan: DietPlan | null; onOpen: () => void; onChanged: () => void };

export default function Settings({ profile, ent, onPro, onSaved, diet, onBack }: {
  profile: Profile; ent: Entitlements; onPro: () => void; onSaved: () => void; diet: DietProps; onBack: () => void;
}) {
  const [p, setP] = useState(profile);
  const [r, setR] = useState<Reminders | null>(null);
  const [push, setPush] = useState<PushState>("off");
  const [msg, setMsg] = useState("");
  const [remErr, setRemErr] = useState("");
  const [leaving, setLeaving] = useState(false);
  const [about, setAbout] = useState(false);
  const closeAbout = useCallback(() => setAbout(false), []);
  const suggestion = suggestedGoal(p);

  useEffect(() => {
    getDoc(remindersDoc(profile.id)).then((snap) => setR({ ...DEFAULT_REMINDERS, ...snap.data(), user_id: profile.id }))
      .catch(() => setRemErr("Não foi possível carregar os lembretes."));
    pushState().then(setPush).catch(() => setPush("unsupported"));
  }, [profile.id]);

  const num = (v: string) => (v === "" ? null : Number(v.replace(",", ".")));

  async function saveProfile() {
    if (!goalsValid(p as unknown as Record<string, unknown>)) {
      setMsg("Informe metas maiores que zero.");
      setP({ ...p, kcal_goal: profile.kcal_goal, water_goal_ml: profile.water_goal_ml, sleep_goal_min: profile.sleep_goal_min });
      return;
    }
    // Só as metas: peso, foto, nome etc. são gravados em outras telas e a cópia local pode estar velha.
    try {
      await updateDoc(profileDoc(p.id), { kcal_goal: p.kcal_goal, water_goal_ml: p.water_goal_ml, sleep_goal_min: p.sleep_goal_min });
      setMsg("Salvo.");
      onSaved();
    } catch {
      setMsg("Confira os valores e tente de novo.");
    }
  }

  async function saveReminders(next: Reminders) {
    const prev = r;
    setR(next);
    // Só as preferências: os campos last_* são do servidor (send-reminders).
    const prefs = Object.fromEntries(Object.keys(DEFAULT_REMINDERS).map((k) => [k, next[k as keyof Reminders]]));
    try {
      await setDoc(remindersDoc(next.user_id), prefs, { merge: true });
      setRemErr("");
    } catch {
      setR(prev);
      setRemErr("Não foi possível salvar o lembrete.");
    }
  }

  async function togglePush() {
    setMsg("");
    try {
      if (push === "on") await disablePush();
      else await enablePush();
      setPush(await pushState());
    } catch (e) {
      setMsg((e as Error).message);
    }
  }

  return (
    <main className="screen settings">
      <header className="screen-head">
        <button className="link back" onClick={onBack}>‹ Perfil</button>
        <p className="eyebrow">{p.name || "Você"}</p>
        <h1 className="day-title">Ajustes</h1>
      </header>

      <section className="group">
        <h2 className="section-title">Metas</h2>
        <div className="row three">
          <label className="field"><span>Calorias</span>
            <input inputMode="numeric" value={p.kcal_goal} onChange={(e) => setP({ ...p, kcal_goal: Number(e.target.value) || 0 })} /></label>
          <label className="field"><span>Água (ml)</span>
            <input inputMode="numeric" value={p.water_goal_ml} onChange={(e) => setP({ ...p, water_goal_ml: Number(e.target.value) || 0 })} /></label>
          <label className="field"><span>Sono (h)</span>
            <input inputMode="decimal" value={p.sleep_goal_min / 60} onChange={(e) => setP({ ...p, sleep_goal_min: Math.round((num(e.target.value) ?? 8) * 60) })} /></label>
        </div>
        {suggestion && suggestion !== p.kcal_goal && (
          <button className="link" onClick={() => setP({ ...p, kcal_goal: suggestion })}>
            Usar meta sugerida para manutenção: {fmtNum(suggestion)} kcal
          </button>
        )}
        <button className="btn primary" onClick={saveProfile}>Salvar</button>
        {msg && <p className="note">{msg}</p>}
      </section>

      <RecipesSection profile={p} />

      <ProSection ent={ent} tz={p.timezone} onPro={onPro} />

      <DietSection {...diet} profile={p} onProfile={onSaved} onGoals={async (goals) => {
        const next = { ...p, ...goals };
        setP(next);
        await updateDoc(profileDoc(next.id), { kcal_goal: next.kcal_goal, water_goal_ml: next.water_goal_ml }).then(onSaved, () => setMsg("Confira os valores e tente de novo."));
      }} />

      <AiSection profile={p} onSaved={onSaved} />

      <section className="group">
        <h2 className="section-title">Notificações</h2>
        {push === "needs-install" && (
          <div className="install-hint">
            <p>No iPhone, as notificações só funcionam com o Yune instalado na tela de início:</p>
            <ol>
              <li>Abra no <b>Safari</b> e toque em <b>Compartilhar</b> <span aria-hidden>⎋</span></li>
              <li>Escolha <b>Adicionar à Tela de Início</b></li>
              <li>Abra o Yune pelo ícone e volte aqui</li>
            </ol>
          </div>
        )}
        {push === "unsupported" && <p className="note">Este navegador não suporta notificações push.</p>}
        {push === "denied" && (
          <p className="note err">Notificações bloqueadas. Libere em {isIOS() ? "Ajustes › Notificações › Yune" : "configurações do site no navegador"}.</p>
        )}
        {(push === "on" || push === "off") && (
          <Toggle label="Receber notificações neste aparelho" on={push === "on"} onChange={togglePush} />
        )}

        {remErr && <p className="note err">{remErr}</p>}
        {r && (
          <div className="reminders">
            <Toggle label="Lembrar de beber água" on={r.water_enabled} onChange={(v) => saveReminders({ ...r, water_enabled: v })} />
            {r.water_enabled && (
              <div className="row three">
                <label className="field"><span>A cada (min)</span>
                  <select value={r.water_every_min} onChange={(e) => saveReminders({ ...r, water_every_min: Number(e.target.value) })}>
                    {[60, 90, 120, 180].map((m) => <option key={m} value={m}>{m}</option>)}
                  </select></label>
                <label className="field"><span>Das</span>
                  <input type="time" value={r.water_start.slice(0, 5)} onChange={(e) => saveReminders({ ...r, water_start: e.target.value })} /></label>
                <label className="field"><span>Até</span>
                  <input type="time" value={r.water_end.slice(0, 5)} onChange={(e) => saveReminders({ ...r, water_end: e.target.value })} /></label>
              </div>
            )}
            <Toggle label="Resumo do dia" on={r.summary_enabled} onChange={(v) => saveReminders({ ...r, summary_enabled: v })} />
            {r.summary_enabled && (
              <label className="field"><span>Horário do resumo</span>
                <input type="time" value={r.summary_time.slice(0, 5)} onChange={(e) => saveReminders({ ...r, summary_time: e.target.value })} /></label>
            )}
            <Toggle label="Perguntar sobre lanches" on={r.gap_enabled} onChange={(v) => saveReminders({ ...r, gap_enabled: v })} />
            <p className="note">Se passar 4 horas sem nada registrado, o Yune pergunta. No máximo duas vezes por dia.</p>
            <Toggle label="Hora de dormir" on={r.bedtime_enabled} onChange={(v) => saveReminders({ ...r, bedtime_enabled: v })} />
            {r.bedtime_enabled && (
              <label className="field"><span>Lembrar às</span>
                <input type="time" value={r.bedtime_time.slice(0, 5)} onChange={(e) => saveReminders({ ...r, bedtime_time: e.target.value })} /></label>
            )}
            <Toggle label="Mostrar números nas notificações" on={r.push_details} onChange={(v) => saveReminders({ ...r, push_details: v })} />
            <p className="note">Desligado, a notificação não mostra calorias nem metas na tela bloqueada.</p>
          </div>
        )}
      </section>

      <ExportSection profile={p} />
      <AccountSection />

      <section className="group">
        <button className="btn ghost" disabled={leaving} onClick={async () => { setLeaving(true); try { await disablePushQuietly(); resetAiConsentSession(); await signOut(auth); } finally { setLeaving(false); } }}>
          {leaving ? "Saindo…" : "Sair"}
        </button>
        <button className="link" onClick={() => setAbout(true)}>Sobre o Yune</button>
        <p className="colophon">Yune · estimativas de calorias são aproximadas e não substituem orientação profissional.</p>
      </section>
      {about && <AboutSheet onClose={closeAbout} />}
    </main>
  );
}

function ProSection({ ent, tz, onPro }: { ent: Entitlements; tz: string; onPro: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const st = proStatus(ent);
  const line = proStatusLine(st, tz);

  async function manage() {
    setBusy(true);
    setErr("");
    const r = await createPortal();
    if (r.url) {
      location.href = r.url;
      return;
    }
    setErr(r.error || "Não foi possível abrir a assinatura agora.");
    setBusy(false);
  }

  return (
    <section className="group">
      <h2 className="section-title">Yune Pro</h2>
      {PRO_OPEN && <p className="note">Durante o beta, o Pro está liberado para todos.</p>}
      {line && <p className={st.status === "past_due" ? "note err" : "note"}>{line}</p>}
      {(st.status === "none" || st.status === "beta") && <button className="btn ghost" onClick={onPro}>Conhecer o Pro</button>}
      {ent.stripe && <button className="btn ghost" disabled={busy} onClick={manage}>{busy ? "Abrindo…" : "Gerenciar assinatura"}</button>}
      {err && <p className="note err">{err}</p>}
    </section>
  );
}

function ExportSection({ profile }: { profile: Profile }) {
  const [busy, setBusy] = useState<"xlsx" | "pdf" | "zip" | null>(null);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [body, setBody] = useState(false);
  const [prog, setProg] = useState<[number, number]>([0, 0]);

  async function run(kind: "xlsx" | "pdf") {
    setBusy(kind);
    setErr("");
    setNote("");
    try {
      // Carregado só aqui: o código de exportação fica fora do pacote principal.
      const { downloadPdf, downloadXlsx, exportFileName, exportTables, loadExportData } = await import("@/lib/export");
      const data = await loadExportData();
      const tables = exportTables(data, profile.timezone);
      const name = exportFileName(new Date(), profile.timezone);
      if (kind === "xlsx") await downloadXlsx(tables, name);
      else await downloadPdf(tables, data.profile, name);
    } catch (e) {
      console.error("export", e);
      setErr("Não foi possível exportar agora. Tente de novo.");
    } finally {
      setBusy(null);
    }
  }

  async function runZip() {
    setBusy("zip");
    setErr("");
    setNote("");
    setProg([0, 0]);
    try {
      const { downloadAll } = await import("@/lib/fullExport");
      const { missing } = await downloadAll({ includeBody: body, tz: profile.timezone, onProgress: (d, t) => setProg([d, t]) });
      if (missing > 0) setNote(`Pronto. ${missing} arquivo(s) não puderam ser baixados; veja arquivos_faltando em dados.json.`);
    } catch (e) {
      console.error("fullExport", e);
      setErr("Não foi possível baixar agora. Tente de novo.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="group">
      <h2 className="section-title">Seus dados</h2>
      <p className="note">Baixe tudo o que você registrou. A planilha e o PDF trazem os registros; o arquivo .zip traz também as fotos e documentos originais.</p>
      <div className="row">
        <button className="btn ghost" disabled={!!busy} onClick={() => run("xlsx")}>{busy === "xlsx" ? "Gerando…" : "Planilha (Excel)"}</button>
        <button className="btn ghost" disabled={!!busy} onClick={() => run("pdf")}>{busy === "pdf" ? "Gerando…" : "PDF"}</button>
      </div>
      <Toggle label="Incluir fotos do corpo" on={body} onChange={setBody} />
      <button className="btn ghost" disabled={!!busy} onClick={runZip}>{busy === "zip" ? (prog[1] ? `Baixando arquivos ${prog[0]}/${prog[1]}…` : "Preparando…") : "Baixar tudo (.zip)"}</button>
      {note && <p className="note">{note}</p>}
      {err && <p className="note err">{err}</p>}
    </section>
  );
}

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v)));

/** Arquivo escolhido → tipo aceito pelas regras do Storage (o iPhone às vezes não informa o tipo). */
function fileType(f: File) {
  const ext = f.name.toLowerCase().split(".").pop() ?? "";
  if (f.type === "application/pdf" || ext === "pdf") return { type: "application/pdf", ext: "pdf" };
  if (f.type === DOCX || ext === "docx") return { type: DOCX, ext: "docx" };
  if (f.type.startsWith("text/") || ext === "txt") return { type: "text/plain", ext: "txt" };
  if (f.type.startsWith("image/") || /^(jpe?g|png|webp|heic|heif)$/.test(ext)) return { type: "image/jpeg", ext: "jpg" };
  return null;
}

function DietSection({ allowed, plan, onOpen, onChanged, profile, onGoals, onProfile }: DietProps & {
  profile: Profile;
  onProfile: () => void;
  onGoals: (g: Pick<Profile, "kcal_goal" | "water_goal_ml">) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [paste, setPaste] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const consent = useAiConsent(profile, onProfile);

  if (!allowed && !plan) {
    return (
      <section className="group">
        <h2 className="section-title">Dieta <span className="pro-badge">Pro</span></h2>
        <p className="note">Envie a dieta do seu nutricionista ou médico: o Yune ajusta as metas, mostra as opções de cada refeição e avisa quando algo foge do combinado.</p>
      </section>
    );
  }

  async function run(body: Parameters<typeof importDietPlan>[0], retry: () => void, uploaded?: string) {
    const res = await importDietPlan(body);
    if (res.error || res.consent) {
      if (uploaded) await deleteObject(ref(storage, uploaded)).catch(() => {});
      if (res.consent === "required") {
        markAiConsentRequired(profile.id);
        consent.ask(retry);
        return;
      }
      setMsg({ kind: "err", text: res.error ?? "Não foi possível ler a dieta agora." });
      return;
    }
    setPaste(null);
    setMsg({ kind: "ok", text: "Dieta pronta." });
    onChanged();
  }

  async function onFile(f?: File) {
    if (!f) return;
    setMsg(null);
    if (/\.doc$/i.test(f.name)) return setMsg({ kind: "err", text: "Arquivo .doc antigo: salve como PDF ou .docx e envie de novo." });
    const kind = fileType(f);
    if (!kind) return setMsg({ kind: "err", text: "Use PDF, Word (.docx), texto ou foto." });
    consent.ask(() => send(f, kind));
  }

  async function send(f: File, kind: NonNullable<ReturnType<typeof fileType>>) {
    setMsg(null);
    setBusy(true);
    try {
      // Foto: reduz mantendo o texto legível.
      const blob = kind.ext === "jpg" ? (await compressImage(f, 2400, 0.9)).blob : f;
      if (blob.size > 10 * 1024 * 1024) throw new Error("Arquivo grande demais (máx. 10 MB).");
      const path = `diet-plans/${profile.id}/${crypto.randomUUID()}.${kind.ext}`;
      await uploadBytes(ref(storage, path), blob, { contentType: kind.type });
      await run({ path, name: f.name }, () => send(f, kind), path);
    } catch (e) {
      setMsg({ kind: "err", text: (e as Error).message || "Não foi possível enviar." });
    } finally {
      setBusy(false);
    }
  }

  async function fromText() {
    setBusy(true);
    setMsg(null);
    await run({ text: paste ?? "" }, fromText);
    setBusy(false);
  }

  async function remove() {
    try {
      for (const x of rows<DietPlan>(await getDocs(table("diet_plans")))) {
        if (x.file_path) await deleteHealthFile(x.file_path);
        await deleteDoc(row("diet_plans", x.id));
      }
      setConfirm(false);
      setMsg(null);
      onChanged();
    } catch {
      setMsg({ kind: "err", text: "Não foi possível apagar a dieta. Tente de novo." });
    }
  }

  const t = plan?.targets;
  const goals = allowed && t && {
    kcal_goal: t.kcal != null ? clamp(t.kcal, 800, 6000) : profile.kcal_goal,
    water_goal_ml: t.water_ml != null ? clamp(t.water_ml, 250, 8000) : profile.water_goal_ml,
  };
  const goalsDiffer = goals && (goals.kcal_goal !== profile.kcal_goal || goals.water_goal_ml !== profile.water_goal_ml);

  // Sem Pro o plano continua aqui, só para ler (apagar é dado da pessoa).
  if (!allowed) {
    return (
      <section className="group">
        <h2 className="section-title">Dieta <span className="pro-badge">Pro</span></h2>
        <button className="diet-card" onClick={onOpen}>
          <b>{plan!.title}</b>
          <small>{[plan!.prescriber, plan!.file_name].filter(Boolean).join(" · ") || "Ver dieta"}</small>
        </button>
        <p className="note">Seu plano continua aqui. Para enviar uma nova dieta, assine o Pro.</p>
        {confirm ? (
          <div className="row">
            <p className="note">Apaga a dieta e o arquivo enviado.</p>
            <button className="btn ghost" onClick={() => setConfirm(false)}>Manter</button>
            <button className="btn danger" onClick={remove}>Apagar dieta</button>
          </div>
        ) : (
          <button className="link" onClick={() => setConfirm(true)}>Remover dieta</button>
        )}
        {msg && <p className={`note ${msg.kind}`}>{msg.text}</p>}
      </section>
    );
  }

  return (
    <section className="group">
      <h2 className="section-title">Dieta <span className="pro-badge">Pro</span></h2>
      <input ref={input} type="file" hidden accept=".pdf,.docx,.txt,application/pdf,text/plain,image/*,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} />

      {plan ? (
        <>
          <button className="diet-card" onClick={onOpen}>
            <b>{plan.title}</b>
            <small>{[plan.prescriber, plan.file_name].filter(Boolean).join(" · ") || "Ver dieta"}</small>
          </button>
          {goals && goalsDiffer && (
            <button className="btn ghost" disabled={busy} onClick={() => onGoals(goals)}>
              Usar metas da dieta: {fmtNum(goals.kcal_goal)} kcal · {fmtLiters(goals.water_goal_ml)} L
            </button>
          )}
        </>
      ) : (
        <p className="note">Envie a dieta que você recebeu (PDF, Word, texto ou foto). O Yune organiza as refeições, ajusta as metas e avisa quando algo foge do combinado.</p>
      )}

      {busy ? (
        <p className="thinking"><span className="pulse">Lendo a dieta… pode levar um minuto</span></p>
      ) : paste !== null ? (
        <>
          <label className="field"><span>Texto da dieta</span>
            <textarea rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Cole aqui a dieta como recebeu" /></label>
          <div className="row">
            <button className="btn ghost" onClick={() => setPaste(null)}>Cancelar</button>
            <button className="btn primary" disabled={paste.trim().length < 20} onClick={() => consent.ask(fromText)}>Ler dieta</button>
          </div>
        </>
      ) : (
        <div className="row">
          <button className="btn ghost" onClick={() => input.current?.click()}>{plan ? "Trocar arquivo" : "Enviar arquivo"}</button>
          <button className="btn ghost" onClick={() => setPaste("")}>Colar texto</button>
        </div>
      )}
      {plan && <p className="note">A dieta nova substitui a atual, que é apagada.</p>}

      {plan && !busy && (confirm ? (
        <div className="row">
          <p className="note">Apaga a dieta e o arquivo enviado.</p>
          <button className="btn ghost" onClick={() => setConfirm(false)}>Manter</button>
          <button className="btn danger" onClick={remove}>Apagar dieta</button>
        </div>
      ) : (
        <button className="link" onClick={() => setConfirm(true)}>Remover dieta</button>
      ))}
      {msg && <p className={`note ${msg.kind}`}>{msg.text}</p>}
      {consent.sheet}
    </section>
  );
}

function AiSection({ profile, onSaved }: { profile: Profile; onSaved: () => void }) {
  const on = useAiConsentOn(profile);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function change(v: boolean) {
    setErr("");
    setBusy(true);
    try {
      await (v ? grantAiConsent(profile.id) : revokeAiConsent(profile.id));
      onSaved();
    } catch {
      setErr("Não foi possível salvar agora. Tente de novo.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="group">
      <h2 className="section-title">Leitura por IA</h2>
      <Toggle label="Permitir que a IA leia o que eu enviar" on={on} disabled={busy} onChange={change} />
      <p className="note">Textos, fotos de pratos e rótulos, dietas e exames vão para a Anthropic (EUA) só quando você envia.</p>
      {err && <p className="note err">{err}</p>}
    </section>
  );
}

function Toggle({ label, on, onChange, disabled }: { label: string; on: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="toggle">
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden />
    </label>
  );
}
