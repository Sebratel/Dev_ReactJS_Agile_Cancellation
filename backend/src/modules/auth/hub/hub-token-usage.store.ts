import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';

/**
 * Uso unico do token do Hub: o hash de cada token aceito fica guardado ate o
 * vencimento dele. Em memoria basta porque a stack roda um conteiner so da API
 * (sem replicas). Com replicas, isto precisa ir para um armazenamento comum
 * (Redis, banco).
 */
@Injectable()
export class HubTokenUsageStore {
  private readonly used = new Map<string, number>();

  /**
   * Marca o token como usado. Devolve `false` se ele ja tinha sido usado
   * (e ainda nao venceu).
   */
  consume(
    token: string,
    expiresAtSeconds: number,
    nowSeconds: number = Math.floor(Date.now() / 1000),
  ): boolean {
    this.purgeExpired(nowSeconds);

    const hash = createHash('sha256').update(token).digest('hex');

    if (this.used.has(hash)) {
      return false;
    }

    this.used.set(hash, expiresAtSeconds);
    return true;
  }

  get size(): number {
    return this.used.size;
  }

  private purgeExpired(nowSeconds: number) {
    for (const [hash, exp] of this.used) {
      if (exp <= nowSeconds) {
        this.used.delete(hash);
      }
    }
  }
}
