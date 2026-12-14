import { IsOptional, IsString } from 'class-validator';

export class ListGuidanceReportsDto {
  @IsOptional()
  @IsString()
  conversationId?: string;
}
