import { BadRequestException, Body, Controller, Get, Injectable, Module, NotFoundException, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { PrismaService } from '../prisma/prisma.service';

class StartFocusDto {
  @IsOptional() @IsString() @MaxLength(100) label?: string;
  @IsInt() @Min(1) @Max(720) plannedMinutes: number;
  /** O bloqueio de tela em si é feito pelo app; aqui fica apenas a preferência/registro. */
  @IsOptional() @IsBoolean() lockScreen?: boolean;
}
class FinishDto {
  @IsOptional() @IsBoolean() interrupted?: boolean;
}

@Injectable()
export class FocusService {
  constructor(private prisma: PrismaService) {}

  async start(u: AuthUser, dto: StartFocusDto) {
    // Só uma sessão ativa por pessoa: a anterior é encerrada como interrompida.
    await this.prisma.focusSession.updateMany({ where: { userId: u.id, status: 'running' }, data: { status: 'interrupted', endedAt: new Date() } });
    return this.prisma.focusSession.create({ data: { ...dto, userId: u.id } });
  }
  active(u: AuthUser) { return this.prisma.focusSession.findFirst({ where: { userId: u.id, status: 'running' } }); }
  async finish(u: AuthUser, id: string, dto: FinishDto) {
    const s = await this.prisma.focusSession.findFirst({ where: { id, userId: u.id } });
    if (!s) throw new NotFoundException('Sessão não encontrada');
    if (s.status !== 'running') throw new BadRequestException('Sessão já encerrada');
    return this.prisma.focusSession.update({ where: { id }, data: { status: dto.interrupted ? 'interrupted' : 'completed', endedAt: new Date() } });
  }
  async history(u: AuthUser) {
    const sessions = await this.prisma.focusSession.findMany({ where: { userId: u.id }, orderBy: { startedAt: 'desc' }, take: 50 });
    const focusedMinutes = sessions.filter((s) => s.endedAt).reduce((sum, s) => sum + Math.min(s.plannedMinutes, Math.round((s.endedAt!.getTime() - s.startedAt.getTime()) / 60000)), 0);
    return { focusedMinutes, completed: sessions.filter((s) => s.status === 'completed').length, sessions };
  }
}

@ApiTags('focus') @ApiBearerAuth() @Controller('focus')
export class FocusController {
  constructor(private s: FocusService) {}
  @Post() start(@CurrentUser() u: AuthUser, @Body() d: StartFocusDto) { return this.s.start(u, d); }
  @Get('active') active(@CurrentUser() u: AuthUser) { return this.s.active(u); }
  @Get() history(@CurrentUser() u: AuthUser) { return this.s.history(u); }
  @Post(':id/finish') finish(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() d: FinishDto) { return this.s.finish(u, id, d); }
}

@Module({ controllers: [FocusController], providers: [FocusService] })
export class FocusModule {}
