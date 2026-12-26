import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { CoachUpdatesService } from './coach-updates.service';
import { MarkCoachUpdatesSeenDto } from './dto/mark-coach-updates-seen.dto';

@Controller('coach')
export class CoachUpdatesController {
  constructor(
    private readonly coachUpdatesService: CoachUpdatesService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get('updates')
  async getUpdates(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.coachUpdatesService.getUpdates(userId);
  }

  @Post('updates/seen')
  @HttpCode(200)
  async markSeen(@Body() body: MarkCoachUpdatesSeenDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.coachUpdatesService.markSeen(userId, body.items);
  }
}
