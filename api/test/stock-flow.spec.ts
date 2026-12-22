import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { balance, createContext, createUser, key, movementCount, payload, row, type Ctx } from './helpers.js';

let ctx: Ctx;
const ids: Record<string, string> = {};

async function itemId(color: string, size: string): Promise<string> {
  const [rows] = await ctx.db.query(
    `SELECT si.id FROM stock_items si JOIN colors c ON c.id = si.color_id JOIN sizes s ON s.id = si.size_id
      WHERE c.name_norm = $1 AND s.code = $2`,
    { bind: [color, size] },
  );
  return (rows as { id: string }[])[0].id;
}

async function orderId(externalId: string): Promise<string> {
  const [rows] = await ctx.db.query('SELECT id FROM orders WHERE external_id = $1', { bind: [externalId] });
  return (rows as { id: string }[])[0].id;
}

async function confirmPlain(skuNorm: string, garments: string[]) {
  const [rows] = await ctx.db.query('SELECT id FROM skus WHERE sku_norm = $1', { bind: [skuNorm] });
  const skuId = (rows as { id: string }[])[0].id;
  const res = await ctx.api.post('/skus/compositions', {
    items: [{ skuId, components: garments.map((g) => ({ garmentItemId: g, printItemId: null, requiresCustomPrint: false })) }],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}

beforeAll(async () => {
  ctx = await createContext();
});

afterAll(async () => {
  await ctx?.app.close();
});

describe('Fase 1: base e estoque', () => {
  it('usuário fora de app_members não lê nem escreve nada', async () => {
    const outsider = await createUser(ctx.app, ctx.db, 'fora@teste.local', false);
    const server = ctx.app.getHttpServer();
    expect((await request(server).get('/api/catalog').set('authorization', `Bearer ${outsider}`)).status).toBe(401);
    expect((await request(server).post('/api/colors').set('authorization', `Bearer ${outsider}`).send({ name: 'X' })).status).toBe(401);
    expect((await request(server).get('/api/report')).status).toBe(401);
  });

  it('grade cria várias combinações cor × tamanho de uma vez', async () => {
    const preto = await ctx.api.post('/colors', { name: 'Preto', hex: '#000000' });
    const branco = await ctx.api.post('/colors', { name: 'Branco' });
    const cinza = await ctx.api.post('/colors', { name: 'Cinza' });
    expect(preto.status).toBe(201);
    const catalog = (await ctx.api.get('/catalog')).body;
    const type = catalog.garmentTypes.find((t: { isDefault: boolean }) => t.isDefault);
    ids.type = type.id;
    const sizes = catalog.sizes.filter((s: { code: string }) => ['M', 'G'].includes(s.code)).map((s: { id: string }) => s.id);
    const res = await ctx.api.post('/stock-items/grid', {
      garmentTypeId: type.id,
      colorIds: [preto.body.id, branco.body.id, cinza.body.id],
      sizeIds: sizes,
      minQty: 2,
    });
    expect(res.body).toEqual({ created: 6, existing: 0 });
    const again = await ctx.api.post('/stock-items/grid', { garmentTypeId: type.id, colorIds: [preto.body.id], sizeIds: sizes });
    expect(again.body).toEqual({ created: 0, existing: 2 });

    ids.pretoG = await itemId('preto', 'G');
    ids.brancoG = await itemId('branco', 'G');
    ids.cinzaG = await itemId('cinza', 'G');
  });

  it('contagem, ajuste e compra atualizam os saldos', async () => {
    const count = await ctx.api.post('/stock/count', {
      idempotencyKey: key(),
      counts: [
        { itemId: ids.pretoG, qty: 5 },
        { itemId: ids.brancoG, qty: 1 },
        { itemId: ids.cinzaG, qty: 1 },
      ],
    });
    expect(count.status).toBe(200);
    const k = key();
    await ctx.api.post('/stock/adjust', { itemId: ids.pretoG, delta: -1, reason: 'Peça com defeito', idempotencyKey: k });
    await ctx.api.post('/stock/adjust', { itemId: ids.pretoG, delta: -1, reason: 'Peça com defeito', idempotencyKey: k });
    expect(await balance(ctx.db, ids.pretoG)).toEqual({ on_hand: 4, reserved: 0, incoming: 0 });

    const purchase = await ctx.api.post('/purchases', { idempotencyKey: key(), supplier: 'Fornecedor A', items: [{ itemId: ids.brancoG, qty: 10 }] });
    expect(purchase.status).toBe(200);
    expect((await balance(ctx.db, ids.brancoG)).incoming).toBe(10);
    const list = (await ctx.api.get('/purchases')).body;
    expect(list[0]).toMatchObject({ id: purchase.body.id, items: 1, qty_ordered: 10 });
    const pi = (await ctx.api.get(`/purchases/${purchase.body.id}`)).body.items[0];
    await ctx.api.post(`/purchases/${purchase.body.id}/receive`, { idempotencyKey: key(), items: [{ purchaseItemId: pi.id, qty: 4 }] });
    expect(await balance(ctx.db, ids.brancoG)).toEqual({ on_hand: 5, reserved: 0, incoming: 6 });
    await ctx.api.post(`/purchases/${purchase.body.id}/cancel`, { idempotencyKey: key() });
    expect(await balance(ctx.db, ids.brancoG)).toEqual({ on_hand: 5, reserved: 0, incoming: 0 });
  });

  it('conferência do recebimento: linha a linha, com 0 e cancelando o que não chegou', async () => {
    const before = { preto: await balance(ctx.db, ids.pretoG), cinza: await balance(ctx.db, ids.cinzaG) };
    const purchase = await ctx.api.post('/purchases', {
      idempotencyKey: key(),
      items: [
        { itemId: ids.pretoG, qty: 5 },
        { itemId: ids.cinzaG, qty: 2 },
      ],
    });
    const p = (await ctx.api.get(`/purchases/${purchase.body.id}`)).body;
    const line = (id: string) => p.items.find((i: { item_id: string }) => i.item_id === id).id;

    // Tudo zero sem cancelar o restante: nada a fazer.
    const empty = await ctx.api.post(`/purchases/${p.id}/receive`, {
      idempotencyKey: key(),
      items: [{ purchaseItemId: line(ids.pretoG), qty: 0 }, { purchaseItemId: line(ids.cinzaG), qty: 0 }],
    });
    expect(empty.status).toBe(400);

    const k = key();
    const body = {
      idempotencyKey: k,
      cancelRest: true,
      items: [{ purchaseItemId: line(ids.pretoG), qty: 3 }, { purchaseItemId: line(ids.cinzaG), qty: 0 }],
    };
    expect((await ctx.api.post(`/purchases/${p.id}/receive`, body)).status).toBe(200);
    expect((await ctx.api.post(`/purchases/${p.id}/receive`, body)).status).toBe(200); // repetição não duplica

    expect(await balance(ctx.db, ids.pretoG)).toEqual({ ...before.preto, on_hand: before.preto.on_hand + 3 });
    expect(await balance(ctx.db, ids.cinzaG)).toEqual(before.cinza);
    const after = (await ctx.api.get(`/purchases/${p.id}`)).body;
    expect(after.status).toBe('received');
    expect(after.items.find((i: { item_id: string }) => i.item_id === ids.pretoG)).toMatchObject({ qty_received: 3, qty_cancelled: 2 });
    expect(after.items.find((i: { item_id: string }) => i.item_id === ids.cinzaG)).toMatchObject({ qty_received: 0, qty_cancelled: 2 });
  });

  it('recebimento com quantidade diferente do previsto e item não previsto: só o conferido entra no físico', async () => {
    const before = { preto: await balance(ctx.db, ids.pretoG), branco: await balance(ctx.db, ids.brancoG), cinza: await balance(ctx.db, ids.cinzaG) };
    const purchase = await ctx.api.post('/purchases', {
      idempotencyKey: key(),
      items: [
        { itemId: ids.pretoG, qty: 3 },
        { itemId: ids.brancoG, qty: 4 },
      ],
    });
    const p = (await ctx.api.get(`/purchases/${purchase.body.id}`)).body;
    const line = (id: string) => p.items.find((i: { item_id: string }) => i.item_id === id).id;
    const k = key();
    const body = {
      idempotencyKey: k,
      cancelRest: true,
      items: [{ purchaseItemId: line(ids.pretoG), qty: 5 }, { purchaseItemId: line(ids.brancoG), qty: 1 }],
      extra: [{ itemId: ids.cinzaG, qty: 2 }],
    };
    const res = await ctx.api.post(`/purchases/${p.id}/receive`, body);
    expect(res.status).toBe(200);
    expect((await ctx.api.post(`/purchases/${p.id}/receive`, body)).status).toBe(200); // repetição sem efeito

    // Preto: pediu 3, chegou 5 → +5 no físico, a caminho volta ao que era.
    expect(await balance(ctx.db, ids.pretoG)).toEqual({ ...before.preto, on_hand: before.preto.on_hand + 5 });
    // Branco: pediu 4, chegou 1, o resto foi cancelado.
    expect(await balance(ctx.db, ids.brancoG)).toEqual({ ...before.branco, on_hand: before.branco.on_hand + 1 });
    // Cinza: não estava na compra, chegou 2.
    expect(await balance(ctx.db, ids.cinzaG)).toEqual({ ...before.cinza, on_hand: before.cinza.on_hand + 2 });

    const after = (await ctx.api.get(`/purchases/${p.id}`)).body;
    expect(after.status).toBe('received');
    expect(after.items).toHaveLength(3);
    expect(after.items.find((i: { item_id: string }) => i.item_id === ids.cinzaG)).toMatchObject({ qty_ordered: 0, qty_received: 2, qty_cancelled: 0 });
    const row = (await ctx.api.get('/purchases')).body.find((x: { id: string }) => x.id === p.id);
    expect(row).toMatchObject({ qty_pending: 0, qty_received: 8 });

    // Compra finalizada não recebe nova conferência.
    const again = await ctx.api.post(`/purchases/${p.id}/receive`, { idempotencyKey: key(), items: [{ purchaseItemId: line(ids.pretoG), qty: 1 }] });
    expect(again.status).toBe(422);
  });

  it('movimentações não podem ser editadas nem apagadas', async () => {
    await expect(ctx.db.query('UPDATE stock_movements SET delta_on_hand = 100')).rejects.toThrow(/somente inserção/);
    await expect(ctx.db.query('DELETE FROM stock_movements')).rejects.toThrow(/somente inserção/);
    await expect(ctx.db.query('TRUNCATE stock_movements CASCADE')).rejects.toThrow(/somente inserção/);
  });
});

describe('Fase 2: importação', () => {
  it('exige data de corte antes da primeira importação', async () => {
    const res = await ctx.api.post('/imports', payload([row({ externalId: 'X0' })]));
    expect(res.status).toBe(422);
    await ctx.api.patch('/settings', { stockCutoffAt: '2026-12-01T00:00:00-03:00' });
  });

  it('rejeita qualquer campo extra (dados pessoais não chegam ao banco)', async () => {
    const r = { ...row({ externalId: 'X1' }), buyerName: 'Fulano' };
    const res = await ctx.api.post('/imports', payload([r as never]));
    expect(res.status).toBe(400);
  });

  it('importa, configura o anúncio liso, confirma a composição e reserva; kit sem sigla fica pendente', async () => {
    const rows = [
      row({ externalId: '2612AAAA1111', skuRaw: 'KIT3-PBC-G', variationName: 'Preto/branco/cinza,G', productRef: 'KIT3', productTitle: 'Kit 3 camisetas' }),
      row({ externalId: '2612BBBB2222', skuRaw: 'SKU-PRETO-G', variationName: 'Preto,G', qty: 1, tracking: 'BR000000000001RSPXLM00000000' }),
      // linhas repetidas: mesma combinação pedido + SKU são somadas
      row({ externalId: '2612CCCC3333', skuRaw: 'SKU-PRETO-G', variationName: 'Preto,G', qty: 1 }),
      row({ externalId: '2612CCCC3333', skuRaw: 'SKU-PRETO-G', variationName: 'Preto,G', qty: 1 }),
    ];
    const preview = await ctx.api.post('/imports/preview', payload(rows));
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body.dryRun).toBe(true);
    expect(preview.body.orders.new).toBe(3);
    const setup = preview.body.setup;
    expect(setup.listings.map((l: { productRef: string; printMode: string | null }) => [l.productRef, l.printMode]).sort()).toEqual([
      ['KIT3', null],
      ['PROD-1', 'none'],
    ]);
    expect(setup.compositions).toEqual({ confirmed: 1, pending: 1 });
    expect(setup.created.garments).toBe(0); // Preto/Branco/Cinza G já existem
    const [{ n }] = (await ctx.db.query('SELECT count(*)::int AS n FROM orders'))[0] as { n: number }[];
    expect(n).toBe(0); // prévia não grava nada
    expect(await movementCount(ctx.db)).toBeGreaterThan(0);

    const res = await ctx.api.post('/imports', payload(rows));
    expect(res.body.orders.new).toBe(3);
    expect(res.body.totals.lines).toBe(3);
    expect(res.body.pieces.reserved).toBe(3);
    expect(res.body.pendingLines).toBe(1);
    expect(res.body.listings.unconfigured).toBe(1);

    // Kit sem sigla: modo de estampa não é deduzido; resolvido na Composição.
    await ctx.api.patch(`/listings/${(await ctx.db.query("SELECT id FROM listings WHERE external_product_id = 'KIT3'"))[0].map((r) => (r as { id: string }).id)[0]}`, {
      garmentTypeId: ids.type,
      piecesPerUnit: 3,
      printMode: 'none',
    });
    await confirmPlain('KIT3-PBC-G', [ids.pretoG, ids.brancoG, ids.cinzaG]);
    expect((await balance(ctx.db, ids.pretoG)).reserved).toBe(4);
  });

  it('reimportar o mesmo arquivo gera zero movimentos', async () => {
    const rows = [
      row({ externalId: '2612AAAA1111', skuRaw: 'KIT3-PBC-G', variationName: 'Preto/branco/cinza,G', productRef: 'KIT3', productTitle: 'Kit 3 camisetas' }),
      row({ externalId: '2612BBBB2222', skuRaw: 'SKU-PRETO-G', variationName: 'Preto,G', tracking: 'BR000000000001RSPXLM00000000' }),
      row({ externalId: '2612CCCC3333', skuRaw: 'SKU-PRETO-G', variationName: 'Preto,G', qty: 2 }),
    ];
    const before = await movementCount(ctx.db);
    const res = await ctx.api.post('/imports', payload(rows));
    expect(res.body.movements).toBe(0);
    expect(res.body.orders.unchanged).toBe(3);
    expect(await movementCount(ctx.db)).toBe(before);
  });

  it('importações simultâneas não duplicam reservas', async () => {
    const rows = [row({ externalId: '2612DDDD4444', skuRaw: 'SKU-PRETO-G', variationName: 'Preto,G' })];
    const before = (await balance(ctx.db, ids.pretoG)).reserved;
    const results = await Promise.all([1, 2, 3].map(() => ctx.api.post('/imports', payload(rows))));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect((await balance(ctx.db, ids.pretoG)).reserved).toBe(before + 1);
  });

  it('status desconhecido gera alerta sem efeito; sem regressão de status', async () => {
    const unknown = await ctx.api.post('/imports', payload([row({ externalId: '2612EEEE5555', externalStatus: 'Status Novo' })]));
    expect(unknown.body.alerts.some((a: { kind: string }) => a.kind === 'unknown_status')).toBe(true);
    expect(unknown.body.movements).toBe(0);

    await ctx.api.post('/imports', payload([row({ externalId: '2612DDDD4444', externalStatus: 'Cancelado' })]));
    const back = await ctx.api.post('/imports', payload([row({ externalId: '2612DDDD4444', externalStatus: 'A Enviar' })]));
    expect(back.body.movements).toBe(0);
    const o = (await ctx.api.get(`/orders/${await orderId('2612DDDD4444')}`)).body;
    expect(o.status).toBe('cancelled');
    expect(o.pieces.every((p: { state: string }) => p.state === 'released')).toBe(true);
  });

  it('data de corte: pedidos anteriores são ignorados; novo enviado reserva e baixa', async () => {
    const old = row({ externalId: '2611OLD00001', externalStatus: 'Concluído', orderedAt: '2026-11-10T10:00:00-03:00' });
    const oldToShip = row({ externalId: '2611OLD00002', externalStatus: 'A Enviar', orderedAt: '2026-11-20T10:00:00-03:00' });
    const fresh = row({ externalId: '2612NEW00001', externalStatus: 'Enviado' });
    const before = await balance(ctx.db, ids.pretoG);
    const res = await ctx.api.post('/imports', payload([old, oldToShip, fresh]));
    expect(res.body.orders.ignored).toBe(2);
    expect(res.body.orders.new).toBe(1);
    const [gone] = await ctx.db.query(`SELECT count(*)::int AS n FROM orders WHERE external_id LIKE '2611OLD%'`);
    expect((gone as { n: number }[])[0].n).toBe(0);
    const onlyOld = await ctx.api.post('/imports', payload([old]));
    expect(onlyOld.body.orders.ignored).toBe(1);
    expect(onlyOld.body.movements).toBe(0);
    const after = await balance(ctx.db, ids.pretoG);
    expect(after.on_hand).toBe(before.on_hand - 1);
    expect(after.reserved).toBe(before.reserved);
  });
});

describe('Fase 3: relatório', () => {
  it('fórmula de compra', async () => {
    const [rows] = await ctx.db.query(`
      SELECT GREATEST(0, COALESCE(m, 0) - (h - r) - i) AS to_buy
        FROM (VALUES (14, 11, 10, 0), (0, 1, NULL, 0), (9, 5, NULL, 0), (14, 11, 10, 5)) AS v(h, r, m, i)`);
    expect((rows as { to_buy: number }[]).map((x) => x.to_buy)).toEqual([7, 1, 0, 2]);
  });

  it('estampa só é reservada quando definida; pedido sem peças suficientes não fica pronto', async () => {
    const print = await ctx.api.post('/prints', { name: 'Caveira', code: 'CR' });
    const pItem = await ctx.api.post('/stock-items/print', { printId: print.body.id });
    ids.printCR = pItem.body.id;

    await ctx.api.post('/imports', payload([
      row({ externalId: '2612PERS0001', productRef: 'PERS', productTitle: 'Camiseta personalizada', skuRaw: 'PERS-BR-G', variationName: 'Branco - Personalizado,G' }),
    ]));
    const [s] = (await ctx.db.query(`SELECT id FROM skus WHERE sku_norm = 'PERS-BR-G'`))[0] as { id: string }[];
    await ctx.api.post('/skus/compositions', {
      items: [{ skuId: s.id, components: [{ garmentItemId: ids.brancoG, printItemId: null, requiresCustomPrint: true }] }],
    });
    expect((await balance(ctx.db, ids.printCR)).reserved).toBe(0);

    const report = (await ctx.api.get('/report')).body;
    const talk = report.customer.find((c: { external_id: string }) => c.external_id === '2612PERS0001');
    expect(talk).toBeTruthy();
    await ctx.api.post(`/order-pieces/${talk.piece_id}/print`, { printItemId: ids.printCR });
    expect((await balance(ctx.db, ids.printCR)).reserved).toBe(1);

    // Estampa sem estoque físico é só controle interno: não segura o pedido nem vira pendência.
    const r2 = (await ctx.api.get('/report')).body;
    const waitingPers = r2.waiting.find((w: { external_id: string }) => w.external_id === '2612PERS0001');
    expect(waitingPers?.missing.some((m: { itemId: string }) => m.itemId === ids.printCR) ?? false).toBe(false);
    expect(r2.buy.prints.some((p: { id: string; to_buy: number }) => p.id === ids.printCR && p.to_buy === 1)).toBe(true);
  });

  it('manutenção de composição: troca a estampa e as reservas dos pedidos a enviar', async () => {
    const caveira = ids.printCR;
    const p2 = await ctx.api.post('/prints', { name: 'Lobo', code: 'LB' });
    const lobo = (await ctx.api.post('/stock-items/print', { printId: p2.body.id })).body.id as string;

    await ctx.api.post('/imports', payload([
      row({ externalId: '2612MANT0001', productRef: 'MANT', productTitle: 'Camiseta estampada', skuRaw: 'MANT-PR-G', variationName: 'Preto CR,G' }),
    ]));
    const [s] = (await ctx.db.query(`SELECT id FROM skus WHERE sku_norm = 'MANT-PR-G'`))[0] as { id: string }[];
    await ctx.api.post('/skus/compositions', {
      items: [{ skuId: s.id, components: [{ garmentItemId: ids.pretoG, printItemId: caveira, requiresCustomPrint: false }] }],
    });
    const before = { cr: (await balance(ctx.db, caveira)).reserved, lb: (await balance(ctx.db, lobo)).reserved };

    const listed = (await ctx.api.get('/skus?status=confirmed')).body.find((x: { id: string }) => x.id === s.id);
    expect(listed.open_pieces).toBe(1);

    const res = await ctx.api.post('/skus/compositions', {
      applyToOpen: true,
      items: [{ skuId: s.id, components: [{ garmentItemId: ids.pretoG, printItemId: lobo, requiresCustomPrint: false }] }],
    });
    expect(res.status).toBe(200);
    expect(res.body.openPieces).toEqual({ updated: 1, skipped: 0 });
    expect((await balance(ctx.db, caveira)).reserved).toBe(before.cr - 1);
    expect((await balance(ctx.db, lobo)).reserved).toBe(before.lb + 1);
    const o = (await ctx.api.get(`/orders/${await orderId('2612MANT0001')}`)).body;
    expect(o.pieces.map((p: { print_item_id: string }) => p.print_item_id)).toEqual([lobo]);

    // Sem applyToOpen: só a composição muda; o pedido em aberto fica como está.
    const res2 = await ctx.api.post('/skus/compositions', {
      items: [{ skuId: s.id, components: [{ garmentItemId: ids.pretoG, printItemId: null, requiresCustomPrint: false }] }],
    });
    expect(res2.body.openPieces).toEqual({ updated: 0, skipped: 0 });
    expect((await balance(ctx.db, lobo)).reserved).toBe(before.lb + 1);
  });
});

describe('Fase 4: lote e conferência', () => {
  it('as três formas de rastreio levam ao pedido certo', async () => {
    await ctx.api.post('/imports', payload([
      row({ externalId: '2612TRK00001', tracking: 'BR0000000000025' }),
      row({ externalId: '2612TRK00002', tracking: 'AB123456789BR' }),
    ]));
    for (const [q, ext] of [
      ['BR000000000001R', '2612BBBB2222'],
      [' br000000000001rspxlm00000000 ', '2612BBBB2222'],
      ['BR0000000000025', '2612TRK00001'],
      ['AB123456789BR', '2612TRK00002'],
    ]) {
      const res = await ctx.api.get(`/orders/lookup?q=${encodeURIComponent(q)}`);
      expect(res.body.matches.map((m: { external_id: string }) => m.external_id)).toEqual([ext]);
    }
    const unknown = await ctx.api.get('/orders/lookup?q=BR999999999999X');
    expect(unknown.body.unknownTracking).toBe('BR999999999999X');
  });

  it('4 caracteres repetidos em dois pedidos mostram a lista', async () => {
    await ctx.api.post('/imports', payload([row({ externalId: '2612XXXXA7K2' }), row({ externalId: '2612YYYYA7K2' })]));
    const res = await ctx.api.get('/orders/lookup?q=a7k2');
    expect(res.body.matches).toHaveLength(2);
  });

  it('embalar em dois aparelhos ao mesmo tempo gera uma única baixa', async () => {
    const id = await orderId('2612BBBB2222');
    const before = await balance(ctx.db, ids.pretoG);
    const [a, b] = await Promise.all([ctx.api.post(`/orders/${id}/pack`), ctx.api.post(`/orders/${id}/pack`)]);
    expect([a.body.result, b.body.result].sort()).toEqual(['already_packed', 'packed']);
    const after = await balance(ctx.db, ids.pretoG);
    expect(after.on_hand).toBe(before.on_hand - 1);
    expect(after.reserved).toBe(before.reserved - 1);
  });

  it('embalar e depois importar "enviado" gera uma única baixa', async () => {
    const before = await balance(ctx.db, ids.pretoG);
    const res = await ctx.api.post('/imports', payload([row({ externalId: '2612BBBB2222', externalStatus: 'Enviado' })]));
    expect(res.body.movements).toBe(0);
    expect(await balance(ctx.db, ids.pretoG)).toEqual(before);
  });

  it('pedido cancelado mostra NÃO EMBALAR e não dá baixa', async () => {
    const id = await orderId('2612DDDD4444');
    const res = await ctx.api.post(`/orders/${id}/pack`);
    expect(res.status).toBe(422);
    expect(res.body.blockers).toContain('Pedido CANCELADO');
  });

  it('lote ordena pelas últimas 4 e gera a folha', async () => {
    const a = await orderId('2612XXXXA7K2');
    const c = await orderId('2612CCCC3333');
    const batch = await ctx.api.post('/batches', { orderIds: [a, c] });
    expect(batch.status).toBe(201);
    const sheet = (await ctx.api.get(`/batches/${batch.body.id}/sheet`)).body;
    expect(sheet.cards.map((x: { last4: string }) => x.last4)).toEqual(['3333', 'A7K2']);
    expect(sheet.collect.length).toBeGreaterThan(0);
  });
});

describe('Devoluções', () => {
  it('cancelado depois de embalar abre revisão; camiseta lisa volta ao estoque ao confirmar', async () => {
    const id = await orderId('2612CCCC3333');
    expect((await ctx.api.post(`/orders/${id}/pack`)).body.result).toBe('packed');
    const before = await balance(ctx.db, ids.pretoG);
    const res = await ctx.api.post('/imports', payload([row({ externalId: '2612CCCC3333', externalStatus: 'Cancelado', qty: 2 })]));
    expect(res.body.returnReviewsOpened).toBe(2);
    expect(await balance(ctx.db, ids.pretoG)).toEqual(before); // sem repor sozinho
    const reviews = (await ctx.api.get('/return-reviews')).body.filter((r: { external_id: string }) => r.external_id === '2612CCCC3333');
    for (const r of reviews) {
      expect((await ctx.api.post(`/return-reviews/${r.id}/resolve`, { resolution: 'restock_plain' })).status).toBe(200);
    }
    expect((await balance(ctx.db, ids.pretoG)).on_hand).toBe(before.on_hand + 2);
  });
});

describe('Importação monta o catálogo', () => {
  const stamped = (externalId: string, variationName: string, skuRaw: string, extra: Partial<Parameters<typeof row>[0]> = {}) =>
    row({ externalId, variationName, skuRaw, productRef: 'EST-1', productTitle: 'Camiseta estampada', ...extra });

  it('cria cores, tamanhos, estampas e combinações e já reserva os pedidos', async () => {
    const before = await movementCount(ctx.db);
    const rows = [stamped('2612CAT00001', 'Lilás NY,INFANTIL 12', 'EST-LILAS-NY-I12', { qty: 2 }), stamped('2612CAT00002', 'Preto NY,M', 'EST-PRETO-NY-M')];
    const res = await ctx.api.post('/imports', payload(rows));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const setup = res.body.setup;
    expect(setup.listings).toEqual([expect.objectContaining({ productRef: 'EST-1', printMode: 'in_variation', chosen: false })]);
    expect(setup.created).toEqual({ colors: 1, sizes: 1, prints: 1, garments: 1, printItems: 1 }); // Preto M já existia
    expect(setup.compositions).toEqual({ confirmed: 2, pending: 0 });
    expect(res.body.pendingLines).toBe(0);
    expect(res.body.pieces.reserved).toBe(3);

    const lilas = await itemId('lilás', 'INFANTIL 12');
    expect(await balance(ctx.db, lilas)).toMatchObject({ on_hand: 0, reserved: 2, incoming: 0 });
    expect(await movementCount(ctx.db)).toBeGreaterThan(before);

    const again = await ctx.api.post('/imports', payload(rows));
    expect(again.body.setup.created).toEqual({ colors: 0, sizes: 0, prints: 0, garments: 0, printItems: 0 });
    expect(again.body.movements).toBe(0);
  });

  it('itens desmarcados na prévia não são criados e o SKU fica pendente', async () => {
    const rows = [stamped('2612CAT00003', 'Mostarda NY,G', 'EST-MOSTARDA-NY-G')];
    const preview = await ctx.api.post('/imports/preview', payload(rows));
    expect(preview.body.setup.catalog.colors).toEqual([expect.objectContaining({ key: 'mostarda', selected: true })]);

    const exclude = { colors: ['mostarda'], sizes: [], prints: [], garments: [], printItems: [] };
    const res = await ctx.api.post('/imports', { ...payload(rows), options: { exclude } });
    expect(res.body.setup.created.colors).toBe(0);
    expect(res.body.setup.catalog.garments).toEqual([expect.objectContaining({ colorKey: 'mostarda', selected: false })]);
    expect(res.body.setup.compositions).toEqual({ confirmed: 0, pending: 1 });
    expect(res.body.pendingLines).toBe(1);
  });

  it('modo de estampa escolhido na prévia configura o anúncio novo', async () => {
    const rows = [row({ externalId: '2612CAT00004', productRef: 'KIT2', productTitle: 'Kit 2 camisetas', skuRaw: 'KIT2-PB-G', variationName: 'Preto/Branco,G' })];
    const preview = await ctx.api.post('/imports/preview', payload(rows));
    expect(preview.body.setup.listings).toEqual([expect.objectContaining({ productRef: 'KIT2', printMode: null, piecesPerUnit: 2 })]);
    const res = await ctx.api.post('/imports', {
      ...payload(rows),
      options: { listings: [{ productRef: 'KIT2', piecesPerUnit: 2, printMode: 'none' }] },
    });
    expect(res.body.setup.listings).toEqual([expect.objectContaining({ printMode: 'none', chosen: true })]);
    expect(res.body.setup.compositions.confirmed).toBe(1);
    expect(res.body.pieces.reserved).toBe(2);
  });

  it('sequência de estampas por peça vale para todas as variações do kit', async () => {
    const kit = (externalId: string, variationName: string, skuRaw: string) =>
      row({ externalId, variationName, skuRaw, productRef: 'KIT3S', productTitle: 'Kit 3 camisetas estampadas' });
    await ctx.api.post('/imports', payload([kit('2612SEQ00001', 'Preto/Branco/Cinza,G', 'KIT3S-PBC-G')]));
    const [[listing]] = await ctx.db.query("SELECT id FROM listings WHERE external_product_id = 'KIT3S'");
    const listingId = (listing as { id: string }).id;
    const [[ny]] = await ctx.db.query("SELECT p.id, si.id AS item_id FROM prints p JOIN stock_items si ON si.print_id = p.id WHERE p.code_norm = 'NY'");
    const { id: nyId, item_id: nyItem } = ny as { id: string; item_id: string };

    const base = { garmentTypeId: ids.type, piecesPerUnit: 3, printMode: 'sequence' };
    expect((await ctx.api.patch(`/listings/${listingId}`, { ...base, printSequence: [nyId] })).status).toBe(400);
    const ok = await ctx.api.patch(`/listings/${listingId}`, { ...base, printSequence: [nyId, null, nyId] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.print_sequence).toEqual([nyId, null, nyId]);

    // Variação nova, com outra ordem de cores: a importação já confirma pela sequência.
    const reservedBefore = (await balance(ctx.db, nyItem)).reserved;
    const res = await ctx.api.post('/imports', payload([kit('2612SEQ00002', 'Cinza/Preto/Branco,G', 'KIT3S-CPB-G')]));
    expect(res.body.setup.compositions.confirmed).toBe(1);
    const [comps] = await ctx.db.query(
      `SELECT c.position, col.name_norm AS color, c.print_item_id FROM sku_components c
         JOIN skus s ON s.id = c.sku_id JOIN stock_items g ON g.id = c.garment_item_id JOIN colors col ON col.id = g.color_id
        WHERE s.sku_norm = 'KIT3S-CPB-G' ORDER BY c.position`,
    );
    expect(comps).toEqual([
      { position: 1, color: 'cinza', print_item_id: nyItem },
      { position: 2, color: 'preto', print_item_id: null },
      { position: 3, color: 'branco', print_item_id: nyItem },
    ]);
    expect((await balance(ctx.db, nyItem)).reserved).toBe(reservedBefore + 2);

    // Filtro de pedidos por anúncio.
    const filtered = await ctx.api.get(`/orders?listingId=${listingId}&limit=500`);
    expect(filtered.status).toBe(200);
    expect(filtered.body.map((o: { external_id: string }) => o.external_id).sort()).toEqual(['2612SEQ00001', '2612SEQ00002']);
    expect(filtered.body[0].listings).toBe('Kit 3 camisetas estampadas');
    expect((await ctx.api.get('/orders?listingId=nao-e-uuid')).status).toBe(400);
  });

  it('opções da prévia também são estritas', async () => {
    const res = await ctx.api.post('/imports', { ...payload([row({ externalId: '2612CAT00005' })]), options: { buyer: 'x' } });
    expect(res.status).toBe(400);
  });
});

describe('Cadastros: excluir e migrar', () => {
  type Named = { id: string; code?: string; nameNorm?: string };
  const catalog = async () => (await ctx.api.get('/catalog')).body as { sizes: Named[]; colors: Named[]; aliases: Record<string, unknown[]> };
  const count = async (q: string, id: string) => {
    const [r] = await ctx.db.query(q, { bind: [id] });
    return (r as { n: number }[])[0].n;
  };

  it('exclui tamanho sem histórico e recusa o que está em uso', async () => {
    const size = await ctx.api.post('/sizes', { code: 'XXL', sortOrder: 999 });
    const preto = (await catalog()).colors.find((c) => c.nameNorm === 'preto')!;
    await ctx.api.post('/stock-items/grid', { garmentTypeId: ids.type, colorIds: [preto.id], sizeIds: [size.body.id] });
    const usage = await ctx.api.get(`/catalog/sizes/${size.body.id}/usage`);
    expect(usage.body).toMatchObject({ items: 1, movements: 0, deletable: true, blockers: [] });
    const del = await ctx.api.del(`/catalog/sizes/${size.body.id}`);
    expect(del.status, JSON.stringify(del.body)).toBe(200);
    expect((await catalog()).sizes.some((s) => s.code === 'XXL')).toBe(false);

    const g = (await catalog()).sizes.find((s) => s.code === 'G')!;
    const busy = await ctx.api.del(`/catalog/sizes/${g.id}`);
    expect(busy.status).toBe(422);
    expect(busy.body.message).toMatch(/Migrar/);
    expect((await ctx.api.get('/catalog/tamanhos/' + g.id + '/usage')).status).toBe(404);
  });

  it('migra ADULTO G para G com saldo, reservas e composições; a importação passa a ler o apelido', async () => {
    const first = [row({ externalId: '2612MIG00001', skuRaw: 'LISA-PRETO-AG', variationName: 'Preto,ADULTO G', qty: 2 })];
    const imp = await ctx.api.post('/imports', payload(first));
    expect(imp.body.setup.created.sizes).toBe(1);
    expect(imp.body.pieces.reserved).toBe(2);
    const src = await itemId('preto', 'ADULTO G');
    await ctx.api.post('/stock/count', { idempotencyKey: key(), counts: [{ itemId: src, qty: 3 }] });
    const before = await balance(ctx.db, ids.pretoG);

    const cat = await catalog();
    const ag = cat.sizes.find((s) => s.code === 'ADULTO G')!;
    const g = cat.sizes.find((s) => s.code === 'G')!;
    const res = await ctx.api.post(`/catalog/sizes/${ag.id}/merge`, { targetId: g.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ source: 'ADULTO G', target: 'G', items: 1, onHand: 3, reserved: 2, incoming: 0 });
    expect(await balance(ctx.db, ids.pretoG)).toEqual({ on_hand: before.on_hand + 3, reserved: before.reserved + 2, incoming: before.incoming });
    expect(await balance(ctx.db, src)).toEqual({ on_hand: 0, reserved: 0, incoming: 0 });
    expect(await count('SELECT count(*)::int AS n FROM order_pieces WHERE garment_item_id = $1', src)).toBe(0);
    expect(await count('SELECT count(*)::int AS n FROM sku_components WHERE garment_item_id = $1', src)).toBe(0);
    expect(await count(`SELECT count(*)::int AS n FROM skus WHERE size_code = $1`, 'ADULTO G')).toBe(0);

    const after = await catalog();
    expect(after.sizes.some((s) => s.code === 'ADULTO G')).toBe(false);
    expect(after.aliases.sizes).toEqual([expect.objectContaining({ alias: 'ADULTO G', targetId: g.id, removable: false })]);
    expect((await ctx.api.get('/stock/balances')).body.some((r: { id: string }) => r.id === src)).toBe(false);

    // A importação seguinte lê "ADULTO G" como G e não recria o tamanho.
    const next = [row({ externalId: '2612MIG00002', skuRaw: 'LISA-BRANCO-AG', variationName: 'Branco,ADULTO G' })];
    const r2 = await ctx.api.post('/imports', payload(next));
    expect(r2.body.setup.created).toEqual({ colors: 0, sizes: 0, prints: 0, garments: 0, printItems: 0 });
    expect(r2.body.setup.compositions).toEqual({ confirmed: 1, pending: 0 });
    expect(r2.body.pieces.reserved).toBe(1);
    expect(await balance(ctx.db, ids.brancoG)).toMatchObject({ reserved: expect.any(Number) });

    expect((await ctx.api.post(`/catalog/sizes/${ag.id}/merge`, { targetId: g.id })).status).toBe(422);
    expect((await ctx.api.del(`/catalog/sizes/${ag.id}`)).status).toBe(422);
    expect((await ctx.api.post(`/catalog/sizes/${g.id}/merge`, { targetId: g.id })).status).toBe(422);
  });

  it('migra cor: o item vai para a cor de destino e o nome antigo vira apelido', async () => {
    const pretinho = await ctx.api.post('/colors', { name: 'Pretinho' });
    const g = (await catalog()).sizes.find((s) => s.code === 'G')!;
    await ctx.api.post('/stock-items/grid', { garmentTypeId: ids.type, colorIds: [pretinho.body.id], sizeIds: [g.id] });
    const src = await itemId('pretinho', 'G');
    await ctx.api.post('/stock/count', { idempotencyKey: key(), counts: [{ itemId: src, qty: 2 }] });
    const before = await balance(ctx.db, ids.pretoG);
    const preto = (await catalog()).colors.find((c) => c.nameNorm === 'preto')!;
    const res = await ctx.api.post(`/catalog/colors/${pretinho.body.id}/merge`, { targetId: preto.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await balance(ctx.db, ids.pretoG)).on_hand).toBe(before.on_hand + 2);
    const after = await catalog();
    expect(after.colors.some((c) => c.nameNorm === 'pretinho')).toBe(false);
    expect(after.aliases.colors).toEqual([expect.objectContaining({ alias: 'pretinho', targetId: preto.id, removable: false })]);
  });

  it('migra cor com compras: soma as linhas da mesma compra e o histórico passa para o destino', async () => {
    const cinzinha = await ctx.api.post('/colors', { name: 'Cinzinha' });
    const g = (await catalog()).sizes.find((s) => s.code === 'G')!;
    await ctx.api.post('/stock-items/grid', { garmentTypeId: ids.type, colorIds: [cinzinha.body.id], sizeIds: [g.id] });
    const src = await itemId('cinzinha', 'G');
    const before = await balance(ctx.db, ids.cinzaG);

    // Compra 1 tem origem e destino; compra 2 só a origem.
    const p1 = await ctx.api.post('/purchases', { idempotencyKey: key(), items: [{ itemId: src, qty: 5 }, { itemId: ids.cinzaG, qty: 3 }] });
    const p2 = await ctx.api.post('/purchases', { idempotencyKey: key(), items: [{ itemId: src, qty: 4 }] });
    const d1 = (await ctx.api.get(`/purchases/${p1.body.id}`)).body;
    const srcLine = d1.items.find((i: { item_id: string }) => i.item_id === src).id;
    await ctx.api.post(`/purchases/${p1.body.id}/receive`, { idempotencyKey: key(), items: [{ purchaseItemId: srcLine, qty: 2 }] });

    const cinza = (await catalog()).colors.find((c) => c.nameNorm === 'cinza')!;
    const res = await ctx.api.post(`/catalog/colors/${cinzinha.body.id}/merge`, { targetId: cinza.id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);

    // Saldos: tudo no destino (2 recebidas; 3 + 7 a caminho).
    expect(await balance(ctx.db, ids.cinzaG)).toEqual({ on_hand: before.on_hand + 2, reserved: before.reserved, incoming: before.incoming + 10 });
    expect(await balance(ctx.db, src)).toEqual({ on_hand: 0, reserved: 0, incoming: 0 });

    // Compra 1: uma linha só, somada.
    const a1 = (await ctx.api.get(`/purchases/${p1.body.id}`)).body;
    expect(a1.items).toEqual([expect.objectContaining({ item_id: ids.cinzaG, qty_ordered: 8, qty_received: 2, qty_cancelled: 0 })]);
    const a2 = (await ctx.api.get(`/purchases/${p2.body.id}`)).body;
    expect(a2.items).toEqual([expect.objectContaining({ item_id: ids.cinzaG, qty_ordered: 4 })]);

    // A compra somada continua recebível normalmente.
    const line = a1.items[0].id;
    const rec = await ctx.api.post(`/purchases/${p1.body.id}/receive`, { idempotencyKey: key(), cancelRest: true, items: [{ purchaseItemId: line, qty: 6 }] });
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect(await balance(ctx.db, ids.cinzaG)).toEqual({ on_hand: before.on_hand + 8, reserved: before.reserved, incoming: before.incoming + 4 });

    // Histórico do destino inclui o da origem, com o nome antigo.
    const hist = (await ctx.api.get(`/stock/movements?itemId=${ids.cinzaG}&limit=500`)).body as { item_id: string; migrated_from: string | null; type: string }[];
    expect(hist.every((m) => m.item_id === ids.cinzaG)).toBe(true);
    expect(hist.some((m) => m.type === 'purchase_received' && m.migrated_from?.includes('Cinzinha'))).toBe(true);
  });

  it('vincula "Off-white" da planilha a "Off white" em vez de criar outra cor', async () => {
    const offWhite = await ctx.api.post('/colors', { name: 'Off white' });
    const g = (await catalog()).sizes.find((s) => s.code === 'G')!;
    await ctx.api.post('/stock-items/grid', { garmentTypeId: ids.type, colorIds: [offWhite.body.id], sizeIds: [g.id] });
    const target = await itemId('off white', 'G');
    const rows = [row({ externalId: '2612LNK00001', skuRaw: 'LISA-OFFW-G', variationName: 'Off-white,G', qty: 2 })];

    const preview = await ctx.api.post('/imports/preview', payload(rows));
    expect(preview.body.setup.catalog.colors).toEqual([expect.objectContaining({ key: 'off-white', selected: true, linkedTo: null })]);

    const links = { colors: [{ key: 'off-white', targetId: offWhite.body.id }], sizes: [], prints: [] };
    const linkedPreview = await ctx.api.post('/imports/preview', { ...payload(rows), options: { links } });
    expect(linkedPreview.body.setup.catalog.colors).toEqual([expect.objectContaining({ key: 'off-white', selected: false, linkedTo: offWhite.body.id })]);
    expect(await count("SELECT count(*)::int AS n FROM colors WHERE name_norm = $1", 'off-white')).toBe(0); // prévia não grava

    const res = await ctx.api.post('/imports', { ...payload(rows), options: { links } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.setup.created.colors).toBe(0);
    expect(res.body.setup.linked).toBe(1);
    expect(res.body.setup.compositions).toEqual({ confirmed: 1, pending: 0 });
    expect((await balance(ctx.db, target)).reserved).toBe(2);
    const cat = await catalog();
    expect(cat.colors.some((c) => c.nameNorm === 'off-white')).toBe(false);
    const alias = (cat.aliases.colors as { id: string; alias: string; targetId: string; removable: boolean }[]).find((a) => a.alias === 'off-white')!;
    expect(alias).toMatchObject({ targetId: offWhite.body.id, removable: true });

    // Próximas importações já leem a grafia, sem perguntar.
    const next = await ctx.api.post('/imports', payload([row({ externalId: '2612LNK00002', skuRaw: 'LISA-OFFW-G', variationName: 'Off-white,G' })]));
    expect(next.body.setup.catalog.colors).toEqual([]);
    expect((await balance(ctx.db, target)).reserved).toBe(3);

    // Vínculo manual em Cadastros.
    const add = await ctx.api.post(`/catalog/colors/${offWhite.body.id}/aliases`, { text: 'Offwhite' });
    expect(add.status, JSON.stringify(add.body)).toBe(201);
    expect((await ctx.api.post(`/catalog/colors/${offWhite.body.id}/aliases`, { text: ' OFF  WHITE ' })).status).toBe(422);
    expect((await ctx.api.post(`/catalog/colors/${offWhite.body.id}/aliases`, { text: 'Preto' })).body.message).toMatch(/Migrar/);
    expect((await ctx.api.post(`/catalog/colors/${offWhite.body.id}/aliases`, { text: 'Off-white' })).status).toBe(422);
    expect((await ctx.api.post(`/catalog/garment-types/${ids.type}/aliases`, { text: 'X' })).status).toBe(422);

    // Desvincular só grafia pura.
    expect((await ctx.api.del(`/catalog/colors/aliases/${alias.id}`)).status).toBe(200);
    const pretinho = (await catalog()).aliases.colors.find((a: { alias: string }) => a.alias === 'pretinho') as { id: string };
    expect((await ctx.api.del(`/catalog/colors/aliases/${pretinho.id}`)).status).toBe(422);
  });
});

describe('Peças prontas (devoluções estampadas)', () => {
  it('sugere, usa com confirmação, embala sem baixar estoque e volta ao cancelar', async () => {
    const caveira = ids.printCR;
    // Peça pronta fictícia: Preto G com a estampa CR (como se viesse de uma devolução).
    const [[fp]] = (await ctx.db.query(
      `INSERT INTO finished_pieces (garment_item_id, print_item_id, qty) VALUES ($1, $2, 1) RETURNING id`,
      { bind: [ids.pretoG, caveira] },
    )) as [{ id: string }[], unknown];

    await ctx.api.post('/imports', payload([
      row({ externalId: '2612REUSO001', productRef: 'REUSO', productTitle: 'Camiseta caveira', skuRaw: 'REUSO-PR-G', variationName: 'Preto CR,G' }),
    ]));
    const [sku] = (await ctx.db.query(`SELECT id FROM skus WHERE sku_norm = 'REUSO-PR-G'`))[0] as { id: string }[];
    await ctx.api.post('/skus/compositions', {
      items: [{ skuId: sku.id, components: [{ garmentItemId: ids.pretoG, printItemId: caveira, requiresCustomPrint: false }] }],
    });
    const id = await orderId('2612REUSO001');
    const before = { g: await balance(ctx.db, ids.pretoG), p: await balance(ctx.db, caveira) };

    // Sugestão: no pedido e no relatório. Nada muda sem confirmação.
    let o = (await ctx.api.get(`/orders/${id}`)).body;
    expect(o.pieces[0]).toMatchObject({ finished_available: 1, finished_piece_id: null });
    const report = (await ctx.api.get('/report')).body;
    expect(report.finishedSuggestions.some((x: { order_id: string }) => x.order_id === id)).toBe(true);

    // Confirmação: libera a reserva da camiseta e da estampa.
    o = (await ctx.api.post(`/order-pieces/${o.pieces[0].id}/use-finished`)).body;
    expect(o.pieces[0].finished_piece_id).toBe(fp.id);
    expect((await balance(ctx.db, ids.pretoG)).reserved).toBe(before.g.reserved - 1);
    expect((await balance(ctx.db, caveira)).reserved).toBe(before.p.reserved - 1);
    const listed = (await ctx.api.get('/finished-pieces')).body.find((f: { id: string }) => f.id === fp.id);
    expect(listed).toMatchObject({ used: 1, available: 0 });
    // Repetir não usa outra peça.
    expect((await ctx.api.post(`/order-pieces/${o.pieces[0].id}/use-finished`)).status).toBe(200);

    // Embalar não baixa camiseta nem estampa.
    expect((await ctx.api.post(`/orders/${id}/pack`)).body.result).toBe('packed');
    expect((await balance(ctx.db, ids.pretoG)).on_hand).toBe(before.g.on_hand);
    expect((await balance(ctx.db, caveira)).on_hand).toBe(before.p.on_hand);
    expect((await ctx.api.post(`/order-pieces/${o.pieces[0].id}/unuse-finished`)).status).toBe(422);
    await ctx.api.post(`/orders/${id}/undo-pack`);

    // Desfazer volta a reservar.
    o = (await ctx.api.post(`/order-pieces/${o.pieces[0].id}/unuse-finished`)).body;
    expect(o.pieces[0]).toMatchObject({ finished_piece_id: null, finished_available: 1 });
    expect((await balance(ctx.db, ids.pretoG)).reserved).toBe(before.g.reserved);
    expect((await balance(ctx.db, caveira)).reserved).toBe(before.p.reserved);

    // Usando de novo e cancelando o pedido: a peça pronta volta a ficar disponível.
    await ctx.api.post(`/order-pieces/${o.pieces[0].id}/use-finished`);
    await ctx.api.post('/imports', payload([
      row({ externalId: '2612REUSO001', productRef: 'REUSO', productTitle: 'Camiseta caveira', skuRaw: 'REUSO-PR-G', variationName: 'Preto CR,G', externalStatus: 'Cancelado' }),
    ]));
    expect((await balance(ctx.db, ids.pretoG)).reserved).toBe(before.g.reserved - 1);
    expect((await ctx.api.get('/finished-pieces')).body.find((f: { id: string }) => f.id === fp.id)).toMatchObject({ used: 0, available: 1 });
  });
});

describe('Integridade', () => {
  it('check_balances() não encontra diferenças após os testes', async () => {
    const res = await ctx.api.get('/stock/check');
    expect(res.body).toEqual([]);
  });
});
