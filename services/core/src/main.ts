import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './bootstrap';
import { static as serveStatic } from 'express';
import { resolve } from 'node:path';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  configureApp(app);
  // The worker phone web app (prototype), served from the same origin so the
  // browser allows the microphone on localhost and no CORS is needed.
  if (process.env['PHONE_APP'] !== 'off') {
    app.use('/phone', serveStatic(process.env['PHONE_APP_DIR'] ?? resolve(__dirname, '../../../apps/worker-phone')));
  }

  const port = Number(process.env['PORT'] ?? 3000);
  // HOST=127.0.0.1 keeps a demo with development sign-in off the venue's network.
  const host = process.env['HOST'];
  await (host ? app.listen(port, host) : app.listen(port));
  new Logger('bootstrap').log(`Shramik Setu OS core listening on :${port}`);
}

void bootstrap();
