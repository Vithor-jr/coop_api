import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { NotificationType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { addDays, localNow, localToday, timeToHhmm, tzOffsetMinutes } from '../common/helpers';
import { NotificationsService } from './notifications.service';

/**
 * Gera lembretes (agenda 6c, contas 7f, tarefas da casa 8f, check-in de humor)
 * e despacha as notificações vencidas. Cada lembrete é gerado uma única vez
 * (deduplicação por type + ref_id).
 */
@Injectable()
export class NotificationsScheduler {
  private readonly log = new Logger('Scheduler');
  private running = false;
  constructor(private prisma: PrismaService, private notifications: NotificationsService) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.agendaReminders();
      await this.billReminders();
      await this.choreReminders();
      await this.moodCheckins();
      await this.notifications.dispatchDue();
    } catch (e) {
      this.log.error((e as Error).stack);
    } finally {
      this.running = false;
    }
  }

  private async alreadyNotified(type: NotificationType, refIds: string[]) {
    if (!refIds.length) return new Set<string>();
    const rows = await this.prisma.notification.findMany({ where: { type, refId: { in: refIds } }, select: { refId: true } });
    return new Set(rows.map((r) => r.refId!));
  }

  private async coupleMembers(coupleId: string) {
    return (await this.prisma.user.findMany({ where: { coupleId, deletedAt: null }, select: { id: true } })).map((u) => u.id);
  }

  async agendaReminders() {
    const now = new Date();
    const items = await this.prisma.agendaItem.findMany({
      where: { status: 'pending', remindMinutesBefore: { not: null }, dueAt: { gt: now, lte: addDays(now, 30) } },
    });
    const due = items.filter((i) => i.dueAt.getTime() - i.remindMinutesBefore! * 60000 <= now.getTime());
    const done = await this.alreadyNotified('task_deadline', due.map((d) => d.id));
    for (const i of due.filter((d) => !done.has(d.id))) {
      const recipients = i.assignedToId ? [i.assignedToId] : i.visibility === 'private' && i.createdById ? [i.createdById] : await this.coupleMembers(i.coupleId);
      await this.notifications.notify(recipients, { type: 'task_deadline', title: `Prazo se aproximando: ${i.title}`, refTable: 'agenda_items', refId: i.id });
    }
  }

  async billReminders() {
    const today = localToday();
    await this.prisma.bill.updateMany({ where: { status: 'pending', dueDate: { lt: today } }, data: { status: 'overdue' } });
    const bills = await this.prisma.bill.findMany({ where: { status: { in: ['pending', 'overdue'] }, dueDate: { lte: addDays(today, 30) } } });
    const due = bills.filter((b) => addDays(b.dueDate, -b.remindDaysBefore).getTime() <= today.getTime());
    const done = await this.alreadyNotified('bill_deadline', due.map((b) => b.id));
    for (const b of due.filter((x) => !done.has(x.id))) {
      const late = b.dueDate.getTime() < today.getTime();
      await this.notifications.notify(await this.coupleMembers(b.coupleId), {
        type: 'bill_deadline',
        title: late ? `Conta vencida: ${b.name}` : `Conta a vencer: ${b.name}`,
        body: `Vencimento em ${b.dueDate.toISOString().slice(0, 10)}`,
        refTable: 'bills',
        refId: b.id,
      });
    }
  }

  async choreReminders() {
    const today = localToday();
    const local = localNow();
    const nowMin = local.getUTCHours() * 60 + local.getUTCMinutes();
    const rows = await this.prisma.choreAssignment.findMany({
      where: { forDate: today, status: { in: ['proposed', 'accepted'] }, assignedToId: { not: null } },
      include: { chore: true },
    });
    const soon = rows.filter((r) => {
      const t = timeToHhmm(r.chore.timeOfDay);
      if (!t) return false;
      const m = Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
      return m - nowMin <= 30 && m - nowMin >= -60;
    });
    const done = await this.alreadyNotified('chore_upcoming', soon.map((r) => r.id));
    for (const r of soon.filter((x) => !done.has(x.id))) {
      await this.notifications.notify([r.assignedToId!], { type: 'chore_upcoming', title: `Tarefa de hoje: ${r.chore.name}`, body: `Horário: ${timeToHhmm(r.chore.timeOfDay)}`, refTable: 'chore_assignments', refId: r.id });
    }
  }

  /** Check-in de humor diário, às 20h locais, para quem ainda não registrou hoje. */
  async moodCheckins() {
    const local = localNow();
    if (local.getUTCHours() !== 20) return;
    const dayStartUtc = new Date(localToday().getTime() - tzOffsetMinutes() * 60000);
    const users = await this.prisma.user.findMany({ where: { deletedAt: null, coupleId: { not: null } }, select: { id: true } });
    for (const u of users) {
      const [logged, asked] = await Promise.all([
        this.prisma.moodLog.count({ where: { userId: u.id, loggedAt: { gte: dayStartUtc } } }),
        this.prisma.notification.count({ where: { userId: u.id, type: 'mood_checkin', createdAt: { gte: dayStartUtc } } }),
      ]);
      if (!logged && !asked) await this.notifications.notify([u.id], { type: 'mood_checkin', title: 'Como foi o seu dia?', body: 'Registre seu humor de hoje.' });
    }
  }
}
