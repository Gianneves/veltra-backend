import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { CreateHealthConditionDto } from './dto/create-health-condition.dto';
import { UpdateHealthConditionDto } from './dto/update-health-condition.dto';
import { HealthConditionsService } from './health-conditions.service';

@Controller('health-conditions')
export class HealthConditionsController {
  constructor(
    private readonly healthConditionsService: HealthConditionsService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get()
  async getView(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthConditionsService.getView(userId);
  }

  @Post('consent')
  @HttpCode(200)
  async acceptConsent(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthConditionsService.acceptConsent(userId);
  }

  @Delete('consent')
  @HttpCode(200)
  async revokeConsent(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthConditionsService.revokeConsent(userId);
  }

  @Post()
  async createCondition(
    @Req() req: Request,
    @Body() dto: CreateHealthConditionDto,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthConditionsService.createCondition(userId, dto);
  }

  @Put(':id')
  async updateCondition(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: UpdateHealthConditionDto,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthConditionsService.updateCondition(userId, id, dto);
  }

  @Delete(':id')
  async deleteCondition(@Req() req: Request, @Param('id') id: string) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.healthConditionsService.deleteCondition(userId, id);
  }
}
