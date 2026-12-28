import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  StreamableFile,
} from '@nestjs/common';
import type { Request } from 'express';
import { AuthSessionService } from 'src/auth/auth-session.service';
import { SearchExerciseCatalogDto } from './dto/search-exercise-catalog.dto';
import { ExerciseCatalogService } from './exercise-catalog.service';

@Controller('exercise-catalog')
export class ExerciseCatalogController {
  constructor(
    private readonly exerciseCatalogService: ExerciseCatalogService,
    private readonly sessionService: AuthSessionService,
  ) {}

  @Get()
  async search(@Query() query: SearchExerciseCatalogDto, @Req() req: Request) {
    await this.sessionService.resolveUserId(req);
    return this.exerciseCatalogService.search(query?.q);
  }

  @Get(':id/image')
  async image(@Param('id') id: string, @Req() req: Request) {
    await this.sessionService.resolveUserId(req);
    const image = await this.exerciseCatalogService.getImage(id);
    return new StreamableFile(image.data, { type: image.contentType });
  }
}
