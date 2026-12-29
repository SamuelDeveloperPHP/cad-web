import {
  entityBoundingBox,
  gridTableSize,
  reattachMultiLeader,
  setMultiLeaderText,
  type BlockExtent,
  type CadEntity,
  type GridTableEntity,
  type MultiLeaderEntity
} from "@cad-web/cad-core";
import {
  DIMENSION_ARROW_TYPES,
  worldRadiansToVisualDegrees,
  visualDegreesToWorldRadians,
  type DimensionArrowType,
  type MultiLeaderAttachment,
  type MultiLeaderFrame,
  type MultiLeaderLineType,
  type TextHorizontalAlign
} from "@cad-web/cad-geometry";
import type { ReactNode } from "react";
import { downloadGridTableCsv } from "../../services/surveyFiles";
import { workingLengthFormat } from "../../services/workingUnits";
import type { CadStore } from "../../state/useCadStore";
import { PropertyInput, PropertyRow, PropertyTextArea, selectStyle } from "./CadPropertyFields";

const ARROW_LABELS: Readonly<Record<DimensionArrowType, string>> = {
  tick: "Traço arquitetônico",
  arrow: "Seta cheia",
  open: "Seta aberta",
  dot: "Ponto",
  none: "Sem seta"
};

const ATTACHMENT_LABELS: ReadonlyArray<readonly [MultiLeaderAttachment, string]> = [
  [0, "Topo da 1ª linha"],
  [1, "Meio da 1ª linha"],
  [2, "Meio do texto"],
  [3, "Meio da última linha"],
  [4, "Base da última linha"],
  [5, "Base da última linha, sublinhado"],
  [6, "Base da 1ª linha, sublinhado"],
  [7, "Base da 1ª linha"],
  [8, "Sublinhado em todo o texto"]
];

function Choice<T extends string | number>({ label, value, options, locked, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  locked: boolean;
  onChange(next: T): void;
}) {
  return (
    <PropertyRow label={label}>
      <select
        value={String(value)}
        disabled={locked}
        style={selectStyle(locked)}
        aria-label={label}
        onChange={(event) => onChange((typeof value === "number" ? Number(event.target.value) : event.target.value) as T)}
      >
        {options.map(([id, text]) => <option key={String(id)} value={String(id)}>{text}</option>)}
      </select>
    </PropertyRow>
  );
}

const readOnlyRow = (label: string, value: ReactNode) => (
  <PropertyRow label={label}>
    <PropertyInput value={typeof value === "string" || typeof value === "number" ? value : ""} readOnly />
  </PropertyRow>
);

// A caixa de um bloco do desenho, para o ponto de ligação do conteúdo em bloco.
function blockExtentOf(cad: CadStore): BlockExtent {
  return (reference) => {
    const box = entityBoundingBox(reference, cad.document.blocks, cad.document);

    return box === null ? null : { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY };
  };
}

/** Propriedades da chamada múltipla: texto, aparência, ligação nos dois lados e as linhas de chamada. */
export function MultiLeaderProperties({ cad, entity, locked, onUpdate }: { cad: CadStore; entity: MultiLeaderEntity; locked: boolean; onUpdate(patch: Partial<CadEntity>): void }) {
  const len = workingLengthFormat(cad.document);
  const lines = entity.roots.reduce((total, root) => total + root.lines.length, 0);
  const text = entity.content.kind === "text" ? entity.content : null;
  // A mudança reposiciona o conteúdo (ligação, altura, moldura) e entra de uma vez, num desfazer.
  const apply = (next: MultiLeaderEntity) => {
    const placed = reattachMultiLeader(next, blockExtentOf(cad));

    onUpdate({
      content: placed.content,
      roots: placed.roots,
      leaderType: placed.leaderType,
      arrowType: placed.arrowType,
      arrowSize: placed.arrowSize,
      gap: placed.gap,
      leftAttachment: placed.leftAttachment,
      rightAttachment: placed.rightAttachment
    } as Partial<CadEntity>);
  };
  const withText = (patch: Partial<NonNullable<typeof text>>) => {
    if (text !== null) {
      apply({ ...entity, content: { ...text, ...patch } });
    }
  };
  const positive = (value: string, fallback: number) => {
    const parsed = len.parse(value, fallback);

    return parsed > 0 ? parsed : fallback;
  };

  return (
    <>
      {readOnlyRow("Anotação", "Chamada múltipla")}
      {text !== null && (
        <PropertyRow label="Texto">
          <PropertyTextArea
            value={text.text}
            readOnly={locked}
            onChange={(value) => {
              const changed = setMultiLeaderText(entity, value);
              apply(changed);
            }}
          />
        </PropertyRow>
      )}
      {entity.content.kind === "block" && readOnlyRow("Bloco", entity.content.name)}
      {entity.content.kind === "none" && readOnlyRow("Conteúdo", "Nenhum")}
      {text !== null && (
        <>
          <PropertyRow label={`Text Height (${len.unit})`}>
            <PropertyInput value={len.format(text.height)} readOnly={locked} type="number" onChange={(value) => withText({ height: positive(value, text.height) })} />
          </PropertyRow>
          <Choice<TextHorizontalAlign> label="Alinhamento" value={text.align} locked={locked} options={[["left", "Esquerda"], ["center", "Centro"], ["right", "Direita"]]} onChange={(align) => withText({ align })} />
          <Choice<string> label="Moldura" value={text.frame ?? "none"} locked={locked} options={[["none", "Sem moldura"], ["rectangle", "Retângulo"], ["circle", "Círculo"]]} onChange={(frame) => {
            const { frame: _previous, ...rest } = text;

            apply({ ...entity, content: frame === "none" ? rest : { ...rest, frame: frame as MultiLeaderFrame } });
          }} />
          <Choice<string> label="Negrito" value={text.bold === true ? "yes" : "no"} locked={locked} options={[["no", "Não"], ["yes", "Sim"]]} onChange={(next) => withText({ bold: next === "yes" })} />
        </>
      )}
      <Choice<MultiLeaderLineType> label="Linha" value={entity.leaderType} locked={locked} options={[["straight", "Reta"], ["spline", "Curva (spline)"], ["none", "Sem linha"]]} onChange={(leaderType) => apply({ ...entity, leaderType })} />
      <Choice<DimensionArrowType> label="Ponta" value={entity.arrowType} locked={locked} options={DIMENSION_ARROW_TYPES.map((type) => [type, ARROW_LABELS[type]] as const)} onChange={(arrowType) => apply({ ...entity, arrowType })} />
      <PropertyRow label={`Tamanho da seta (${len.unit})`}>
        <PropertyInput value={len.format(entity.arrowSize)} readOnly={locked} type="number" onChange={(value) => apply({ ...entity, arrowSize: positive(value, entity.arrowSize) })} />
      </PropertyRow>
      <PropertyRow label={`Folga (${len.unit})`}>
        <PropertyInput value={len.format(entity.gap)} readOnly={locked} type="number" onChange={(value) => apply({ ...entity, gap: Math.max(0, len.parse(value, entity.gap)) })} />
      </PropertyRow>
      <Choice<MultiLeaderAttachment> label="Ligação à esquerda" value={entity.leftAttachment} locked={locked} options={ATTACHMENT_LABELS} onChange={(leftAttachment) => apply({ ...entity, leftAttachment })} />
      <Choice<MultiLeaderAttachment> label="Ligação à direita" value={entity.rightAttachment} locked={locked} options={ATTACHMENT_LABELS} onChange={(rightAttachment) => apply({ ...entity, rightAttachment })} />
      {readOnlyRow("Linhas de chamada", String(lines))}
      <PropertyRow label="Linhas">
        <div style={{ display: "flex", gap: "4px" }}>
          <button type="button" className="cad-cloud-btn" disabled={locked} onClick={() => cad.setActiveTool("mleaderadd")}>Adicionar</button>
          <button type="button" className="cad-cloud-btn" disabled={locked || lines <= 1} onClick={() => cad.setActiveTool("mleaderremove")}>Remover</button>
        </div>
      </PropertyRow>
    </>
  );
}

/** Propriedades da tabela em grade: tamanho, título e cabeçalho, bordas, giro e o editor de células. */
export function GridTableProperties({ cad, entity, locked, onUpdate }: { cad: CadStore; entity: GridTableEntity; locked: boolean; onUpdate(patch: Partial<CadEntity>): void }) {
  const len = workingLengthFormat(cad.document);
  const size = gridTableSize(entity);
  const update = (patch: Record<string, unknown>) => onUpdate(patch as Partial<CadEntity>);
  const yesNo = [["yes", "Sim"], ["no", "Não"]] as const;
  const flag = (label: string, value: boolean, field: "outerBorder" | "innerBorder") => (
    <Choice<string> label={label} value={value ? "yes" : "no"} locked={locked} options={yesNo} onChange={(next) => update({ [field]: next === "yes" })} />
  );

  return (
    <>
      {readOnlyRow("Anotação", "Tabela")}
      {readOnlyRow("Linhas", String(entity.rowHeights.length))}
      {readOnlyRow("Colunas", String(entity.columnWidths.length))}
      {readOnlyRow(`Largura (${len.unit})`, len.format(size.width))}
      {readOnlyRow(`Altura (${len.unit})`, len.format(size.height))}
      <PropertyRow label="Rotação (°)">
        <PropertyInput
          value={Number(worldRadiansToVisualDegrees(entity.rotation ?? 0).toFixed(3))}
          readOnly={locked}
          type="number"
          onChange={(value) => {
            const degrees = Number(value.replace(",", "."));

            if (Number.isFinite(degrees)) {
              update({ rotation: degrees === 0 ? undefined : visualDegreesToWorldRadians(degrees) });
            }
          }}
        />
      </PropertyRow>
      {flag("Borda externa", entity.outerBorder, "outerBorder")}
      {flag("Linhas internas", entity.innerBorder, "innerBorder")}
      <PropertyRow label="Células">
        <div style={{ display: "flex", gap: "4px", flexWrap: "wrap" }}>
          <button type="button" className="cad-cloud-btn" disabled={locked} onClick={() => cad.openCalloutDialog({ kind: "editTable", entityId: entity.id })}>Editar células…</button>
          <button type="button" className="cad-cloud-btn" onClick={() => downloadGridTableCsv(entity)}>Baixar CSV</button>
        </div>
      </PropertyRow>
    </>
  );
}
