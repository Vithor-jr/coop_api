import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { PushPlatform } from '@prisma/client';
import { IsEnum, IsString } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth.types';
import { NotificationsService } from './notifications.service';

class PushTokenDto {
  @IsString() token: string;
  @IsEnum(PushPlatform) platform: PushPlatform;
}

@ApiTags('notifications')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private service: NotificationsService) {}

  @Get() list(@CurrentUser() u: AuthUser, @Query('unread') unread?: string, @Query('limit') limit?: string) {
    return this.service.list(u.id, unread === 'true', limit ? Number(limit) : 50);
  }
  @Get('unread-count') unread(@CurrentUser() u: AuthUser) {
    return this.service.unreadCount(u.id);
  }
  @Post('read-all') readAll(@CurrentUser() u: AuthUser) {
    return this.service.markAllRead(u.id);
  }
  @Post(':id/read') read(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.service.markRead(u.id, id);
  }
  @Post('push-tokens') register(@CurrentUser() u: AuthUser, @Body() dto: PushTokenDto) {
    return this.service.registerPushToken(u.id, dto.token, dto.platform);
  }
  @Delete('push-tokens/:token') remove(@CurrentUser() u: AuthUser, @Param('token') token: string) {
    return this.service.removePushToken(u.id, token);
  }
}
