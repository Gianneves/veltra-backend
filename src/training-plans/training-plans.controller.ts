import {
  Controller,
  Get,
  HttpCode,
  Post,
  Put,
  Body,
  Param,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { TrainingPlansService } from './training-plans.service';
import { UpdateTrainingSessionDto } from './dto/update-training-session.dto';
import { BatchUpdateSessionsDto } from './dto/batch-update-sessions.dto';
import { DecideCalibrationDto } from './dto/decide-calibration.dto';
import { RegeneratePlanDto } from './dto/regenerate-plan.dto';
import { AuthSessionService } from 'src/auth/auth-session.service';

@Controller('training-plans')
export class TrainingPlansController {
  constructor(
    private readonly trainingPlansService: TrainingPlansService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get('current')
  async findCurrent(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.findCurrent(userId);
  }

  @Get()
  async findAll(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.findAll(userId);
  }

  @Get('pattern')
  async getPattern(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.getPattern(userId);
  }

  @Get('by-week')
  async findByWeek(@Query('weekStart') weekStart: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.findByWeek(userId, weekStart);
  }

  @Post('regenerate')
  async regenerate(@Body() data: RegeneratePlanDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.regenerateForUser(
      userId,
      data?.benchmarkDate,
    );
  }

  @Get('calibration')
  async getCalibration(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.getCalibration(userId);
  }

  @Post('calibration/retry')
  @HttpCode(200)
  async retryCalibration(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.retryCalibration(userId);
  }

  @Post('calibration/:calibrationId/decision')
  @HttpCode(200)
  async decideCalibration(
    @Param('calibrationId') calibrationId: string,
    @Body() data: DecideCalibrationDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.decideCalibration(
      userId,
      calibrationId,
      data?.decision,
      data?.reason,
    );
  }

  @Put(':planId/sessions/batch')
  async updateSessionsBatch(
    @Param('planId') planId: string,
    @Body() data: BatchUpdateSessionsDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.updateSessionsBatch(
      planId,
      userId,
      data.items,
    );
  }

  @Put(':planId/sessions/:sessionId/activity')
  async linkActivity(
    @Param('planId') planId: string,
    @Param('sessionId') sessionId: string,
    @Body() body: { activityId: string | null },
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.linkSessionActivity(
      userId,
      planId,
      sessionId,
      body?.activityId ?? null,
    );
  }

  @Put(':planId/sessions/:sessionId')
  async updateSession(
    @Param('planId') planId: string,
    @Param('sessionId') sessionId: string,
    @Body() data: UpdateTrainingSessionDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.trainingPlansService.updateSession(
      planId,
      sessionId,
      userId,
      data,
    );
  }
}
