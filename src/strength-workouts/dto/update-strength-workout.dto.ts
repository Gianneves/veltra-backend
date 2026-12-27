import { Type } from 'class-transformer';
import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { StrengthWorkoutExerciseDto } from './create-strength-workout.dto';

export class UpdateStrengthWorkoutDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => StrengthWorkoutExerciseDto)
  exercises?: StrengthWorkoutExerciseDto[];
}
