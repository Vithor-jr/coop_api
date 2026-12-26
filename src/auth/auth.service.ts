import { BadRequestException, ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Prisma, UserTokenType } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../prisma/prisma.service';
import { MessagingService } from '../common/messaging.service';
import { randomDigits, randomToken, sha256 } from '../common/helpers';
import { LoginDto, RegisterDto } from './auth.dto';

const VERIFY_TTL_MIN = 15;
const RESET_TTL_MIN = 30;

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private messaging: MessagingService) {}

  // ---------- cadastro / login ----------
  async register(dto: RegisterDto, meta: { ua?: string; ip?: string }) {
    const email = dto.email.trim().toLowerCase();
    try {
      const user = await this.prisma.$transaction(async (tx) => {
        // Todo usuário nasce com um casal próprio; ao vincular-se ao parceiro(a) ele é movido para o casal do convite.
        const couple = await tx.couple.create({ data: {} });
        return tx.user.create({
          data: { name: dto.name.trim(), birthDate: new Date(dto.birthDate), email, phone: dto.phone ?? null, passwordHash: await argon2.hash(dto.password), coupleId: couple.id },
        });
      });
      await this.sendVerification(user.id, 'email_verification', email);
      if (user.phone) await this.sendVerification(user.id, 'phone_verification', user.phone);
      return { user: this.publicUser(user), ...(await this.issueTokens(user.id, meta)) };
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('E-mail ou telefone já cadastrado');
      throw e;
    }
  }

  async login(dto: LoginDto, meta: { ua?: string; ip?: string }) {
    const user = await this.prisma.user.findFirst({ where: { email: dto.email.trim().toLowerCase(), deletedAt: null } });
    // Hash fictício evita diferença de tempo entre "usuário inexistente" e "senha errada".
    const ok = user ? await argon2.verify(user.passwordHash, dto.password) : await argon2.verify(await DUMMY_HASH, dto.password).catch(() => false);
    if (!user || !ok) throw new UnauthorizedException('Credenciais inválidas');
    return { user: this.publicUser(user), ...(await this.issueTokens(user.id, meta)) };
  }

  // ---------- sessões ----------
  private async issueTokens(userId: string, meta: { ua?: string; ip?: string }) {
    const refreshToken = randomToken(48);
    const days = Number(process.env.REFRESH_TTL_DAYS ?? 30);
    await this.prisma.refreshSession.create({
      data: { userId, tokenHash: sha256(refreshToken), userAgent: meta.ua?.slice(0, 500), ip: meta.ip && /^[0-9a-fA-F.:]+$/.test(meta.ip) ? meta.ip : null, expiresAt: new Date(Date.now() + days * 86400000) },
    });
    return { accessToken: await this.jwt.signAsync({ sub: userId }), refreshToken };
  }

  async refresh(refreshToken: string, meta: { ua?: string; ip?: string }) {
    const s = await this.prisma.refreshSession.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (!s) throw new UnauthorizedException('Sessão inválida');
    if (s.revokedAt) {
      // Reuso de refresh token já rotacionado: possível vazamento → derruba todas as sessões.
      await this.prisma.refreshSession.updateMany({ where: { userId: s.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      throw new UnauthorizedException('Sessão inválida');
    }
    if (s.expiresAt < new Date()) throw new UnauthorizedException('Sessão expirada');
    const user = await this.prisma.user.findFirst({ where: { id: s.userId, deletedAt: null } });
    if (!user) throw new UnauthorizedException();
    await this.prisma.refreshSession.update({ where: { id: s.id }, data: { revokedAt: new Date() } });
    return this.issueTokens(s.userId, meta);
  }

  async logout(refreshToken: string) {
    await this.prisma.refreshSession.updateMany({ where: { tokenHash: sha256(refreshToken), revokedAt: null }, data: { revokedAt: new Date() } });
    return { ok: true };
  }

  // ---------- validação de conta (e-mail / telefone) ----------
  private codeHash(userId: string, type: UserTokenType, code: string) {
    return sha256(`${userId}:${type}:${code}`);
  }

  async sendVerification(userId: string, type: 'email_verification' | 'phone_verification', destination: string) {
    await this.prisma.userToken.updateMany({ where: { userId, type, usedAt: null }, data: { usedAt: new Date() } });
    const code = randomDigits(6);
    await this.prisma.userToken.create({ data: { userId, type, codeHash: this.codeHash(userId, type, code), expiresAt: new Date(Date.now() + VERIFY_TTL_MIN * 60000) } });
    if (type === 'email_verification') await this.messaging.sendEmail(destination, 'Seu código de verificação Coop', `Código: ${code} (válido por ${VERIFY_TTL_MIN} min)`);
    else await this.messaging.sendSms(destination, `Coop: seu código é ${code}`);
  }

  async resend(userId: string, channel: 'email' | 'phone') {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id: userId } });
    if (channel === 'email') {
      if (u.emailVerifiedAt) throw new BadRequestException('E-mail já verificado');
      await this.sendVerification(u.id, 'email_verification', u.email);
    } else {
      if (!u.phone) throw new BadRequestException('Nenhum telefone cadastrado');
      if (u.phoneVerifiedAt) throw new BadRequestException('Telefone já verificado');
      await this.sendVerification(u.id, 'phone_verification', u.phone);
    }
    return { ok: true };
  }

  async verify(userId: string, channel: 'email' | 'phone', code: string) {
    const type: UserTokenType = channel === 'email' ? 'email_verification' : 'phone_verification';
    const t = await this.prisma.userToken.findUnique({ where: { codeHash: this.codeHash(userId, type, code) } });
    if (!t || t.usedAt || t.expiresAt < new Date() || t.userId !== userId) throw new BadRequestException('Código inválido ou expirado');
    await this.prisma.$transaction([
      this.prisma.userToken.update({ where: { id: t.id }, data: { usedAt: new Date() } }),
      this.prisma.user.update({ where: { id: userId }, data: channel === 'email' ? { emailVerifiedAt: new Date() } : { phoneVerifiedAt: new Date() } }),
    ]);
    return { ok: true };
  }

  // ---------- redefinição de senha ----------
  async forgotPassword(email: string) {
    const user = await this.prisma.user.findFirst({ where: { email: email.trim().toLowerCase(), deletedAt: null } });
    if (user) {
      await this.prisma.userToken.updateMany({ where: { userId: user.id, type: 'password_reset', usedAt: null }, data: { usedAt: new Date() } });
      const token = randomToken(32);
      await this.prisma.userToken.create({ data: { userId: user.id, type: 'password_reset', codeHash: sha256(token), expiresAt: new Date(Date.now() + RESET_TTL_MIN * 60000) } });
      await this.messaging.sendEmail(user.email, 'Redefinição de senha Coop', `Token: ${token} (válido por ${RESET_TTL_MIN} min)`);
    }
    return { ok: true }; // resposta idêntica exista ou não a conta (evita enumeração de e-mails)
  }

  async resetPassword(token: string, newPassword: string) {
    const t = await this.prisma.userToken.findUnique({ where: { codeHash: sha256(token) } });
    if (!t || t.type !== 'password_reset' || t.usedAt || t.expiresAt < new Date()) throw new BadRequestException('Token inválido ou expirado');
    await this.prisma.$transaction([
      this.prisma.userToken.update({ where: { id: t.id }, data: { usedAt: new Date() } }),
      this.prisma.user.update({ where: { id: t.userId }, data: { passwordHash: await argon2.hash(newPassword) } }),
      this.prisma.refreshSession.updateMany({ where: { userId: t.userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    return { ok: true };
  }

  publicUser(u: { id: string; name: string; email: string; phone: string | null; birthDate: Date; role: string; coupleId: string | null; emailVerifiedAt: Date | null; phoneVerifiedAt: Date | null }) {
    const { id, name, email, phone, birthDate, role, coupleId, emailVerifiedAt, phoneVerifiedAt } = u;
    return { id, name, email, phone, birthDate, role, coupleId, emailVerified: !!emailVerifiedAt, phoneVerified: !!phoneVerifiedAt };
  }
}

// hash de uma senha aleatória descartada (mesmo custo do hash real)
const DUMMY_HASH = argon2.hash(randomToken(16));
