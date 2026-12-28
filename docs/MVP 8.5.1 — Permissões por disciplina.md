# MVP 8.5.1 — Permissões por disciplina

Roadmap 8.5. Completa o [MVP 8.5 — RBAC](<MVP 8.5 — RBAC.md>): além do papel no projeto, cada **disciplina** tem as
suas camadas e os seus responsáveis. Os demais editores veem essas camadas, mas não as alteram.

## Modelo

- **Disciplina** (por projeto): nome (único, sem diferenciar maiúsculas), camadas (nomes; `*` vale qualquer trecho;
  comparação sem diferenciar maiúsculas) e responsáveis (usuários da empresa).
- Camada **fora de qualquer disciplina** é livre para todo editor.
- Uma camada em várias disciplinas é liberada a quem estiver em **qualquer** uma delas.
- **Dono, mantenedor e administrador** (permissão `discipline:manage`) alteram tudo. Leitor não altera nada, como antes.

Os papéis citados no roadmap correspondem aos já existentes, sem papéis novos:

| Roadmap                 | No sistema                                |
| ----------------------- | ----------------------------------------- |
| Desenhista, projetista  | Editor, responsável pelas suas disciplinas |
| Coordenador, revisor    | Mantenedor                                |
| Administrador           | Administrador da empresa                  |
| Cliente                 | Convidado / leitor                        |

## O que é protegido

Para quem não é responsável, é recusada qualquer mudança em:

- objetos das camadas da disciplina (criar, editar, apagar, mover para dentro ou para fora), no modelo e nos layouts;
- a própria camada (renomear, apagar, cor, tipo e espessura de linha) e criar camada com nome da disciplina;
- definição de bloco usada por uma inserção dessas camadas (inclusive bloco aninhado);
- estilo de cota usado por uma cota dessas camadas.

Ligar/desligar, travar e reordenar camadas continuam livres.

## Kernel (`packages/cad-core/src/disciplines.ts`)

`findDisciplineViolations(antes, depois, restrições)` compara dois documentos; `createDisciplineGuard` entra no
`CommandHistory.setGuard`, então comando, desfazer e refazer são recusados do mesmo jeito.

## Backend (`apps/api`)

- Tabelas `project_disciplines` e `discipline_users` (migration `0009`).
- `GET /api/v1/projects/:id/disciplines` devolve as disciplinas e as **restrições de quem pergunta**; `POST`, `PUT` e
  `DELETE` exigem `discipline:manage` e entram na auditoria.
- A API não importa o kernel: `modules/rbac/layerRules.ts` aplica a mesma regra sobre o JSON. As duas implementações
  passam pelos mesmos casos (`packages/cad-core/test-vectors/discipline-restrictions.json`).
- **Salvar** e **checkout** recusam com 403 a mudança em camada alheia, nomeando a camada e a disciplina.
- **Edição ao vivo:** a operação recebe `nack` (`discipline`) e não é difundida; objetos alheios não são travados pela
  seleção; mudar disciplinas ou membros vale na hora para quem está com o desenho aberto (mensagem `restrictions`).
- Merge e exclusão de desenho já exigem mantenedor.

## App web

- Painel Nuvem → **Disciplinas** (`CadDisciplinesSection.tsx`): criar, editar e excluir; camadas do desenho aberto
  oferecidas como sugestão; marcar responsáveis.
- Painel Layers: selo **só leitura · Disciplina**, sem renomear, apagar, cor ou estilo de linha.
- Propriedades: aviso de somente leitura na seleção; o editor recusa a alteração e explica.
- Se a camada ativa for de outra disciplina, o editor troca para uma livre e avisa.
- Editor de blocos: avisa ao abrir um bloco que não poderá ser salvo.

## Testes

- Kernel: `disciplines.test.ts` (casos compartilhados, guarda e uso de bloco).
- API: `layerRules.test.ts` (os mesmos casos) e `disciplines.test.ts` (rotas, salvar, checkout, ao vivo, auditoria).
- Web: restrições na sessão de colaboração.
- Conferido no navegador com duas contas: aviso ao abrir, exclusão recusada, camada livre editável, liberação ao vivo
  e formulário de disciplinas.

## Limites conhecidos

- A regra vale para **desenhos da nuvem**. Arquivo local ou exportado não tem restrição (o servidor continua
  recusando quando alguém tenta salvar de volta).
- Ligar/desligar e travar uma camada continuam compartilhados: valem para todos, inclusive os responsáveis por ela.
- Dados do desenho que não pertencem a uma camada (georreferência, unidades, cadastro de alinhamentos sem desenho)
  não são de nenhuma disciplina.
- As restrições são lidas do projeto; não há exceção por desenho.
