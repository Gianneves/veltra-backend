import { IsOptional, IsString } from 'class-validator';

export class GenerateWeeklyReviewDto {
  @IsOptional()
  @IsString()
  weekStart?: string;
}
