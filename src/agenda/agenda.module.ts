import { Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PartialType } from '@nestjs/swagger';
import { AgendaVisibility, Prisma } from '@prisma/client';
import { IsBoolean, IsDateString, IsEnum, IsHexColor, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { assertMember, tzOffsetMinutes, ymd } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';

class CreateAgendaDto {
  @IsString() @MaxLength(150) title: string;
  @IsOptional() @IsString() description?: string;
  /** Prazo / data do evento (ISO 8601 com fuso, ex.: 2026-12-24T20:00:00-04:00). */
  @IsDateString() dueAt: string;
  @IsOptional() @IsBoolean() allDay?: boolean;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsUUID() assignedToId?: string;
  /** "private" = só quem criou vê (agenda geral, item 10). */
  @IsOptional() @IsEnum(AgendaVisibility) visibility?: AgendaVisibility;
  @IsOptional() @IsInt() @Min(0) remindMinutesBefore?: number;
}
class UpdateAgendaDto extends PartialType(CreateAgendaDto) {}
class AgendaQuery {
  /** pending | assigned (atribuídas a mim) | done */
  @IsOptional() @IsEnum(['pending', 'assigned', 'done']) view?: 'pending' | 'assigned' | 'done';
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsUUID() categoryId?: string;
}
class CalendarQuery {
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month deve ser YYYY-MM' }) month: string;
}
class CategoryDto {
  @IsString() @MaxLength(60) name: string;
  @IsOptional() @IsHexColor() color?: string;
}

@Injectable()
export class AgendaService {
  constructor(private prisma: PrismaService) {}

  private visible(user: AuthUser): Prisma.AgendaItemWhereInput {
    return { coupleId: user.coupleId, OR: [{ visibility: 'shared' }, { createdById: user.id }] };
  }

  private async checkRefs(user: AuthUser, dto: Partial<CreateAgendaDto>) {
    await assertMember(this.prisma, user.coupleId, dto.assignedToId);
    if (dto.categoryId && !(await this.prisma.eventCategory.findFirst({ where: { id: dto.categoryId, coupleId: user.coupleId } }))) throw new NotFoundException('Categoria não encontrada');
  }

  async create(user: AuthUser, dto: CreateAgendaDto) {
    await this.checkRefs(user, dto);
    return this.prisma.agendaItem.create({ data: { ...dto, dueAt: new Date(dto.dueAt), coupleId: user.coupleId, createdById: user.id }, include: { category: true } });
  }

  list(user: AuthUser, q: AgendaQuery) {
    const where: Prisma.AgendaItemWhereInput = { AND: [this.visible(user)] };
    const and = where.AND as Prisma.AgendaItemWhereInput[];
    if (q.view === 'pending') and.push({ status: 'pending' });
    if (q.view === 'done') and.push({ status: 'done' });
    if (q.view === 'assigned') and.push({ assignedToId: user.id, status: 'pending' });
    if (q.categoryId) and.push({ categoryId: q.categoryId });
    if (q.from || q.to) and.push({ dueAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } });
    return this.prisma.agendaItem.findMany({ where, include: { category: true }, orderBy: q.view === 'done' ? { completedAt: 'desc' } : { dueAt: 'asc' } });
  }

  /** Calendário dinâmico: itens do mês agrupados por dia (no fuso do casal). */
  async calendar(user: AuthUser, month: string) {
    const [y, m] = month.split('-').map(Number);
    const off = tzOffsetMinutes() * 60000;
    const start = new Date(Date.UTC(y, m - 1, 1) - off);
    const end = new Date(Date.UTC(y, m, 1) - off);
    const items = await this.prisma.agendaItem.findMany({ where: { AND: [this.visible(user), { dueAt: { gte: start, lt: end } }] }, include: { category: true }, orderBy: { dueAt: 'asc' } });
    const days: Record<string, typeof items> = {};
    for (const i of items) (days[ymd(new Date(i.dueAt.getTime() + off))] ??= []).push(i);
    return { month, total: items.length, pending: items.filter((i) => i.status === 'pending').length, days };
  }

  private async find(user: AuthUser, id: string) {
    const i = await this.prisma.agendaItem.findFirst({ where: { AND: [this.visible(user), { id }] } });
    if (!i) throw new NotFoundException('Tarefa não encontrada');
    return i;
  }

  async get(user: AuthUser, id: string) {
    await this.find(user, id);
    return this.prisma.agendaItem.findUniqueOrThrow({ where: { id }, include: { category: true } });
  }

  async update(user: AuthUser, id: string, dto: UpdateAgendaDto) {
    await this.find(user, id);
    await this.checkRefs(user, dto);
    return this.prisma.agendaItem.update({ where: { id }, data: { ...dto, dueAt: dto.dueAt ? new Date(dto.dueAt) : undefined }, include: { category: true } });
  }

  async setDone(user: AuthUser, id: string, done: boolean) {
    await this.find(user, id);
    return this.prisma.agendaItem.update({ where: { id }, data: done ? { status: 'done', completedAt: new Date(), completedById: user.id } : { status: 'pending', completedAt: null, completedById: null } });
  }

  async remove(user: AuthUser, id: string) {
    await this.find(user, id);
    await this.prisma.agendaItem.delete({ where: { id } });
    return { ok: true };
  }

  // categorias ("tipo de evento")
  categories(coupleId: string) { return this.prisma.eventCategory.findMany({ where: { coupleId }, orderBy: { name: 'asc' } }); }
  createCategory(coupleId: string, dto: CategoryDto) { return this.prisma.eventCategory.create({ data: { ...dto, coupleId } }); }
  async removeCategory(coupleId: string, id: string) {
    const r = await this.prisma.eventCategory.deleteMany({ where: { id, coupleId } });
    if (!r.count) throw new NotFoundException();
    return { ok: true };
  }
}

@ApiTags('agenda')
@ApiBearerAuth()
@Controller('agenda')
export class AgendaController {
  constructor(private service: AgendaService) {}
  @Get('calendar') calendar(@CurrentUser() u: AuthUser, @Query() q: CalendarQuery) { return this.service.calendar(u, q.month); }
  @Get('categories') categories(@CurrentUser() u: AuthUser) { return this.service.categories(u.coupleId); }
  @Post('categories') createCategory(@CurrentUser() u: AuthUser, @Body() dto: CategoryDto) { return this.service.createCategory(u.coupleId, dto); }
  @Delete('categories/:id') removeCategory(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.removeCategory(u.coupleId, id); }

  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CreateAgendaDto) { return this.service.create(u, dto); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: AgendaQuery) { return this.service.list(u, q); }
  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.get(u, id); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAgendaDto) { return this.service.update(u, id, dto); }
  @Post(':id/complete') complete(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.setDone(u, id, true); }
  @Post(':id/reopen') reopen(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.setDone(u, id, false); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.remove(u, id); }
}

@Module({ controllers: [AgendaController], providers: [AgendaService] })
export class AgendaModule {}
