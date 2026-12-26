import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { NotificationType, PushPlatform } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface NotifyInput {
  type: NotificationType;
  title: string;
  body?: string;
  refTable?: string;
  refId?: string;
  scheduledFor?: Date;
}

@Injectable()
export class NotificationsService {
  private readonly log = new Logger(NotificationsService.name);
  constructor(private prisma: PrismaService) {}

  async notify(userIds: string[], n: NotifyInput) {
    if (!userIds.length) return;
    await this.prisma.notification.createMany({
      data: userIds.map((userId) => ({ userId, type: n.type, title: n.title, body: n.body, refTable: n.refTable, refId: n.refId, scheduledFor: n.scheduledFor ?? new Date() })),
    });
  }

  list(userId: string, unreadOnly = false, limit = 50) {
    return this.prisma.notification.findMany({
      where: { userId, sentAt: { not: null }, ...(unreadOnly ? { readAt: null } : {}) },
      orderBy: { createdAt: 'desc' },
      take: Math.min(limit, 100),
    });
  }

  async unreadCount(userId: string) {
    return { count: await this.prisma.notification.count({ where: { userId, readAt: null, sentAt: { not: null } } }) };
  }

  async markRead(userId: string, id: string) {
    const r = await this.prisma.notification.updateMany({ where: { id, userId, readAt: null }, data: { readAt: new Date() } });
    if (r.count === 0 && !(await this.prisma.notification.findFirst({ where: { id, userId } }))) throw new NotFoundException();
    return { ok: true };
  }

  async markAllRead(userId: string) {
    const r = await this.prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
    return { updated: r.count };
  }

  async registerPushToken(userId: string, token: string, platform: PushPlatform) {
    return this.prisma.pushToken.upsert({
      where: { token },
      create: { userId, token, platform },
      update: { userId, platform, lastSeenAt: new Date() },
    });
  }

  async removePushToken(userId: string, token: string) {
    await this.prisma.pushToken.deleteMany({ where: { userId, token } });
    return { ok: true };
  }

  /** Envia as notificações vencidas (scheduled_for <= agora) via Expo Push e marca sent_at. */
  async dispatchDue() {
    const due = await this.prisma.notification.findMany({ where: { sentAt: null, scheduledFor: { lte: new Date() } }, orderBy: { scheduledFor: 'asc' }, take: 200 });
    if (!due.length) return 0;
    const tokens = await this.prisma.pushToken.findMany({ where: { userId: { in: [...new Set(due.map((d) => d.userId))] } } });
    const messages = due.flatMap((n) =>
      tokens.filter((t) => t.userId === n.userId).map((t) => ({ to: t.token, title: n.title, body: n.body ?? undefined, data: { notificationId: n.id, refTable: n.refTable, refId: n.refId } })),
    );
    for (let i = 0; i < messages.length; i += 100) {
      try {
        await fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(messages.slice(i, i + 100)),
        });
      } catch (e) {
        this.log.warn(`Falha ao enviar push: ${(e as Error).message}`);
      }
    }
    // Notificações ficam disponíveis no app mesmo sem push token.
    await this.prisma.notification.updateMany({ where: { id: { in: due.map((d) => d.id) } }, data: { sentAt: new Date() } });
    return due.length;
  }
}
