import {
  Controller,
  Get,
  HttpCode,
  Post,
  Put,
  Body,
  Param,
  Req,
  Delete,
} from '@nestjs/common';
import type { Request } from 'express';
import { GoalsService } from './goals.service';
import { CreateGoalDto } from './dto/create-goal.dto';
import { UpdateGoalDto } from './dto/update-goal.dto';
import { AssessGoalDto } from './dto/assess-goal.dto';
import { AuthSessionService } from 'src/auth/auth-session.service';

@Controller('goals')
export class GoalsController {
  constructor(
    private readonly goalsService: GoalsService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get()
  async findAll(@Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.goalsService.findAll(userId);
  }

  @Get(':id')
  async findOne(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.goalsService.findOne(id, userId);
  }

  @Post('assessment')
  async assess(@Body() assessGoalDto: AssessGoalDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.goalsService.assess(userId, assessGoalDto);
  }

  @Post()
  async create(@Body() createGoalDto: CreateGoalDto, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.goalsService.create(createGoalDto, userId);
  }

  @Put(':id')
  async update(
    @Param('id') id: string,
    @Body() updateGoalDto: UpdateGoalDto,
    @Req() req: Request,
  ) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.goalsService.update(id, userId, updateGoalDto);
  }

  @Post(':id/retry')
  @HttpCode(200)
  async retry(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);
    return this.goalsService.retry(id, userId);
  }

  @Delete(':id')
  async delete(@Param('id') id: string, @Req() req: Request) {
    const userId = await this.sessionService.resolveUserId(req);

    return this.goalsService.delete(id, userId);
  }
}
