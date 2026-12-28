import {
  detectHatchBoundary,
  selectedHatchBoundary,
  type EntityId,
  type HatchEntity
} from "@cad-web/cad-core";
import { findHatchPattern, type HatchLoop, type HatchIslandStyle } from "@cad-web/cad-geometry";
import { createEntityCommand } from "../commands/CadCommandTypes";
import type { CadTool } from "../contracts/CadTool";
import type { HatchSettings, ToolContext } from "../contracts/ToolContext";
import type { ToolKeyboardEvent, ToolPointerEvent } from "../contracts/ToolEvent";
import type { ToolResult } from "../contracts/ToolResult";
import { TOOL_RESULT_NONE } from "../contracts/ToolResult";
import { findNearestEntityId } from "../selection/hitTesting";
import { parseDirectInput } from "./directInput";

type HatchMode = "point" | "objects";

const PICK_TOLERANCE_PIXELS = 8;
const OPTIONS = new Set(["s", "select", "objects", "p", "point", "t", "settings", "solid", "pattern", "scale", "angle", "islands"]);
const ISLAND_STYLES: ReadonlyArray<HatchIslandStyle> = ["normal", "outer", "ignore"];

export const DEFAULT_HATCH_SETTINGS: HatchSettings = { fill: "pattern", pattern: "ANSI31", scale: 1, angle: 0, islands: "normal" };

/**
 * Ferramenta de hachura no estilo do HATCH do AutoCAD: configura o preenchimento (sólido ou padrão, escala, ângulo
 * e ilhas) e então cria a hachura clicando num ponto interno (o contorno fechado mais próximo é detectado, com as
 * ilhas) ou escolhendo os objetos que formam o contorno (Enter conclui). Cada hachura criada é um comando com
 * desfazer/refazer; a ferramenta continua ativa para novas regiões e Esc encerra.
 */
export class HatchTool implements CadTool {
  readonly id = "hatch";
  readonly name = "Hatch";
  readonly aliases = ["h", "hatch", "hachura", "bhatch", "bh"];

  private settings: HatchSettings = DEFAULT_HATCH_SETTINGS;
  private mode: HatchMode = "point";
  private picked: EntityId[] = [];
  private dialogOpen = false;

  getSettings(): HatchSettings {
    return this.settings;
  }

  setSettings(settings: HatchSettings): void {
    this.settings = normalizeSettings(settings);
  }

  claimsCommandInput(input: string): boolean {
    const word = input.trim().toLowerCase().split(/\s+/)[0] ?? "";
    return OPTIONS.has(word);
  }

  activate(context: ToolContext): void {
    this.mode = "point";
    this.picked = [];
    context.clearPreview();

    if (context.requestHatchSettings === undefined) {
      this.prompt(context);
      return;
    }

    this.openSettings(context);
  }

  deactivate(context: ToolContext): void {
    this.picked = [];
    this.dialogOpen = false;
    context.clearPreview();
    context.clearSelection();
  }

  onPointerDown(event: ToolPointerEvent, context: ToolContext): ToolResult {
    if (this.dialogOpen || event.button === "secondary") {
      return TOOL_RESULT_NONE;
    }

    if (this.mode === "objects") {
      return this.pickObject(event, context);
    }

    const loops = detectHatchBoundary(context.document, event.worldPoint);

    if (loops === null) {
      return { type: "error", message: "[Hatch] No closed boundary found at that point. Close the gaps or use Select objects." };
    }

    return this.create(loops, context);
  }

  onPointerMove(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onPointerUp(): ToolResult {
    return TOOL_RESULT_NONE;
  }

  onKeyDown(event: ToolKeyboardEvent, context: ToolContext): ToolResult {
    if (event.key === "Escape") {
      this.deactivate(context);
      context.showMessage("[Hatch] Finished");
      return { type: "cancel" };
    }

    if (event.key === "Enter" && this.mode === "objects") {
      return this.finishObjects(context);
    }

    return TOOL_RESULT_NONE;
  }

  onCommandInput(input: string, context: ToolContext): ToolResult {
    const text = input.trim();
    const [word = "", ...rest] = text.toLowerCase().split(/\s+/);
    const value = rest.join(" ");

    if (text === "" || parseDirectInput(text).kind === "empty") {
      return this.mode === "objects" ? this.finishObjects(context) : TOOL_RESULT_NONE;
    }

    switch (word) {
      case "s":
      case "select":
      case "objects":
        this.mode = "objects";
        this.picked = [];
        context.clearSelection();
        return this.say(context, "[Hatch] Select objects that form a closed boundary, then press Enter.");
      case "p":
      case "point":
        this.mode = "point";
        this.picked = [];
        context.clearSelection();
        return this.say(context, "[Hatch] Pick internal point.");
      case "t":
      case "settings":
        if (context.requestHatchSettings === undefined) {
          return this.say(context, this.describe());
        }

        this.openSettings(context);
        return TOOL_RESULT_NONE;
      case "solid":
        this.settings = { ...this.settings, fill: "solid" };
        return this.say(context, this.describe());
      case "pattern": {
        if (value === "solid") {
          this.settings = { ...this.settings, fill: "solid" };
          return this.say(context, this.describe());
        }

        const info = findHatchPattern(value);

        if (info === undefined) {
          return { type: "error", message: `[Hatch] Unknown pattern. Available: ${["SOLID", "ANSI31", "ANSI32", "ANSI33", "ANSI37", "LINE", "NET", "DOTS", "BRICK", "CROSS", "EARTH"].join(", ")}.` };
        }

        this.settings = { ...this.settings, fill: "pattern", pattern: info.name };
        return this.say(context, this.describe());
      }
      case "scale":
      case "angle": {
        const number = Number(value.replace(",", "."));

        if (!Number.isFinite(number) || (word === "scale" && number <= 0)) {
          return { type: "error", message: word === "scale" ? "[Hatch] Scale must be greater than zero." : "[Hatch] Type the angle in degrees." };
        }

        this.settings = { ...this.settings, [word]: number };
        return this.say(context, this.describe());
      }
      case "islands": {
        const style = ISLAND_STYLES.find((item) => item === value);

        if (style === undefined) {
          return { type: "error", message: "[Hatch] Islands: normal, outer or ignore." };
        }

        this.settings = { ...this.settings, islands: style };
        return this.say(context, this.describe());
      }
      default:
        return { type: "error", message: "[Hatch] Click inside a region, or type S (select objects), T (settings), solid, pattern <name>, scale <n>, angle <n>, islands <style>." };
    }
  }

  private openSettings(context: ToolContext): void {
    this.dialogOpen = true;

    context.requestHatchSettings?.({
      initial: this.settings,
      onConfirm: (settings) => {
        this.dialogOpen = false;
        this.settings = normalizeSettings(settings);
        this.prompt(context);
      },
      onCancel: () => {
        this.dialogOpen = false;

        // Cancelar na abertura da ferramenta a encerra; com a ferramenta em uso, só mantém as configurações.
        if (this.firstOpen) {
          context.cancelCurrentTool();
        } else {
          this.prompt(context);
        }
      }
    });
  }

  private firstOpen = true;

  private prompt(context: ToolContext): void {
    this.firstOpen = false;
    context.showMessage(`[Hatch] ${this.describe()} Pick internal point or [Select objects/seTtings]:`);
  }

  private describe(): string {
    const { fill, pattern, scale, angle, islands } = this.settings;
    return fill === "solid" ? `Solid, islands ${islands}.` : `${pattern} scale ${scale} angle ${angle}°, islands ${islands}.`;
  }

  private say(context: ToolContext, message: string): ToolResult {
    context.showMessage(message);
    return TOOL_RESULT_NONE;
  }

  private pickObject(event: ToolPointerEvent, context: ToolContext): ToolResult {
    const id = findNearestEntityId(context.document, {
      worldPoint: event.worldPoint,
      toleranceWorld: PICK_TOLERANCE_PIXELS / context.viewport.scale
    });

    if (id === null) {
      return TOOL_RESULT_NONE;
    }

    const entity = context.document.entities.find((item) => item.id === id);

    if (entity === undefined || entity.type === "hatch" || entity.type === "text" || entity.type === "dimension" || entity.type === "annotation" || entity.type === "image") {
      return { type: "error", message: "[Hatch] That object cannot form a boundary." };
    }

    this.picked = this.picked.includes(id) ? this.picked.filter((item) => item !== id) : [...this.picked, id];
    context.selectEntities(this.picked);
    context.showMessage(`[Hatch] ${this.picked.length} object(s) selected. Press Enter to create the hatch.`);
    return TOOL_RESULT_NONE;
  }

  private finishObjects(context: ToolContext): ToolResult {
    if (this.picked.length === 0) {
      this.mode = "point";
      return this.say(context, "[Hatch] Pick internal point.");
    }

    const { loops, open } = selectedHatchBoundary(context.document, this.picked);
    this.picked = [];
    context.clearSelection();
    this.mode = "point";

    if (loops.length === 0) {
      return { type: "error", message: `[Hatch] The selected objects do not form a closed boundary${open > 0 ? ` (${open} open curve(s))` : ""}.` };
    }

    return this.create(loops, context, open > 0 ? ` ${open} open curve(s) were ignored.` : "");
  }

  private create(loops: ReadonlyArray<HatchLoop>, context: ToolContext, note = ""): ToolResult {
    const command = createEntityCommand(this.entity(loops, context));

    context.executeCommand(command);
    context.showMessage(`[Hatch] ${this.describe()}${note} Pick another point or press Esc.`);
    return { type: "command", command };
  }

  private entity(loops: ReadonlyArray<HatchLoop>, context: ToolContext): HatchEntity {
    const settings = this.settings;

    return {
      id: `hatch_${crypto.randomUUID()}`,
      layerId: context.document.activeLayerId,
      type: "hatch",
      loops,
      fill: settings.fill,
      ...(settings.fill === "pattern" ? { pattern: { name: settings.pattern, scale: settings.scale, angle: settings.angle } } : {}),
      ...(settings.islands !== "normal" ? { islands: settings.islands } : {})
    };
  }
}

function normalizeSettings(settings: HatchSettings): HatchSettings {
  const info = findHatchPattern(settings.pattern);

  return {
    fill: settings.fill,
    pattern: info?.name ?? DEFAULT_HATCH_SETTINGS.pattern,
    scale: Number.isFinite(settings.scale) && settings.scale > 0 ? settings.scale : 1,
    angle: Number.isFinite(settings.angle) ? settings.angle : 0,
    islands: settings.islands
  };
}
