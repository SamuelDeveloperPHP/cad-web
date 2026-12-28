import { describe, expect, it } from "vitest";
import { createEmptyDocument, createPlatform, planPlatform, type CadDocument, type CadEntity, type CadPlatform } from "@cad-web/cad-core";
import { checkLiveDelta, liveDocumentFromWire, parseCadDocument, parseSvgDocument, serializeCadDocument, serializeCadDocumentToSvg, serializePlatformToCsv } from "./index";

function terrain(): CadDocument {
  const base = createEmptyDocument("doc");
  const points: CadEntity[] = [];

  for (let i = -3; i <= 8; i++) {
    for (let j = -3; j <= 8; j++) {
      points.push({ id: `p${i}_${j}`, type: "point", layerId: "0", position: { x: i * 20000, y: j * 20000 }, elevation: 100 });
    }
  }

  return { ...base, entities: points };
}

const platform: CadPlatform = {
  ...createPlatform("plat", "Pátio", [{ x: 40000, y: 40000 }, { x: 80000, y: 40000 }, { x: 80000, y: 70000 }, { x: 40000, y: 70000 }]),
  elevation: { mode: "tilt", elevation: 102, percent: 2, direction: 0 },
  cut: { ratio: 1.5, benchEvery: 4, benchWidth: 2 },
  fill: { ratio: 2 },
  surface: { layerIds: ["0"], breaklineLayerIds: [] },
  fillFactor: 1.2,
  resolution: 0.5,
  maxReach: 30,
  drawing: { contourInterval: 0.5, ticks: true, tickSpacing: 5, benches: true, table: true, textHeight: 300, tableOrigin: { x: 90000, y: 40000 } }
};

const withPlatform = (): CadDocument => ({ ...terrain(), platforms: [platform] });

describe("plataformas nos arquivos", () => {
  it("ida e volta pelo JSON e pelo SVG", () => {
    const document = withPlatform();

    expect(parseCadDocument(serializeCadDocument(document)).platforms).toEqual(document.platforms);
    expect(parseSvgDocument(serializeCadDocumentToSvg(document)).platforms).toEqual(document.platforms);
    expect(parseCadDocument(serializeCadDocument(terrain())).platforms).toBeUndefined();
  });

  it("recusa plataforma quebrada no JSON e descarta do SVG e do canal ao vivo", () => {
    const document = withPlatform();
    const broken = (patch: Record<string, unknown>) => ({ ...platform, ...patch }) as unknown as CadPlatform;

    expect(() => serializeCadDocument({ ...document, platforms: [broken({ cut: { ratio: 0 } })] })).toThrow(/cut\.ratio/);
    expect(() => serializeCadDocument({ ...document, platforms: [broken({ outline: platform.outline.slice(0, 2) })] })).toThrow(/outline/);
    expect(() => serializeCadDocument({ ...document, platforms: [broken({ elevation: { mode: "points", points: [{ vertex: 0, elevation: 1 }, { vertex: 1, elevation: 2 }, { vertex: 9, elevation: 3 }] } })] })).toThrow(/vertex/);
    expect(() => serializeCadDocument({ ...document, platforms: [broken({ elevation: { mode: "inclinada" } })] })).toThrow(/elevation\.mode/);
    expect(() => serializeCadDocument({ ...document, platforms: [broken({ fill: { ratio: 2, benchEvery: 3 } })] })).toThrow(/benchEvery/);
    expect(() => serializeCadDocument({ ...document, platforms: [platform, platform] })).toThrow(/id/);
    expect(() => serializeCadDocument({ ...document, platforms: [broken({ surface: { layerIds: [1] } })] })).toThrow(/layerIds/);
    expect(() => serializeCadDocument({ ...document, platforms: [broken({ drawing: { ...platform.drawing, tickSpacing: 0 } })] })).toThrow(/tickSpacing/);

    // Plataforma editada à mão no SVG: a inválida é descartada e as demais ficam.
    const svg = serializeCadDocumentToSvg({ ...document, platforms: [platform, { ...platform, id: "outra" }] });
    const damaged = svg.replace(/&quot;id&quot;:&quot;outra&quot;/, "&quot;id&quot;:&quot;outra&quot;").replace(/(&quot;id&quot;:&quot;outra&quot;[^]*?&quot;maxReach&quot;:)30/, "$1-1");

    expect(damaged).not.toBe(svg);
    expect(parseSvgDocument(damaged).platforms?.map((item) => item.id)).toEqual(["plat"]);
    expect(checkLiveDelta({ collections: { platforms: { key: "id", insert: [platform, broken({ maxReach: -1 })] } } }).rejected).toBe(1);
    expect(checkLiveDelta({ collections: { platforms: { key: "id", insert: [platform] } } }).rejected).toBe(0);
  });

  it("o documento ao vivo do servidor traz as plataformas", () => {
    const json = JSON.parse(serializeCadDocument(withPlatform())) as unknown;

    expect(liveDocumentFromWire(json).platforms).toEqual([platform]);
  });

  it("escreve a planilha de volumes com totais e neutraliza fórmulas", () => {
    const plan = planPlatform(withPlatform(), { ...platform, name: "=Pátio", elevation: { mode: "flat", elevation: 102 } });
    const text = serializePlatformToCsv(plan.report!);
    const lines = text.split("\r\n");

    expect(text.startsWith("\uFEFF")).toBe(true);
    expect(lines[0]).toBe("\uFEFFPlataforma de terraplanagem;'=Pátio");
    expect(lines.some((line) => line.startsWith("Total da obra;"))).toBe(true);
    expect(lines.some((line) => line.startsWith("Aterro corrigido (m³);"))).toBe(true);
    expect(lines.some((line) => line.startsWith("Sobra de material (m³);") || line.startsWith("Falta de material (m³);"))).toBe(true);
    expect(lines.find((line) => line.startsWith("Talude de corte;"))).toContain("com berma de 2,0 m a cada 4,0 m");
    expect(lines).toContain("Talude fechado no terreno;sim");
  });
});
