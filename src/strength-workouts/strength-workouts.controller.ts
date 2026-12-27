import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { CopyStrengthWorkoutDto } from './dto/copy-strength-workout.dto';
import { CreateStrengthWorkoutDto } from './dto/create-strength-workout.dto';
import { GetStrengthWorkoutByDateDto } from './dto/get-strength-workout-by-date.dto';
import { UpdateStrengthWorkoutDto } from './dto/update-strength-workout.dto';
import { StrengthWorkoutsService } from './strength-workouts.service';

@Controller('strength-workouts')
export class StrengthWorkoutsController {
  constructor(
    private readonly strengthWorkoutsService: StrengthWorkoutsService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get()
  async findAll(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.findAll(userId);
  }

  @Get('by-date')
  async findByDate(
    @Query() query: GetStrengthWorkoutByDateDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.findByDate(userId, query?.date);
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.findOne(userId, id);
  }

  @Post()
  async create(@Body() dto: CreateStrengthWorkoutDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.create(userId, dto);
  }

  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() dto: UpdateStrengthWorkoutDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.update(userId, id, dto);
  }

  @Post(':id/complete')
  @HttpCode(200)
  async complete(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.complete(userId, id);
  }

  @Post(':id/uncomplete')
  @HttpCode(200)
  async uncomplete(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.uncomplete(userId, id);
  }

  @Post(':id/copy')
  async copy(
    @Param('id') id: string,
    @Body() dto: CopyStrengthWorkoutDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.copy(userId, id, dto);
  }

  @Delete(':id')
  async remove(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.strengthWorkoutsService.remove(userId, id);
  }
}
