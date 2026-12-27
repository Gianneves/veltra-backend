import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Min,
  ValidateNested,
} from 'class-validator';

export class StrengthWorkoutExerciseDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsInt()
  @Min(1)
  sets!: number;

  @IsInt()
  @Min(1)
  reps!: number;

  @IsNumber()
  @Min(0)
  loadKg!: number;
}

export class CreateStrengthWorkoutDto {
  @IsOptional()
  @IsString()
  date?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StrengthWorkoutExerciseDto)
  exercises?: StrengthWorkoutExerciseDto[];
}
