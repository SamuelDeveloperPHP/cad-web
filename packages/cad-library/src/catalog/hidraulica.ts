import { symbol, type SymbolBuilder } from "../builder";
import { entry, library } from "./helpers";

// Símbolos de instalações hidráulicas e sanitárias. Planta: mm reais para desenhos a 1:50 a 1:100;
// esquemático: símbolos de folha (1:1) para esquemas e isométricos; conexões com tubo de 20 mm de espessura de traço.
const PLANTA = "Planta — pontos e caixas";
const VALVULAS = "Válvulas e equipamentos";
const CONEXOES = "Conexões (esquemático)";

function dn(builder: SymbolBuilder, x = 0, y = -14): SymbolBuilder {
  return builder.attribute("DN", "Diâmetro nominal (mm)", "25", x, y, 4, { align: "center" });
}

// Corpo de válvula em "gravata" entre duas conexões de tubo.
function bowtie(name: string): SymbolBuilder {
  return symbol(name).line(-18, 0, -9, 0).line(9, 0, 18, 0).polyline([[-9, 7], [9, -7], [9, 7], [-9, -7]], true);
}

export const HIDRAULICA = library(
  { id: "cad-web.hidraulica", name: "Hidráulica", discipline: "hidraulica", description: "Pontos, caixas, válvulas, bombas e conexões de instalações hidráulicas e sanitárias." },
  [
    entry({ id: "ponto-agua-fria", title: "Ponto de água fria", description: "Ponto de utilização de água fria (AF).", category: PLANTA, tags: ["agua fria", "af", "ponto"], builder: symbol("HID-PONTO-AGUA-FRIA").circle(0, 0, 60).text("AF", 0, 0, 50, { align: "center", vertical: "middle" }) }),
    entry({ id: "ponto-agua-quente", title: "Ponto de água quente", description: "Ponto de utilização de água quente (AQ).", category: PLANTA, tags: ["agua quente", "aq", "ponto"], builder: symbol("HID-PONTO-AGUA-QUENTE").circle(0, 0, 60).text("AQ", 0, 0, 50, { align: "center", vertical: "middle" }) }),
    entry({ id: "ralo-seco", title: "Ralo seco", description: "Ralo seco quadrado 150 mm.", category: PLANTA, tags: ["ralo", "seco", "esgoto"], builder: symbol("HID-RALO-SECO").rect(-75, -75, 150, 150).circle(0, 0, 45).line(-45, 0, 45, 0).line(0, -45, 0, 45) }),
    entry({ id: "ralo-sifonado", title: "Ralo sifonado", description: "Ralo sifonado circular.", category: PLANTA, tags: ["ralo", "sifonado", "esgoto"], builder: symbol("HID-RALO-SIFONADO").circle(0, 0, 75).circle(0, 0, 25).line(-53, -53, -18, -18).line(53, 53, 18, 18).line(-53, 53, -18, 18).line(53, -53, 18, -18) }),
    entry({ id: "caixa-sifonada", title: "Caixa sifonada", description: "Caixa sifonada quadrada 250 mm.", category: PLANTA, tags: ["caixa", "sifonada", "esgoto"], builder: symbol("HID-CAIXA-SIFONADA").rect(-125, -125, 250, 250).circle(0, 0, 90).text("CS", 0, 0, 70, { align: "center", vertical: "middle" }) }),
    entry({ id: "caixa-gordura", title: "Caixa de gordura", description: "Caixa de gordura circular.", category: PLANTA, tags: ["caixa", "gordura", "cozinha", "esgoto"], builder: symbol("HID-CAIXA-GORDURA").circle(0, 0, 200).circle(0, 0, 160).text("CG", 0, 0, 120, { align: "center", vertical: "middle" }) }),
    entry({ id: "caixa-inspecao", title: "Caixa de inspeção", description: "Caixa de inspeção 600 × 600 mm.", category: PLANTA, tags: ["caixa", "inspecao", "esgoto", "pv"], builder: symbol("HID-CAIXA-INSPECAO").rect(-300, -300, 600, 600).circle(0, 0, 230).text("CI", 0, 0, 160, { align: "center", vertical: "middle" }) }),
    entry({ id: "hidrometro", title: "Hidrômetro", description: "Medidor de água (cavalete).", category: PLANTA, tags: ["hidrometro", "medidor", "agua"], builder: symbol("HID-HIDROMETRO").rect(-100, -100, 200, 200).circle(0, 0, 70).text("H", 0, 0, 80, { align: "center", vertical: "middle" }) }),
    entry({
      id: "reservatorio",
      title: "Reservatório (caixa d'água)",
      description: "Reservatório em planta, com identificação do volume.",
      category: PLANTA,
      tags: ["reservatorio", "caixa d'agua", "caixa dagua", "agua"],
      builder: symbol("HID-RESERVATORIO").rect(-600, -600, 1200, 1200).line(-600, -600, 600, 600).line(-600, 600, 600, -600).attribute("VOLUME", "Volume (L)", "1000 L", 0, 700, 150, { align: "center" })
    }),
    entry({ id: "valvula-gaveta", title: "Válvula de gaveta (registro)", description: "Registro de gaveta, com o diâmetro nominal.", category: VALVULAS, tags: ["valvula", "gaveta", "registro"], builder: dn(bowtie("HID-VALVULA-GAVETA").line(0, 0, 0, 12).line(-5, 12, 5, 12)) }),
    entry({ id: "valvula-globo", title: "Válvula de globo", description: "Válvula de globo.", category: VALVULAS, tags: ["valvula", "globo"], builder: dn(bowtie("HID-VALVULA-GLOBO").disc(0, 0, 3.2).line(0, 0, 0, 12).line(-5, 12, 5, 12)) }),
    entry({ id: "valvula-esfera", title: "Válvula de esfera", description: "Válvula de esfera (registro esférico).", category: VALVULAS, tags: ["valvula", "esfera", "registro"], builder: dn(bowtie("HID-VALVULA-ESFERA").circle(0, 0, 4.5).line(0, 4.5, 0, 12).line(-5, 12, 5, 12)) }),
    entry({
      id: "valvula-retencao",
      title: "Válvula de retenção",
      description: "Válvula de retenção; o fluxo vai da esquerda para a direita.",
      category: VALVULAS,
      tags: ["valvula", "retencao", "check", "unidirecional"],
      builder: dn(symbol("HID-VALVULA-RETENCAO").line(-18, 0, -6, 0).line(8, 0, 18, 0).polyline([[-6, 6], [8, 0], [-6, -6]], true).line(8, 6, 8, -6))
    }),
    entry({
      id: "bomba-centrifuga",
      title: "Bomba centrífuga",
      description: "Bomba centrífuga; recalque à direita.",
      category: VALVULAS,
      tags: ["bomba", "centrifuga", "recalque", "motobomba"],
      builder: symbol("HID-BOMBA-CENTRIFUGA").circle(0, 0, 12).line(-8.5, 8.5, 12, 0).line(-8.5, -8.5, 12, 0).line(-24, 0, -12, 0).line(12, 0, 24, 0).attribute("TAG", "Identificação", "B-1", 0, -20, 5, { align: "center" })
    }),
    entry({ id: "medidor-vazao", title: "Medidor em linha", description: "Medidor de vazão/volume em linha.", category: VALVULAS, tags: ["medidor", "vazao", "volume"], builder: symbol("HID-MEDIDOR-LINHA").circle(0, 0, 8).text("H", 0, 0, 8, { align: "center", vertical: "middle" }).line(-18, 0, -8, 0).line(8, 0, 18, 0) }),
    entry({ id: "joelho-90", title: "Joelho 90°", description: "Curva/joelho a 90° de tubo ø20 (esquemático).", category: CONEXOES, tags: ["joelho", "curva", "90", "conexao"], builder: symbol("HID-JOELHO-90").polyline([[-30, 10], [10, 10], [10, 50]]).polyline([[-30, -10], [-10, -10], [-10, 50]]) }),
    entry({ id: "te-90", title: "Tê 90°", description: "Tê de derivação a 90° de tubo ø20 (esquemático).", category: CONEXOES, tags: ["te", "derivacao", "conexao"], builder: symbol("HID-TE-90").line(-30, 10, 30, 10).line(-30, -10, -10, -10).line(10, -10, 30, -10).line(-10, -10, -10, -30).line(10, -10, 10, -30) }),
    entry({ id: "cruzeta", title: "Cruzeta", description: "Cruzeta de tubo ø20 (esquemático).", category: CONEXOES, tags: ["cruzeta", "cruz", "conexao"], builder: symbol("HID-CRUZETA").polyline([[-30, 10], [-10, 10], [-10, 30]]).polyline([[30, 10], [10, 10], [10, 30]]).polyline([[-30, -10], [-10, -10], [-10, -30]]).polyline([[30, -10], [10, -10], [10, -30]]) }),
    entry({ id: "reducao", title: "Redução", description: "Redução concêntrica de ø20 para ø12 (esquemático).", category: CONEXOES, tags: ["reducao", "conexao", "diametro"], builder: symbol("HID-REDUCAO").line(-30, 10, -10, 10).line(-30, -10, -10, -10).line(-10, 10, 10, 6).line(-10, -10, 10, -6).line(10, 6, 30, 6).line(10, -6, 30, -6).line(-10, 10, -10, -10).line(10, 6, 10, -6) }),
    entry({ id: "uniao", title: "União", description: "União rosqueada de tubo ø20 (esquemático).", category: CONEXOES, tags: ["uniao", "luva", "conexao"], builder: symbol("HID-UNIAO").line(-30, 10, 30, 10).line(-30, -10, 30, -10).line(-4, 14, -4, -14).line(4, 14, 4, -14) }),
    entry({ id: "tampao", title: "Tampão (cap)", description: "Tampão de extremidade de tubo ø20 (esquemático).", category: CONEXOES, tags: ["tampao", "cap", "plug", "conexao"], builder: symbol("HID-TAMPAO").line(-30, 10, 8, 10).line(-30, -10, 8, -10).line(8, 14, 8, -14).line(8, 14, 14, 14).line(14, 14, 14, -14).line(14, -14, 8, -14) })
  ]
);
