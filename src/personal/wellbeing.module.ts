import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { FlowIntensity } from '@prisma/client';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { addDays, hhmmToTime, localToday, partnerOf, plain, timeToHhmm, ymd } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';

class RangeQuery {
  @IsOptional() @IsDateString() from?: string;
  @IsOptional() @IsDateString() to?: string;
}
const range = (q: RangeQuery, defaultDays = 30) => ({ gte: q.from ? new Date(q.from) : addDays(new Date(), -defaultDays), ...(q.to ? { lte: new Date(q.to) } : {}) });

// ======================= Humor (item 12) =======================
class MoodDto {
  @IsInt() @Min(1) @Max(5) mood: number;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(40, { each: true }) emotions?: string[];
  @IsOptional() @IsString() note?: string;
  /** Padrão: compartilha com o parceiro(a). */
  @IsOptional() @IsBoolean() sharedWithPartner?: boolean;
  /** true = respondendo a um check-in do app. */
  @IsOptional() @IsBoolean() prompted?: boolean;
}

@Injectable()
export class MoodService {
  constructor(private prisma: PrismaService) {}
  log(u: AuthUser, dto: MoodDto) { return this.prisma.moodLog.create({ data: { ...dto, userId: u.id } }); }
  mine(u: AuthUser, q: RangeQuery) { return this.prisma.moodLog.findMany({ where: { userId: u.id, loggedAt: range(q) }, orderBy: { loggedAt: 'desc' } }); }
  async partner(u: AuthUser, q: RangeQuery) {
    const p = await partnerOf(this.prisma, u.coupleId, u.id);
    if (!p) return { partner: null, logs: [] };
    // Só aparece o que o parceiro(a) marcou como compartilhado; a nota privada nunca é exposta.
    const logs = await this.prisma.moodLog.findMany({ where: { userId: p.id, sharedWithPartner: true, loggedAt: range(q) }, orderBy: { loggedAt: 'desc' }, select: { id: true, mood: true, emotions: true, note: true, loggedAt: true } });
    return { partner: p, logs };
  }
  async summary(u: AuthUser) {
    const logs = await this.prisma.moodLog.findMany({ where: { userId: u.id, loggedAt: { gte: addDays(new Date(), -30) } }, select: { mood: true, emotions: true } });
    const freq: Record<string, number> = {};
    for (const l of logs) for (const e of l.emotions) freq[e] = (freq[e] ?? 0) + 1;
    return { count: logs.length, average: logs.length ? Math.round((logs.reduce((s, l) => s + l.mood, 0) / logs.length) * 100) / 100 : null, topEmotions: Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([emotion, count]) => ({ emotion, count })) };
  }
  async remove(u: AuthUser, id: string) { const r = await this.prisma.moodLog.deleteMany({ where: { id, userId: u.id } }); if (!r.count) throw new NotFoundException(); return { ok: true }; }
}

@ApiTags('mood') @ApiBearerAuth() @Controller('mood')
export class MoodController {
  constructor(private s: MoodService) {}
  @Post() log(@CurrentUser() u: AuthUser, @Body() d: MoodDto) { return this.s.log(u, d); }
  @Get() mine(@CurrentUser() u: AuthUser, @Query() q: RangeQuery) { return this.s.mine(u, q); }
  @Get('partner') partner(@CurrentUser() u: AuthUser, @Query() q: RangeQuery) { return this.s.partner(u, q); }
  @Get('summary') summary(@CurrentUser() u: AuthUser) { return this.s.summary(u); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(u, id); }
}

// ======================= Horas de sono (item 11) =======================
class SleepDto {
  /** Dia em que a pessoa acordou. */
  @IsDateString() sleepDate: string;
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(24) hoursSlept: number;
  @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) bedtime?: string;
  @IsOptional() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) wakeTime?: string;
  @IsOptional() @IsInt() @Min(1) @Max(5) quality?: number;
  @IsOptional() @IsString() notes?: string;
  /** Padrão: privado. */
  @IsOptional() @IsBoolean() sharedWithPartner?: boolean;
}

@Injectable()
export class SleepService {
  constructor(private prisma: PrismaService) {}
  private out = (s: { bedtime: Date | null; wakeTime: Date | null }) => ({ ...s, bedtime: timeToHhmm(s.bedtime), wakeTime: timeToHhmm(s.wakeTime) });
  async upsert(u: AuthUser, dto: SleepDto) {
    const data = { hoursSlept: dto.hoursSlept, bedtime: hhmmToTime(dto.bedtime), wakeTime: hhmmToTime(dto.wakeTime), quality: dto.quality, notes: dto.notes, sharedWithPartner: dto.sharedWithPartner };
    const sleepDate = new Date(dto.sleepDate);
    return this.out(await this.prisma.sleepLog.upsert({ where: { userId_sleepDate: { userId: u.id, sleepDate } }, create: { ...data, userId: u.id, sleepDate }, update: data }));
  }
  async mine(u: AuthUser, q: RangeQuery) { return (await this.prisma.sleepLog.findMany({ where: { userId: u.id, sleepDate: range(q) }, orderBy: { sleepDate: 'desc' } })).map(this.out); }
  async partner(u: AuthUser, q: RangeQuery) {
    const p = await partnerOf(this.prisma, u.coupleId, u.id);
    if (!p) return [];
    return (await this.prisma.sleepLog.findMany({ where: { userId: p.id, sharedWithPartner: true, sleepDate: range(q) }, orderBy: { sleepDate: 'desc' }, select: { sleepDate: true, hoursSlept: true, quality: true, bedtime: true, wakeTime: true } })).map((s) => this.out(s));
  }
  async weekly(u: AuthUser) {
    return plain(await this.prisma.$queryRaw`SELECT week_start AS "weekStart", avg_hours AS "avgHours", days_logged AS "daysLogged" FROM v_sleep_weekly WHERE user_id = ${u.id}::uuid ORDER BY week_start DESC LIMIT 12`);
  }
  async remove(u: AuthUser, date: string) { await this.prisma.sleepLog.deleteMany({ where: { userId: u.id, sleepDate: new Date(date) } }); return { ok: true }; }
}

@ApiTags('sleep') @ApiBearerAuth() @Controller('sleep')
export class SleepController {
  constructor(private s: SleepService) {}
  @Put() upsert(@CurrentUser() u: AuthUser, @Body() d: SleepDto) { return this.s.upsert(u, d); }
  @Get() mine(@CurrentUser() u: AuthUser, @Query() q: RangeQuery) { return this.s.mine(u, q); }
  @Get('partner') partner(@CurrentUser() u: AuthUser, @Query() q: RangeQuery) { return this.s.partner(u, q); }
  @Get('weekly') weekly(@CurrentUser() u: AuthUser) { return this.s.weekly(u); }
  @Delete(':date') remove(@CurrentUser() u: AuthUser, @Param('date') date: string) { return this.s.remove(u, date); }
}

// ======================= Flo 2.0 — ciclo menstrual (item 18) =======================
// Dado de saúde (LGPD art. 11): compartilhamento com o parceiro(a) é opt-in por registro,
// e há exclusão total dos dados pela própria titular.
class PeriodDto {
  @IsDateString() startDate: string;
  @IsOptional() @IsDateString() endDate?: string;
}
class CycleLogDto {
  @IsDateString() logDate: string;
  @IsOptional() @IsEnum(FlowIntensity) flow?: FlowIntensity;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(50, { each: true }) symptoms?: string[];
  @IsOptional() @IsString() notes?: string;
  @IsOptional() @IsBoolean() sharedWithPartner?: boolean;
}

@Injectable()
export class CycleService {
  constructor(private prisma: PrismaService) {}

  async upsertPeriod(u: AuthUser, dto: PeriodDto) {
    if (dto.endDate && dto.endDate < dto.startDate) throw new BadRequestException('endDate deve ser maior ou igual a startDate');
    const startDate = new Date(dto.startDate);
    return this.prisma.cyclePeriod.upsert({ where: { userId_startDate: { userId: u.id, startDate } }, create: { userId: u.id, startDate, endDate: dto.endDate ? new Date(dto.endDate) : null }, update: { endDate: dto.endDate ? new Date(dto.endDate) : null } });
  }
  periods(u: AuthUser) { return this.prisma.cyclePeriod.findMany({ where: { userId: u.id }, orderBy: { startDate: 'desc' }, take: 36 }); }
  async removePeriod(u: AuthUser, id: string) { const r = await this.prisma.cyclePeriod.deleteMany({ where: { id, userId: u.id } }); if (!r.count) throw new NotFoundException(); return { ok: true }; }

  upsertLog(u: AuthUser, dto: CycleLogDto) {
    const logDate = new Date(dto.logDate);
    const data = { flow: dto.flow, symptoms: dto.symptoms, notes: dto.notes, sharedWithPartner: dto.sharedWithPartner };
    return this.prisma.cycleLog.upsert({ where: { userId_logDate: { userId: u.id, logDate } }, create: { ...data, userId: u.id, logDate }, update: data });
  }
  logs(u: AuthUser, q: RangeQuery) { return this.prisma.cycleLog.findMany({ where: { userId: u.id, logDate: range(q, 90) }, orderBy: { logDate: 'desc' } }); }

  /** Previsão simples: média dos intervalos entre inícios dos últimos ciclos. */
  async prediction(u: AuthUser) {
    const p = await this.prisma.cyclePeriod.findMany({ where: { userId: u.id }, orderBy: { startDate: 'desc' }, take: 7 });
    if (p.length < 2) return { enoughData: false, message: 'Registre ao menos 2 ciclos para ver previsões.' };
    const gaps = p.slice(0, -1).map((cur, i) => Math.round((cur.startDate.getTime() - p[i + 1].startDate.getTime()) / 86400000));
    const avg = Math.round(gaps.reduce((s, g) => s + g, 0) / gaps.length);
    const next = addDays(p[0].startDate, avg);
    return { enoughData: true, averageCycleDays: avg, lastStart: ymd(p[0].startDate), nextPredictedStart: ymd(next), daysUntilNext: Math.round((next.getTime() - localToday().getTime()) / 86400000), note: 'Previsão estatística, não é método contraceptivo nem diagnóstico.' };
  }

  /** O que o parceiro(a) pode ver: somente registros marcados como compartilhados (sem anotações livres). */
  async partnerView(u: AuthUser, q: RangeQuery) {
    const p = await partnerOf(this.prisma, u.coupleId, u.id);
    if (!p) return [];
    return this.prisma.cycleLog.findMany({ where: { userId: p.id, sharedWithPartner: true, logDate: range(q, 30) }, orderBy: { logDate: 'desc' }, select: { logDate: true, flow: true, symptoms: true } });
  }

  async eraseAll(u: AuthUser) {
    const [a, b] = await this.prisma.$transaction([this.prisma.cyclePeriod.deleteMany({ where: { userId: u.id } }), this.prisma.cycleLog.deleteMany({ where: { userId: u.id } })]);
    return { periodsDeleted: a.count, logsDeleted: b.count };
  }
}

@ApiTags('cycle') @ApiBearerAuth() @Controller('cycle')
export class CycleController {
  constructor(private s: CycleService) {}
  @Put('periods') upsertPeriod(@CurrentUser() u: AuthUser, @Body() d: PeriodDto) { return this.s.upsertPeriod(u, d); }
  @Get('periods') periods(@CurrentUser() u: AuthUser) { return this.s.periods(u); }
  @Delete('periods/:id') removePeriod(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.removePeriod(u, id); }
  @Put('logs') upsertLog(@CurrentUser() u: AuthUser, @Body() d: CycleLogDto) { return this.s.upsertLog(u, d); }
  @Get('logs') logs(@CurrentUser() u: AuthUser, @Query() q: RangeQuery) { return this.s.logs(u, q); }
  @Get('prediction') prediction(@CurrentUser() u: AuthUser) { return this.s.prediction(u); }
  @Get('partner') partner(@CurrentUser() u: AuthUser, @Query() q: RangeQuery) { return this.s.partnerView(u, q); }
  @Delete('data') erase(@CurrentUser() u: AuthUser) { return this.s.eraseAll(u); }
}

@Module({ controllers: [MoodController, SleepController, CycleController], providers: [MoodService, SleepService, CycleService] })
export class WellbeingModule {}
