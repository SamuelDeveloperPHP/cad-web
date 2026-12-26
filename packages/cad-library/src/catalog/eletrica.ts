import { symbol, type SymbolBuilder } from "../builder";
import { entry, library } from "./helpers";

// Símbolos usuais de projeto elétrico. Confira a legenda da norma/projeto antes de emitir (os traços seguem a prática
// corrente). Planta: tamanhos em mm para desenhos a 1:50 a 1:100; unifilar: tamanho de símbolo de folha (1:1).
const PLANTA = "Planta — pontos e luminárias";
const UNIFILAR = "Diagrama unifilar";

function circuitAttribute(builder: SymbolBuilder, x = 140, y = -40): SymbolBuilder {
  return builder.attribute("CIRCUITO", "Número do circuito", "1", x, y, 70);
}

function tomada(name: string, mark: (builder: SymbolBuilder) => void): SymbolBuilder {
  const builder = symbol(name).circle(0, 0, 100).solid([[-87, -50], [87, -50], [0, 100]]);
  mark(builder);
  return circuitAttribute(builder.attribute("POTENCIA", "Potência (VA/W)", "100", 140, -130, 70));
}

function interruptor(name: string, label: string): SymbolBuilder {
  return symbol(name).circle(0, 0, 45).line(32, 32, 190, 190).text(label, 60, -130, 90).attribute("CIRCUITO", "Circuito / comando", "1", 60, -250, 70);
}

function breaker(name: string, withCross: boolean, amperes: string): SymbolBuilder {
  const builder = symbol(name).line(0, 20, 0, 8).line(0, 8, -6, -8).line(0, -8, 0, -20);
  if (withCross) builder.line(-3, 11, 3, 5).line(-3, 5, 3, 11);
  return builder.attribute("CORRENTE", "Corrente nominal", amperes, 8, -2, 4);
}

export const ELETRICA = library(
  { id: "cad-web.eletrica", name: "Elétrica", discipline: "eletrica", description: "Símbolos de instalações elétricas: planta e diagrama unifilar." },
  [
    entry({ id: "tomada-baixa", title: "Tomada baixa (2P+T)", description: "Tomada de uso geral a 0,30 m do piso.", category: PLANTA, tags: ["tomada", "tug", "baixa", "2p+t"], builder: tomada("ELE-TOMADA-BAIXA", () => undefined) }),
    entry({ id: "tomada-media", title: "Tomada média (2P+T)", description: "Tomada de uso geral a 1,10 m do piso (barra horizontal).", category: PLANTA, tags: ["tomada", "tug", "media", "bancada"], builder: tomada("ELE-TOMADA-MEDIA", (b) => b.line(-100, 0, 100, 0)) }),
    entry({ id: "tomada-alta", title: "Tomada alta (2P+T)", description: "Tomada a 2,00 m do piso (barra vertical).", category: PLANTA, tags: ["tomada", "tug", "alta"], builder: tomada("ELE-TOMADA-ALTA", (b) => b.line(0, -100, 0, 100)) }),
    entry({ id: "tomada-forca", title: "Tomada de uso específico (TUE)", description: "Tomada para equipamento de potência definida (chuveiro, ar-condicionado).", category: PLANTA, tags: ["tomada", "tue", "especifica", "chuveiro", "ar condicionado"], builder: tomada("ELE-TOMADA-TUE", (b) => b.circle(0, 0, 130)) }),
    entry({ id: "interruptor-simples", title: "Interruptor simples", description: "Interruptor de uma seção.", category: PLANTA, tags: ["interruptor", "simples", "comando"], builder: interruptor("ELE-INTERRUPTOR-SIMPLES", "S") }),
    entry({ id: "interruptor-duplo", title: "Interruptor de duas seções", description: "Interruptor com duas teclas.", category: PLANTA, tags: ["interruptor", "duplo", "duas secoes"], builder: interruptor("ELE-INTERRUPTOR-DUPLO", "2S") }),
    entry({ id: "interruptor-paralelo", title: "Interruptor paralelo (three-way)", description: "Interruptor para comando de um ponto por dois locais.", category: PLANTA, tags: ["interruptor", "paralelo", "three way", "three-way"], builder: interruptor("ELE-INTERRUPTOR-PARALELO", "3W") }),
    entry({ id: "interruptor-intermediario", title: "Interruptor intermediário (four-way)", description: "Interruptor para três ou mais locais de comando.", category: PLANTA, tags: ["interruptor", "intermediario", "four way", "four-way"], builder: interruptor("ELE-INTERRUPTOR-INTERMEDIARIO", "4W") }),
    entry({
      id: "ponto-luz-teto",
      title: "Ponto de luz no teto",
      description: "Ponto de luz incandescente/LED no teto, com potência e circuito.",
      category: PLANTA,
      tags: ["luz", "iluminacao", "teto", "lampada", "ponto"],
      builder: circuitAttribute(symbol("ELE-PONTO-LUZ-TETO").circle(0, 0, 120).line(-85, -85, 85, 85).line(-85, 85, 85, -85).attribute("POTENCIA", "Potência (W)", "100", 160, -130, 70))
    }),
    entry({
      id: "ponto-luz-parede",
      title: "Ponto de luz na parede (arandela)",
      description: "Arandela ou luminária de parede.",
      category: PLANTA,
      tags: ["luz", "parede", "arandela", "iluminacao"],
      builder: circuitAttribute(symbol("ELE-PONTO-LUZ-PAREDE").arc(0, 0, 120, 0, 180).line(-120, 0, 120, 0).line(0, 0, 0, 120).attribute("POTENCIA", "Potência (W)", "60", 160, -130, 70))
    }),
    entry({
      id: "luminaria-fluorescente",
      title: "Luminária tubular 1,20 m",
      description: "Luminária retangular para lâmpadas tubulares (2×).",
      category: PLANTA,
      tags: ["luminaria", "fluorescente", "tubular", "led", "calha"],
      builder: circuitAttribute(symbol("ELE-LUMINARIA-1200").rect(-600, -75, 1200, 150).line(-600, -75, 600, 75).line(-600, 75, 600, -75).attribute("POTENCIA", "Potência (W)", "2x18", 0, -240, 70, { align: "center" }), 0, 120)
    }),
    entry({ id: "ventilador-teto", title: "Ventilador de teto", description: "Ponto de ventilador de teto com quatro pás.", category: PLANTA, tags: ["ventilador", "teto"], builder: circuitAttribute(symbol("ELE-VENTILADOR-TETO").circle(0, 0, 60).ellipse(110, 0, 100, 38).ellipse(-110, 0, 100, 38).ellipse(0, 110, 38, 100).ellipse(0, -110, 38, 100), 230, -40) }),
    entry({ id: "campainha", title: "Campainha", description: "Ponto de campainha/cigarra.", category: PLANTA, tags: ["campainha", "cigarra", "sinal"], builder: symbol("ELE-CAMPAINHA").circle(0, 0, 100).arc(0, 0, 60, 200, 340).line(-60, -20, 60, -20).circle(0, -75, 18) }),
    entry({ id: "ponto-dados", title: "Ponto de dados (RJ45)", description: "Ponto de telecomunicações/lógica.", category: PLANTA, tags: ["dados", "rede", "rj45", "telecomunicacao", "logica"], builder: symbol("ELE-PONTO-DADOS").polyline([[-110, -80], [110, -80], [0, 110]], true).line(0, -80, 0, 30).attribute("PONTO", "Identificação do ponto", "D1", 150, -60, 70) }),
    entry({ id: "ponto-telefone", title: "Ponto de telefone", description: "Ponto de telefonia.", category: PLANTA, tags: ["telefone", "telefonia", "ponto"], builder: symbol("ELE-PONTO-TELEFONE").polyline([[-110, -80], [110, -80], [0, 110]], true).solid([[-110, -80], [110, -80], [0, 110]]) }),
    entry({
      id: "caixa-passagem",
      title: "Caixa de passagem",
      description: "Caixa de passagem no piso ou na parede.",
      category: PLANTA,
      tags: ["caixa", "passagem", "eletroduto"],
      builder: symbol("ELE-CAIXA-PASSAGEM").rect(-100, -100, 200, 200).line(-100, -100, 100, 100).line(-100, 100, 100, -100).circle(0, 0, 40)
    }),
    entry({
      id: "quadro-distribuicao",
      title: "Quadro de distribuição",
      description: "Quadro de distribuição/medição, com atributo de identificação.",
      category: PLANTA,
      tags: ["quadro", "qd", "distribuicao", "painel"],
      builder: symbol("ELE-QUADRO-DISTRIBUICAO").rect(-200, -150, 400, 300).solid([[-200, -150], [200, 150], [-200, 150]]).attribute("QUADRO", "Identificação do quadro", "QD-1", 0, -260, 90, { align: "center" })
    }),
    entry({ id: "disjuntor", title: "Disjuntor", description: "Disjuntor termomagnético, com a corrente nominal.", category: UNIFILAR, tags: ["disjuntor", "protecao", "termomagnetico"], builder: breaker("ELE-DISJUNTOR", true, "20A") }),
    entry({ id: "seccionadora", title: "Chave seccionadora", description: "Seccionador/interruptor sem proteção.", category: UNIFILAR, tags: ["chave", "seccionadora", "interruptor", "seccionador"], builder: breaker("ELE-SECCIONADORA", false, "40A") }),
    entry({
      id: "fusivel",
      title: "Fusível",
      description: "Fusível, com a corrente nominal.",
      category: UNIFILAR,
      tags: ["fusivel", "protecao"],
      builder: symbol("ELE-FUSIVEL").line(0, 20, 0, 9).rect(-3.5, -9, 7, 18).line(0, 9, 0, -9).line(0, -9, 0, -20).attribute("CORRENTE", "Corrente nominal", "16A", 7, -2, 4)
    }),
    entry({
      id: "motor",
      title: "Motor",
      description: "Motor elétrico, com a potência.",
      category: UNIFILAR,
      tags: ["motor", "carga", "maquina"],
      builder: symbol("ELE-MOTOR").circle(0, 0, 10).text("M", 0, 0, 9, { align: "center", vertical: "middle" }).line(0, 20, 0, 10).attribute("POTENCIA", "Potência (cv/kW)", "1 cv", 14, -2, 4)
    }),
    entry({ id: "transformador", title: "Transformador", description: "Transformador de dois enrolamentos.", category: UNIFILAR, tags: ["transformador", "trafo"], builder: symbol("ELE-TRANSFORMADOR").line(0, 23, 0, 13).circle(0, 6, 8).circle(0, -6, 8).line(0, -14, 0, -23) }),
    entry({ id: "aterramento", title: "Aterramento", description: "Símbolo de terra.", category: UNIFILAR, tags: ["terra", "aterramento", "pe", "malha"], builder: symbol("ELE-ATERRAMENTO").line(0, 8, 0, 0).line(-8, 0, 8, 0).line(-5, -3, 5, -3).line(-2, -6, 2, -6) }),
    entry({ id: "lampada-sinal", title: "Lâmpada de sinalização", description: "Sinaleiro luminoso.", category: UNIFILAR, tags: ["sinaleiro", "lampada", "sinalizacao", "led"], builder: symbol("ELE-LAMPADA-SINAL").circle(0, 0, 6).line(-4.2, -4.2, 4.2, 4.2).line(-4.2, 4.2, 4.2, -4.2).line(-14, 0, -6, 0).line(6, 0, 14, 0) }),
    entry({
      id: "botoeira-na",
      title: "Botoeira (NA)",
      description: "Botão de pulso com contato normalmente aberto.",
      category: UNIFILAR,
      tags: ["botoeira", "botao", "pulso", "comando"],
      builder: symbol("ELE-BOTOEIRA-NA").line(0, 14, 0, 4).line(0, -14, 0, -4).line(-5, 4, 5, 4).line(0, 4, 0, 12).line(-4, 12, 4, 12).line(-7, 0, 7, 0, { lineType: "dashed" })
    }),
    entry({
      id: "bobina-contator",
      title: "Bobina de contator",
      description: "Bobina de contator/relé com a identificação.",
      category: UNIFILAR,
      tags: ["bobina", "contator", "rele", "comando"],
      builder: symbol("ELE-BOBINA-CONTATOR").rect(-8, -5, 16, 10).line(0, 5, 0, 15).line(0, -5, 0, -15).attribute("TAG", "Identificação (K1, K2...)", "K1", 12, -1, 4)
    }),
    entry({
      id: "medidor-energia",
      title: "Medidor de energia",
      description: "Medidor de energia (kWh).",
      category: UNIFILAR,
      tags: ["medidor", "energia", "kwh", "medicao"],
      builder: symbol("ELE-MEDIDOR-ENERGIA").circle(0, 0, 10).text("kWh", 0, 0, 5, { align: "center", vertical: "middle" }).line(0, 20, 0, 10).line(0, -10, 0, -20)
    })
  ]
);
