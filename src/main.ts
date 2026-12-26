import 'dotenv/config';
import 'reflect-metadata';
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

// BigInt (ex.: size_bytes) não é serializável por padrão em JSON.
(BigInt.prototype as any).toJSON = function () {
  return Number(this);
};

async function bootstrap() {
  if (!process.env.JWT_SECRET) throw new Error('Defina JWT_SECRET no ambiente (.env)');
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api/v1');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
  const origins = (process.env.CORS_ORIGINS ?? '*').split(',').map((s) => s.trim());
  app.enableCors({ origin: origins.includes('*') ? true : origins });
  app.enableShutdownHooks();

  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('Coop API').setDescription('Backend do app para casais').setVersion('0.1').addBearerAuth().build());
  SwaggerModule.setup('docs', app, doc);

  await app.listen(Number(process.env.PORT ?? 3000));
}
bootstrap();
