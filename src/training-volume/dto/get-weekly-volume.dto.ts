import { IsOptional, IsString } from 'class-validator';

export class GetWeeklyVolumeDto {
  @IsOptional()
  @IsString()
  weekStart?: string;
}
