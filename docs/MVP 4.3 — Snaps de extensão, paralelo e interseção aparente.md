# MVP 4.3 — Snaps avançados II (versão completa)

Completa o item 4.3 do roadmap com os três snaps que faltavam: **Extension**, **Parallel** e **Apparent Intersection**. Perpendicular, tangente e quadrante já existiam (3.11 a 3.13).

## Como funcionam

Os três dependem do que o cursor já tocou, como no AutoCAD:

- passar por uma **extremidade** a adquire (até 4, marcadas com uma cruz);
- passar **sobre uma linha, lado ou arco** o marca (as 2 últimas).

| Snap | Onde prende |
| --- | --- |
| Extension | No prolongamento de uma linha ou arco, além da extremidade adquirida |
| Parallel | Na direção de uma aresta marcada, a partir do ponto anterior do desenho |
| Apparent Intersection | Onde duas arestas adquiridas ou marcadas se cruzariam se prolongadas (reta × reta, reta × círculo, círculo × círculo) |

Cada um mostra o marcador próprio e o caminho tracejado. O rastreamento recomeça ao escolher um ponto, trocar de comando ou de espaço, ou quando o desenho muda.

**Prioridade:** os snaps sobre os objetos vencem os rastreados; a interseção aparente vem logo abaixo da real.

## Código

- `cad-geometry/snapTracking.ts`: aquisição e os três cálculos (funções puras); `findBestSnap` recebe o rastreamento.
- `cad-tools/ObjectSnapService`: guarda a memória (`resetTracking`).
- `cad-renderer/overlays.ts`: marcadores, caminhos e cruzes; rótulos numa tabela que o compilador confere.
- App: caixas **Extension**, **Parallel** e **Apparent** nas opções de snap (ligadas por padrão), lembradas no navegador.

## Testes

- `cad-geometry/snapTracking.test.ts`: aquisição, extensão de reta e de arco, paralelo, interseção aparente, prioridades e desligamento.
- `cad-tools/snaps/snapTracking.test.ts`: memória e limpeza no serviço.
- Navegador interno: os três snaps sobre um desenho de teste, sem erros no console.

## Limites conhecidos

- Elipses e splines não entram no rastreamento.
- A aquisição é imediata (o AutoCAD espera o cursor parar um instante).
- Não há rastreamento polar nem interseção entre um caminho paralelo e uma extensão.
- A distância ao longo da extensão não pode ser digitada.
