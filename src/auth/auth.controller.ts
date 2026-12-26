import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/auth.types';
import { CodeDto, ForgotPasswordDto, LoginDto, RefreshDto, RegisterDto, ResetPasswordDto } from './auth.dto';
import { AuthService } from './auth.service';

const meta = (r: Request) => ({ ua: r.headers['user-agent'], ip: r.ip });
const strict = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private service: AuthService) {}

  @Public() @Throttle(strict) @Post('register')
  register(@Body() dto: RegisterDto, @Req() r: Request) { return this.service.register(dto, meta(r)); }

  @Public() @Throttle(strict) @HttpCode(200) @Post('login')
  login(@Body() dto: LoginDto, @Req() r: Request) { return this.service.login(dto, meta(r)); }

  @Public() @Throttle(strict) @HttpCode(200) @Post('refresh')
  refresh(@Body() dto: RefreshDto, @Req() r: Request) { return this.service.refresh(dto.refreshToken, meta(r)); }

  @Public() @HttpCode(200) @Post('logout')
  logout(@Body() dto: RefreshDto) { return this.service.logout(dto.refreshToken); }

  @Public() @Throttle(strict) @HttpCode(200) @Post('forgot-password')
  forgot(@Body() dto: ForgotPasswordDto) { return this.service.forgotPassword(dto.email); }

  @Public() @Throttle(strict) @HttpCode(200) @Post('reset-password')
  reset(@Body() dto: ResetPasswordDto) { return this.service.resetPassword(dto.token, dto.newPassword); }

  @ApiBearerAuth() @Throttle(strict) @HttpCode(200) @Post('verify-email')
  verifyEmail(@CurrentUser() u: AuthUser, @Body() dto: CodeDto) { return this.service.verify(u.id, 'email', dto.code); }

  @ApiBearerAuth() @Throttle(strict) @HttpCode(200) @Post('verify-phone')
  verifyPhone(@CurrentUser() u: AuthUser, @Body() dto: CodeDto) { return this.service.verify(u.id, 'phone', dto.code); }

  @ApiBearerAuth() @Throttle(strict) @HttpCode(200) @Post('resend-email')
  resendEmail(@CurrentUser() u: AuthUser) { return this.service.resend(u.id, 'email'); }

  @ApiBearerAuth() @Throttle(strict) @HttpCode(200) @Post('resend-phone')
  resendPhone(@CurrentUser() u: AuthUser) { return this.service.resend(u.id, 'phone'); }
}
