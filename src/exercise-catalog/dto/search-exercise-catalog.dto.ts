import { IsOptional, IsString } from 'class-validator';

export class SearchExerciseCatalogDto {
  @IsOptional()
  @IsString()
  q?: string;
}
