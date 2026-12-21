import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { AppMember, User } from '../database/models/index.js';
import type { AuthUser } from '../common/user.decorator.js';

@Injectable()
export class AuthService {
  constructor(private readonly jwt: JwtService) {}

  async login(email: string, password: string) {
    const user = await User.findOne({ where: { email: email.trim().toLowerCase() } });
    // Mesma mensagem para usuário inexistente e senha errada.
    if (!user || !(await bcrypt.compare(password, user.passwordHash))) {
      throw new UnauthorizedException({ message: 'E-mail ou senha inválidos' });
    }
    if (!(await AppMember.findByPk(user.id))) {
      throw new UnauthorizedException({ message: 'Usuário sem acesso ao sistema' });
    }
    const payload: AuthUser = { id: user.id, email: user.email, name: user.name };
    return { token: await this.jwt.signAsync({ sub: user.id }), user: payload };
  }

  /** Valida o token e a participação em app_members a cada requisição. */
  async resolve(token: string): Promise<AuthUser | null> {
    try {
      const { sub } = await this.jwt.verifyAsync<{ sub: string }>(token);
      const [user, member] = await Promise.all([User.findByPk(sub), AppMember.findByPk(sub)]);
      if (!user || !member) return null;
      return { id: user.id, email: user.email, name: user.name };
    } catch {
      return null;
    }
  }
}
