import { BadRequestException, Body, ConflictException, Controller, Delete, Get, HttpCode, Injectable, Module, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { IsDateString, IsOptional, IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { PrismaService } from '../prisma/prisma.service';
import { AuthModule } from '../auth/auth.module';
import { AuthService } from '../auth/auth.service';
import { E164 } from '../auth/auth.dto';

class UpdateMeDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsDateString() birthDate?: string;
  @IsOptional() @Matches(E164) phone?: string;
}
class ChangePasswordDto {
  @IsString() currentPassword: string;
  @IsString() @MinLength(8) @MaxLength(72) newPassword: string;
}

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService, private auth: AuthService) {}

  async me(id: string) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id } });
    return this.auth.publicUser(u);
  }

  async update(id: string, dto: UpdateMeDto) {
    const cur = await this.prisma.user.findUniqueOrThrow({ where: { id } });
    const phoneChanged = dto.phone !== undefined && dto.phone !== cur.phone;
    try {
      const u = await this.prisma.user.update({
        where: { id },
        data: { name: dto.name?.trim(), birthDate: dto.birthDate ? new Date(dto.birthDate) : undefined, phone: dto.phone, ...(phoneChanged ? { phoneVerifiedAt: null } : {}) },
      });
      if (phoneChanged && u.phone) await this.auth.sendVerification(u.id, 'phone_verification', u.phone);
      return this.auth.publicUser(u);
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new ConflictException('Telefone já cadastrado');
      throw e;
    }
  }

  async changePassword(id: string, dto: ChangePasswordDto) {
    const u = await this.prisma.user.findUniqueOrThrow({ where: { id } });
    if (!(await argon2.verify(u.passwordHash, dto.currentPassword))) throw new BadRequestException('Senha atual incorreta');
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { passwordHash: await argon2.hash(dto.newPassword) } }),
      this.prisma.refreshSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    return { ok: true };
  }

  /** Exclusão de conta (soft delete). O histórico do casal é preservado (FKs SET NULL). */
  async remove(id: string) {
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id }, data: { deletedAt: new Date() } }),
      this.prisma.refreshSession.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
      this.prisma.pushToken.deleteMany({ where: { userId: id } }),
    ]);
    return { ok: true };
  }
}

@ApiTags('users')
@ApiBearerAuth()
@Controller('users/me')
export class UsersController {
  constructor(private service: UsersService) {}
  @Get() me(@CurrentUser() u: AuthUser) { return this.service.me(u.id); }
  @Patch() update(@CurrentUser() u: AuthUser, @Body() dto: UpdateMeDto) { return this.service.update(u.id, dto); }
  @HttpCode(200) @Post('password') password(@CurrentUser() u: AuthUser, @Body() dto: ChangePasswordDto) { return this.service.changePassword(u.id, dto); }
  @Delete() remove(@CurrentUser() u: AuthUser) { return this.service.remove(u.id); }
}

@Module({ imports: [AuthModule], controllers: [UsersController], providers: [UsersService] })
export class UsersModule {}
