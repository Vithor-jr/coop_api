import { Global, Injectable, Logger, Module } from '@nestjs/common';

/**
 * Ponto de integração para e-mail/SMS. Nesta versão apenas registra no log
 * (útil em desenvolvimento). Troque a implementação por SES/SendGrid/Twilio etc.
 */
@Injectable()
export class MessagingService {
  private readonly log = new Logger('Messaging');
  async sendEmail(to: string, subject: string, body: string) {
    this.log.log(`[email] para=${to} assunto="${subject}" corpo="${body}"`);
  }
  async sendSms(to: string, body: string) {
    this.log.log(`[sms] para=${to} corpo="${body}"`);
  }
}

@Global()
@Module({ providers: [MessagingService], exports: [MessagingService] })
export class MessagingModule {}
