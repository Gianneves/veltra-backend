import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { GenerateWeeklyReviewDto } from './dto/generate-weekly-review.dto';
import { GetWeeklyReviewDto } from './dto/get-weekly-review.dto';
import { WeeklyReviewsService } from './weekly-reviews.service';

@Controller('weekly-reviews')
export class WeeklyReviewsController {
  constructor(
    private readonly weeklyReviewsService: WeeklyReviewsService,
    private readonly sessionService: AuthSessionService,
  ) {}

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
}
