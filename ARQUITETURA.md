# Gerenciador de Estoque: arquitetura e plano de implementação

Documento de referência para o Claude Code. Sistema interno de **uma única loja** de camisetas que vende na Shopee.

## 0. Instruções para o agente

1. Implemente uma fase por vez (seção 13). Só avance quando os critérios de aceite da fase passarem.
2. Não invente dados da Shopee. O que ainda não foi confirmado está na seção 14; use o comportamento seguro indicado ali.
3. **Toda alteração de estoque passa por função SQL transacional.** O frontend nunca escreve em saldos ou movimentações.
4. **Nunca grave, registre em log, envie ou versione dados de compradores.** Planilhas reais ficam em `private/`, listada no `.gitignore`. Os testes versionados usam apenas dados fictícios.
5. Interface em português do Brasil. Código, tabelas e colunas em inglês.
6. Se uma regra deste documento parecer errada ou contraditória, pergunte antes de contorná-la.

## 1. Objetivo

- Controlar camisetas lisas (cor + tamanho) e estampas como estoques separados.
- Importar a planilha de pedidos da Shopee e reservar as peças de cada pedido.
- Informar com quais clientes falar, o que comprar e o que pode ser separado.
- Substituir a anotação manual no verso da etiqueta por uma tela de conferência com leitura de código e uma folha A4 por lote.

**Fora da primeira versão:** API da Shopee, outros marketplaces, nota fiscal, financeiro, múltiplas lojas e importação ou alteração do PDF das etiquetas.

## 2. Contexto e restrições

| Fato                                                            | Consequência                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------- |
| Loja cadastrada no CPF, sem acesso à API                        | Entrada de pedidos por planilha                                |
| Somente planos gratuitos                                        | Sem servidor próprio; processamento no navegador e no Postgres |
| Vercel gratuita não permite uso comercial                       | Vercel só no desenvolvimento; site estático e portátil         |
| Supabase gratuito pausa por baixa atividade e não inclui backup | Sonda e backup diários                                         |
| Kits montados na hora                                           | Estoque por peça, nunca por kit                                |
| Estampa aplicada somente após o pedido                          | Camiseta e estampa são itens distintos                         |
| Etiqueta térmica, uma por pedido                                | Nenhuma impressão térmica adicional                            |

## 3. Stack

- **Frontend:** Vite, React, TypeScript em modo `strict`, React Router, TanStack Query, Tailwind CSS, Zod
- **Backend:** Supabase (Postgres, Auth, Storage para imagens de estampas)
- **Planilha:** `read-excel-file`, no navegador
- **Leitura pela câmera:** `zxing-wasm` (não depender da API nativa `BarcodeDetector`, ausente em alguns navegadores)
- **Impressão A4:** HTML com CSS `@media print`
- **Testes:** Vitest, pgTAP e Playwright
- **Automação:** GitHub Actions em repositório privado

Não use recursos exclusivos da Vercel. O build deve gerar uma pasta `dist/` publicável em qualquer hospedagem estática com HTTPS (exigido pela câmera). Configure o redirecionamento das rotas da SPA para `index.html`.

```
Planilha .xlsx ─┐                           ┌─ Tela de conferência
                ├─> Navegador (React) ──────┼─ Relatório
Câmera / USB ───┘     │  filtra os dados    └─ Folha A4
                      │  pessoais
                      v
              Supabase: Auth + RLS + funções SQL
                      ^
              GitHub Actions: sonda + backup
```

### Estrutura

```
src/
  domain/        # regras puras: planilha, variação, rastreio
  features/      # catalog, stock, imports, report, packing, purchases
  components/
  lib/           # cliente supabase, datas, tipos gerados
supabase/
  migrations/
  tests/         # pgTAP
tests/fixtures/  # somente dados fictícios
private/         # arquivos reais, NÃO versionar
.github/workflows/
```

## 4. Vocabulário

| Termo           | Significado                                                    |
| --------------- | -------------------------------------------------------------- |
| Item de estoque | Uma peça lisa (tipo + cor + tamanho) **ou** uma estampa        |
| Tipo de peça    | Camiseta adulto, infantil, dry fit, bermuda etc.               |
| Anúncio         | Produto da Shopee, identificado pelo SKU principal             |
| SKU             | Variação vendida; pode representar 1 camiseta ou um kit        |
| Composição      | Peças que uma unidade do SKU consome                           |
| Peça            | Uma camiseta de um pedido, com sua estampa, se houver          |
| Lote            | Conjunto de pedidos com envio organizado, preparado de uma vez |

## 5. Modelo de dados

Todas as tabelas têm `id uuid` e `created_at timestamptz`, salvo indicação. Datas em `timestamptz`, exibidas em `America/Sao_Paulo`.

### Cadastros

- **`app_members`**: `user_id` (PK, FK `auth.users`)
- **`colors`**: `name`, `name_norm` único, `hex`, `active`
- **`garment_types`**: `name` único, `is_default`. Inicial: "Camiseta adulto" (padrão). Os demais são criados pelo usuário
- **`sizes`**: `code` único, `sort_order`. Iniciais: P, M, G, GG, G1, G2, G3. Foram vistos também `ADULTO M` e `INFANTIL 12`, tratados pela composição manual
- **`prints`**: `name`, `code`, `code_norm` único, `image_path`, `active`
- **`stock_items`**: `kind` (`garment` | `print`), `garment_type_id`, `color_id`, `size_id`, `print_id`, `min_qty` nulo ou ≥ 0, `unit_cost`, `active`
  - `garment` exige tipo, cor e tamanho e proíbe estampa; `print` faz o inverso
  - únicos parciais: (`garment_type_id`, `color_id`, `size_id`) e (`print_id`)
  - estampa de frente e verso é cadastrada como um único item (o conjunto)

### Estoque

- **`stock_balances`**: `item_id` (PK), `on_hand`, `reserved` ≥ 0, `incoming` ≥ 0
  - `on_hand` pode ficar negativo: impedir isso esconderia uma saída que já aconteceu. Mostre como "divergência de contagem".
- **`stock_movements`** (somente inserção): `item_id`, `type`, `delta_on_hand`, `delta_reserved`, `delta_incoming`, `order_piece_id`, `purchase_item_id`, `reason`, `user_id`, `idempotency_key` único
  - tipos: `initial_count`, `purchase_ordered`, `purchase_received`, `purchase_cancelled`, `adjustment`, `reserve`, `release`, `consume`, `undo_consume`, `return`
  - bloqueie `UPDATE` e `DELETE` por trigger; correções são novos movimentos
- **`purchases`**: `supplier`, `status`, `ordered_at`
- **`purchase_items`**: `purchase_id`, `item_id`, `qty_ordered`, `qty_received`

`livre = on_hand - reserved`. Os saldos devem sempre ser iguais à soma das movimentações; crie a função `check_balances()` para verificar.

### Anúncios e composição

- **`listings`**: `external_product_id` único, `title`, `garment_type_id`, `pieces_per_unit`, `print_mode`, `default_print_id`
  - `none`: camisetas lisas
  - `in_variation`: a sigla vem em cada camiseta da variação
  - `fixed`: todas usam `default_print_id`
  - `custom`: estampa definida com o cliente
- **`listing_print_codes`**: `listing_id`, `code_norm`, `print_id`; único (`listing_id`, `code_norm`). Necessário porque "1" ou "estampa 1" significam estampas diferentes em cada anúncio
- **`skus`**: `listing_id`, `sku_raw`, `sku_norm` único, `variation_name`, `size_code`, `composition_status` (`pending` | `confirmed`), `last_published_qty`
- **`sku_components`**: `sku_id`, `position`, `garment_item_id`, `print_item_id`, `requires_custom_print`; único (`sku_id`, `position`)

### Pedidos

- **`orders`**: `external_id` único, `status` interno, `external_status`, `ordered_at`, `paid_at`, `ship_by` (pode ser nulo), `packed_at`, `packed_by`, `is_historical`
- **`order_tracking_codes`**: `order_id`, `code_norm` único, `raw_value`, `first_seen_at`. Um pedido pode acumular códigos; nunca apague o anterior
- **`order_lines`**: `order_id`, `sku_id`, `qty`, `returned_qty`, `status` (`pending` | `expanded`); único (`order_id`, `sku_id`)
- **`order_pieces`**: `order_line_id`, `unit_index`, `position`, `garment_item_id`, `print_item_id`, `print_status` (`none` | `defined` | `awaiting_customer`), `custom_print_note`, `custom_print_ready`, `state` (`reserved` | `consumed` | `released` | `returned`), `finished_piece_id` (peça pronta usada no lugar de camiseta + estampa); único (`order_line_id`, `unit_index`, `position`)
- **`status_map`**: `pattern`, `match` (`exact` | `prefix`), `internal_status`
- **`imports`**: `file_name`, `file_hash`, `summary jsonb`, `user_id`
- **`batches`** e **`batch_orders`**: lote e pedidos com `sequence`
- **`return_reviews`**: `order_piece_id`, `resolution`, `resolved_at`
- **`finished_pieces`**: `garment_item_id`, `print_item_id`, `custom_print_note`, `qty` (camisetas já estampadas que retornaram)
- **`settings`**: `stock_cutoff_at`
- **`heartbeats`**: `id` fixo = 1, `last_seen_at`

`order_pieces` é uma fotografia da composição no momento da expansão. Alterar depois a composição de um SKU **não** muda pedidos já expandidos.

## 6. Importação da planilha

### 6.1 Formato confirmado

Arquivo `.xlsx`, aba `orders`, **todos os valores como texto**. O relatório "Todos" (`Order.all`) tem 70 colunas e o "A Enviar" (`Order.toship`) tem 69, em posições diferentes: localize sempre pelo cabeçalho. Aceite os dois, mas recomende o "Todos". Há uma linha por SKU do pedido, portanto o mesmo pedido pode ocupar várias linhas.

Leia **somente** estas colunas, localizadas pelo cabeçalho:

| Coluna                              | Uso                               | Obrigatória           |
| ----------------------------------- | --------------------------------- | --------------------- |
| `ID do pedido`                      | `external_id`                     | sim                   |
| `Status do pedido`                  | `external_status`                 | sim                   |
| `Status da Devolução / Reembolso`   | revisão de devolução              | não                   |
| `Número de rastreamento`            | vínculo com a etiqueta (seção 10) | coluna sim, valor não |
| `Data prevista de envio`            | `ship_by`                         | coluna sim, valor não |
| `Data de criação do pedido`         | `ordered_at`                      | sim                   |
| `Hora do pagamento do pedido`       | `paid_at`                         | não                   |
| `Nº de referência do SKU principal` | anúncio                           | sim                   |
| `Nome do Produto`                   | título                            | sim                   |
| `Número de referência SKU`          | SKU                               | sim                   |
| `Nome da variação`                  | composição                        | sim                   |
| `Quantidade`                        | `qty`                             | sim                   |
| `Returned quantity`                 | `returned_qty`                    | não                   |

- Datas no formato `YYYY-MM-DD HH:mm`, sem fuso: interprete como `America/Sao_Paulo`.
- Existem cabeçalhos repetidos (`Cidade`, `Desconto do vendedor`). Não converta a planilha inteira em objetos indexados por cabeçalho.
- Descarte as demais colunas **logo após a leitura**. Nome de usuário, destinatário, telefone, CPF, endereço, bairro, cidade, UF e CEP não podem chegar ao estado global, ao banco, ao log nem ao armazenamento do navegador.
- Coluna obrigatória ausente interrompe a importação e informa qual falta.

### 6.2 Fluxo

1. O navegador lê, filtra e valida com Zod.
2. Mostra a prévia: novos, atualizados, sem mudança, cancelados e pendências.
3. O usuário confirma.
4. `import_orders(payload jsonb)` aplica tudo em **uma transação** e devolve o resumo.

### 6.3 Regras

- **Idempotência:** reimportar o mesmo arquivo não gera movimento.
- **Linhas repetidas:** some as quantidades de linhas com mesmo pedido + SKU antes de enviar.
- **Status:** use `status_map` (tabela abaixo). Um status desconhecido gera alerta e **não** altera o estoque.
- **Devolução:** os valores vistos são `Solicitação aprovada`, `Devolução em Andamento` e `Devolução Concluída`. Todos abrem `return_reviews`, sem repor estoque sozinhos: a peça só volta quando o usuário confirma que a recebeu.
- **Histórico não gera pendência:** SKUs que aparecem apenas em pedidos sem efeito no estoque não pedem composição.
- **Sem regressão:** uma planilha antiga não pode levar um pedido `shipped`, `completed` ou `cancelled` de volta para `to_ship`. A ordem é `unpaid` < `to_ship` < `shipped` < `delivered` < `completed`; `cancelled` é final.
- **Ausência não significa nada:** um pedido que não está no arquivo não muda de status. O relatório pode ter sido exportado com filtro.
- **Quantidade alterada** em pedido já expandido: alerta para revisão manual.
- **Pendências não bloqueiam o restante:** linhas válidas são processadas; linhas com SKU pendente ficam em `pending`, sem reserva parcial.
- Oriente o usuário a exportar em **Todos**, um mês por vez, e a reimportar o mês anterior na virada.

| Status na planilha                                                         | Interno     | Efeito  |
| -------------------------------------------------------------------------- | ----------- | ------- |
| `Não pago`                                                                 | `unpaid`    | reserva |
| `A Enviar`                                                                 | `to_ship`   | reserva |
| `Enviado`                                                                  | `shipped`   | baixa   |
| `Entregue`                                                                 | `delivered` | baixa   |
| `O comprador pode pedir uma devolução até ...` (**prefixo**, a data varia) | `delivered` | baixa   |
| `Pedido Recebido`                                                          | `completed` | baixa   |
| `Concluído`                                                                | `completed` | baixa   |
| `Cancelado`                                                                | `cancelled` | libera  |

"Baixa" só age sobre peças ainda reservadas (seção 8).

### 6.4 Data de corte

Na implantação: contar o estoque, gravar `stock_cutoff_at` e importar em seguida.

Linhas de pedidos criados antes do corte são descartadas no início da importação (nem anúncio, SKU ou cadastro nascem delas). Pedidos que já estavam no sistema continuam sendo atualizados, para que reservas antigas não fiquem presas.

| Pedido visto pela primeira vez                            | Efeito                             |
| --------------------------------------------------------- | ---------------------------------- |
| Criado antes do corte (qualquer status)                   | Ignorado: não é gravado, sem efeito |
| Criado a partir do corte, a enviar                        | Reserva                            |
| Criado a partir do corte, já enviado ou concluído         | Reserva e baixa                    |
| Criado a partir do corte, já cancelado                    | Sem efeito                         |

## 7. Leitura da variação

Função pura `parseVariation(listing, variationName, catalog)`. Ela **sugere** a composição; o usuário confirma uma vez por SKU, com ação em massa para os casos sem ambiguidade.

1. **Tamanho:** texto após a **última vírgula**. `Preto/branco/cinza,G` → `G`.
   Sem vírgula, o SKU fica pendente.
2. **Peças:** se `pieces_per_unit > 1`, divida por `/` ou `+`. Sem esses separadores (`Bordô Preto Azul`), tente ler uma sequência de cores cadastradas que consuma o texto inteiro. O total deve ser igual a `pieces_per_unit`; caso contrário, fica pendente.
3. **Normalização:** remova espaços das pontas, reduza espaços repetidos e ignore maiúsculas. **Não** ignore acentos nem una sinônimos: `azul`, `azul royal` e `marinho` são cores distintas, assim como `branco` e `branca`.
4. **Cor:** o **maior** nome cadastrado que seja o texto inteiro ou um prefixo seguido de espaço ou hífen. `verde escuro` vence `verde`.
5. **Resto do texto:** remova espaços e hifens das pontas e interprete como sigla. Procure primeiro em `listing_print_codes` e depois em `prints.code_norm`.
6. Aplique `print_mode`:

| Modo           | Sem sigla                     | Com sigla                                                 |
| -------------- | ----------------------------- | --------------------------------------------------------- |
| `none`         | lisa                          | pendente: sigla inesperada                                |
| `in_variation` | **pendente: falta a estampa** | usa a sigla                                               |
| `fixed`        | usa a estampa padrão          | a sigla prevalece                                         |
| `custom`       | aguarda cliente               | `Personalizado` → aguarda cliente; sigla cadastrada → usa |

**Nunca trate como lisa uma camiseta de anúncio estampado que veio sem sigla.**

Em um anúncio novo, sugira `pieces_per_unit` pelo título (`Kit 3` → 3), mas exija confirmação de `garment_type_id`, `pieces_per_unit` e `print_mode`.

A tela de composição deve agrupar por anúncio e permitir confirmar em massa: em um mês apareceram 302 SKUs. Deve também permitir montar a composição manualmente, com tipos de peça diferentes no mesmo SKU (conjunto de camiseta e bermuda, por exemplo).

### Alertas

- Cor, tamanho ou sigla não cadastrados. Mostre o texto exato e o número de peças afetadas, com as ações "Cadastrar" e "Já corrigi na Shopee".
- Cor e tamanho existem, mas a combinação não é um item: ação "Criar com estoque zero".
- **Nada é criado automaticamente.**

### Convenção recomendada para os anúncios

Coloque a sigla após cada cor. O padrão já existe em um anúncio da loja:

```
Branco CR/Verde DG/Vermelho SM     estampas diferentes
Azul NY/Preto NY/Branco NY         a mesma estampa em todas
Azul NY/Preto/Branco               só a primeira estampada (*)
```

(\*) Em `in_variation`, as peças sem sigla ficam pendentes. O usuário confirma que são lisas na composição do SKU.

Mudar o nome da variação pode gerar um SKU novo na planilha. Nesse caso, ele passa pela confirmação normal; os pedidos antigos continuam no SKU anterior.

### Casos de teste obrigatórios

| Entrada                          | Modo / peças     | Resultado                                  |
| -------------------------------- | ---------------- | ------------------------------------------ |
| `Preto/branco/cinza,G`           | none / 3         | preto, branco, cinza; G                    |
| `Preto/preto/preto,G`            | none / 3         | 3 pretas G                                 |
| `Preto/azul royal/ vermelho ,G`  | none / 3         | espaços tratados; `azul royal`             |
| `Vermelho + preto + branco,GG`   | in_variation / 3 | 3 pendências de estampa                    |
| `Roxo DG /Preto SM /Bege FL,GG`  | in_variation / 3 | DG, SM, FL                                 |
| `Verde Escuro,M`                 | fixed / 1        | cor `verde escuro`                         |
| `Vermelho - Personalizado,G`     | custom / 1       | vermelha G, aguarda cliente                |
| `Branca/vermelho/bordo,M`        | none / 3         | pendente se só `branco` existir            |
| `PRETO/BEGE/BRANCO,G`            | none / 3         | maiúsculas ignoradas                       |
| `Verde- Personalizado,M`         | custom / 1       | verde M, aguarda cliente                   |
| `Vermelho estampa 1,G1`          | fixed / 1        | vermelha G1, código `estampa 1` do anúncio |
| `Bordô Preto Azul,G`             | in_variation / 3 | separa 3 cores; 3 pendências de estampa    |
| `marrom/caqui/pretp,G`           | none / 3         | pendente: `pretp` não cadastrada           |
| `FIZOQUEDEU1,ADULTO GG`          | fixed / 1        | pendente: cor ausente                      |
| `Preto/Preto-G`                  | qualquer         | pendente: sem vírgula                      |
| `(1) Short - (1) Camisa Preta,G` | qualquer / 2     | pendente: composição manual                |

## 8. Regras de estoque

| Evento                                                | on_hand        | reserved                | incoming |
| ----------------------------------------------------- | -------------- | ----------------------- | -------- |
| Contagem inicial / ajuste                             | ±              |                         |          |
| Compra registrada                                     |                |                         | +        |
| Compra recebida                                       | +              |                         | −        |
| Pedido expandido                                      |                | +                       |          |
| Estampa definida com o cliente                        |                | + (estampa do cadastro) |          |
| Pedido conferido e embalado                           | −              | −                       |          |
| Importado como enviado, ainda não embalado no sistema | −              | −                       |          |
| Importado como enviado, já embalado                   |                |                         |          |
| Cancelado antes de embalar                            |                | −                       |          |
| Cancelado depois de embalar / devolução               | revisão manual |                         |          |

- Uma peça consome 1 camiseta e, se houver, 1 estampa.
- **Baixa única:** só peças `reserved` podem virar `consumed`. Embalar e depois importar "enviado" não baixa duas vezes.
- **Personalizado:** a camiseta é reservada na importação, mesmo sem a estampa.
- **Estampa feita com a imagem do cliente:** use `custom_print_note`, sem item de estoque, e `custom_print_ready` quando ficar pronta.
- **Devolução ou cancelamento após embalar:** gera `return_reviews`. Camiseta lisa boa volta ao estoque liso. Camiseta estampada **não** volta como lisa: vai para `finished_pieces` ou é descartada. Reaproveitamento: quando uma peça reservada de pedido a enviar (ainda não embalado) tem uma peça pronta igual disponível (mesma camiseta e mesma estampa do cadastro; sob medida não entra), o sistema **sugere** o uso no detalhe do pedido, na conferência (logo ao ler o pedido) e no relatório. O uso é sempre confirmado pelo usuário, pedido a pedido: a peça do pedido passa a apontar para a peça pronta (`order_pieces.finished_piece_id`) e as reservas da camiseta lisa e da estampa são liberadas; embalar não baixa camiseta nem estampa. Dá para desfazer enquanto não embalado. Disponível = `qty` menos as peças de pedido ligadas que não foram liberadas: pedido cancelado devolve a peça pronta à disponibilidade sem passo extra.

### Funções SQL

`import_orders`, `confirm_sku_composition` (também expande linhas pendentes), `define_piece_print`, `pack_order`, `undo_pack_order`, `adjust_stock`, `set_initial_count`, `register_purchase`, `receive_purchase`, `resolve_return`, `check_balances`.

Requisitos comuns:

- transacionais, idempotentes e com verificação de `app_members`;
- bloqueio dos saldos com `SELECT ... FOR UPDATE`, sempre em ordem de `item_id`, para evitar deadlock;
- `SECURITY DEFINER` com `search_path` fixo e `EXECUTE` revogado de `public` e `anon`.

## 9. Relatório principal

É a página inicial após a importação. Blocos nesta ordem, com contagem e sem gráficos:

1. **Resolver antes:** cores, siglas, status e SKUs pendentes; revisões de devolução; divergências.
2. **Falar com o cliente:** ID completo e copiável, cor, tamanho, prazo, botão "Copiar mensagem" e botão "Definir estampa". Ordenado por prazo.
3. **Comprar:** camisetas e estampas em grupos separados; colunas físico, reservado, livre, mínimo, a caminho e **comprar**. Ação "Registrar compra". Inclui subgrupo "Estampas sob medida a produzir".
4. **Aguardando reposição:** pedidos sem peças físicas suficientes.
5. **Prontos para separar:** pedidos sem pendências e com peças disponíveis. Separe em **com rastreio** (ação "Preparar lote") e **sem rastreio** (aviso "Organize o envio na Shopee e importe de novo").

```
comprar = max(0, coalesce(min_qty, 0) - livre - incoming)
```

| on_hand | reserved | mínimo | a caminho | comprar |
| ------- | -------- | ------ | --------- | ------- |
| 14      | 11       | 10     | 0         | 7       |
| 0       | 1        | vazio  | 0         | 1       |
| 9       | 5        | vazio  | 0         | 0       |
| 14      | 11       | 10     | 5         | 2       |

Se houver linhas pendentes, avise no bloco Comprar que o total está **incompleto**.

**Alocação para "prontos":** percorra os pedidos por `ship_by`, depois `ordered_at`, e consuma virtualmente o `on_hand`. Um pedido só entra se todas as suas camisetas estiverem cobertas. O estoque de estampas é só controle interno: zerado ou negativo não segura pedidos nem gera pendência (continua aparecendo em Comprar). Estampas sob medida exigem `custom_print_ready`.

**Mensagem sugerida, editável em Configurações:**

> Olá! Recebemos seu pedido da camiseta personalizada. Pode nos enviar a imagem, a frase ou o logo que deseja na estampa? Assim que confirmarmos a arte, seguimos com a produção.

O sistema apenas copia o texto; o envio é feito pelo usuário na Shopee.

## 10. Etiquetas, lote e conferência

### 10.1 Vínculo entre etiqueta e pedido

**As etiquetas não são importadas.** O vínculo vem da coluna `Número de rastreamento` da planilha, que é preenchida depois que o envio é organizado na Shopee.

Em uma etiqueta real, o código de barras (Code 128) e três QR Codes contêm o **rastreio**. Outro QR Code contém a URL da declaração de conteúdo e deve ser ignorado. O ID do pedido aparece apenas como texto impresso.

Nos pedidos "Retirada pelo Comprador", a planilha acrescenta um sufixo ao código:

| Origem                  | Exemplo fictício               |
| ----------------------- | ------------------------------ |
| Etiqueta                | `BR000000000001R`              |
| Planilha, retirada      | `BR000000000001RSPXLM00000000` |
| Planilha, Shopee Xpress | `BR0000000000015`              |

Função pura `normalizeTracking(value)`, usada tanto na planilha quanto na leitura:

1. remova espaços e converta para maiúsculas;
2. remova o sufixo `SPXLM\d+$`;
3. aceite `^BR\d{12}[A-Z0-9]$` (o último caractere pode ser **letra ou número**) ou `^[A-Z]{2}\d{9}BR$`;
4. fora desses formatos: na planilha, guarde e gere alerta; na leitura, ignore.

Alguns pedidos Shopee Xpress já enviados aparecem com código no segundo formato. Como o código pode ter mudado no transporte, `order_tracking_codes` guarda todos os valores vistos.

### 10.2 Rotina e lote

1. Organizar os envios na Shopee e imprimir as etiquetas.
2. Exportar a planilha "Todos" e importar no sistema.
3. Resolver pendências, preparar o lote e imprimir a folha A4.
4. Ler cada etiqueta e embalar.

Uma única importação basta quando ela é feita **depois** do passo 1. Pedidos personalizados aguardando arte podem continuar sem envio organizado; eles aparecem no relatório da mesma forma.

O lote reúne os pedidos "prontos com rastreio" selecionados. As fichas são ordenadas pelos últimos 4 caracteres do ID, para facilitar a busca manual.

### 10.3 Folha A4 do lote

Página de impressão em preto e branco, sem depender de cor para transmitir informação:

1. **Coleta:** camisetas agrupadas por cor e tamanho, com total.
2. **Estampar:** cada combinação camiseta → estampa, com quantidade e pedidos.
3. **Fichas de reserva (opcional):** cerca de 12 por folha, em ordem dos últimos 4 caracteres:

```
12  ...A7K2         3 PEÇAS
[ ] PRETA   G
[ ] BRANCA  G  > CR
[ ] CINZA   G
```

As fichas não contêm nome nem endereço. Evite quebra de uma ficha entre páginas. Destaque pedidos bloqueados com **NÃO EMBALAR**.

### 10.4 Tela de conferência

Deve funcionar no computador e no celular:

- **Leitor USB:** funciona como teclado. Mantenha um campo sempre focado e processe ao receber `Enter`.
- **Câmera do celular:** botão "Ler etiqueta" dentro do sistema, com leitura contínua de **QR Code (preferencial)** e Code 128. Use a câmera traseira e aceite qualquer um dos QR Codes de rastreio.
  - Analise todos os códigos do quadro. Ignore o QR Code da declaração de conteúdo (URL) **sem interromper a leitura nem mostrar erro**.
  - Se houver dois rastreios válidos e diferentes no quadro, não escolha: peça para aproximar uma etiqueta.
  - Pause após cada leitura, com vibração ou som quando disponível.
  - O aplicativo de câmera do celular não serve para esse fluxo: o QR Code contém só o texto do rastreio, não um link para o sistema.
- **Digitação:** rastreio, ID completo ou últimos 4 caracteres. Se houver mais de um resultado, mostre a lista; nunca escolha sozinho.

Ignore leituras que não correspondam a rastreio ou pedido. Se o rastreio for desconhecido, informe que a planilha pode ser anterior à organização do envio e ofereça digitar os últimos 4 caracteres do pedido, impressos na etiqueta. Após a escolha, grave o código lido em `order_tracking_codes`.

Mostre sempre quando foi a última importação. O sistema não enxerga cancelamentos posteriores a ela; após 12 horas, exiba um aviso.

```
Pedido ...A7K2             12 de 36
3 PEÇAS

[ ] PRETA    G
[ ] BRANCA   G    estampa CR (com imagem)
[ ] CINZA    G

[ CONFERIDO E EMBALADO ]
```

- Texto grande, nome da cor sempre escrito e imagem da estampa quando houver.
- Todas as peças precisam ser marcadas para liberar o botão. Aceite atalhos de teclado.
- `pack_order` dá baixa. Em seguida, a tela volta a aguardar a próxima leitura.
- Pedido já embalado: mostre quando e por quem, sem nova baixa.
- Cancelado, sem estampa ou pendente: tela **NÃO EMBALAR** com o motivo e sem botão de confirmação.
- "Desfazer" para o último pedido; após isso, por ação no detalhe do pedido.
- Dois aparelhos ao mesmo tempo: o segundo recebe "já embalado", nunca erro genérico.
- Sem conexão: não simule sucesso. Oriente a usar as fichas A4 e registrar depois.
- No fim, liste os pedidos do lote ainda não embalados.

## 11. Ajustes na Shopee

A Shopee desconta somente a variação vendida e desconhece as camisetas compartilhadas entre kits. Para cada SKU confirmado:

```
capacidade = min( floor( max(0, livre do item) / quantidade do item na composição ) )
```

Liste os SKUs em que a capacidade difere de `last_published_qty`, com os que chegaram a **zero** no topo. O usuário altera na Shopee e marca "Atualizado", o que grava `last_published_qty`.

Avise que as capacidades **não se somam**: vários kits disputam as mesmas camisetas.

## 12. Segurança e operação

- Cadastro público desativado no Supabase; usuários criados manualmente e incluídos em `app_members`.
- RLS em **todas** as tabelas. Leitura só para membros. Escrita direta só em cadastros simples; estoque, pedidos e movimentações apenas por função.
- Imagens de estampas em bucket privado.
- No frontend, somente a URL e a chave pública do Supabase. A chave de serviço nunca entra no projeto web.
- Content Security Policy restrita ao próprio site e ao Supabase.

### Sonda e backup (GitHub Actions, diário)

1. Atualiza e lê `heartbeats` no banco.
2. Executa `pg_dump` com versão compatível com a do servidor.
3. Criptografa o arquivo e o guarda como artefato, com retenção definida.
4. Falha de forma visível, para o GitHub notificar.

Use a string do **session pooler**, pois a conexão direta pode exigir IPv6, indisponível nos executores do GitHub. Guarde credenciais e a senha do backup em Secrets. Documente e teste a restauração em um banco limpo. A sonda reduz o risco de pausa, mas não é garantida pelo Supabase.

## 13. Fases e critérios de aceite

### Fase 1: base e estoque

Projeto, autenticação, RLS, migrações, cadastros, entradas, ajustes, compras e histórico.

- [ ] Usuário fora de `app_members` não lê nem escreve nada
- [ ] Grade permite criar várias combinações de cor × tamanho de uma vez
- [ ] `check_balances()` não encontra diferenças após os testes
- [ ] Movimentações não podem ser editadas nem apagadas

### Fase 2: importação

Leitor de planilha, variações, composição, pendências e reservas.

- [ ] Todos os casos da seção 7 passam
- [ ] Reimportar o mesmo arquivo gera zero movimentos
- [ ] Importações simultâneas não duplicam reservas
- [ ] Nenhum dado pessoal aparece na requisição de rede, no banco ou no log
- [ ] Teste local com `Order.toship` de 21/12/2026, em `private/`: 36 pedidos, 37 linhas, 34 SKUs, 39 unidades e 101 camisetas
- [ ] Teste local com `Order.all` de 21/12/2026: 972 pedidos, 1.076 linhas, 302 SKUs, nenhum status desconhecido
- [ ] No mesmo arquivo: 775 rastreios distintos após normalizar, todos em formato aceito e sem pedidos em conflito

### Fase 3: relatório

Blocos da seção 9, definição de estampa e registro de compra.

- [ ] A tabela de exemplos de compra passa
- [ ] A estampa só é reservada quando definida
- [ ] Um pedido sem peças suficientes não aparece como pronto

### Fase 4: lote e conferência

Comece por uma prova de conceito: leitura de uma etiqueta Shopee Xpress e uma de retirada com a câmera do celular usado e, se houver, o leitor USB.

- [ ] As três formas de rastreio da seção 10.1 levam ao pedido certo
- [ ] Digitar 4 caracteres repetidos em dois pedidos mostra a lista
- [ ] QR Code e código de barras da mesma etiqueta abrem o mesmo pedido
- [ ] QR Code da declaração é ignorado sem interromper a leitura
- [ ] Dois rastreios diferentes no quadro não abrem nenhum pedido
- [ ] Embalar em dois aparelhos ao mesmo tempo gera uma única baixa
- [ ] Embalar e depois importar "enviado" gera uma única baixa
- [ ] A folha A4 imprime sem cortar fichas

### Fase 5: operação

Ajustes na Shopee, revisão de devoluções, sonda, backup e guia de implantação.

- [ ] Restauração de backup testada
- [ ] Site publicado a partir de `dist/` em uma segunda hospedagem
- [ ] Contagem inicial e data de corte ensaiadas

### Futuro

API da Shopee quando houver CNPJ, reaproveitando `import_orders`; outros canais; uso automático de `finished_pieces`.

## 14. Pontos em aberto

| Ponto                                                                                                          | Comportamento até confirmar                                                                                  |
| -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Conteúdo do código de barras e dos QR Codes da etiqueta "Shopee Xpress"; só foi vista uma etiqueta de retirada | Supõe o mesmo rastreio da planilha. Se diferir, digitar os últimos 4 caracteres e o sistema aprende o código |
| Peças femininas, infantis e dry fit: estoques separados ou os mesmos da camiseta adulto                        | Todo anúncio novo exige escolher o tipo de peça                                                              |
| Estampa por camiseta nos kits hoje sem sigla                                                                   | Linha pendente; composição definida manualmente                                                              |
| Outros status além dos oito da seção 6.3                                                                       | Alerta sem efeito; o usuário os associa a um status interno                                                  |
| Hospedagem definitiva                                                                                          | Site estático portátil; confirmar os termos de uso comercial antes de operar                                 |
