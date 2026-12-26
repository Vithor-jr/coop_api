import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, Module, NotFoundException, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { IsString, Length } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { randomInviteCode, sha256 } from '../common/helpers';
import { PrismaService } from '../prisma/prisma.service';
import { AchievementsService } from '../achievements/achievements.service';
import { NotificationsService } from '../notifications/notifications.service';

const INVITE_TTL_HOURS = 24;

class JoinDto {
  @IsString() @Length(8, 8) code: string;
}

@Injectable()
export class CoupleService {
  constructor(private prisma: PrismaService, private achievements: AchievementsService, private notifications: NotificationsService) {}

  async get(user: AuthUser) {
    const members = await this.prisma.user.findMany({ where: { coupleId: user.coupleId, deletedAt: null }, select: { id: true, name: true, birthDate: true }, orderBy: { createdAt: 'asc' } });
    return { id: user.coupleId, members, complete: members.length === 2 };
  }

  /** Gera o código temporário e único (item 23). O casal só tem 2 vagas. */
  async invite(user: AuthUser) {
    const count = await this.prisma.user.count({ where: { coupleId: user.coupleId, deletedAt: null } });
    if (count >= 2) throw new ConflictException('Seu casal já está completo');
    await this.prisma.userToken.updateMany({ where: { userId: user.id, type: 'couple_invite', usedAt: null }, data: { usedAt: new Date() } });
    const code = randomInviteCode(8);
    const expiresAt = new Date(Date.now() + INVITE_TTL_HOURS * 3600000);
    await this.prisma.userToken.create({ data: { userId: user.id, type: 'couple_invite', codeHash: sha256(code), expiresAt } });
    return { code, expiresAt };
  }

  async join(user: AuthUser, rawCode: string) {
    const token = await this.prisma.userToken.findUnique({ where: { codeHash: sha256(rawCode.trim().toUpperCase()) }, include: { user: true } });
    if (!token || token.type !== 'couple_invite' || token.usedAt || token.expiresAt < new Date() || token.user.deletedAt || !token.user.coupleId) {
      throw new BadRequestException('Código inválido ou expirado');
    }
    if (token.userId === user.id) throw new BadRequestException('Você não pode usar o seu próprio código');
    const targetCouple = token.user.coupleId;
    if (targetCouple === user.coupleId) throw new ConflictException('Vocês já estão vinculados');

    const mine = await this.prisma.user.count({ where: { coupleId: user.coupleId, deletedAt: null } });
    if (mine > 1) throw new ConflictException('Você já está vinculado(a) a outra pessoa. Saia do vínculo atual primeiro.');

    await this.prisma.$transaction(async (tx) => {
      const claimed = await tx.userToken.updateMany({ where: { id: token.id, usedAt: null }, data: { usedAt: new Date() } });
      if (claimed.count === 0) throw new BadRequestException('Código já utilizado');
      await tx.user.update({ where: { id: user.id }, data: { coupleId: targetCouple } }); // trigger do banco garante no máximo 2 membros
      // O casal "solo" criado no cadastro fica vazio; remove (ON DELETE CASCADE limpa dados dele).
      await tx.couple.delete({ where: { id: user.coupleId } });
    });
    await this.achievements.unlock(targetCouple, 'couple_connected');
    await this.notifications.notify([token.userId], { type: 'couple', title: `${user.name} vinculou a conta com a sua!` });
    return this.get({ ...user, coupleId: targetCouple });
  }

  /** Sai do vínculo: o dado compartilhado fica com o casal; quem sai começa um casal novo e vazio. */
  async leave(user: AuthUser) {
    const members = await this.prisma.user.count({ where: { coupleId: user.coupleId, deletedAt: null } });
    if (members < 2) throw new BadRequestException('Você não está vinculado(a) a ninguém');
    const fresh = await this.prisma.couple.create({ data: {} });
    await this.prisma.user.update({ where: { id: user.id }, data: { coupleId: fresh.id } });
    return { ok: true };
  }
}

@ApiTags('couple')
@ApiBearerAuth()
@Controller('couple')
export class CoupleController {
  constructor(private service: CoupleService) {}
  @Get() get(@CurrentUser() u: AuthUser) { return this.service.get(u); }
  @Post('invite') invite(@CurrentUser() u: AuthUser) { return this.service.invite(u); }
  @Throttle({ default: { limit: 10, ttl: 60_000 } }) @HttpCode(200) @Post('join')
  join(@CurrentUser() u: AuthUser, @Body() dto: JoinDto) { return this.service.join(u, dto.code); }
  @Delete('membership') leave(@CurrentUser() u: AuthUser) { return this.service.leave(u); }
}

@Module({ controllers: [CoupleController], providers: [CoupleService] })
export class CoupleModule {}
