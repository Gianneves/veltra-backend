import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export class DecideProposalDto {
  @IsIn(['applied', 'rejected'])
  decision!: 'applied' | 'rejected';

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
