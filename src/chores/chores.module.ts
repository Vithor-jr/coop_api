import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { AssignmentMethod, AssignmentStatus, Chore, Prisma } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { addDays, assertMember, hhmmToTime, localToday, partnerOf, timeToHhmm, ymd } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';

class CreateChoreDto {
  @IsString() @MaxLength(120) name: string;
  @IsOptional() @IsString() description?: string;
  /** 1 a 5: quanto maior o nível, melhor a recompensa. */
  @IsOptional() @IsInt() @Min(1) @Max(5) level?: number;
  /** Responsável fixo (opcional). */
  @IsOptional() @IsUUID() defaultAssigneeId?: string;
  @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'timeOfDay deve ser HH:mm' }) timeOfDay?: string;
  /** 0 = domingo ... 6 = sábado. Vazio = todos os dias. */
  @IsOptional() @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) daysOfWeek?: number[];
  /** Recompensa proposta; precisa ser aprovada pelo outro membro. */
  @IsOptional() @IsString() rewardDescription?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class UpdateChoreDto extends PartialType(CreateChoreDto) {}
class ChoreQuery {
  @IsOptional() @IsUUID() assigneeId?: string;
  @IsOptional() @IsString() active?: string;
  /** time (horário, padrão) | level (nível, decrescente) */
  @IsOptional() @IsEnum(['time', 'level']) sort?: 'time' | 'level';
}
class ManualAssignment {
  @IsUUID() choreId: string;
  @IsUUID() assignedToId: string;
}
class DistributeDto {
  @IsDateString() date: string;
  @IsEnum(AssignmentMethod) method: AssignmentMethod;
  /** Obrigatório quando method = manual. */
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => ManualAssignment) assignments?: ManualAssignment[];
  /** Refaz atribuições já existentes (ainda não concluídas) no dia. */
  @IsOptional() @IsBoolean() overwrite?: boolean;
}
class AssignmentQuery {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
  @IsOptional() @IsUUID() assignedToId?: string;
  @IsOptional() @IsEnum(AssignmentStatus) status?: AssignmentStatus;
}
class BoardQuery {
  /** Primeiro dia da semana exibida (padrão: segunda-feira desta semana). */
  @IsOptional() @IsDateString() from?: string;
}
class RewardSuggestionQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) level?: number;
}

const view = (c: Chore) => ({ ...c, timeOfDay: timeToHhmm(c.timeOfDay) });

@Injectable()
export class ChoresService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService, private achievements: AchievementsService) {}

  // ---------- tarefas ----------
  async create(user: AuthUser, dto: CreateChoreDto) {
    await assertMember(this.prisma, user.coupleId, dto.defaultAssigneeId);
    const { timeOfDay, rewardDescription, ...rest } = dto;
    const c = await this.prisma.chore.create({
      data: { ...rest, coupleId: user.coupleId, createdById: user.id, timeOfDay: hhmmToTime(timeOfDay), daysOfWeek: dto.daysOfWeek ?? [], rewardDescription, rewardProposedById: rewardDescription ? user.id : null },
    });
    return view(c);
  }

  async list(coupleId: string, q: ChoreQuery) {
    const rows = await this.prisma.chore.findMany({
      where: { coupleId, ...(q.assigneeId ? { defaultAssigneeId: q.assigneeId } : {}), ...(q.active !== undefined ? { isActive: q.active === 'true' } : {}) },
      orderBy: q.sort === 'level' ? [{ level: 'desc' }, { name: 'asc' }] : [{ timeOfDay: { sort: 'asc', nulls: 'last' } }, { name: 'asc' }],
    });
    return rows.map(view);
  }

  private async find(coupleId: string, id: string) {
    const c = await this.prisma.chore.findFirst({ where: { id, coupleId } });
    if (!c) throw new NotFoundException('Tarefa não encontrada');
    return c;
  }

  async get(coupleId: string, id: string) {
    return view(await this.find(coupleId, id));
  }

  async update(user: AuthUser, id: string, dto: UpdateChoreDto) {
    const cur = await this.find(user.coupleId, id);
    await assertMember(this.prisma, user.coupleId, dto.defaultAssigneeId);
    const { timeOfDay, rewardDescription, ...rest } = dto;
    const data: Prisma.ChoreUncheckedUpdateInput = { ...rest };
    if (timeOfDay !== undefined) data.timeOfDay = hhmmToTime(timeOfDay);
    if (rewardDescription !== undefined && rewardDescription !== cur.rewardDescription) {
      // Recompensa alterada precisa ser aprovada de novo.
      data.rewardDescription = rewardDescription;
      data.rewardProposedById = user.id;
      data.rewardApprovedById = null;
    }
    return view(await this.prisma.chore.update({ where: { id }, data }));
  }

  async remove(coupleId: string, id: string) {
    await this.find(coupleId, id);
    await this.prisma.chore.delete({ where: { id } });
    return { ok: true };
  }

  // ---------- recompensas ----------
  rewardSuggestions(level?: number) {
    return this.prisma.rewardSuggestion.findMany({ where: level ? { minLevel: { lte: level } } : {}, orderBy: [{ minLevel: 'asc' }, { title: 'asc' }] });
  }

  async approveReward(user: AuthUser, id: string) {
    const c = await this.find(user.coupleId, id);
    if (!c.rewardDescription) throw new BadRequestException('Esta tarefa não tem recompensa proposta');
    if (c.rewardProposedById === user.id) throw new ForbiddenException('A recompensa precisa ser aprovada pela outra pessoa');
    return view(await this.prisma.chore.update({ where: { id }, data: { rewardApprovedById: user.id } }));
  }

  // ---------- atribuições do dia ----------
  /** Divide as tarefas do dia: manualmente (lista informada) ou aleatoriamente, equilibrando o "peso" (nível) entre os dois. */
  async distribute(user: AuthUser, dto: DistributeDto) {
    const date = new Date(dto.date);
    const members = await this.prisma.user.findMany({ where: { coupleId: user.coupleId, deletedAt: null }, select: { id: true } });
    if (!members.length) throw new BadRequestException('Casal sem membros ativos');
    const memberIds = members.map((m) => m.id);

    if (dto.method === 'manual') {
      if (!dto.assignments?.length) throw new BadRequestException('Informe assignments para a divisão manual');
      for (const a of dto.assignments) {
        if (!memberIds.includes(a.assignedToId)) throw new BadRequestException('Responsável não pertence ao casal');
        await this.find(user.coupleId, a.choreId);
      }
      await this.prisma.$transaction(dto.assignments.map((a) => this.upsertAssignment(a.choreId, date, a.assignedToId, 'manual')));
    } else {
      const dow = date.getUTCDay();
      const chores = (await this.prisma.chore.findMany({ where: { coupleId: user.coupleId, isActive: true } })).filter((c) => c.daysOfWeek.length === 0 || c.daysOfWeek.includes(dow));
      const existing = await this.prisma.choreAssignment.findMany({ where: { forDate: date, chore: { coupleId: user.coupleId } }, include: { chore: true } });
      const locked = new Set(existing.filter((e) => !dto.overwrite || e.status === 'done').map((e) => e.choreId));
      const load = new Map(memberIds.map((id) => [id, 0]));
      for (const e of existing.filter((e) => locked.has(e.choreId) && e.assignedToId && load.has(e.assignedToId))) load.set(e.assignedToId!, load.get(e.assignedToId!)! + e.chore.level);

      const todo = chores.filter((c) => !locked.has(c.id));
      const fixed = todo.filter((c) => c.defaultAssigneeId && memberIds.includes(c.defaultAssigneeId));
      const free = todo.filter((c) => !fixed.includes(c)).sort(() => Math.random() - 0.5).sort((a, b) => b.level - a.level);
      const plan: { choreId: string; to: string }[] = [];
      for (const c of fixed) { plan.push({ choreId: c.id, to: c.defaultAssigneeId! }); load.set(c.defaultAssigneeId!, load.get(c.defaultAssigneeId!)! + c.level); }
      for (const c of free) {
        // quem tem menos carga recebe; empate sorteado
        const min = Math.min(...load.values());
        const cands = [...load.entries()].filter(([, v]) => v === min).map(([k]) => k);
        const to = cands[Math.floor(Math.random() * cands.length)];
        plan.push({ choreId: c.id, to });
        load.set(to, load.get(to)! + c.level);
      }
      await this.prisma.$transaction(plan.map((p) => this.upsertAssignment(p.choreId, date, p.to, 'random')));
    }
    return this.assignments(user.coupleId, { from: dto.date, to: dto.date });
  }

  private upsertAssignment(choreId: string, forDate: Date, assignedToId: string, method: AssignmentMethod) {
    return this.prisma.choreAssignment.upsert({
      where: { choreId_forDate: { choreId, forDate } },
      create: { choreId, forDate, assignedToId, method },
      update: { assignedToId, method, status: 'proposed', acceptedAt: null, completedAt: null },
    });
  }

  assignments(coupleId: string, q: AssignmentQuery) {
    return this.prisma.choreAssignment.findMany({
      where: { chore: { coupleId }, assignedToId: q.assignedToId, status: q.status, ...(q.from || q.to ? { forDate: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}) },
      include: { chore: { select: { id: true, name: true, level: true, timeOfDay: true, rewardDescription: true } }, assignedTo: { select: { id: true, name: true } } },
      orderBy: [{ forDate: 'asc' }, { createdAt: 'asc' }],
    }).then((rows) => rows.map((r) => ({ ...r, chore: { ...r.chore, timeOfDay: timeToHhmm(r.chore.timeOfDay) } })));
  }

  /** Quadro semanal interativo: atribuições agrupadas por dia (usa a mesma estrutura da view v_weekly_chore_board). */
  async board(coupleId: string, q: BoardQuery) {
    const t = localToday();
    const monday = q.from ? new Date(q.from) : addDays(t, -((t.getUTCDay() + 6) % 7));
    const rows = await this.assignments(coupleId, { from: ymd(monday), to: ymd(addDays(monday, 6)) });
    const days = Array.from({ length: 7 }, (_, i) => ymd(addDays(monday, i)));
    return { from: days[0], to: days[6], days: Object.fromEntries(days.map((d) => [d, rows.filter((r) => ymd(r.forDate) === d)])) };
  }

  private async myAssignment(user: AuthUser, id: string) {
    const a = await this.prisma.choreAssignment.findFirst({ where: { id, chore: { coupleId: user.coupleId } }, include: { chore: true } });
    if (!a) throw new NotFoundException('Atribuição não encontrada');
    return a;
  }

  /** Aceitar tarefa: o responsável aceita; se ainda não há responsável, quem aceita assume. */
  async accept(user: AuthUser, id: string) {
    const a = await this.myAssignment(user, id);
    if (a.assignedToId && a.assignedToId !== user.id) throw new ForbiddenException('Esta tarefa foi atribuída à outra pessoa');
    if (a.status === 'done') throw new BadRequestException('Tarefa já concluída');
    return this.prisma.choreAssignment.update({ where: { id }, data: { status: 'accepted', acceptedAt: new Date(), assignedToId: user.id } });
  }

  async skip(user: AuthUser, id: string) {
    const a = await this.myAssignment(user, id);
    if (a.assignedToId !== user.id) throw new ForbiddenException('Somente o responsável pode pular');
    return this.prisma.choreAssignment.update({ where: { id }, data: { status: 'skipped' } });
  }

  async complete(user: AuthUser, id: string) {
    const a = await this.myAssignment(user, id);
    if (a.assignedToId !== user.id) throw new ForbiddenException('Somente o responsável pode concluir');
    const done = await this.prisma.choreAssignment.update({ where: { id }, data: { status: 'done', completedAt: new Date() } });
    const partner = await partnerOf(this.prisma, user.coupleId, user.id);
    if (a.chore.rewardDescription && a.chore.rewardApprovedById && partner) {
      await this.notifications.notify([partner.id], { type: 'couple', title: `${user.name} concluiu "${a.chore.name}"`, body: `Recompensa combinada: ${a.chore.rewardDescription}` });
    }
    await this.checkStreak(user.coupleId);
    return done;
  }

  /** Conquista "Semana em dia": todas as tarefas atribuídas concluídas por 7 dias seguidos. */
  private async checkStreak(coupleId: string) {
    const today = localToday();
    const rows = await this.prisma.choreAssignment.findMany({ where: { chore: { coupleId }, forDate: { gte: addDays(today, -6), lte: today }, status: { not: 'skipped' } }, select: { forDate: true, status: true } });
    const byDay = new Map<string, boolean>();
    for (const r of rows) byDay.set(ymd(r.forDate), (byDay.get(ymd(r.forDate)) ?? true) && r.status === 'done');
    if (byDay.size === 7 && [...byDay.values()].every(Boolean)) await this.achievements.unlock(coupleId, 'chore_streak_7');
  }
}

@ApiTags('chores')
@ApiBearerAuth()
@Controller('chores')
export class ChoresController {
  constructor(private service: ChoresService) {}

  @Get('board') board(@CurrentUser() u: AuthUser, @Query() q: BoardQuery) { return this.service.board(u.coupleId, q); }
  @Get('rewards/suggestions') rewards(@Query() q: RewardSuggestionQuery) { return this.service.rewardSuggestions(q.level); }
  @Post('assignments/distribute') distribute(@CurrentUser() u: AuthUser, @Body() dto: DistributeDto) { return this.service.distribute(u, dto); }
  @Get('assignments') assignments(@CurrentUser() u: AuthUser, @Query() q: AssignmentQuery) { return this.service.assignments(u.coupleId, q); }
  @Post('assignments/:id/accept') accept(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.accept(u, id); }
  @Post('assignments/:id/complete') complete(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.complete(u, id); }
  @Post('assignments/:id/skip') skip(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.skip(u, id); }

  @Post() create(@CurrentUser() u: AuthUser, @Body() dto: CreateChoreDto) { return this.service.create(u, dto); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: ChoreQuery) { return this.service.list(u.coupleId, q); }
  @Get(':id') get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.get(u.coupleId, id); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateChoreDto) { return this.service.update(u, id, dto); }
  @Post(':id/reward/approve') approve(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.approveReward(u, id); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.service.remove(u.coupleId, id); }
}

@Module({ controllers: [ChoresController], providers: [ChoresService] })
export class ChoresModule {}
