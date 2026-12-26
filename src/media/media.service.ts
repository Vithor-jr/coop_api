import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { MediaCategory, Prisma } from '@prisma/client';
import { AuthUser } from '../common/auth.types';
import { mediaClubOf, partnerOf, plain, toDate } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { BulkDeleteQuery, CatalogSearchQuery, CreateCatalogDto, CreateGoalDto, CreateMediaDto, MediaQuery, RankingQuery, RateDto, RetrospectiveQuery, UpdateGoalDto, UpdateMediaDto } from './media.dto';

const CLUB_FIRST_ACHIEVEMENT: Record<string, string> = { books: 'first_book', movies: 'first_movie', games: 'first_game' };

@Injectable()
export class MediaService {
  constructor(private prisma: PrismaService, private achievements: AchievementsService) {}

  private include = { ratings: { select: { userId: true, rating: true, comment: true, ratedAt: true } }, goals: true } satisfies Prisma.MediaEntryInclude;

  private whereFor(coupleId: string, q: MediaQuery): Prisma.MediaEntryWhereInput {
    return { coupleId, ...(q.category ? { category: q.category } : {}), ...(q.club ? { club: q.club } : {}), ...(q.status ? { status: q.status } : {}) };
  }

  // ---------- CRUD ----------
  async create(user: AuthUser, dto: CreateMediaDto) {
    let { category, title, genre, totalPages } = dto;
    let catalogId: string | undefined;
    if (dto.catalogId) {
      const c = await this.prisma.mediaCatalog.findUnique({ where: { id: dto.catalogId } });
      if (!c) throw new NotFoundException('Item do catálogo não encontrado');
      catalogId = c.id;
      category ??= c.category;
      title ??= c.title;
      genre ??= c.genre ?? undefined;
      totalPages ??= c.totalPages ?? undefined;
    }
    if (!category || !title) throw new BadRequestException('Informe category e title (ou um catalogId)');
    const entry = await this.prisma.mediaEntry.create({
      data: { coupleId: user.coupleId, addedById: user.id, catalogId, category, title, genre, totalPages, status: dto.status, consumedOn: toDate(dto.consumedOn) },
      include: this.include,
    });
    await this.afterStatusChange(user.coupleId, category, entry.status);
    return entry;
  }

  private async afterStatusChange(coupleId: string, category: MediaCategory, status: string) {
    if (status !== 'completed') return;
    const code = CLUB_FIRST_ACHIEVEMENT[mediaClubOf(category)];
    if (code) await this.achievements.unlock(coupleId, code);
  }

  list(coupleId: string, q: MediaQuery) {
    return this.prisma.mediaEntry.findMany({ where: this.whereFor(coupleId, q), include: this.include, orderBy: { createdAt: 'desc' } });
  }

  async get(coupleId: string, id: string) {
    const e = await this.prisma.mediaEntry.findFirst({ where: { id, coupleId }, include: this.include });
    if (!e) throw new NotFoundException('Item não encontrado');
    return e;
  }

  async update(user: AuthUser, id: string, dto: UpdateMediaDto) {
    await this.get(user.coupleId, id);
    const { catalogId: _ignored, consumedOn, ...rest } = dto;
    const entry = await this.prisma.mediaEntry.update({ where: { id }, data: { ...rest, ...(consumedOn !== undefined ? { consumedOn: toDate(consumedOn) } : {}) }, include: this.include });
    await this.afterStatusChange(user.coupleId, entry.category, entry.status);
    return entry;
  }

  async remove(coupleId: string, id: string) {
    await this.get(coupleId, id);
    await this.prisma.mediaEntry.delete({ where: { id } });
    return { ok: true };
  }

  /** "Remover livro/quadrinho/todos": apaga por filtro (category/club) ou tudo com ?all=true. */
  async removeMany(coupleId: string, q: BulkDeleteQuery) {
    if (!q.category && !q.club && !q.status && q.all !== 'true') throw new BadRequestException('Informe category, club ou all=true');
    const r = await this.prisma.mediaEntry.deleteMany({ where: this.whereFor(coupleId, q) });
    return { deleted: r.count };
  }

  // ---------- notas e comentários ----------
  async rate(user: AuthUser, entryId: string, dto: RateDto) {
    await this.get(user.coupleId, entryId);
    return this.prisma.mediaRating.upsert({
      where: { entryId_userId: { entryId, userId: user.id } },
      create: { entryId, userId: user.id, rating: dto.rating, comment: dto.comment },
      update: { rating: dto.rating, comment: dto.comment },
    });
  }

  async removeRating(user: AuthUser, entryId: string) {
    await this.get(user.coupleId, entryId);
    await this.prisma.mediaRating.deleteMany({ where: { entryId, userId: user.id } });
    return { ok: true };
  }

  // ---------- metas de leitura ----------
  async addGoal(user: AuthUser, entryId: string, dto: CreateGoalDto) {
    const e = await this.get(user.coupleId, entryId);
    if (e.category !== 'book' && e.category !== 'comic') throw new BadRequestException('Metas de leitura valem apenas para livros e quadrinhos');
    return this.prisma.readingGoal.create({ data: { entryId, createdById: user.id, pagesTarget: dto.pagesTarget, deadline: new Date(dto.deadline) } });
  }

  async updateGoal(coupleId: string, entryId: string, goalId: string, dto: UpdateGoalDto) {
    await this.get(coupleId, entryId);
    const g = await this.prisma.readingGoal.findFirst({ where: { id: goalId, entryId } });
    if (!g) throw new NotFoundException('Meta não encontrada');
    const pagesTarget = dto.pagesTarget ?? g.pagesTarget;
    const pagesRead = dto.pagesRead ?? g.pagesRead;
    return this.prisma.readingGoal.update({
      where: { id: goalId },
      data: { pagesTarget, pagesRead, deadline: dto.deadline ? new Date(dto.deadline) : undefined, completedAt: pagesRead >= pagesTarget ? g.completedAt ?? new Date() : null },
    });
  }

  async removeGoal(coupleId: string, entryId: string, goalId: string) {
    await this.get(coupleId, entryId);
    await this.prisma.readingGoal.deleteMany({ where: { id: goalId, entryId } });
    return { ok: true };
  }

  // ---------- ranking / retrospectiva (usam as views do banco) ----------
  async ranking(coupleId: string, q: RankingQuery) {
    const filter = q.category ? Prisma.sql`AND category = ${q.category}::media_category` : q.club ? Prisma.sql`AND club = ${q.club}::media_club` : Prisma.empty;
    const rankCol = q.category ? Prisma.sql`rank_in_category` : q.club ? Prisma.sql`rank_in_club` : Prisma.sql`rank_overall`;
    const rows = await this.prisma.$queryRaw`
      SELECT entry_id AS "entryId", title, category, club, avg_rating AS "avgRating", ratings_count AS "ratingsCount", ${rankCol} AS "position"
      FROM v_media_ranking
      WHERE couple_id = ${coupleId}::uuid ${filter}
      ORDER BY "position" ASC, title ASC`;
    return plain(rows);
  }

  async retrospective(coupleId: string, q: RetrospectiveQuery) {
    const filter = q.category ? Prisma.sql`AND category = ${q.category}::media_category` : q.club ? Prisma.sql`AND club = ${q.club}::media_club` : Prisma.empty;
    const summary = plain(await this.prisma.$queryRaw`
      SELECT club, category, total_completed AS "totalCompleted", avg_rating AS "avgRating", best_rating AS "bestRating"
      FROM v_yearly_retrospective WHERE couple_id = ${coupleId}::uuid AND year = ${q.year} ${filter} ORDER BY club, category`);

    const entries = await this.prisma.mediaEntry.findMany({
      where: { coupleId, status: 'completed', consumedOn: { gte: new Date(Date.UTC(q.year, 0, 1)), lt: new Date(Date.UTC(q.year + 1, 0, 1)) }, ...(q.category ? { category: q.category } : q.club ? { club: q.club } : {}) },
      include: { ratings: true },
    });
    const scored = entries
      .map((e) => ({ id: e.id, title: e.title, category: e.category, consumedOn: e.consumedOn, avgRating: e.ratings.length ? e.ratings.reduce((s, r) => s + Number(r.rating), 0) / e.ratings.length : null, ratings: e.ratings.map((r) => ({ userId: r.userId, rating: Number(r.rating), comment: r.comment })) }))
      .sort((a, b) => (b.avgRating ?? -1) - (a.avgRating ?? -1));
    const monthly = Array.from({ length: 12 }, (_, m) => ({ month: m + 1, completed: entries.filter((e) => e.consumedOn && e.consumedOn.getUTCMonth() === m).length }));
    return { year: q.year, totalCompleted: entries.length, summary, top: scored.slice(0, 5), monthly };
  }

  // ---------- catálogo ----------
  async searchCatalog(q: CatalogSearchQuery) {
    if (q.external === 'true' && (!q.category || q.category === 'book' || q.category === 'comic')) await this.importFromOpenLibrary(q.q, q.category ?? 'book');
    return this.prisma.mediaCatalog.findMany({ where: { title: { contains: q.q, mode: 'insensitive' }, ...(q.category ? { category: q.category } : {}) }, orderBy: { title: 'asc' }, take: 20 });
  }

  createCatalog(dto: CreateCatalogDto) {
    return this.prisma.mediaCatalog.create({ data: { ...dto, source: 'manual' } });
  }

  /** Importa resultados do Open Library para o catálogo local (agiliza o cadastro de livros). */
  private async importFromOpenLibrary(query: string, category: MediaCategory) {
    try {
      const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(query)}&limit=10&fields=key,title,author_name,first_publish_year,number_of_pages_median,cover_i,subject`;
      const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
      if (!res.ok) return;
      const body = (await res.json()) as { docs?: any[] };
      for (const d of body.docs ?? []) {
        const externalId = String(d.key);
        await this.prisma.mediaCatalog.upsert({
          where: { source_externalId: { source: 'openlibrary', externalId } },
          create: { source: 'openlibrary', externalId, category, title: String(d.title).slice(0, 255), creator: d.author_name?.[0]?.slice(0, 255), releaseYear: d.first_publish_year, totalPages: d.number_of_pages_median, genre: d.subject?.[0]?.slice(0, 100), coverUrl: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : undefined },
          update: {},
        });
      }
    } catch {
      /* fonte externa indisponível: segue só com o catálogo local */
    }
  }

  async partner(user: AuthUser) {
    return partnerOf(this.prisma, user.coupleId, user.id);
  }
}
