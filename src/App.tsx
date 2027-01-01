import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { onIdTokenChanged, signOut, type User } from "firebase/auth";
import { auth } from "@/lib/firebase";
import { useProfile } from "@/lib/data";
import { useDietPlan } from "@/lib/diet";
import { canUse, stripeActive, useEntitlements } from "@/lib/pro";
import { dayFromId, parseDeepLink, withoutDeepLink, type DeepLink } from "@/lib/deepLink";
import { parseProReturn, withoutProParam } from "@/lib/proReturn";
import { closeInReview } from "@/lib/quickLog";
import { shouldRefresh } from "@/lib/refresh";
import type { PendingReview } from "@/lib/review";
import { dayId, startOfDay } from "@/lib/time";
import Auth from "@/screens/Auth";
import Today, { type EditTarget } from "@/screens/Today";
import Week from "@/screens/Week";
import Profile from "@/screens/Profile";
import { PrivateImage } from "@/components/PrivateImage";
import { FoodSheet } from "@/sheets/FoodSheet";
import { MoveSheet } from "@/sheets/MoveSheet";
import { WaterSheet } from "@/sheets/WaterSheet";
import { SleepSheet } from "@/sheets/SleepSheet";
import { DietSheet } from "@/sheets/DietSheet";
import { ProSheet } from "@/sheets/ProSheet";
import { SnackSheet } from "@/sheets/SnackSheet";
import { CloseDaySheet } from "@/sheets/CloseDaySheet";

type Tab = "today" | "week" | "profile";
type SheetKind = "menu" | "food" | "move" | "water" | "sleep" | "diet" | "pro" | "snack" | "review" | null;

export default function App() {
  // Envolto num objeto: depois de confirmar o e-mail o Firebase devolve o mesmo User, só com token novo.
  const [state, setState] = useState<{ user: User | null }>();

  useEffect(() => onIdTokenChanged(auth, (user) => setState({ user })), []);

  if (!state) return <div className="boot" />;
  const { user } = state;
  // Só entra quem confirmou o e-mail (as regras do Firestore exigem o mesmo).
  if (!user || !user.emailVerified) return <Auth user={user} />;
  return <Shell userId={user.uid} />;
}

function Shell({ userId }: { userId: string }) {
  const { profile, reload, error: profileError } = useProfile(userId);
  const [retrying, setRetrying] = useState(false);
  const [tab, setTabState] = useState<Tab>("today");
  // Dia visto em Hoje. Trocar de aba volta para hoje (como antes, quando ficava dentro de Today).
  const [day, setDay] = useState(() => startOfDay(new Date()));
  const setTab = (t: Tab) => {
    setTabState(t);
    setDay(startOfDay(new Date()));
  };
  // Registro novo aberto pelo + nasce no dia visto em Hoje; nas outras abas, agora.
  const newDay = tab === "today" ? day : undefined;
  const [sheet, setSheet] = useState<SheetKind>(null);
  const [edit, setEdit] = useState<EditTarget | null>(null);
  // Lanche (de/até) ou dia a fechar, vindos do link, da notificação ou de Hoje.
  const [link, setLink] = useState<DeepLink>(null);
  // "Outro…" do lanche e de Fechar o dia: a folha de comida nasce nesse horário.
  const [foodAt, setFoodAt] = useState<Date>();
  // "Outro…" de Fechar o dia: a pergunta que a refeição salva responde.
  const [pending, setPending] = useState<PendingReview | null>(null);
  const [version, setVersion] = useState(0);
  const lastLoad = useRef(Date.now());
  const bump = useCallback(() => {
    // O dia virou com o app aberto em "hoje": segue para o novo hoje, senão os registros cairiam em ontem.
    const was = startOfDay(new Date(lastLoad.current)).getTime();
    const today = startOfDay(new Date());
    setDay((d) => (d.getTime() === was && was !== today.getTime() ? today : d));
    lastLoad.current = Date.now();
    setVersion((v) => v + 1);
  }, []);
  const openLink = useCallback((l: DeepLink) => {
    if (!l) return;
    setEdit(null);
    setFoodAt(undefined);
    setPending(null);
    setLink(l);
    setSheet(l.kind);
  }, []);
  // Notificação tocada com um registro em andamento: abre só depois que essa folha fechar (o prato não se perde).
  const held = useRef<DeepLink>(null);
  const inForm = useRef(false);
  inForm.current = !!edit || sheet === "food" || sheet === "move" || sheet === "water" || sheet === "sleep";
  const close = useCallback(() => {
    setSheet(null);
    setEdit(null);
    setLink(null);
    setFoodAt(undefined);
    setPending(null);
    const next = held.current;
    held.current = null;
    openLink(next);
  }, [openLink]);
  const reviewDay = useMemo(() => (link?.kind === "review" ? dayFromId(link.day) : null), [link]);

  // Link na URL ao abrir o app, ou notificação tocada com o app já aberto (o service worker manda a URL).
  useEffect(() => {
    const fromUrl = parseDeepLink(location.search);
    if (fromUrl) {
      openLink(fromUrl);
      history.replaceState(null, "", withoutDeepLink(location.href));
    }
    const sw = navigator.serviceWorker;
    if (!sw) return;
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type !== "deeplink" || typeof e.data.url !== "string") return;
      try {
        const next = parseDeepLink(new URL(e.data.url, location.origin).search);
        if (next && inForm.current) held.current = next;
        else openLink(next);
      } catch {
        // URL inválida: ignora.
      }
    };
    sw.addEventListener("message", onMessage);
    sw.startMessages?.();
    return () => sw.removeEventListener("message", onMessage);
  }, [openLink]);
  const saved = useCallback(() => {
    bump();
    close();
  }, [bump, close]);
  const savedFood = useCallback((eatenAt?: string) => {
    // A refeição já está salva: se fechar a pergunta falhar, ela só volta em Fechar o dia.
    if (pending && eatenAt) closeInReview(pending.day, ...pending.keys(eatenAt)).catch(() => {});
    saved();
  }, [pending, saved]);

  const ent = useEntitlements(userId);
  const dietAllowed = canUse(ent, "diet");
  // Volta do Checkout: ok = espera o servidor liberar; cancel = só limpa a URL.
  const [proReturn, setProReturn] = useState(() => parseProReturn(location.search));
  const proLive = stripeActive(ent);
  useEffect(() => {
    if (proReturn === "cancel" || (proReturn === "ok" && proLive)) {
      history.replaceState(null, "", withoutProParam(location.href));
      setProReturn(null);
    }
  }, [proReturn, proLive]);
  const plan = useDietPlan(version);

  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && shouldRefresh(lastLoad.current, Date.now()) && bump();
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [bump]);

  if (!profile) {
    if (!profileError) return <div className="boot" />;
    return (
      <main className="auth">
        <p className="note err">{profileError}</p>
        <button className="btn primary" disabled={retrying} onClick={async () => { setRetrying(true); try { await reload(); } finally { setRetrying(false); } }}>
          {retrying ? "…" : "Tentar de novo"}
        </button>
        <nav className="auth-switch"><button onClick={() => signOut(auth)}>Sair</button></nav>
      </main>
    );
  }

  return (
    <div className="app">
      {proReturn === "ok" && <p className="note ok pro-return" role="status">Assinatura recebida. O Pro libera em instantes.</p>}
      {tab === "today" && <Today profile={profile} day={day} onDay={setDay} version={version} onChange={bump} plan={plan} dietOn={dietAllowed} onOpenDiet={() => setSheet("diet")}
        onEdit={setEdit} onCloseDay={(d) => openLink({ kind: "review", day: dayId(d) })} />}
      {tab === "week" && <Week profile={profile} version={version} onRetry={bump} />}
      {tab === "profile" && (
        <Profile profile={profile} ent={ent} version={version} onSaved={() => { reload(); bump(); }} onPro={() => setSheet("pro")}
          diet={{ allowed: dietAllowed, plan, onOpen: () => setSheet("diet"), onChanged: bump }} />
      )}

      <nav className="tabbar" aria-label="Navegação">
        <button className={tab === "today" ? "on" : ""} onClick={() => setTab("today")}>Hoje</button>
        <button className="fab" aria-label="Registrar" onClick={() => setSheet(sheet === "menu" ? null : "menu")}>
          <span className={sheet === "menu" ? "plus open" : "plus"} />
        </button>
        <button className={tab === "week" ? "on" : ""} onClick={() => setTab("week")}>Semana</button>
        <button className={tab === "profile" ? "on avatar-tab" : "avatar-tab"} onClick={() => setTab("profile")} aria-label="Perfil">
          <span className="avatar mini" aria-hidden>
            {profile.photo_path ? <PrivateImage path={profile.photo_path} alt="" /> : <span>{(profile.name || "?").trim().charAt(0).toUpperCase()}</span>}
          </span>
        </button>
      </nav>

      {sheet === "menu" && (
        <div className="quick" onClick={close}>
          <div className="quick-grid" onClick={(e) => e.stopPropagation()}>
            {([
              ["food", "Comida", "o que comi"],
              ["move", "Movimento", "o que fiz"],
              ["water", "Água", "um copo"],
              ["sleep", "Sono", "dormir · acordar"],
            ] as const).map(([k, label, hint], i) => (
              <button key={k} className={`quick-item ${k}`} style={{ animationDelay: `${i * 35}ms` }} onClick={() => { setFoodAt(undefined); setPending(null); setSheet(k); }}>
                <i />
                <b>{label}</b>
                <small>{hint}</small>
              </button>
            ))}
          </div>
        </div>
      )}
      {sheet === "food" && <FoodSheet profile={profile} plan={plan} dietOn={dietAllowed} day={newDay} initialAt={foodAt} onClose={close} onSaved={savedFood} onProfile={reload} />}
      {sheet === "move" && <MoveSheet profile={profile} day={newDay} onClose={close} onSaved={saved} />}
      {sheet === "water" && <WaterSheet profile={profile} day={newDay} onClose={close} onSaved={bump} onProfile={reload} />}
      {sheet === "sleep" && <SleepSheet day={newDay} onClose={close} onSaved={saved} />}
      {edit?.kind === "food" && <FoodSheet profile={profile} plan={plan} dietOn={dietAllowed} meal={edit.rec} onClose={close} onSaved={saved} onProfile={reload} />}
      {edit?.kind === "move" && <MoveSheet profile={profile} activity={edit.rec} onClose={close} onSaved={saved} />}
      {edit?.kind === "water" && <WaterSheet profile={profile} water={edit.rec} onClose={close} onSaved={saved} onProfile={reload} />}
      {edit?.kind === "sleep" && <SleepSheet sleep={edit.rec} onClose={close} onSaved={saved} />}
      {sheet === "pro" && <ProSheet onClose={close} />}
      {sheet === "diet" && plan && <DietSheet plan={plan} onClose={close} />}
      {/* key no link, nunca em version: o bump depois de um registro não pode remontar a folha (o Desfazer some). */}
      {sheet === "snack" && link?.kind === "snack" && (
        <SnackSheet key={link.from + link.to} from={link.from} to={link.to} onClose={close} onLogged={bump}
          onOther={(at) => { setLink(null); setFoodAt(at); setSheet("food"); }} />
      )}
      {sheet === "review" && reviewDay && (
        <CloseDaySheet key={dayId(reviewDay)} profile={profile} day={reviewDay} onClose={close} onLogged={bump}
          onOther={(at, review) => { setLink(null); setFoodAt(at); setPending(review); setSheet("food"); }} />
      )}
    </div>
  );
}
