const FORMATS = [/^BR\d{12}[A-Z0-9]$/, /^[A-Z]{2}\d{9}BR$/];

/**
 * Seção 10.1, usada na planilha e na leitura:
 * 1. remove espaços e converte para maiúsculas;
 * 2. remove o sufixo SPXLM\d+ (pedidos "Retirada pelo Comprador");
 * 3. aceita BR + 12 dígitos + letra/dígito, ou AA + 9 dígitos + BR.
 */
export function normalizeTracking(value: string): { code: string; valid: boolean } {
  const code = value.replace(/\s+/g, '').toUpperCase().replace(/SPXLM\d+$/, '');
  return { code, valid: FORMATS.some((re) => re.test(code)) };
}
