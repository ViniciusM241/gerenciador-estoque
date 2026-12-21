/**
 * Pipeline completo com um .xlsx FICTÍCIO: gera uma planilha no formato do
 * relatório "Todos" (70 colunas, cabeçalhos repetidos, colunas pessoais com
 * valores falsos), lê com read-excel-file e extrai só os campos permitidos.
 */
import { describe, expect, it } from 'vitest';
import { readSheet } from 'read-excel-file/node';
import writeXlsxFile from 'write-excel-file/node';
import { COLUMNS, extractRows, type Cell } from './spreadsheet';

const PERSONAL = ['Nome de usuário (comprador)', 'Nome do destinatário', 'Telefone', 'CPF do Comprador', 'Endereço de entrega', 'Bairro', 'Cidade', 'UF', 'CEP'];

function buildHeaders(): string[] {
  const ours = Object.values(COLUMNS).map((c) => c.header);
  const filler = ['Desconto do vendedor', 'Cidade', 'Desconto do vendedor'];
  const headers = [...PERSONAL, ...filler, ...ours];
  let n = 1;
  while (headers.length < 70) headers.push(`Coluna extra ${n++}`);
  return headers;
}

function value(header: string, order: number, line: number): string {
  const map: Record<string, string> = {
    'ID do pedido': `2612FICT${String(order).padStart(4, '0')}`,
    'Status do pedido': order % 5 === 0 ? 'Cancelado' : order % 3 === 0 ? 'O comprador pode pedir uma devolução até 30-12-2026' : 'A Enviar',
    'Status da Devolução / Reembolso': '',
    // A Shopee exporta "-" em células vazias (pedido não pago, sem rastreio).
    'Número de rastreamento': order % 4 === 0 ? '-' : `BR${String(order).padStart(12, '0')}R`,
    'Data prevista de envio': order % 5 === 0 ? '-' : '2026-12-24 23:59',
    'Data de criação do pedido': '2026-12-20 10:00',
    'Hora do pagamento do pedido': order % 5 === 0 ? '-' : '2026-12-20 10:05',
    'Nº de referência do SKU principal': 'KIT3',
    'Nome do Produto': 'Kit 3 camisetas',
    'Número de referência SKU': `KIT3-${line}`,
    'Nome da variação': line === 1 ? 'Preto/branco/cinza,G' : 'Azul NY/Preto/Branco,M',
    Quantidade: '1',
    'Returned quantity': '0',
  };
  return map[header] ?? `PESSOAL-${header}`;
}

describe('pipeline .xlsx fictício', () => {
  it('lê pelo cabeçalho e não deixa passar nenhum dado pessoal', async () => {
    const headers = buildHeaders();
    expect(headers).toHaveLength(70);
    const rows: string[][] = [headers];
    for (let o = 1; o <= 10; o++) {
      rows.push(headers.map((h) => value(h, o, 1)));
      if (o % 2 === 0) rows.push(headers.map((h) => value(h, o, 2)));
    }
    rows.push(headers.map((h) => value(h, 1, 1))); // linha repetida: soma quantidade

    const data = rows.map((r) => r.map((v) => ({ value: v, type: String })));
    const buffer = await writeXlsxFile(data, { sheet: 'orders' }).toBuffer();
    const sheet = (await readSheet(buffer, 'orders')) as Cell[][];

    const result = extractRows(sheet);
    expect(result.report).toBe('all');
    expect(result.errors).toEqual([]);
    expect(result.stats).toMatchObject({ orders: 10, lines: 15, skus: 2, units: 16 });
    expect(JSON.stringify(result.rows)).not.toContain('PESSOAL');
    expect(result.rows.find((r) => r.externalId === '2612FICT0001')!.qty).toBe(2);
    expect(result.stats.trackingInvalid).toBe(0);
    const unpaid = result.rows.find((r) => r.externalId === '2612FICT0005')!;
    expect(unpaid).toMatchObject({ paidAt: null, shipBy: null });
    expect(result.rows.find((r) => r.externalId === '2612FICT0004')!.tracking).toBeNull();
  });
});
