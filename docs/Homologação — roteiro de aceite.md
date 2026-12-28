# Homologação — roteiro de aceite

Para a equipe da empresa conferir o sistema com **desenhos reais**, antes de usar em projeto. O ambiente está em
[MVP 8.8 — Homologação](MVP%208.8%20%E2%80%94%20Homologa%C3%A7%C3%A3o.md).

## Como registrar

Uma cópia deste arquivo por disciplina. Em cada linha: **OK**, **NOK** (com o que aconteceu) ou **NA**. Todo NOK
recebe uma gravidade:

| Gravidade | Significa |
| --- | --- |
| **Impeditivo** | Perde trabalho, mostra medida errada ou impede a entrega de um desenho |
| **Importante** | Há como contornar, mas custa tempo |
| **Menor** | Aparência ou comodidade |

**Aceite da disciplina:** nenhum impeditivo em aberto e os importantes com decisão registrada (corrigir ou conviver).

Separar antes, por disciplina: pelo menos 3 desenhos reais (DWG ou DXF), um deles grande, a plotagem em PDF de cada
um feita no AutoCAD e **uma medida conhecida** de cada desenho (ex.: um vão de 3,20 m).

## 0. Antes das pessoas — conferência automática (quem hospeda)

| # | Passo | Esperado | Resultado |
| --- | --- | --- | --- |
| 0.1 | Rodar os testes contra o ambiente (`E2E_BASE_URL`) | Todos passam | |
| 0.2 | Rodar a conferência dos desenhos sobre a pasta separada | Nenhum arquivo com **falha** | |
| 0.3 | Ler o `relatorio.md`: cada "atenção" | Explicada ou registrada como NOK | |

## 1. Todos os usuários

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 1.1 | Aceitar o convite recebido por e-mail e definir a senha | Entra no editor | | |
| 1.2 | Importar DWG/DXF real (aba Arquivo) | Abre; o resumo lista o que ficou de fora | | |
| 1.3 | Medir a medida conhecida (cota linear) | Valor igual ao do AutoCAD; se não, "Corrigir unidade…" resolve | | |
| 1.4 | Comparar a tela e o PDF (Ctrl+P) com a plotagem do AutoCAD | Geometria, textos, cotas e hachuras conferem | | |
| 1.5 | Camadas: ocultar, travar, trocar cor e tipo de linha | Como no AutoCAD | | |
| 1.6 | Desenhar linha, polilinha, retângulo, círculo e arco digitando medidas (`10`, `@5,3`, `@10<45`) | Medidas exatas; Y para cima | | |
| 1.7 | Snaps (extremidade, meio, centro, interseção, perpendicular), Ortho e grid | Pegam o ponto esperado | | |
| 1.8 | Move, Copy (grip), Rotate, Mirror, Offset, Trim, Extend, Fillet | Resultado correto; desfazer volta | | |
| 1.9 | Recarregar a página no meio do trabalho | O desenho continua lá | | |
| 1.10 | Salvar na nuvem, fechar e abrir em outro computador | Mesmo desenho | | |
| 1.11 | Exportar DXF (R2018) e abrir no AutoCAD | Abre sem erro, com camadas, blocos e cotas | | |
| 1.12 | Desenho grande: pan, zoom e seleção | Sem travar de modo a atrapalhar | | |

## 2. Civil e arquitetura

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 2.1 | Novo desenho → template civil (ABNT) | Camadas, estilo de cota e folha do template | | |
| 2.2 | Biblioteca: inserir porta, janela e louça | Tamanho real e camada certa | | |
| 2.3 | Editar um bloco (duplo clique) e salvar | Todas as inserções atualizam | | |
| 2.4 | Hachurar uma alvenaria clicando dentro | Contorno detectado, com ilhas | | |
| 2.5 | Cotas lineares, alinhadas, raio e angular; mover com Stretch | A cota acompanha e recalcula | | |
| 2.6 | Cota de nível e declividade (NIVEL, DECLIVIDADE) | Texto e unidade corretos | | |
| 2.7 | Inserir folha, preencher o carimbo e criar layout com janela na escala | Carimbo legível; escala confere com régua no PDF | | |
| 2.8 | Numerar folhas e exportar a lista | n/N corretos | | |

## 3. Topografia e infraestrutura

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 3.1 | Georref.: datum, fuso e origem | E/N na barra de status conferem com um marco conhecido | | |
| 3.2 | Importar o CSV de pontos de um levantamento real | Quantidade, nomes e cotas corretos | | |
| 3.3 | Gerar TIN e curvas, com linhas de quebra | Curvas coerentes com o terreno; comparar com o Civil 3D | | |
| 3.4 | Alinhamento, perfil e greide | Estacas e cotas conferem | | |
| 3.5 | Seções transversais e volumes de corte e aterro | Diferença aceitável em relação ao Civil 3D (anotar o valor) | | |
| 3.6 | Tabela de coordenadas de um lote | Área, perímetro e vértices corretos | | |
| 3.7 | Exportar DXF com "UTM reais" | No AutoCAD, as coordenadas são as UTM | | |

## 4. Elétrica

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 4.1 | Template elétrica sobre a planta do civil | Camadas criadas sem perder as existentes | | |
| 4.2 | Lançar símbolos da biblioteca (tomadas, luminárias, quadro) | Símbolos no padrão do escritório | | |
| 4.3 | Blocos com atributos: preencher circuito e potência; exportar CSV | A lista confere com o desenho | | |
| 4.4 | Importar a biblioteca da empresa (painel Library → Importar DXF) | Símbolos com nome, categoria e ponto de inserção certos | | |
| 4.5 | Eletrodutos com linha e arco, por camada | Tipo e espessura de linha no PDF | | |

## 5. Hidráulica

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 5.1 | Template hidráulica sobre a planta | Camadas por sistema (fria, quente, esgoto) | | |
| 5.2 | Conexões e peças da biblioteca | Tamanho real e encaixe pelos snaps | | |
| 5.3 | Tubulação com polilinha, Offset e Fillet | Traçado correto | | |
| 5.4 | Declividade em tubos de esgoto | % e sentido corretos | | |
| 5.5 | Folha e PDF na escala | Legível impresso | | |

## 6. Mecânica

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 6.1 | Template mecânica (NBR 8403/10126) | Linhas de eixo, contorno e ocultas corretas | | |
| 6.2 | Desenhar uma peça real com cotas de diâmetro e raio | Valores iguais aos do projeto | | |
| 6.3 | Array polar (furação) e Mirror | Posições exatas | | |
| 6.4 | Elipse, spline, Trim e Chamfer | Resultado correto | | |
| 6.5 | Exportar DXF e abrir no sistema de fabricação ou no AutoCAD | Geometria na unidade certa | | |

## 7. Coordenação (trabalho em equipe)

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 7.1 | Criar projeto, convidar membros e definir papéis | Cada um vê e faz só o que o papel permite | | |
| 7.2 | Definir disciplinas (camadas e responsáveis) | Quem não responde pela camada não a altera | | |
| 7.3 | Duas pessoas no mesmo desenho | Alterações aparecem na hora; bloqueios respeitados | | |
| 7.4 | Desligar a rede de um computador, editar e religar | As alterações são enviadas sem duplicar | | |
| 7.5 | Commit, branch, merge request, aprovar e mesclar | Histórico e resultado corretos; conflito avisado | | |
| 7.6 | Auditoria do projeto | Registra quem fez o quê | | |

## 8. Operação (quem hospeda)

| # | Passo | Esperado | OK / NOK | Observação |
| --- | --- | --- | --- | --- |
| 8.1 | Esperar a primeira cópia e ver `/ops/backups` | Sucesso e conferida | | |
| 8.2 | **Restaurar** uma cópia, seguindo o MVP 8.7.1 | Os desenhos voltam | | |
| 8.3 | Copiar `backups/` para outro equipamento (rotina) | Cópia fora do servidor | | |
| 8.4 | Reiniciar o servidor | Tudo volta sozinho | | |
| 8.5 | Ver `/ops/errors` no fim da semana | Cada erro explicado ou registrado | | |

## Não registrar como defeito (limites já conhecidos)

- DWG é só leitura; imagens raster não são lidas; fonte do PDF só latina.
- Sem transição, superelevação e superlargura no traçado; sem transformação entre datums.
- Janela de layout só retangular e sem editar o modelo por dentro dela.
- Uma instância da API (sem alta disponibilidade).

A lista completa está na seção "Limites conhecidos" de cada documento em `docs/`. Se um deles impedir o trabalho,
registre assim mesmo, como NOK.

## Termo de aceite

| Disciplina | Responsável | Data | Impeditivos | Importantes | Aceito? |
| --- | --- | --- | --- | --- | --- |
| Civil e arquitetura | | | | | |
| Topografia | | | | | |
| Elétrica | | | | | |
| Hidráulica | | | | | |
| Mecânica | | | | | |
| Coordenação | | | | | |
| Operação | | | | | |
