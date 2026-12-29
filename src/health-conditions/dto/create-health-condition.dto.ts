import { Allow } from 'class-validator';

/**
 * A validação de `category` e `detail` (lista fechada, tipo, `trim`, vazio→null
 * e limite de 500 caracteres) fica no serviço para responder
 * `INVALID_HEALTH_CONDITION`; `@Allow()` mantém os campos no `whitelist` e o
 * `forbidNonWhitelisted` recusa extras.
 */
export class CreateHealthConditionDto {
  @Allow()
  category?: unknown;

  @Allow()
  detail?: unknown;
}
