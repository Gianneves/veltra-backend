import { IsOptional, IsString } from 'class-validator';

export class GetStrengthWorkoutByDateDto {
  @IsOptional()
  @IsString()
  date?: string;
}
