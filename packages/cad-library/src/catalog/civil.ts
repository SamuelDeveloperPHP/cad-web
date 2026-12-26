import { symbol, type SymbolBuilder } from "../builder";
import { entry, library } from "./helpers";

// Elementos de arquitetura e construção civil em planta, em tamanho real (mm).
const ESQUADRIAS = "Portas e janelas";
const ESTRUTURA = "Estrutura";
const SANITARIOS = "Sanitários e cozinha";
const MOBILIARIO = "Mobiliário";
const ANOTACOES = "Anotações e projeto";

const WALL = 150;

// Porta de giro de folha única: dobradiça na origem, folha aberta a 90° para cima e arco do giro.
function door(width: number): SymbolBuilder {
  return symbol(`CIV-PORTA-${width}`).rect(0, 0, 35, width).arc(0, 0, width, 0, 90).line(0, 0, width, 0).line(0, -WALL, 0, 0).line(width, -WALL, width, 0);
}

function doubleDoor(width: number): SymbolBuilder {
  const leaf = width / 2;
  return symbol(`CIV-PORTA-DUPLA-${width}`)
    .rect(0, 0, 35, leaf)
    .arc(0, 0, leaf, 0, 90)
    .rect(width - 35, 0, 35, leaf)
    .arc(width, 0, leaf, 90, 180)
    .line(0, 0, width, 0)
    .line(0, -WALL, 0, 0)
    .line(width, -WALL, width, 0);
}

function slidingDoor(width: number): SymbolBuilder {
  return symbol(`CIV-PORTA-CORRER-${width}`)
    .rect(0, -WALL / 2 - 20, width * 0.55, 30)
    .rect(width * 0.45, -WALL / 2 + 10, width * 0.55, 30)
    .line(0, -WALL, 0, 0)
    .line(width, -WALL, width, 0)
    .line(0, 0, width, 0, { lineType: "dashed" });
}

// Janela em planta: vão na parede de 150 mm de espessura, com os traços do vidro no centro.
function window(width: number): SymbolBuilder {
  return symbol(`CIV-JANELA-${width}`)
    .rect(0, -WALL, width, WALL)
    .line(0, -WALL * 0.35, width, -WALL * 0.35)
    .line(0, -WALL * 0.65, width, -WALL * 0.65)
    .line(0, -WALL / 2, width, -WALL / 2);
}

function column(width: number, depth: number): SymbolBuilder {
  return symbol(`CIV-PILAR-${width / 10}X${depth / 10}`).rect(-width / 2, -depth / 2, width, depth).solid([[-width / 2, -depth / 2], [width / 2, -depth / 2], [width / 2, depth / 2], [-width / 2, depth / 2]]);
}

function roundColumn(diameter: number): SymbolBuilder {
  return symbol(`CIV-PILAR-REDONDO-${diameter / 10}`).circle(0, 0, diameter / 2).disc(0, 0, diameter / 2);
}

// Escada reta de oito degraus (250 mm de piso), com a linha de corte e o sentido de subida.
function straightStair(): SymbolBuilder {
  const builder = symbol("CIV-ESCADA-RETA-1000").rect(0, 0, 1000, 2000);

  for (let step = 1; step < 8; step += 1) {
    builder.line(0, step * 250, 1000, step * 250);
  }

  return builder.line(500, 100, 500, 1900).polyline([[420, 1750], [500, 1900], [580, 1750]]).attribute("SENTIDO", "Sentido (SOBE/DESCE)", "SOBE", 500, 2080, 100, { align: "center" });
}

function toilet(): SymbolBuilder {
  return symbol("CIV-VASO-SANITARIO").rect(-190, 120, 380, 180).ellipse(0, -90, 190, 260).ellipse(0, -90, 150, 220);
}

function basin(): SymbolBuilder {
  return symbol("CIV-LAVATORIO").rect(-250, -200, 500, 400).ellipse(0, 0, 180, 130).circle(0, 0, 25).circle(0, 190, 15);
}

function kitchenSink(): SymbolBuilder {
  return symbol("CIV-PIA-COZINHA-1200").rect(0, 0, 1200, 600).rect(60, 80, 420, 440).rect(540, 80, 420, 440).circle(270, 300, 30).circle(750, 300, 30).rect(990, 100, 150, 400);
}

function shower(): SymbolBuilder {
  return symbol("CIV-BOX-CHUVEIRO-900").rect(0, 0, 900, 900).circle(450, 450, 60).line(0, 0, 900, 900, { lineType: "dashed" }).circle(150, 750, 70).line(150, 680, 150, 820);
}

function stove(): SymbolBuilder {
  return symbol("CIV-FOGAO-4Q").rect(0, 0, 500, 550).circle(135, 140, 70).circle(365, 140, 55).circle(135, 410, 55).circle(365, 410, 70).line(0, 520, 500, 520);
}

function doubleBed(): SymbolBuilder {
  return symbol("CIV-CAMA-CASAL").rect(0, 0, 1380, 1880).rect(60, 1500, 560, 300).rect(760, 1500, 560, 300).line(0, 1400, 1380, 1400);
}

function singleBed(): SymbolBuilder {
  return symbol("CIV-CAMA-SOLTEIRO").rect(0, 0, 880, 1880).rect(160, 1500, 560, 300).line(0, 1400, 880, 1400);
}

function sofa(): SymbolBuilder {
  return symbol("CIV-SOFA-3-LUGARES").rect(0, 0, 2000, 900).rect(100, 0, 1800, 700).line(700, 0, 700, 700).line(1300, 0, 1300, 700).rect(0, 0, 100, 900).rect(1900, 0, 100, 900);
}

function diningTable(): SymbolBuilder {
  const builder = symbol("CIV-MESA-JANTAR-6").rect(0, 0, 1600, 900);

  for (const x of [250, 800, 1350]) {
    builder.rect(x - 225, 920, 450, 450).rect(x - 225, -470, 450, 450);
  }

  return builder;
}

function northArrow(): SymbolBuilder {
  return symbol("CIV-NORTE").circle(0, 0, 300).polyline([[0, 300], [-110, -200], [0, -90], [110, -200]], true).solid([[0, 300], [0, -90], [110, -200]]).text("N", 0, 340, 150, { align: "center" });
}

function levelMark(): SymbolBuilder {
  return symbol("CIV-NIVEL").polyline([[-150, 150], [150, 150], [0, 0]], true).line(-150, 0, 450, 0).line(-150, 0, 0, 0).attribute("NIVEL", "Nível (m)", "+0.00", 170, 40, 100);
}

function sectionMark(): SymbolBuilder {
  return symbol("CIV-CORTE").line(0, 0, 0, 700).solid([[-70, 700], [70, 700], [0, 480]]).circle(0, 850, 150).attribute("CORTE", "Identificação do corte", "A", 0, 850, 150, { align: "center", vertical: "middle" });
}

function tree(): SymbolBuilder {
  const builder = symbol("CIV-ARVORE").circle(0, 0, 1000).circle(0, 0, 40);

  for (let index = 0; index < 12; index += 1) {
    const angle = (index * 30 * Math.PI) / 180;
    builder.line(Math.cos(angle) * 140, Math.sin(angle) * 140, Math.cos(angle) * 800, Math.sin(angle) * 800);
  }

  return builder.circle(0, 0, 600, { lineType: "dashed" });
}

function parking(): SymbolBuilder {
  return symbol("CIV-VAGA-AUTO").rect(0, 0, 2500, 5000).text("P", 1250, 2500, 700, { align: "center", vertical: "middle" }).attribute("VAGA", "Número da vaga", "01", 1250, 600, 300, { align: "center" });
}

export const CIVIL = library(
  { id: "cad-web.civil", name: "Civil e arquitetura", discipline: "civil", description: "Esquadrias, estrutura, sanitários, mobiliário e símbolos de projeto em planta (mm reais)." },
  [
    ...[600, 700, 800, 900, 1000].map((width) => entry({ id: `porta-${width}`, title: `Porta de giro ${width} mm`, description: `Folha de ${width} mm, dobradiça à esquerda e giro de 90°. O ponto base está na dobradiça, na face da parede.`, category: ESQUADRIAS, tags: ["porta", "giro", String(width)], builder: door(width) })),
    ...[1200, 1600].map((width) => entry({ id: `porta-dupla-${width}`, title: `Porta de duas folhas ${width} mm`, description: `Duas folhas de ${width / 2} mm, com o giro de cada uma.`, category: ESQUADRIAS, tags: ["porta", "dupla", "duas folhas", String(width)], builder: doubleDoor(width) })),
    entry({ id: "porta-correr-900", title: "Porta de correr 900 mm", description: "Porta de correr com duas folhas deslizantes.", category: ESQUADRIAS, tags: ["porta", "correr", "900"], builder: slidingDoor(900) }),
    ...[600, 1000, 1200, 1500, 2000].map((width) => entry({ id: `janela-${width}`, title: `Janela ${width} mm`, description: `Vão de ${width} mm em parede de 150 mm; os traços do vidro ficam no centro.`, category: ESQUADRIAS, tags: ["janela", "esquadria", String(width)], builder: window(width) })),
    ...[[200, 200], [300, 300], [200, 400], [300, 500]].map(([w, d]) => entry({ id: `pilar-${w! / 10}x${d! / 10}`, title: `Pilar ${w! / 10} × ${d! / 10} cm`, description: "Pilar de concreto preenchido, ponto base no centro.", category: ESTRUTURA, tags: ["pilar", "coluna", "concreto", `${w! / 10}x${d! / 10}`], builder: column(w!, d!) })),
    ...[300, 400].map((diameter) => entry({ id: `pilar-redondo-${diameter / 10}`, title: `Pilar circular ø${diameter / 10} cm`, description: "Pilar circular de concreto preenchido.", category: ESTRUTURA, tags: ["pilar", "circular", "redondo", "concreto"], builder: roundColumn(diameter) })),
    entry({ id: "escada-reta", title: "Escada reta 1,00 m", description: "Oito degraus de 250 mm, com seta e o sentido da escada.", category: ESTRUTURA, tags: ["escada", "degraus", "reta"], builder: straightStair() }),
    entry({ id: "vaso-sanitario", title: "Vaso sanitário com caixa acoplada", description: "Bacia e caixa acoplada, em planta.", category: SANITARIOS, tags: ["vaso", "sanitario", "bacia", "banheiro", "wc"], builder: toilet() }),
    entry({ id: "lavatorio", title: "Lavatório", description: "Lavatório de bancada, em planta.", category: SANITARIOS, tags: ["lavatorio", "pia", "banheiro", "cuba"], builder: basin() }),
    entry({ id: "pia-cozinha", title: "Pia de cozinha 1,20 m", description: "Pia com duas cubas e escorredor.", category: SANITARIOS, tags: ["pia", "cozinha", "cuba", "bancada"], builder: kitchenSink() }),
    entry({ id: "box-chuveiro", title: "Box com chuveiro 0,90 × 0,90 m", description: "Box com ralo, chuveiro e a indicação do caimento.", category: SANITARIOS, tags: ["box", "chuveiro", "banheiro", "ducha"], builder: shower() }),
    entry({ id: "fogao", title: "Fogão de 4 bocas", description: "Fogão de piso de 4 bocas.", category: SANITARIOS, tags: ["fogao", "cozinha", "bocas"], builder: stove() }),
    entry({ id: "cama-casal", title: "Cama de casal", description: "Cama de casal 1,38 × 1,88 m com travesseiros.", category: MOBILIARIO, tags: ["cama", "casal", "quarto", "dormitorio"], builder: doubleBed() }),
    entry({ id: "cama-solteiro", title: "Cama de solteiro", description: "Cama de solteiro 0,88 × 1,88 m.", category: MOBILIARIO, tags: ["cama", "solteiro", "quarto", "dormitorio"], builder: singleBed() }),
    entry({ id: "sofa-3-lugares", title: "Sofá de 3 lugares", description: "Sofá 2,00 × 0,90 m.", category: MOBILIARIO, tags: ["sofa", "sala", "estar"], builder: sofa() }),
    entry({ id: "mesa-jantar-6", title: "Mesa de jantar com 6 cadeiras", description: "Mesa 1,60 × 0,90 m com seis cadeiras.", category: MOBILIARIO, tags: ["mesa", "jantar", "cadeira", "sala"], builder: diningTable() }),
    entry({ id: "norte", title: "Indicação do norte", description: "Rosa dos ventos com a seta do norte.", category: ANOTACOES, tags: ["norte", "rosa dos ventos", "orientacao", "seta"], builder: northArrow() }),
    entry({ id: "nivel", title: "Marca de nível", description: "Marca de nível com o valor do atributo.", category: ANOTACOES, tags: ["nivel", "cota de nivel", "altitude"], builder: levelMark() }),
    entry({ id: "indicacao-corte", title: "Indicação de corte", description: "Traço de corte com a seta de visualização e a identificação.", category: ANOTACOES, tags: ["corte", "secao", "indicacao"], builder: sectionMark() }),
    entry({ id: "arvore", title: "Árvore (copa 2 m)", description: "Símbolo de árvore para paisagismo, ø2 m.", category: ANOTACOES, tags: ["arvore", "paisagismo", "vegetacao"], builder: tree() }),
    entry({ id: "vaga-automovel", title: "Vaga de automóvel", description: "Vaga de 2,50 × 5,00 m com o número.", category: ANOTACOES, tags: ["vaga", "estacionamento", "garagem", "automovel"], builder: parking() })
  ]
);
