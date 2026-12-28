# MVP 8.6.1 — Testes ponta a ponta

Roadmap 8.6. Os testes de unidade continuam em cada pacote; estes usam o produto como uma pessoa usa.

## Como rodar

```bash
npm run test:e2e:install   # uma vez: baixa o Chromium do Playwright
npm run test:e2e           # compila os pacotes, confere os tipos e roda a suíte
```

A suíte sobe sozinha e encerra ao terminar:

- **API** de verdade, com o canal em tempo real, sobre PostgreSQL em memória (PGlite) — `e2e/apiServer.ts`, porta 5391;
- **app web compilado** para produção (`/app/`), servido por `vite preview`, porta 5392.

Nada toca o banco ou os dados locais de quem roda. As portas mudam com `E2E_API_PORT` e `E2E_WEB_PORT`.

## Cenários

| Arquivo                 | O que cobre                                                                                              |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `drawing.spec.ts`       | Desenhar com o mouse e digitando, cotar com snap, desfazer/refazer, recuperar depois de recarregar       |
| `drawing.spec.ts`       | Salvar em JSON e reabrir; exportar SVG, DXF e PDF; importar SVG e DXF de volta                           |
| `cloud.spec.ts`         | Cadastro, login, projeto, salvar, commit, branch, ver mudanças, merge request, merge, reabrir noutro navegador |
| `collaboration.spec.ts` | Duas pessoas: alteração ao vivo; disciplina criada pela tela, recusa e liberação na hora                 |

Regras da suíte:

- qualquer erro no console ou exceção não tratada reprova o teste;
- as coordenadas são do desenho: `Editor.calibrate()` mede a vista pelo que a barra de status mostra, sem depender de
  posição fixa de pixel;
- cada teste cria a própria empresa, então rodam em paralelo.

## CI

O job **Testes ponta a ponta** roda no Linux, ao lado do job de compilação e testes; em falha, o relatório e os rastros
ficam guardados por 7 dias. O CI passou a rodar também nas branches `feature/**`, para validar antes do merge.

## Limites conhecidos

- Só Chromium (Chrome e Edge). Firefox e Safari não são testados.
- A colagem no Nginx (rotas `/`, `/entrar`, proxy de `/api`) não entra: fica para a homologação (8.8).
- DWG, impressão em impressora, envio de e-mail e bibliotecas na nuvem não têm cenário aqui; têm testes de unidade ou
  de API.
