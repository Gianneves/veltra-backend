import { IsOptional, IsString } from 'class-validator';

export class CopyStrengthWorkoutDto {
  @IsOptional()
  @IsString()
  date?: string;
}
