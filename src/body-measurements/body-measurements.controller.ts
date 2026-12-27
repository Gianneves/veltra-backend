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
import { BodyMeasurementsService } from './body-measurements.service';
import { PutBodyMeasurementDto } from './dto/put-body-measurement.dto';

@Controller('body-measurements')
export class BodyMeasurementsController {
  constructor(
    private readonly bodyMeasurementsService: BodyMeasurementsService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get()
  async getView(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.bodyMeasurementsService.getView(userId);
  }

  @Put(':date')
  async saveMeasurement(
    @Req() req: Request,
    @Param('date') date: string,
    @Body() dto: PutBodyMeasurementDto,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.bodyMeasurementsService.saveMeasurement(userId, date, dto);
  }

  @Post('consent')
  @HttpCode(200)
  async acceptConsent(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.bodyMeasurementsService.acceptConsent(userId);
  }

  @Delete('consent')
  async revokeConsent(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.bodyMeasurementsService.revokeConsent(userId);
  }

  @Delete(':date')
  async deleteMeasurement(@Req() req: Request, @Param('date') date: string) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.bodyMeasurementsService.deleteMeasurement(userId, date);
  }
}
