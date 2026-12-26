import { Controller, Get, Global, Injectable, Module } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { NotificationsService } from '../notifications/notifications.service';

@Injectable()
export class AchievementsService {
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  /** Desbloqueia (idempotente) uma conquista do casal pelo código. */
  async unlock(coupleId: string, code: string) {
    const a = await this.prisma.achievement.findUnique({ where: { code } });
    if (!a) return;
    const r = await this.prisma.coupleAchievement.createMany({ data: [{ coupleId, achievementId: a.id }], skipDuplicates: true });
    if (r.count > 0) {
      const members = await this.prisma.user.findMany({ where: { coupleId, deletedAt: null }, select: { id: true } });
      await this.notifications.notify(
        members.map((m) => m.id),
        { type: 'couple', title: `Conquista desbloqueada: ${a.name}`, body: a.description },
      );
    }
  }

  async list(coupleId: string) {
    const [all, unlocked] = await Promise.all([
      this.prisma.achievement.findMany({ orderBy: { id: 'asc' } }),
      this.prisma.coupleAchievement.findMany({ where: { coupleId } }),
    ]);
    const map = new Map(unlocked.map((u) => [u.achievementId, u.unlockedAt]));
    const items = all.map((a) => ({ ...a, unlocked: map.has(a.id), unlockedAt: map.get(a.id) ?? null }));
    return { totalPoints: items.filter((i) => i.unlocked).reduce((s, i) => s + i.points, 0), items };
  }
}

@ApiTags('achievements')
@ApiBearerAuth()
@Controller('achievements')
export class AchievementsController {
  constructor(private service: AchievementsService) {}
  @Get() list(@CurrentUser() u: AuthUser) {
    return this.service.list(u.coupleId);
  }
}

@Global()
@Module({ controllers: [AchievementsController], providers: [AchievementsService], exports: [AchievementsService] })
export class AchievementsModule {}
