import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { BaseError, ConnectionError, DatabaseError, UniqueConstraintError, ForeignKeyConstraintError } from 'sequelize';

const CHECK_MESSAGES: Record<string, string> = {
  stock_balances_reserved_check: 'A operação deixaria o saldo reservado negativo',
  stock_balances_incoming_check: 'A operação deixaria o saldo a caminho negativo',
  purchase_items_qty: 'Só é possível cancelar o que ainda falta receber',
};

/**
 * Converte erros do banco em respostas legíveis. Nunca registra o corpo da
 * requisição (pode conter dados da planilha) — apenas a mensagem do erro.
 */
@Catch()
export class AppExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('Erro');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (exception instanceof HttpException) {
      const body = exception.getResponse();
      res.status(exception.getStatus()).json(typeof body === 'string' ? { message: body } : body);
      return;
    }
    if (exception instanceof UniqueConstraintError) {
      res.status(409).json({ message: 'Registro duplicado', fields: Object.keys(exception.fields ?? {}) });
      return;
    }
    if (exception instanceof ForeignKeyConstraintError) {
      res.status(409).json({ message: 'Registro em uso ou referência inválida' });
      return;
    }
    if (exception instanceof ConnectionError || isConnectionLimit(exception)) {
      // Banco sem conexão livre (ex.: limite do pooler do Supabase). Temporário: o app tenta de novo.
      this.logger.warn(`Banco indisponível: ${(exception as Error).message}`);
      res.setHeader('retry-after', '2');
      res.status(503).json({ message: 'Banco de dados ocupado. Tente novamente em instantes.' });
      return;
    }
    if (exception instanceof DatabaseError) {
      const original = exception.original as { code?: string; constraint?: string; message?: string };
      if (original.code === '23514') {
        const msg = (original.constraint && CHECK_MESSAGES[original.constraint]) || 'Regra de integridade violada';
        res.status(422).json({ message: msg, constraint: original.constraint });
        return;
      }
      if (original.code === '23001' || original.code === 'P0001') {
        res.status(422).json({ message: original.message });
        return;
      }
    }
    const message = exception instanceof BaseError || exception instanceof Error ? exception.message : String(exception);
    this.logger.error(message, exception instanceof Error ? exception.stack : undefined);
    res.status(500).json({ message: 'Erro interno' });
  }
}

/** Erros de limite de conexões que às vezes chegam fora de ConnectionError. */
function isConnectionLimit(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : '';
  return /EMAXCONN|max clients reached|too many clients|remaining connection slots|ConnectionAcquireTimeout/i.test(msg);
}
