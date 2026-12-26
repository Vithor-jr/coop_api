import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { PrismaService } from '../prisma/prisma.service';
import { AuthUser } from '../common/auth.types';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(private prisma: PrismaService) {
    super({ jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: process.env.JWT_SECRET!, ignoreExpiration: false });
  }

  async validate(payload: { sub: string }): Promise<AuthUser> {
    const u = await this.prisma.user.findFirst({ where: { id: payload.sub, deletedAt: null }, select: { id: true, name: true, role: true, coupleId: true } });
    if (!u) throw new UnauthorizedException();
    let coupleId = u.coupleId;
    if (!coupleId) {
      // Usuário sem casal (ex.: após sair do vínculo) recebe um casal próprio.
      coupleId = (await this.prisma.couple.create({ data: {} })).id;
      await this.prisma.user.update({ where: { id: u.id }, data: { coupleId } });
    }
    return { id: u.id, name: u.name, role: u.role, coupleId };
  }
}
