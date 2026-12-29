import { IsOptional, IsString } from 'class-validator';

export class PutWeeklyCheckInDto {
  @IsOptional()
  @IsString()
  level?: string;

  @IsOptional()
  @IsString()
  note?: string | null;
}
