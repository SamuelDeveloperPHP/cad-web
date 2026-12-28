/**
 * Visibilidade na tela: uma cor quase igual ao fundo (o cinza 250 do AutoCAD no fundo escuro, por exemplo) é clareada
 * ou escurecida só no desenho do canvas. A cor do documento, o PDF, o SVG e o DXF não mudam.
 */

// Abaixo desta razão de contraste (WCAG) o traço é ajustado, até chegar à razão alvo.
const MIN_CONTRAST = 2;
const TARGET_CONTRAST = 2.6;

type Rgb = readonly [number, number, number];

function parseHex(color: string): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(color);

  if (match === null) {
    return null;
  }

  const value = Number.parseInt(match[1]!, 16);
  return [value >> 16, (value >> 8) & 0xff, value & 0xff];
}

function luminance([r, g, b]: Rgb): number {
  const linear = (channel: number) => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };

  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrastRatio(first: string, second: string): number {
  const a = parseHex(first);
  const b = parseHex(second);

  if (a === null || b === null) {
    return 21;
  }

  const [high, low] = [luminance(a), luminance(b)].sort((left, right) => right - left);
  return (high! + 0.05) / (low! + 0.05);
}

/** A própria cor, se já se destaca do fundo (ou não é "#rrggbb"); senão, a cor puxada para o branco ou o preto. */
export function visibleColor(color: string, background: string): string {
  const rgb = parseHex(color);
  const base = parseHex(background);

  if (rgb === null || base === null || contrastRatio(color, background) >= MIN_CONTRAST) {
    return color;
  }

  const target = luminance(base) < 0.18 ? 255 : 0;

  for (let step = 1; step <= 20; step += 1) {
    const mix = rgb.map((channel) => Math.round(channel + ((target - channel) * step) / 20));
    const candidate = `#${mix.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

    if (contrastRatio(candidate, background) >= TARGET_CONTRAST) {
      return candidate;
    }
  }

  return target === 255 ? "#ffffff" : "#000000";
}
