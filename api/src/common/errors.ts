import { ConflictException, NotFoundException, UnprocessableEntityException } from '@nestjs/common';

/** Regra de negócio violada: mensagem em português, pronta para exibir. */
export function businessError(message: string, details?: Record<string, unknown>): never {
  throw new UnprocessableEntityException({ message, ...details });
}

export function notFound(what: string): never {
  throw new NotFoundException({ message: `${what} não encontrado(a)` });
}

export function conflict(message: string): never {
  throw new ConflictException({ message });
}
