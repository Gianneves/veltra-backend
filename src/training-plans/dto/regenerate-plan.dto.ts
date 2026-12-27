import { IsOptional, IsString } from 'class-validator';

export class RegeneratePlanDto {
  @IsOptional()
  @IsString()
  benchmarkDate?: string;
}
