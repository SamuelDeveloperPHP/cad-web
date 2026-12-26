import { useCallback, useEffect, useState } from "react";
import { Download, RefreshCw } from "lucide-react";
import { api, type ApiAuditEvent, type AuditFilters } from "../../services/apiClient";
import { AUDIT_ACTION_LABELS, AUDIT_SUBJECTS, auditActionLabel, auditDetailText } from "./cloudAudit";

type CadAuditSectionProps = Readonly<{
  // Sem projeto: auditoria da empresa (admin). Com projeto: só o histórico dele (dono ou admin).
  projectId?: string;
  title: string;
  onError(message: string): void;
  onNotice(message: string): void;
}>;

const PAGE = 25;

// "2026-01-31" (campo de data local) -> instante ISO do começo/fim daquele dia.
function dayBoundary(value: string, end: boolean): string | undefined {
  if (value === "") return undefined;
  const date = new Date(`${value}T${end ? "23:59:59.999" : "00:00:00.000"}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * Auditoria: quem fez o quê e quando. Somente leitura, com filtros (assunto, ação,
 * resultado, texto e período), paginação e exportação em CSV. Só carrega ao abrir.
 */
export function CadAuditSection({ projectId, title, onError, onNotice }: CadAuditSectionProps) {
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState("");
  const [action, setAction] = useState("");
  const [onlyFailures, setOnlyFailures] = useState(false);
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [events, setEvents] = useState<ApiAuditEvent[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);

  const filters = useCallback((): AuditFilters => {
    const result: AuditFilters = {};
    if (subject !== "") result.subject = subject;
    if (action !== "") result.action = action;
    if (onlyFailures) result.outcome = "failure";
    if (query.trim() !== "") result.q = query.trim();
    const start = dayBoundary(from, false);
    const end = dayBoundary(to, true);
    if (start) result.from = start;
    if (end) result.to = end;
    return result;
  }, [subject, action, onlyFailures, query, from, to]);

  const load = useCallback(
    async (more: boolean, nextCursor: string | null) => {
      setLoading(true);
      try {
        const page = await api.listAudit(filters(), {
          ...(projectId ? { projectId } : {}),
          ...(more ? { cursor: nextCursor } : {}),
          limit: PAGE,
        });
        setEvents((list) => (more ? [...list, ...page.events] : page.events));
        setCursor(page.nextCursor);
        if (page.total !== undefined) setTotal(page.total);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Erro inesperado.");
      } finally {
        setLoading(false);
      }
    },
    [filters, projectId, onError],
  );

  // Recarrega ao abrir e a cada mudança de filtro (o texto espera um instante de digitação).
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => void load(false, null), query === "" ? 0 : 300);
    return () => window.clearTimeout(timer);
  }, [open, load, query]);

  const exportCsv = async () => {
    try {
      const { blob, truncated } = await api.exportAuditCsv(filters(), projectId ? { projectId } : {});
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = projectId ? "auditoria-projeto.csv" : "auditoria.csv";
      link.click();
      URL.revokeObjectURL(url);
      onNotice(truncated ? "CSV exportado, mas cortado no limite de 50 mil linhas: filtre por período." : "CSV exportado.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    }
  };

  return (
    <section className="cad-cloud-section" data-testid={projectId ? "project-audit-section" : "audit-section"}>
      <div className="cad-cloud-section-head">
        <h3>{title}</h3>
        <button type="button" className="cad-cloud-ghost" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          {open ? "Ocultar" : "Mostrar"}
        </button>
      </div>
      {open && (
        <>
          <div className="cad-audit-filters">
            <select className="cad-cloud-input" aria-label="Assunto" value={subject} onChange={(event) => { setSubject(event.target.value); setAction(""); }}>
              {AUDIT_SUBJECTS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <select className="cad-cloud-input" aria-label="Ação" value={action} onChange={(event) => setAction(event.target.value)}>
              <option value="">Todas as ações</option>
              {Object.entries(AUDIT_ACTION_LABELS)
                .filter(([id]) => subject === "" || id.startsWith(`${subject}.`))
                .map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
            <input className="cad-cloud-input" aria-label="Buscar por usuário ou alvo" placeholder="Usuário ou alvo" value={query} onChange={(event) => setQuery(event.target.value)} />
            <label className="cad-audit-date">De <input type="date" className="cad-cloud-input" aria-label="Data inicial" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label className="cad-audit-date">Até <input type="date" className="cad-cloud-input" aria-label="Data final" value={to} onChange={(event) => setTo(event.target.value)} /></label>
            <label className="cad-audit-check"><input type="checkbox" checked={onlyFailures} onChange={(event) => setOnlyFailures(event.target.checked)} /> Só falhas</label>
            <button type="button" className="cad-cloud-btn" aria-label="Atualizar auditoria" title="Atualizar" disabled={loading} onClick={() => void load(false, null)}><RefreshCw size={14} /></button>
            <button type="button" className="cad-cloud-btn" aria-label="Exportar auditoria em CSV" title="Exportar CSV (com os filtros atuais)" onClick={() => void exportCsv()}><Download size={14} /> CSV</button>
          </div>

          <div className="cad-audit-count" aria-live="polite">
            {total !== null ? `${total} evento${total === 1 ? "" : "s"}` : ""}
            {loading ? " · carregando…" : ""}
          </div>

          <ul className="cad-audit-list">
            {events.length === 0 && !loading && <li className="cad-audit-empty">Nenhum evento com esses filtros.</li>}
            {events.map((event) => (
              <li key={event.id} className={event.outcome === "failure" ? "cad-audit-row failure" : "cad-audit-row"} data-testid="audit-row">
                <div className="cad-audit-main">
                  <b>{auditActionLabel(event.action)}</b>
                  {event.entityLabel !== null && <span className="cad-audit-target"> · {event.entityLabel}</span>}
                </div>
                <div className="cad-audit-meta">
                  {new Date(event.createdAt).toLocaleString("pt-BR")} · {event.actorEmail ?? "sistema"}
                  {event.ip !== null && ` · ${event.ip}`}
                </div>
                {auditDetailText(event) !== "" && <div className="cad-audit-detail">{auditDetailText(event)}</div>}
              </li>
            ))}
          </ul>

          {cursor !== null && (
            <button type="button" className="cad-cloud-btn" disabled={loading} onClick={() => void load(true, cursor)}>Carregar mais</button>
          )}
        </>
      )}
    </section>
  );
}
