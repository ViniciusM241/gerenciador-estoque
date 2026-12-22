# Gerenciador de Estoque

Sistema interno de uma loja de camisetas que vende na Shopee. A especificação completa está em [ARQUITETURA.md](ARQUITETURA.md).

- **API:** NestJS 12 + Sequelize (`sequelize-typescript`) + PostgreSQL 16. O schema é criado **somente por migrations** (`sequelize-cli`).
- **Web:** Vite + React 19 + TypeScript `strict` + React Router + TanStack Query + Tailwind + Zod + `read-excel-file` + `zxing-wasm`.

```
api/
  database/migrations/   migrations (schema, triggers, check_balances, seeds)
  src/                   módulos NestJS (auth, catalog, stock, purchases, listings, imports, orders, report, batches, returns, settings, health)
  test/                  testes de integração (Vitest + Postgres real)
web/
  src/domain/            regras puras: planilha, variação, rastreio, datas (+ testes)
  src/features/          telas: relatório, importação, composição, conferência, lotes, estoque, compras...
  src/lib/               cliente da API, autenticação, leitor de códigos
private/                 planilhas reais — NÃO versionar (está no .gitignore)
tests/fixtures/          somente dados fictícios
.github/workflows/       CI + sonda e backup diário
```

## Adaptações em relação ao ARQUITETURA.md

O documento foi escrito para Supabase, sem servidor próprio. Aqui a pedido usamos **NestJS + Sequelize**; o que mudou:

| No documento                              | Nesta implementação                                                                                                                                                                                       |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supabase Auth + `app_members` + RLS        | Tabela `users` + `app_members`, JWT emitido pela API. Um guard global exige token válido **e** participação em `app_members` em toda rota. Sem cadastro público: usuários são criados por script. |
| Funções SQL `SECURITY DEFINER`             | Serviços do Nest, cada um em **uma transação**. Saldos bloqueados com `SELECT ... FOR UPDATE` em ordem de `item_id`; operações com vários pedidos usam um lock consultivo (`pg_advisory_xact_lock`).    |
| Saldos = soma das movimentações            | Garantido **no banco**: o trigger de `stock_movements` atualiza `stock_balances`; `UPDATE`/`DELETE`/`TRUNCATE` em movimentações são bloqueados por trigger; `check_balances()` é função SQL.            |
| Storage privado do Supabase                | Em produção, bucket **privado** do Supabase Storage acessado só pela API com a chave de serviço (`SUPABASE_*`); em desenvolvimento, pasta local (`STORAGE_DIR`). O navegador nunca acessa o bucket: a API confere o login e entrega a imagem. |
| Seção 7: "Nada é criado automaticamente" e "o usuário confirma uma vez por SKU" | A pedido, **a importação diária faz tudo**: na mesma transação, configura os anúncios novos (por escolha na prévia ou dedução segura: siglas → sigla na variação; "personaliz" → personalizada; "lisa/básica" no título → lisa; senão fica para a Composição), cria cores, tamanhos, estampas e combinações que faltam e confirma as composições lidas sem ambiguidade, de modo que os pedidos já reservam. A prévia lista tudo com caixas de marcar; o que for desmarcado não é criado. Itens novos nascem com saldo zero, sem movimentação. A tela de Composição fica para as exceções. |
| Cadastros: exclusão e migração (pedido posterior, não previsto na arquitetura) | Cor, tamanho, tipo de peça e estampa podem ser **excluídos** só se não tiverem histórico. Com histórico, são **migrados** para outro cadastro (`api/src/catalog/catalog-admin.ts`): os saldos passam por novas movimentações (saída na origem, entrada no destino; reservas peça a peça), composições, peças de pedido, compras e anúncios passam a apontar para o destino, e a origem fica oculta (`merged_into_id`) como apelido — a importação lê "ADULTO G" como "G" e não o recria. Nenhuma movimentação antiga é alterada. |
| Site estático puro; Vercel só no desenvolvimento | O frontend continua gerando `web/dist/` estático e portátil. A API roda como função na Vercel por um arquivo de entrada fino (`api/api/index.js` → `src/serverless.ts`); o mesmo código roda com `node dist/main.js` em qualquer servidor Node. **A Vercel gratuita (Hobby) é usada só para testes/homologação**: os termos dela não permitem uso comercial. Antes de operar a loja, troque para um plano pago ou outra hospedagem. |

O frontend nunca grava saldos nem movimentações diretamente: só chama endpoints da API. A prévia da importação é uma execução completa em transação **revertida**.

## Como rodar (desenvolvimento)

Pré-requisitos: Node 22+ e Docker.

```bash
docker compose up -d                     # Postgres dev (5433) e de teste (5435)

cd api
cp .env.example .env                     # ajuste JWT_SECRET
npm install
npm run db:migrate                       # cria o banco pelas migrations
npm run build
npm run user:create -- voce@exemplo.com "senha-forte-aqui" "Seu nome"
npm run dev                              # http://localhost:3000/api

cd ../web
npm install
npm run dev                              # http://localhost:5173 (proxy /api → 3000)
```

Outros comandos da API: `npm run db:migrate:undo` (desfaz a última), `npm run migration:create -- nome` (nova migration), `npm test`.

## Deploy de testes (Vercel Hobby + Supabase)

> **Somente homologação.** A Vercel Hobby não permite uso comercial. Para operar a loja, use o plano Pro ou outra hospedagem; nada no código depende da Vercel.

São dois projetos na Vercel a partir do mesmo repositório (API e site) e um projeto no Supabase.

### 1. Supabase

1. Crie o projeto na mesma região das funções da Vercel (`regions` em [api/vercel.json](api/vercel.json)): hoje **West US (Oregon, us-west-2)** ↔ `pdx1`. Para São Paulo, use **sa-east-1** ↔ `gru1`.
2. **Project Settings → Database**: anote a senha e baixe o certificado em **SSL Configuration** (vai em `DATABASE_CA_CERT`).
3. Em **Connect**, copie duas strings:
   - **Transaction pooler** (porta `6543`): para a API (`DATABASE_URL` na Vercel);
   - **Session pooler** (porta `5432` do pooler): para migrations, criação de usuários e backup.
4. **Storage → New bucket** `prints`, **privado** (desmarque "Public bucket"). Não crie políticas: só a API acessa, com a chave de serviço.
5. **Project Settings → API**: copie a URL do projeto e a chave `service_role` (só para a API; **nunca** no site).
6. Migrations e primeiro usuário, da sua máquina, pela string do **session pooler**:

   ```bash
   cd api
   export DATABASE_URL='postgres://postgres.<ref>:<senha>@aws-0-sa-east-1.pooler.supabase.com:5432/postgres'
   export DATABASE_CA_CERT="$(cat ~/Downloads/prod-ca-2021.crt)"
   npm run db:migrate
   npm run build && npm run user:create -- voce@exemplo.com "senha forte" "Seu nome"
   ```

   A migration `20261221000008-lock-public-schema` liga RLS em todas as tabelas e revoga o acesso dos papéis `anon`/`authenticated` do Supabase, que expõe o schema `public` pela Data API. Toda tabela nova precisa de `ENABLE ROW LEVEL SECURITY` na própria migration. Opcional: desligue a Data API em **Project Settings → Data API**, já que o sistema não a usa.

### 2. API na Vercel

**Add New → Project**, importe o repositório e defina **Root Directory = `api`**. O resto vem de [api/vercel.json](api/vercel.json) (build, região `pdx1`, função `api/index.js` com até 300 s, todas as rotas para ela).

| Variável | Valor |
| --- | --- |
| `DATABASE_URL` | string do **transaction pooler** (6543) |
| `DATABASE_CA_CERT` | conteúdo do certificado baixado (pode colar com quebras de linha) |
| `DB_POOL_MAX` | `3` |
| `JWT_SECRET` | 32+ caracteres aleatórios (`openssl rand -base64 48`); a API não sobe com segredo fraco |
| `WEB_ORIGIN` | URL do site, ex. `https://estoque-web.vercel.app` (sem barra no fim) |
| `HEARTBEAT_TOKEN` | token aleatório |
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | chave `service_role` |
| `SUPABASE_BUCKET` | `prints` |

Teste: `https://<api>.vercel.app/api/health` deve responder `{"ok":true}`.

### 3. Site na Vercel

Outro projeto do mesmo repositório com **Root Directory = `web`** ([web/vercel.json](web/vercel.json): rotas da SPA e cabeçalhos de segurança).

| Variável | Valor |
| --- | --- |
| `VITE_API_URL` | URL da API, ex. `https://estoque-api.vercel.app` (sem `/api`) |

A Content Security Policy do build passa a liberar só o próprio site e essa URL. Se mudar a URL da API, faça novo deploy do site; se mudar a do site, atualize `WEB_ORIGIN` na API.

### 4. Depois do primeiro deploy

- Secrets do GitHub para a sonda e o backup diários: `DATABASE_URL` (**session pooler**) e `BACKUP_PASSPHRASE`.
- Siga a **Implantação (primeiro uso)** abaixo: cadastros, contagem inicial, data de corte, importação.

### Limites a conhecer

- **Corpo de requisição de 4,5 MB** nas funções da Vercel. A importação envia só as 13 colunas necessárias (um mês costuma ficar bem abaixo disso); imagens de estampa até 4 MB.
- **Partida a frio:** a primeira requisição depois de um tempo parado leva alguns segundos.
- O Supabase gratuito pausa após dias sem uso; a sonda diária reduz esse risco, sem garantia.

## Implantação (primeiro uso)

1. Cadastre cores, tamanhos, tipos de peça, estampas e crie os itens pela **grade** (Cadastros).
2. Faça a **contagem inicial** (Estoque → Contagem).
3. Grave a **data de corte** (Configurações). A importação é recusada sem ela.
4. Exporte o relatório **Todos** da Shopee e importe em seguida.
5. Configure os anúncios novos e confirme as composições (Composição).

## Testes

```bash
cd api && npm test     # integração com Postgres real (recria o banco de teste via migrations)
cd web && npm test     # regras puras + pipeline .xlsx fictício
```

Planilhas reais: coloque `Order.toship*.xlsx` e `Order.all*.xlsx` em `private/` e rode `cd web && npm test`; os testes da Fase 2 com os números esperados são executados só quando os arquivos existem e imprimem apenas contagens.

### Critérios de aceite

| Fase | Critério                                                         | Como é verificado                                        |
| ---- | ---------------------------------------------------------------- | -------------------------------------------------------- |
| 1    | Usuário fora de `app_members` não lê nem escreve                 | `api/test/stock-flow.spec.ts`                            |
| 1    | Grade cria várias combinações de uma vez                         | idem                                                     |
| 1    | `check_balances()` sem diferenças após os testes                 | idem (último teste)                                      |
| 1    | Movimentações não podem ser editadas nem apagadas                | idem (trigger)                                           |
| 2    | Todos os casos da seção 7                                        | `web/src/domain/variation.test.ts`                       |
| 2    | Importação cria cadastros e confirma composições (idempotente) | `api/src/domain/discover.spec.ts`, `api/test/stock-flow.spec.ts` |
| 2    | Excluir cadastro sem histórico; migrar tamanho/cor com saldo, reservas e apelido na importação | `api/test/stock-flow.spec.ts` |
| 2    | Reimportar o mesmo arquivo gera zero movimentos                  | `api/test/stock-flow.spec.ts`                            |
| 2    | Importações simultâneas não duplicam reservas                    | idem                                                     |
| 2    | Nenhum dado pessoal na rede, banco ou log                        | schema `.strict()` no cliente e na API + testes de extração |
| 2    | Números do `Order.toship` / `Order.all` de 21/12/2026            | `web/src/domain/private-sheets.test.ts` (**rodar localmente**) |
| 3    | Tabela de exemplos de compra                                     | `api/test/stock-flow.spec.ts`                            |
| 3    | Estampa só é reservada quando definida                           | idem                                                     |
| 3    | Pedido sem peças suficientes não aparece como pronto             | idem                                                     |
| 4    | Três formas de rastreio levam ao pedido certo                    | idem                                                     |
| 4    | 4 caracteres repetidos mostram a lista                           | idem                                                     |
| 4    | Embalar em dois aparelhos ao mesmo tempo gera uma única baixa    | idem                                                     |
| 4    | Embalar e depois importar "enviado" gera uma única baixa         | idem                                                     |
| 4    | QR Code/código de barras, declaração ignorada, dois rastreios    | lógica em `web/src/lib/scanner.ts`; **prova de conceito com etiquetas reais pendente** |
| 4    | Folha A4 imprime sem cortar fichas                               | **conferir na impressora**                               |
| 5    | Restauração de backup testada                                    | passo automático no workflow `backup.yml`                |
| 5    | Site publicado a partir de `dist/` em uma segunda hospedagem     | **pendente** (manual)                                    |
| 5    | Contagem inicial e data de corte ensaiadas                       | **pendente** (manual)                                    |

## Segurança e operação

- Defina `JWT_SECRET` forte e `WEB_ORIGIN` com a URL do site; com `NODE_ENV=production` ou na Vercel, a API se recusa a subir sem eles. Em produção use HTTPS (a câmera exige).
- Conexão com o banco fora de `localhost` exige TLS com verificação do certificado (`DATABASE_SSL=verify` + `DATABASE_CA_CERT`); `DATABASE_SSL=require` só criptografa, sem conferir o servidor.
- O build do site injeta uma Content Security Policy restrita ao próprio site e à API (`VITE_API_URL`).
- A API não registra corpos de requisição; o schema da importação rejeita qualquer campo além dos 13 permitidos.
- `web/public/_redirects` (Netlify/Cloudflare Pages) e `web/vercel.json` (Vercel) redirecionam as rotas da SPA para `index.html`. Em outros hosts, configure o equivalente.

### Sonda e backup

O workflow [.github/workflows/backup.yml](.github/workflows/backup.yml) roda diariamente: atualiza `heartbeats`, faz `pg_dump` com a versão do servidor (`PG_MAJOR`), **restaura num banco limpo e confere `check_balances()`**, criptografa com GPG e guarda como artefato por 30 dias. Secrets: `DATABASE_URL` e `BACKUP_PASSPHRASE`.

Restauração manual:

```bash
gpg --decrypt estoque-AAAAMMDD.dump.gpg > estoque.dump
createdb estoque_restaurado
pg_restore --no-owner --no-privileges -d estoque_restaurado estoque.dump
psql estoque_restaurado -c "SELECT * FROM check_balances();"   # deve voltar vazio
```

## Pontos em aberto (seção 14)

Mantidos os comportamentos seguros do documento: rastreio desconhecido na leitura → digitar os últimos 4 caracteres e o sistema aprende o código; anúncio novo exige escolher tipo de peça; kits sem sigla ficam pendentes até a composição manual; status desconhecido gera alerta sem efeito até ser associado em Configurações.
