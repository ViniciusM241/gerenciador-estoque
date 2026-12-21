/**
 * Normalização de textos (seção 7.3): remove espaços das pontas, reduz espaços
 * repetidos e ignora maiúsculas. NÃO remove acentos nem une sinônimos.
 */
export function normText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

/** Códigos (siglas, tamanhos, SKUs): mesma regra, em maiúsculas. */
export function normCode(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleUpperCase('pt-BR');
}

const TRACKING_FORMATS = [/^BR\d{12}[A-Z0-9]$/, /^[A-Z]{2}\d{9}BR$/];

/**
 * Seção 10.1. Retorna o código normalizado e se está em formato aceito.
 * Na planilha, formato inválido é guardado com alerta; na leitura, ignorado.
 */
export function normalizeTracking(value: string): { code: string; valid: boolean } {
  const code = value.replace(/\s+/g, '').toUpperCase().replace(/SPXLM\d+$/, '');
  return { code, valid: TRACKING_FORMATS.some((re) => re.test(code)) };
}

export function last4(externalId: string): string {
  return externalId.slice(-4).toUpperCase();
}
