import { BadRequestException } from '@nestjs/common';
import { createHash, randomBytes, randomInt } from 'crypto';
import { MediaCategory, MediaClub, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const randomDigits = (n = 6) => Array.from({ length: n }, () => randomInt(0, 10)).join('');
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const randomInviteCode = (n = 8) => Array.from({ length: n }, () => INVITE_ALPHABET[randomInt(0, INVITE_ALPHABET.length)]).join('');

export const tzOffsetMinutes = () => Number(process.env.TZ_OFFSET_MINUTES ?? -240);

/** Converte 'YYYY-MM-DD' (ou ISO) em Date. Colunas @db.Date usam a parte UTC. */
export const toDate = (s?: string | null) => (s ? new Date(s) : undefined);

/** "Agora" no fuso do casal, como Date cujos campos UTC representam o horário local. */
export const localNow = () => new Date(Date.now() + tzOffsetMinutes() * 60000);
/** Data local de hoje (00:00 UTC do dia local) — para comparar com colunas date. */
export const localToday = () => {
  const n = localNow();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
};
export const ymd = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

/** Mesma regra da função SQL media_club_of(). */
export const mediaClubOf = (c: MediaCategory): MediaClub =>
  ({ book: 'books', comic: 'books', movie: 'movies', cinema: 'movies', series: 'series', anime: 'series', dorama: 'series', game: 'games' } as const)[c];

export const hhmmToTime = (v?: string | null) => (v ? new Date(`1970-01-01T${v}:00.000Z`) : undefined);
export const timeToHhmm = (d?: Date | null) => (d ? d.toISOString().slice(11, 16) : null);

/** Garante que o usuário pertence ao casal (e está ativo). */
export async function assertMember(prisma: PrismaService, coupleId: string, userId?: string | null) {
  if (!userId) return;
  const u = await prisma.user.findFirst({ where: { id: userId, coupleId, deletedAt: null }, select: { id: true } });
  if (!u) throw new BadRequestException('Usuário não pertence ao casal');
}

export async function partnerOf(prisma: PrismaService, coupleId: string, userId: string) {
  return prisma.user.findFirst({ where: { coupleId, deletedAt: null, id: { not: userId } }, select: { id: true, name: true } });
}

/** Linhas de $queryRaw: bigint → number, Decimal → number. */
export function plain<T = any>(rows: unknown): T {
  return JSON.parse(JSON.stringify(rows, (_k, v) => (typeof v === 'bigint' ? Number(v) : v instanceof Prisma.Decimal ? Number(v) : v)));
}
