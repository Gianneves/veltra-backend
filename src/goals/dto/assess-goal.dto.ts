import { OmitType } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { CreateGoalDto } from './create-goal.dto';

export class AssessGoalDto extends OmitType(CreateGoalDto, [
  'assessmentChoices',
] as const) {
  @IsOptional()
  @IsString()
  goalId?: string;
}
