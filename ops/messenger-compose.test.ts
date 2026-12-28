import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '..');
const template = (name: string) => resolve(root, 'ops/templates', name);

function render(env: Record<string, string> = {}) {
  return JSON.parse(execFileSync('docker', [
    'compose', '--env-file', template('env.vps.example'),
    '-f', template('docker-compose.vps.yml'), '-f', template('docker-compose.messenger.yml'), 'config', '--format', 'json',
  ], {
    encoding: 'utf8',
    env: { ...process.env, MESSENGER_FQDN: 'chat.example.test', MESSENGER_DB_PASSWORD: 'dbpass', CNC_TELEGRAM_WORKER_IMAGE_REVISION: 'd0e683b40744', ...env },
  })).services;
}

describe('messenger compose overlay', () => {
  it('limits the memory, publishes no ports and keeps the database internal', () => {
    const { messenger, messenger_db: database } = render();
    expect(Number(messenger.mem_limit)).toBe(1024 ** 3);
    expect(Number(database.mem_limit)).toBe(384 * 1024 ** 2);
    expect(messenger.ports).toBeUndefined();
    expect(database.ports).toBeUndefined();
    expect(Object.keys(database.networks)).toEqual(['back']);
  });

  it('hands the entry and the sign-in form of the messenger host to the backend', () => {
    const { labels } = render().messenger;
    const router = (name: string, key: string) => labels[`traefik.http.routers.${name}.${key}`];
    expect(router('messenger-enter', 'rule')).toBe('Host(`chat.example.test`) && Path(`/erp-enter`)');
    expect(router('messenger-enter', 'service')).toBe('backend');
    expect(router('messenger-login', 'rule'))
      .toBe('Host(`chat.example.test`) && (Path(`/login`) || (Path(`/`) && QueryRegexp(`redirect_to`, `.+`)))');
    expect(router('messenger-login', 'service')).toBe('backend');
  });

  it('asks the backend before an upload and gives it the storage to measure', () => {
    const { messenger, backend } = render({ MESSENGER_S3_ENDPOINT: 's3.example.test', MESSENGER_S3_BUCKET: 'chat', BACKEND_MESSENGER_STORAGE_LIMIT_GB: '3' });
    expect(messenger.labels['traefik.http.routers.messenger.middlewares']).toBe('messenger-compress');
    expect(messenger.labels['traefik.http.routers.messenger-upload.rule'])
      .toBe('Host(`chat.example.test`) && Method(`POST`) && (Path(`/api/v4/files`) || Path(`/api/v4/files/`) || PathPrefix(`/api/v4/uploads`))');
    expect(messenger.labels['traefik.http.routers.messenger-upload.middlewares']).toBe('messenger-upload-limit');
    expect(messenger.labels['traefik.http.middlewares.messenger-upload-limit.forwardauth.address'])
      .toBe('http://backend:3000/api/v1/messenger/upload-allowed');
    expect(messenger.labels['traefik.http.middlewares.messenger-upload-limit.forwardauth.authrequestheaders']).toBe('Cookie');
    expect(backend.environment).toMatchObject({
      BACKEND_MESSENGER_STORAGE_LIMIT_GB: '3', BACKEND_MESSENGER_S3_URL: 'https://s3.example.test', BACKEND_MESSENGER_S3_BUCKET: 'chat',
    });
    expect(render().backend.environment.BACKEND_MESSENGER_S3_URL).toBe('');
  });

  it('keeps attachments in the S3 storage when asked', () => {
    const { environment } = render({ MESSENGER_FILE_DRIVER: 'amazons3', MESSENGER_S3_ENDPOINT: 's3.example.test', MESSENGER_S3_BUCKET: 'chat' }).messenger;
    expect(environment).toMatchObject({
      MM_FILESETTINGS_DRIVERNAME: 'amazons3', MM_FILESETTINGS_AMAZONS3ENDPOINT: 's3.example.test',
      MM_FILESETTINGS_AMAZONS3BUCKET: 'chat', MM_FILESETTINGS_AMAZONS3SSL: 'true',
    });
  });

  it('ships the fonts the look asks for', () => {
    const look = readFileSync(resolve(root, 'ops/messenger/erp-look/webapp/main.js'), 'utf8');
    expect(look).toContain("'Onest-' + subset + '-400-700.woff2");
    for (const subset of ['cyrillic-ext', 'cyrillic', 'latin-ext', 'latin']) {
      expect(readFileSync(resolve(root, `src/ui-evolution/fonts/Onest-${subset}-400-700.woff2`)).length).toBeGreaterThan(0);
    }
  });
});
