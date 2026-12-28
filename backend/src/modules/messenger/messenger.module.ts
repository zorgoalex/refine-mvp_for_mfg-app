import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { BackendEnv } from '../../config/env.validation';
import { DatabaseModule } from '../../database/database.module';
import { DatabaseService } from '../../database/database.service';
import { RateLimitService } from '../../rate-limit/rate-limit.service';
import { MattermostClient } from './mattermost.client';
import { MessengerController } from './messenger.controller';
import { MessengerStorageLimit } from './messenger-storage-limit';
import { MessengerService } from './messenger.service';
import { s3BucketSize } from './s3-bucket-size';

@Module({
  imports: [DatabaseModule],
  controllers: [MessengerController],
  providers: [{
    provide: MessengerService,
    useFactory: (config: ConfigService<BackendEnv, true>, database: DatabaseService, rateLimits: RateLimitService) =>
      new MessengerService(
        database,
        rateLimits,
        new MattermostClient({
          baseUrl: config.get('BACKEND_MESSENGER_INTERNAL_URL', { infer: true }),
          adminToken: config.get('BACKEND_MESSENGER_ADMIN_TOKEN', { infer: true }) ?? '',
        }),
        {
          enabled: config.get('BACKEND_ENABLE_MESSENGER', { infer: true }) === true,
          publicUrl: config.get('BACKEND_MESSENGER_PUBLIC_URL', { infer: true }),
          team: config.get('BACKEND_MESSENGER_TEAM', { infer: true }),
          userSecret: config.get('BACKEND_MESSENGER_USER_SECRET', { infer: true }),
          sessionTtlSeconds: config.get('AUTH_SESSION_TTL_SECONDS', { infer: true }),
        },
        storageLimit(config),
      ),
    inject: [ConfigService, DatabaseService, RateLimitService],
  }],
  exports: [MessengerService],
})
export class MessengerModule {}

function storageLimit(config: ConfigService<BackendEnv, true>): MessengerStorageLimit | null {
  const gigabytes = config.get('BACKEND_MESSENGER_STORAGE_LIMIT_GB', { infer: true });
  if (!gigabytes) return null;
  // the validation of the environment has checked that they are given
  const bucket = {
    url: config.get('BACKEND_MESSENGER_S3_URL', { infer: true })!,
    region: config.get('BACKEND_MESSENGER_S3_REGION', { infer: true })!,
    bucket: config.get('BACKEND_MESSENGER_S3_BUCKET', { infer: true })!,
    accessKey: config.get('BACKEND_MESSENGER_S3_ACCESS_KEY', { infer: true })!,
    secretKey: config.get('BACKEND_MESSENGER_S3_SECRET_KEY', { infer: true })!,
  };
  return new MessengerStorageLimit(gigabytes * 1e9, () => s3BucketSize(bucket));
}
