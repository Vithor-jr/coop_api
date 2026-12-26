import { BadRequestException, Body, Controller, Delete, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags, PartialType } from '@nestjs/swagger';
import { GoalStatus, UrgencyLevel, WishStatus } from '@prisma/client';
import { Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsEnum, IsInt, IsNumber, IsOptional, IsString, IsUrl, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { toDate } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';

// ======================= Anotações (item 19) =======================
class CreateNoteDto {
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsString() content: string;
  /** false = nota privada (só o autor vê). */
  @IsOptional() @IsBoolean() isShared?: boolean;
  @IsOptional() @IsBoolean() isPinned?: boolean;
  @IsOptional() @IsDateString() remindAt?: string;
}
class UpdateNoteDto extends PartialType(CreateNoteDto) {}

@Injectable()
export class NotesService {
  constructor(private prisma: PrismaService) {}
  private visible = (u: AuthUser) => ({ coupleId: u.coupleId, OR: [{ isShared: true }, { authorId: u.id }] });
  create(u: AuthUser, dto: CreateNoteDto) { return this.prisma.note.create({ data: { ...dto, remindAt: toDate(dto.remindAt), coupleId: u.coupleId, authorId: u.id } }); }
  list(u: AuthUser) { return this.prisma.note.findMany({ where: this.visible(u), orderBy: [{ isPinned: 'desc' }, { updatedAt: 'desc' }] }); }
  private async find(u: AuthUser, id: string) {
    const n = await this.prisma.note.findFirst({ where: { id, ...this.visible(u) } });
    if (!n) throw new NotFoundException('Anotação não encontrada');
    return n;
  }
  async update(u: AuthUser, id: string, dto: UpdateNoteDto) {
    const n = await this.find(u, id);
    if (dto.isShared === false && n.authorId !== u.id) throw new BadRequestException('Somente o autor pode tornar a nota privada');
    return this.prisma.note.update({ where: { id }, data: { ...dto, remindAt: dto.remindAt !== undefined ? toDate(dto.remindAt) : undefined } });
  }
  async remove(u: AuthUser, id: string) { await this.find(u, id); await this.prisma.note.delete({ where: { id } }); return { ok: true }; }
}

@ApiTags('notes') @ApiBearerAuth() @Controller('notes')
export class NotesController {
  constructor(private s: NotesService) {}
  @Post() create(@CurrentUser() u: AuthUser, @Body() d: CreateNoteDto) { return this.s.create(u, d); }
  @Get() list(@CurrentUser() u: AuthUser) { return this.s.list(u); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateNoteDto) { return this.s.update(u, id, d); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(u, id); }
}

// ======================= Lista de desejos (item 17) =======================
class CreateWishDto {
  @IsString() @MaxLength(150) name: string;
  @IsOptional() @IsUrl() url?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) estimatedPrice?: number;
  @IsOptional() @IsEnum(UrgencyLevel) priority?: UrgencyLevel;
  /** true = desejo do casal (sem dono); padrão: desejo pessoal de quem cria. */
  @IsOptional() @IsBoolean() forCouple?: boolean;
}
class UpdateWishDto extends PartialType(CreateWishDto) {}
class WishQuery {
  @IsOptional() @IsEnum(WishStatus) status?: WishStatus;
  /** mine | partner | couple */
  @IsOptional() @IsEnum(['mine', 'partner', 'couple']) scope?: 'mine' | 'partner' | 'couple';
}

@Injectable()
export class WishlistService {
  constructor(private prisma: PrismaService) {}
  create(u: AuthUser, dto: CreateWishDto) {
    const { forCouple, ...rest } = dto;
    return this.prisma.wishlistItem.create({ data: { ...rest, coupleId: u.coupleId, ownerId: forCouple ? null : u.id } });
  }
  list(u: AuthUser, q: WishQuery) {
    const owner = q.scope === 'mine' ? { ownerId: u.id } : q.scope === 'partner' ? { ownerId: { not: u.id, notIn: [] as string[] }, NOT: { ownerId: null } } : q.scope === 'couple' ? { ownerId: null } : {};
    return this.prisma.wishlistItem.findMany({ where: { coupleId: u.coupleId, status: q.status, ...(owner as object) }, orderBy: [{ status: 'asc' }, { priority: 'desc' }, { createdAt: 'desc' }] });
  }
  private async find(u: AuthUser, id: string) {
    const w = await this.prisma.wishlistItem.findFirst({ where: { id, coupleId: u.coupleId } });
    if (!w) throw new NotFoundException('Desejo não encontrado');
    return w;
  }
  async update(u: AuthUser, id: string, dto: UpdateWishDto) {
    await this.find(u, id);
    const { forCouple, ...rest } = dto;
    return this.prisma.wishlistItem.update({ where: { id }, data: { ...rest, ...(forCouple !== undefined ? { ownerId: forCouple ? null : u.id } : {}) } });
  }
  async setPurchased(u: AuthUser, id: string, purchased: boolean) {
    await this.find(u, id);
    return this.prisma.wishlistItem.update({ where: { id }, data: purchased ? { status: 'purchased', purchasedAt: new Date() } : { status: 'wanted', purchasedAt: null } });
  }
  async remove(u: AuthUser, id: string) { await this.find(u, id); await this.prisma.wishlistItem.delete({ where: { id } }); return { ok: true }; }
}

@ApiTags('wishlist') @ApiBearerAuth() @Controller('wishlist')
export class WishlistController {
  constructor(private s: WishlistService) {}
  @Post() create(@CurrentUser() u: AuthUser, @Body() d: CreateWishDto) { return this.s.create(u, d); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: WishQuery) { return this.s.list(u, q); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateWishDto) { return this.s.update(u, id, d); }
  @Post(':id/purchase') purchase(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.setPurchased(u, id, true); }
  @Post(':id/unpurchase') unpurchase(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.setPurchased(u, id, false); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(u, id); }
}

// ======================= Metas de casal (item 16) =======================
class CreateGoalDto {
  @IsString() @MaxLength(150) title: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsDateString() targetDate?: string;
  @IsOptional() @Type(() => String) steps?: string[];
}
class UpdateGoalDto {
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsDateString() targetDate?: string;
  @IsOptional() @IsEnum(GoalStatus) status?: GoalStatus;
}
class StepDto {
  @IsString() @MaxLength(150) title: string;
}
class UpdateStepDto {
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsOptional() @IsBoolean() isDone?: boolean;
  @IsOptional() @IsInt() @Min(0) position?: number;
}
class GoalQuery {
  @IsOptional() @IsEnum(GoalStatus) status?: GoalStatus;
}

@Injectable()
export class GoalsService {
  constructor(private prisma: PrismaService, private achievements: AchievementsService) {}
  async create(u: AuthUser, dto: CreateGoalDto) {
    const steps = (Array.isArray(dto.steps) ? dto.steps : []).filter((s) => typeof s === 'string' && s.trim()).map((title, position) => ({ title: title.slice(0, 150), position }));
    return this.prisma.coupleGoal.create({ data: { coupleId: u.coupleId, createdById: u.id, title: dto.title, description: dto.description, targetDate: toDate(dto.targetDate), steps: { create: steps } }, include: { steps: { orderBy: { position: 'asc' } } } });
  }
  list(u: AuthUser, q: GoalQuery) {
    return this.prisma.coupleGoal.findMany({ where: { coupleId: u.coupleId, status: q.status }, include: { steps: { orderBy: { position: 'asc' } } }, orderBy: [{ status: 'asc' }, { targetDate: { sort: 'asc', nulls: 'last' } }] });
  }
  private async find(u: AuthUser, id: string) {
    const g = await this.prisma.coupleGoal.findFirst({ where: { id, coupleId: u.coupleId } });
    if (!g) throw new NotFoundException('Meta não encontrada');
    return g;
  }
  async update(u: AuthUser, id: string, dto: UpdateGoalDto) {
    const cur = await this.find(u, id);
    const completing = dto.status === 'completed' && cur.status !== 'completed';
    const g = await this.prisma.coupleGoal.update({
      where: { id },
      data: { title: dto.title, description: dto.description, targetDate: dto.targetDate ? new Date(dto.targetDate) : undefined, status: dto.status, ...(dto.status ? { completedAt: dto.status === 'completed' ? cur.completedAt ?? new Date() : null } : {}) },
      include: { steps: { orderBy: { position: 'asc' } } },
    });
    if (completing) await this.achievements.unlock(u.coupleId, 'first_goal');
    return g;
  }
  async remove(u: AuthUser, id: string) { await this.find(u, id); await this.prisma.coupleGoal.delete({ where: { id } }); return { ok: true }; }

  async addStep(u: AuthUser, goalId: string, dto: StepDto) {
    await this.find(u, goalId);
    const last = await this.prisma.coupleGoalStep.aggregate({ where: { goalId }, _max: { position: true } });
    return this.prisma.coupleGoalStep.create({ data: { goalId, title: dto.title, position: (last._max.position ?? -1) + 1 } });
  }
  private async findStep(u: AuthUser, id: string) {
    const s = await this.prisma.coupleGoalStep.findFirst({ where: { id, goal: { coupleId: u.coupleId } } });
    if (!s) throw new NotFoundException('Etapa não encontrada');
    return s;
  }
  async updateStep(u: AuthUser, id: string, dto: UpdateStepDto) {
    await this.findStep(u, id);
    return this.prisma.coupleGoalStep.update({ where: { id }, data: { title: dto.title, position: dto.position, ...(dto.isDone !== undefined ? { isDone: dto.isDone, doneAt: dto.isDone ? new Date() : null } : {}) } });
  }
  async removeStep(u: AuthUser, id: string) { await this.findStep(u, id); await this.prisma.coupleGoalStep.delete({ where: { id } }); return { ok: true }; }
}

@ApiTags('goals') @ApiBearerAuth() @Controller('goals')
export class GoalsController {
  constructor(private s: GoalsService) {}
  @Post() create(@CurrentUser() u: AuthUser, @Body() d: CreateGoalDto) { return this.s.create(u, d); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: GoalQuery) { return this.s.list(u, q); }
  @Patch('steps/:stepId') updateStep(@CurrentUser() u: AuthUser, @Param('stepId', ParseUUIDPipe) id: string, @Body() d: UpdateStepDto) { return this.s.updateStep(u, id, d); }
  @Delete('steps/:stepId') removeStep(@CurrentUser() u: AuthUser, @Param('stepId', ParseUUIDPipe) id: string) { return this.s.removeStep(u, id); }
  @Patch(':id') update(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateGoalDto) { return this.s.update(u, id, d); }
  @Delete(':id') remove(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) { return this.s.remove(u, id); }
  @Post(':id/steps') addStep(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() d: StepDto) { return this.s.addStep(u, id, d); }
}

@Module({
  controllers: [NotesController, WishlistController, GoalsController],
  providers: [NotesService, WishlistService, GoalsService],
})
export class PersonalModule {}
