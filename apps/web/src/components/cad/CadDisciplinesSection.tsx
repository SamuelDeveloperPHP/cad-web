import { useCallback, useEffect, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { api, type ApiDiscipline, type ApiProject, type ApiUser, type DisciplineInput } from "../../services/apiClient";

type CadDisciplinesSectionProps = Readonly<{
  project: ApiProject;
  // Camadas do desenho aberto, oferecidas para montar a lista de uma disciplina.
  drawingLayers: ReadonlyArray<string>;
  onError(message: string): void;
  onNotice(message: string): void;
}>;

type Draft = DisciplineInput & Readonly<{ id: string | null; layerText: string }>;

const EMPTY_DRAFT: Draft = { id: null, name: "", layers: [], userIds: [], layerText: "" };
const splitLayers = (text: string): string[] => [...new Set(text.split(/[,;\n]/).map((part) => part.trim()).filter((part) => part !== ""))];

/**
 * Permissões por disciplina: cada disciplina tem camadas (com "*") e quem pode alterá-las. Camadas fora de qualquer
 * disciplina são livres; dono e mantenedor alteram tudo. Quem não gerencia vê a lista.
 */
export function CadDisciplinesSection({ project, drawingLayers, onError, onNotice }: CadDisciplinesSectionProps) {
  const canManage = project.permissions.includes("discipline:manage");
  const [disciplines, setDisciplines] = useState<ApiDiscipline[]>([]);
  const [users, setUsers] = useState<ApiUser[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [list, people] = await Promise.all([api.listDisciplines(project.id), api.listUsers()]);
      setDisciplines(list.disciplines);
      setUsers(people.users);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    }
  }, [project.id, onError]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (action: () => Promise<string>): Promise<void> => {
    setBusy(true);
    try {
      onNotice(await action());
      await reload();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Erro inesperado.");
    } finally {
      setBusy(false);
    }
  };

  const save = (current: Draft): void => {
    void run(async () => {
      const input = { name: current.name.trim(), layers: splitLayers(current.layerText), userIds: current.userIds };

      if (current.id === null) {
        await api.createDiscipline(project.id, input);
      } else {
        await api.updateDiscipline(project.id, current.id, input);
      }

      setDraft(null);
      return `Disciplina "${input.name}" salva.`;
    });
  };

  const email = (id: string): string => users.find((user) => user.id === id)?.email ?? "—";
  const suggestions = draft === null ? [] : drawingLayers.filter((layer) => !splitLayers(draft.layerText).includes(layer));

  return (
    <section className="cad-cloud-section" data-testid="disciplines-section">
      <div className="cad-cloud-section-head">
        <h3>Disciplinas</h3>
        {canManage && draft === null && (
          <button type="button" className="cad-cloud-ghost" onClick={() => setDraft(EMPTY_DRAFT)}>
            Nova disciplina
          </button>
        )}
      </div>
      <p className="cad-cloud-empty" style={{ textAlign: "left" }}>
        Só os responsáveis (e o dono e os mantenedores) alteram as camadas de uma disciplina; os demais as veem.
      </p>

      <div className="cad-cloud-list">
        {disciplines.map((discipline) => (
          <div key={discipline.id} className="cad-team-row">
            <span className="cad-team-email" title={discipline.userIds.map(email).join(", ")}>
              <b>{discipline.name}</b> · {discipline.layers.join(", ")}
              <br />
              <small>{discipline.userIds.length === 0 ? "Sem responsáveis" : discipline.userIds.map(email).join(", ")}</small>
            </span>
            {canManage && (
              <>
                <button
                  type="button"
                  className="cad-cloud-ghost"
                  disabled={busy}
                  aria-label={`Editar a disciplina ${discipline.name}`}
                  title="Editar"
                  onClick={() => setDraft({ ...discipline, layerText: discipline.layers.join(", ") })}
                >
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  className="cad-cloud-ghost"
                  disabled={busy}
                  aria-label={`Excluir a disciplina ${discipline.name}`}
                  title="Excluir"
                  onClick={() => {
                    if (window.confirm(`Excluir a disciplina "${discipline.name}"? As camadas dela voltam a ser livres.`)) {
                      void run(async () => {
                        await api.deleteDiscipline(project.id, discipline.id);
                        return `Disciplina "${discipline.name}" excluída.`;
                      });
                    }
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </>
            )}
          </div>
        ))}
        {disciplines.length === 0 && <p className="cad-cloud-empty">Nenhuma disciplina: todos os editores alteram todas as camadas.</p>}
      </div>

      {draft !== null && (
        <form
          className="cad-cloud-form"
          onSubmit={(event) => {
            event.preventDefault();
            save(draft);
          }}
        >
          <input
            className="cad-cloud-input"
            aria-label="Nome da disciplina"
            placeholder="Nome (ex.: Elétrica)"
            value={draft.name}
            maxLength={60}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
          <input
            className="cad-cloud-input"
            aria-label="Camadas da disciplina"
            placeholder="Camadas separadas por vírgula; * vale qualquer trecho (ex.: ELE-*)"
            value={draft.layerText}
            onChange={(event) => setDraft({ ...draft, layerText: event.target.value })}
          />
          {suggestions.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
              {suggestions.map((layer) => (
                <button
                  key={layer}
                  type="button"
                  className="cad-cloud-ghost"
                  title="Incluir esta camada do desenho aberto"
                  onClick={() => setDraft({ ...draft, layerText: [...splitLayers(draft.layerText), layer].join(", ") })}
                >
                  + {layer}
                </button>
              ))}
            </div>
          )}
          <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
            <legend className="cad-cloud-empty">Responsáveis</legend>
            {users.map((user) => (
              <label key={user.id} className="cad-team-row">
                <input
                  type="checkbox"
                  checked={draft.userIds.includes(user.id)}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      userIds: event.target.checked ? [...draft.userIds, user.id] : draft.userIds.filter((id) => id !== user.id),
                    })
                  }
                />
                <span className="cad-team-email">{user.email}</span>
              </label>
            ))}
          </fieldset>
          <div className="cad-team-add">
            <button type="submit" className="cad-cloud-btn primary" disabled={busy || draft.name.trim() === "" || splitLayers(draft.layerText).length === 0}>
              Salvar disciplina
            </button>
            <button type="button" className="cad-cloud-ghost" onClick={() => setDraft(null)}>
              Cancelar
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
