/** Sugere peças por unidade pelo título ("Kit 3" → 3). Exige confirmação do usuário. */
export function suggestPiecesPerUnit(title: string): number {
  const m = title.match(/\bkit\s*(?:com\s*)?(\d{1,2})\b/i);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 && n <= 50 ? n : 1;
}
