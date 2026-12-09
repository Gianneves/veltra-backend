import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { DecideProposalDto } from './dto/decide-proposal.dto';
import { GenerateWeeklyReviewDto } from './dto/generate-weekly-review.dto';
import { GetWeeklyReviewDto } from './dto/get-weekly-review.dto';
import { WeeklyReviewsService } from './weekly-reviews.service';

@Controller('weekly-reviews')
export class WeeklyReviewsController {
  constructor(
    private readonly weeklyReviewsService: WeeklyReviewsService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get('latest')
  async getLatest(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.weeklyReviewsService.getLatest(userId);
  }

  @Get()
  async getForWeek(@Query() query: GetWeeklyReviewDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.weeklyReviewsService.getForWeek(userId, query.weekStart);
  }

  @Post('generate')
  @HttpCode(200)
  async generate(@Body() body: GenerateWeeklyReviewDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.weeklyReviewsService.generateForWeek(userId, body.weekStart);
  }

  @Post(':reviewId/proposals/:proposalKey/decision')
  @HttpCode(200)
  async decide(
    @Param('reviewId') reviewId: string,
    @Param('proposalKey') proposalKey: string,
    @Body() body: DecideProposalDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.weeklyReviewsService.decideProposal(
      userId,
      reviewId,
      proposalKey,
      body.decision,
      body.reason,
    );
  }
}
