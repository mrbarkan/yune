/** O período não carregou: diz isso em vez de mostrar zeros, com o botão para tentar de novo. */
export function LoadFailed({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <section className="load-failed" role="alert">
      <p className="empty">{text}</p>
      <p className="note">Seus registros estão guardados. Confira a conexão.</p>
      <button className="btn ghost" onClick={onRetry}>Tentar de novo</button>
    </section>
  );
}
