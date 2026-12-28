import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmptyDocument, planSurveyImport, ImportSurveyPointsCommand, type CadDocument, type SurveyPointInput } from "@cad-web/cad-core";
import type { ComputeProgress, ComputeRequestOf } from "../workers/computeJobs";
import type { ComputeWorkerRequest, ComputeWorkerResponse } from "../workers/computeProtocol";
import { ComputeCancelledError, disposeComputeWorker, startCompute } from "./computeClient";

function surveyPoints(): SurveyPointInput[] {
  const points: SurveyPointInput[] = [];

  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 10; j++) {
      points.push({ name: `P${i}_${j}`, easting: 333000 + i * 10, northing: 7394000 + j * 10, elevation: 25 - Math.hypot(i - 5, j - 5) * 2 });
    }
  }

  return points;
}

function terrainDocument(): CadDocument {
  const empty = { ...createEmptyDocument("topo"), units: "m" as const };

  return new ImportSurveyPointsCommand(planSurveyImport(empty, surveyPoints(), { idPrefix: "pt_" })).execute(empty);
}

const contoursRequest = (document: CadDocument): ComputeRequestOf<"contours"> => ({
  kind: "contours",
  document,
  terrain: {},
  options: { interval: 2, majorEvery: 5, smoothing: "polyline", simplifyTolerance: 0, labels: { enabled: false, textHeight: 2.5, spacing: 80, decimals: 0, onlyMajor: true }, drawTin: false, idPrefix: "ct_" }
});

afterEach(() => {
  disposeComputeWorker();
  vi.unstubAllGlobals();
});

describe("cálculo sem Worker (fallback na thread principal)", () => {
  it("calcula e relata o andamento", async () => {
    const steps: ComputeProgress[] = [];
    const { promise } = startCompute(contoursRequest(terrainDocument()), (progress) => steps.push(progress));
    const plan = await promise;

    expect(plan.stats.contours).toBeGreaterThan(3);
    expect(steps.map((step) => step.stage)).toContain("Triangulando o terreno");
  });

  it("lê pontos de um texto e converte o levantamento pela georreferência", async () => {
    const parsed = await startCompute({ kind: "surveyParse", text: "P1;333000,5;7394000,5;10,5\nP2;333010;7394010;11", options: { delimiter: ";", decimal: "," } }).promise;

    expect(parsed.points).toHaveLength(2);

    const plan = await startCompute({ kind: "surveyImport", document: createEmptyDocument("x"), points: parsed.points, options: { idPrefix: "pt_" } }).promise;

    expect(plan.entities).toHaveLength(2);
  });

  it("cancelar antes do início rejeita com o erro de cancelamento e não calcula", async () => {
    const handle = startCompute(contoursRequest(terrainDocument()));

    handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(ComputeCancelledError);
  });

  it("devolve o erro do cálculo", async () => {
    await expect(startCompute({ kind: "platform", document: createEmptyDocument("x"), platform: { id: "p" } as never }).promise).rejects.toBeInstanceOf(Error);
  });
});

// Worker de mentira: responde como o real, mas na própria thread.
class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((event: MessageEvent<ComputeWorkerResponse>) => void) | null = null;
  onerror: ((event: { message: string }) => void) | null = null;
  terminated = false;
  received: ComputeWorkerRequest[] = [];
  autoRespond = true;

  constructor() {
    FakeWorker.instances.push(this);
  }

  postMessage(message: ComputeWorkerRequest): void {
    this.received.push(message);

    if (!this.autoRespond) {
      return;
    }

    queueMicrotask(() => {
      this.onmessage?.({ data: { id: message.id, type: "progress", stage: "Etapa", fraction: 0.5 } } as MessageEvent<ComputeWorkerResponse>);
      this.onmessage?.({ data: { id: message.id, type: "result", result: { ok: true } } } as unknown as MessageEvent<ComputeWorkerResponse>);
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe("cálculo no Worker", () => {
  it("envia o pedido, repassa o andamento e reaproveita o Worker de reserva", async () => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
    const steps: ComputeProgress[] = [];
    const first = await startCompute(contoursRequest(createEmptyDocument("x")), (progress) => steps.push(progress)).promise;
    const second = await startCompute(contoursRequest(createEmptyDocument("x"))).promise;

    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(steps).toEqual([{ stage: "Etapa", fraction: 0.5 }]);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0]!.received.map((message) => message.request.kind)).toEqual(["contours", "contours"]);
    expect(FakeWorker.instances[0]!.terminated).toBe(false);
  });

  it("cancelar encerra o Worker e o próximo cálculo usa um Worker novo", async () => {
    FakeWorker.instances = [];
    vi.stubGlobal("Worker", FakeWorker);
    class SlowWorker extends FakeWorker {
      override autoRespond = false;
    }
    vi.stubGlobal("Worker", SlowWorker);
    const handle = startCompute(contoursRequest(createEmptyDocument("x")));

    handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(ComputeCancelledError);
    expect(FakeWorker.instances[0]!.terminated).toBe(true);

    // Uma resposta atrasada do Worker encerrado não chega a ninguém.
    FakeWorker.instances[0]!.onmessage?.({ data: { id: 1, type: "result", result: {} } } as unknown as MessageEvent<ComputeWorkerResponse>);

    vi.stubGlobal("Worker", FakeWorker);
    await startCompute(contoursRequest(createEmptyDocument("x"))).promise;
    expect(FakeWorker.instances).toHaveLength(2);
  });

  it("rejeita com a mensagem do cálculo e com a falha do próprio Worker", async () => {
    FakeWorker.instances = [];
    class FailingWorker extends FakeWorker {
      override postMessage(message: ComputeWorkerRequest): void {
        this.received.push(message);
        queueMicrotask(() => this.onmessage?.({ data: { id: message.id, type: "error", message: "Faltam pontos." } } as MessageEvent<ComputeWorkerResponse>));
      }
    }
    vi.stubGlobal("Worker", FailingWorker);
    await expect(startCompute(contoursRequest(createEmptyDocument("x"))).promise).rejects.toThrow("Faltam pontos.");

    // O Worker que respondeu com erro de cálculo segue de reserva; a falha de carga vem de um Worker novo.
    disposeComputeWorker();
    class CrashingWorker extends FakeWorker {
      override postMessage(): void {
        queueMicrotask(() => this.onerror?.({ message: "falha de carga" }));
      }
    }
    vi.stubGlobal("Worker", CrashingWorker);
    await expect(startCompute(contoursRequest(createEmptyDocument("x"))).promise).rejects.toThrow("falha de carga");
  });

  it("pedido que não pode ser copiado para o Worker rejeita e encerra o Worker", async () => {
    FakeWorker.instances = [];
    class CloneFailWorker extends FakeWorker {
      override postMessage(): void {
        throw new Error("DataCloneError");
      }
    }
    vi.stubGlobal("Worker", CloneFailWorker);
    await expect(startCompute(contoursRequest(createEmptyDocument("x"))).promise).rejects.toThrow("DataCloneError");
    expect(FakeWorker.instances[0]!.terminated).toBe(true);
  });
});
