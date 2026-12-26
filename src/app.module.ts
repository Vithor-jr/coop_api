import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AchievementsModule } from './achievements/achievements.service';
import { AgendaModule } from './agenda/agenda.module';
import { AuthModule } from './auth/auth.module';
import { ChoresModule } from './chores/chores.module';
import { JwtAuthGuard } from './common/jwt-auth.guard';
import { MessagingModule } from './common/messaging.service';
import { CoupleModule } from './couple/couple.module';
import { FinanceModule } from './finance/finance.module';
import { GalleryModule } from './gallery/gallery.module';
import { MediaModule } from './media/media.module';
import { NotificationsModule } from './notifications/notifications.module';
import { FocusModule } from './personal/focus.module';
import { PersonalModule } from './personal/notes-wishlist-goals.module';
import { WellbeingModule } from './personal/wellbeing.module';
import { PrismaModule } from './prisma/prisma.service';
import { RecommendationsModule } from './recommendations/recommendations.module';
import { ShoppingModule } from './shopping/shopping.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
    PrismaModule, MessagingModule, NotificationsModule, AchievementsModule,
    AuthModule, UsersModule, CoupleModule,
    MediaModule, RecommendationsModule, AgendaModule, FinanceModule, ChoresModule, ShoppingModule,
    PersonalModule, WellbeingModule, FocusModule, GalleryModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
  ],
})
export class AppModule {}
