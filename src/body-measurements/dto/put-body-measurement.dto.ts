import { IsNumber, IsOptional, IsPositive } from 'class-validator';

export class PutBodyMeasurementDto {
  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'Peso (kg) deve ser um número válido.' },
  )
  @IsPositive({ message: 'Peso (kg) deve ser maior que zero.' })
  weightKg?: number | null;

  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'Altura (cm) deve ser um número válido.' },
  )
  @IsPositive({ message: 'Altura (cm) deve ser maior que zero.' })
  heightCm?: number | null;

  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'Cintura (cm) deve ser um número válido.' },
  )
  @IsPositive({ message: 'Cintura (cm) deve ser maior que zero.' })
  waistCm?: number | null;

  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'Quadril (cm) deve ser um número válido.' },
  )
  @IsPositive({ message: 'Quadril (cm) deve ser maior que zero.' })
  hipCm?: number | null;

  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'Braço (cm) deve ser um número válido.' },
  )
  @IsPositive({ message: 'Braço (cm) deve ser maior que zero.' })
  armCm?: number | null;

  @IsOptional()
  @IsNumber(
    { allowNaN: false, allowInfinity: false },
    { message: 'Coxa (cm) deve ser um número válido.' },
  )
  @IsPositive({ message: 'Coxa (cm) deve ser maior que zero.' })
  thighCm?: number | null;
}
