import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { BulkDeleteQuery, CatalogSearchQuery, CreateCatalogDto, CreateGoalDto, CreateMediaDto, MediaQuery, RankingQuery, RateDto, RetrospectiveQuery, UpdateGoalDto, UpdateMediaDto } from './media.dto';
import { MediaService } from './media.service';

/**
 * Clubes de mídia (itens 1 a 4): livros/quadrinhos, filmes/cinema, séries/animes/doramas e jogos.
 * Filtre por `category` (book, comic, movie, ...) ou `club` (books, movies, series, games).
 */
@ApiTags('media')
@ApiBearerAuth()
@Controller('media')
export class MediaController {
  constructor(private service: MediaService) {}

  @Get('catalog/search') searchCatalog(@Query() q: CatalogSearchQuery) { return this.service.searchCatalog(q); }
  @Post('catalog') createCatalog(@Body() dto: CreateCatalogDto) { return this.service.createCatalog(dto); }
  @Get('ranking') ranking(@CurrentUser() u: AuthUser, @Query() q: RankingQuery) { return this.service.ranking(u.coupleId, q); }
  @Get('retrospective') retrospective(@CurrentUser() u: AuthUser, @Query() q: RetrospectiveQuery) { return this.service.retrospective(u.coupleId, q); }

  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CreateMediaDto) { return this.service.create(u, dto); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: MediaQuery) { return this.service.list(u.coupleId, q); }
  @Delete() removeMany(@CurrentUser() u: AuthUser, @Query() q: BulkDeleteQuery) { return this.service.removeMany(u.coupleId, q); }

  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.get(u.coupleId, id); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateMediaDto) { return this.service.update(u, id, dto); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.remove(u.coupleId, id); }

  @Put(':id/rating') rate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RateDto) { return this.service.rate(u, id, dto); }
  @Delete(':id/rating') removeRating(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeRating(u, id); }

  @Post(':id/goals') addGoal(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateGoalDto) { return this.service.addGoal(u, id, dto); }
  @Patch(':id/goals/:goalId') updateGoal(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('goalId', ParseUUIDPipe) goalId: string, @Body() dto: UpdateGoalDto) { return this.service.updateGoal(u.coupleId, id, goalId, dto); }
  @Delete(':id/goals/:goalId') removeGoal(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Param('goalId', ParseUUIDPipe) goalId: string) { return this.service.removeGoal(u.coupleId, id, goalId); }
}
