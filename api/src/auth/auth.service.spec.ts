import { JwtService } from '@nestjs/jwt';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { User } from '../database/models/index.js';
import { AuthService } from './auth.service.js';

const jwt = new JwtService({ secret: 'segredo-de-teste-com-mais-de-32-caracteres' });
const service = new AuthService(jwt);

afterEach(() => vi.restoreAllMocks());

function mockQuery(impl: () => Promise<unknown>) {
  Object.defineProperty(User, 'sequelize', { value: { query: vi.fn(impl) }, configurable: true });
}

describe('AuthService.resolve', () => {
  it('token inválido → null (401)', async () => {
    mockQuery(async () => []);
    expect(await service.resolve('não-é-um-jwt')).toBeNull();
  });

  it('falha do banco não vira sessão inválida: o erro sobe (503), o usuário não é desconectado', async () => {
    const token = await jwt.signAsync({ sub: '00000000-0000-0000-0000-000000000001' });
    mockQuery(async () => {
      throw new Error('(EMAXCONNSESSION) max clients reached in session mode');
    });
    await expect(service.resolve(token)).rejects.toThrow(/EMAXCONNSESSION/);
  });

  it('usuário fora de app_members → null', async () => {
    const token = await jwt.signAsync({ sub: '00000000-0000-0000-0000-000000000001' });
    mockQuery(async () => []);
    expect(await service.resolve(token)).toBeNull();
  });
});
