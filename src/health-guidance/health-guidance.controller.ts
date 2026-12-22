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
import { DecideGuidanceProposalDto } from './dto/decide-guidance-proposal.dto';
import { ListGuidanceReportsDto } from './dto/list-guidance-reports.dto';
import { HealthGuidanceService } from './health-guidance.service';

@Controller('health-guidance')
export class HealthGuidanceController {
  constructor(
    private readonly healthGuidanceService: HealthGuidanceService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get('reports')
  async listReports(
    @Query() query: ListGuidanceReportsDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthGuidanceService.listReports(userId, query.conversationId);
  }

  @Get('reports/active')
  async activeReport(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthGuidanceService.getActiveReport(userId);
  }

  @Post('reports/:reportId/proposals/:proposalKey/decision')
  @HttpCode(200)
  async decide(
    @Param('reportId') reportId: string,
    @Param('proposalKey') proposalKey: string,
    @Body() body: DecideGuidanceProposalDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthGuidanceService.decideProposal(
      userId,
      reportId,
      proposalKey,
      body.decision,
      body.reason,
    );
  }
}
