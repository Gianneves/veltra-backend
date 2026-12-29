import { Body, Controller, Get, Param, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { GetWeeklyVolumeDto } from './dto/get-weekly-volume.dto';
import { PutWeeklyCheckInDto } from './dto/put-weekly-check-in.dto';
import { TrainingVolumeService } from './training-volume.service';

@Controller()
export class TrainingVolumeController {
  constructor(
    private readonly trainingVolumeService: TrainingVolumeService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get('training-volume/weekly')
  async getWeekly(@Req() req: Request, @Query() query: GetWeeklyVolumeDto) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingVolumeService.getWeekly(userId, query.weekStart);
  }

  @Get('weekly-checkins')
  async getCheckIns(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingVolumeService.getCheckIns(userId);
  }

  @Put('weekly-checkins/:weekStart')
  async saveCheckIn(
    @Req() req: Request,
    @Param('weekStart') weekStart: string,
    @Body() dto: PutWeeklyCheckInDto,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingVolumeService.saveCheckIn(userId, weekStart, dto);
  }
}
