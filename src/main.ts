import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { ValidationPipe } from '@nestjs/common';
import { json, urlencoded } from 'express';
import {
  requestOriginMiddleware,
  resolveFrontendBaseUrl,
} from './config/frontend-url';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, { bodyParser: false });
  console.log('AppModule loaded successfully.');

  // Email links fall back to the calling frontend's Origin when FRONTEND_URL
  // is not set, so the origin must be captured for every request.
  app.use(requestOriginMiddleware);

  if ((process.env.FRONTEND_URL || '').trim()) {
    // Surface a bad FRONTEND_URL at deploy time, not on the first email.
    try {
      console.log(`Frontend URL for email links: ${resolveFrontendBaseUrl()}`);
    } catch (error: any) {
      console.error(
        `CONFIG ERROR: ${error?.message} Invitation emails and shareable links are disabled until this is fixed.`,
      );
    }
  } else {
    console.log(
      'FRONTEND_URL not set: email links will use the Origin of the frontend that made the request.',
    );
  }

  // Rich-text product/HACCP payloads can include images; raise default 100kb limit.
  app.use(json({ limit: '25mb' }));
  app.use(urlencoded({ extended: true, limit: '25mb' }));

  // Required when the SPA runs on another origin (e.g. React :3000 → API :3006).
  // Without this, browsers send OPTIONS preflight and get 404 / blocked responses.
  app.enableCors({
    origin: true,
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Accept',
      'X-Requested-With',
    ],
  });

  console.log('CORS enabled successfully.');
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  console.log('Global validation pipe configured successfully.');
  const config = new DocumentBuilder()
    .setTitle('Food Safety Quality API')
    .setDescription('API for Food Safety Quality Management System')
    .setVersion('1.0')
    .addBearerAuth()
    .build();
  console.log('Swagger configuration created successfully.');
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup('api', app, document);
  console.log('Swagger module set up successfully.');
  const port = process.env.PORT ?? 3000;
  await app.listen(port);

  console.log(`Backend running at http://localhost:${port}`);
  console.log(`Swagger available at http://localhost:${port}/api`);
}
void bootstrap();
