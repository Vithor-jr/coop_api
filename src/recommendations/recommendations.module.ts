import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { MediaCategory } from '@prisma/client';
import { IsEnum, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { partnerOf } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

class CreateRecommendationDto {
  @IsEnum(MediaCategory) category: MediaCategory;
  @IsOptional() @IsUUID() catalogId?: string;
  @IsOptional() @IsString() @MaxLength(255) title?: string;
  @IsOptional() @IsString() note?: string;
}
class ListQuery {
  @IsOptional() @IsEnum(['received', 'sent', 'all']) box?: 'received' | 'sent' | 'all';
}
class SuggestQuery {
  @IsOptional() @IsEnum(MediaCategory) category?: MediaCategory;
}

@Injectable()
export class RecommendationsService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  async create(user: AuthUser, dto: CreateRecommendationDto) {
    const partner = await partnerOf(this.prisma, user.coupleId, user.id);
    if (!partner) throw new BadRequestException('Vincule-se ao seu parceiro(a) para enviar recomendações');
    let title = dto.title;
    if (dto.catalogId) {
      const c = await this.prisma.mediaCatalog.findUnique({ where: { id: dto.catalogId } });
      if (!c) throw new NotFoundException('Item do catálogo não encontrado');
      title ??= c.title;
    }
    if (!title) throw new BadRequestException('Informe title ou catalogId');
    const rec = await this.prisma.recommendation.create({ data: { coupleId: user.coupleId, fromUserId: user.id, toUserId: partner.id, category: dto.category, catalogId: dto.catalogId, title, note: dto.note } });
    await this.notifications.notify([partner.id], { type: 'recommendation', title: `${user.name} recomendou: ${title}`, body: dto.note, refTable: 'recommendations', refId: rec.id });
    return rec;
  }

  list(user: AuthUser, box: 'received' | 'sent' | 'all' = 'all') {
    const who = box === 'received' ? { toUserId: user.id } : box === 'sent' ? { fromUserId: user.id } : {};
    return this.prisma.recommendation.findMany({ where: { coupleId: user.coupleId, ...who }, orderBy: { createdAt: 'desc' } });
  }

  private async mine(user: AuthUser, id: string) {
    const r = await this.prisma.recommendation.findFirst({ where: { id, coupleId: user.coupleId } });
    if (!r) throw new NotFoundException('Recomendação não encontrada');
    if (r.toUserId !== user.id) throw new ForbiddenException('Somente quem recebeu pode responder');
    if (r.status !== 'pending') throw new BadRequestException('Recomendação já respondida');
    return r;
  }

  /** Aceitar cria o item (status "planned") no clube correspondente. */
  async accept(user: AuthUser, id: string) {
    const r = await this.mine(user, id);
    return this.prisma.$transaction(async (tx) => {
      const cat = r.catalogId ? await tx.mediaCatalog.findUnique({ where: { id: r.catalogId } }) : null;
      const entry = await tx.mediaEntry.create({ data: { coupleId: user.coupleId, addedById: user.id, catalogId: r.catalogId, category: r.category, title: r.title, genre: cat?.genre, totalPages: cat?.totalPages, status: 'planned' } });
      const rec = await tx.recommendation.update({ where: { id }, data: { status: 'accepted', entryId: entry.id, respondedAt: new Date() } });
      return { recommendation: rec, entry };
    });
  }

  async dismiss(user: AuthUser, id: string) {
    await this.mine(user, id);
    return this.prisma.recommendation.update({ where: { id }, data: { status: 'dismissed', respondedAt: new Date() } });
  }

  /** Sugestões do app (from_user nulo): itens do catálogo que o casal ainda não adicionou, em ordem aleatória. */
  async suggestions(coupleId: string, category?: MediaCategory) {
    const [catalog, entries] = await Promise.all([
      this.prisma.mediaCatalog.findMany({ where: category ? { category } : {}, take: 200 }),
      this.prisma.mediaEntry.findMany({ where: { coupleId }, select: { title: true, catalogId: true } }),
    ]);
    const seen = new Set(entries.flatMap((e) => [e.catalogId ?? '', e.title.toLowerCase()]));
    const pool = catalog.filter((c) => !seen.has(c.id) && !seen.has(c.title.toLowerCase()));
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    return pool.slice(0, 5);
  }
}

@ApiTags('recommendations')
@ApiBearerAuth()
@Controller('recommendations')
export class RecommendationsController {
  constructor(private service: RecommendationsService) {}
  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CreateRecommendationDto) { return this.service.create(u, dto); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: ListQuery) { return this.service.list(u, q.box); }
  @Get('suggestions') suggestions(@CurrentUser() u: AuthUser, @Query() q: SuggestQuery) { return this.service.suggestions(u.coupleId, q.category); }
  @Post(':id/accept') accept(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.accept(u, id); }
  @Post(':id/dismiss') dismiss(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.dismiss(u, id); }
}

@Module({ controllers: [RecommendationsController], providers: [RecommendationsService] })
export class RecommendationsModule {}
