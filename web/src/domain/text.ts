/**
 * Seção 7.3: remove espaços das pontas, reduz espaços repetidos e ignora
 * maiúsculas. NÃO ignora acentos nem une sinônimos.
 */
export function normText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
}

export function normCode(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLocaleUpperCase('pt-BR');
}

export function last4(externalId: string): string {
  return externalId.slice(-4).toUpperCase();
}
