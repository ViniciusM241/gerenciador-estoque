import { describe, expect, it } from 'vitest';
import { allowedOrigins, normalizeOrigin } from './app.factory.js';

describe('origens do CORS', () => {
  it('ignora barra final, caminho, espaços e maiúsculas', () => {
    const allowed = allowedOrigins(' https://Estoque-Web.vercel.app/ , http://localhost:5173');
    expect([...allowed]).toEqual(['https://estoque-web.vercel.app', 'http://localhost:5173']);
    expect(allowed.has(normalizeOrigin('https://estoque-web.vercel.app'))).toBe(true);
    expect(allowed.has(normalizeOrigin('https://outro.vercel.app'))).toBe(false);
  });
});
