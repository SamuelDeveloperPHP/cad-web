// Nomes em português das unidades do DXF. O relatório da importação guarda o identificador em inglês (é
// comparado no código); a tradução vale para o que a pessoa lê.
const UNIT_NAMES: Readonly<Record<string, string>> = {
  inches: "polegadas",
  feet: "pés",
  miles: "milhas",
  millimeters: "milímetros",
  centimeters: "centímetros",
  meters: "metros",
  kilometers: "quilômetros",
  microinches: "micropolegadas",
  mils: "milésimos de polegada",
  yards: "jardas",
  microns: "micrômetros",
  decimeters: "decímetros",
  decameters: "decâmetros",
  hectometers: "hectômetros",
  "US survey feet": "pés de agrimensura (EUA)",
  unspecified: "não declarada"
};

export function describeDxfUnit(name: string): string {
  return UNIT_NAMES[name] ?? name;
}
