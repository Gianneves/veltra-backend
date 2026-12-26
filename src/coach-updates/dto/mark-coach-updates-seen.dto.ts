import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsUUID,
  ValidateNested,
} from 'class-validator';
import {
  COACH_UPDATE_KINDS,
  type CoachUpdateKind,
} from '../coach-updates.service';

export class MarkCoachUpdateSeenItemDto {
  @IsEnum(COACH_UPDATE_KINDS)
  kind!: CoachUpdateKind;

  @IsUUID()
  contentId!: string;
}

export class MarkCoachUpdatesSeenDto {
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => MarkCoachUpdateSeenItemDto)
  items!: MarkCoachUpdateSeenItemDto[];
}
