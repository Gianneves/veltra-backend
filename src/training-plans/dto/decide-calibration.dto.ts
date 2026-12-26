import { Allow } from 'class-validator';

/**
 * A validação de `decision` e `reason` (códigos e limite de 500 caracteres)
 * fica no serviço para responder `INVALID_CALIBRATION_DECISION`; `@Allow()`
 * mantém os campos no `whitelist` e o `forbidNonWhitelisted` recusa extras.
 */
export class DecideCalibrationDto {
  @Allow()
  decision?: string;

  @Allow()
  reason?: string;
}
