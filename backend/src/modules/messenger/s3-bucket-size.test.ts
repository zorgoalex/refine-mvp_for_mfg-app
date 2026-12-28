import { describe, expect, it, vi } from 'vitest';
import { s3BucketSize, signedListRequest } from './s3-bucket-size';

const settings = {
  url: 'https://account.storage.example.test', region: 'auto', bucket: 'chat', accessKey: 'key-id', secretKey: 'secret-value',
};
const page = (sizes: number[], next?: string) => `<?xml version="1.0"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">
  <IsTruncated>${Boolean(next)}</IsTruncated>${next ? `<NextContinuationToken>${next}</NextContinuationToken>` : ''}
  ${sizes.map((size) => `<Contents><Key>a</Key><Size>${size}</Size></Contents>`).join('')}</ListBucketResult>`;

describe('s3BucketSize', () => {
  it('adds up all pages of the listing', async () => {
    const fetchImpl = vi.fn(async (url: string) => new Response(url.includes('continuation-token=a%2Bb%26%3D') ? page([5]) : page([10, 20], 'a+b&amp;=')));
    expect(await s3BucketSize(settings, fetchImpl as never)).toBe(35);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('is zero for an empty bucket and fails on a refusal or a foreign answer', async () => {
    const answer = (body: string, status = 200) => s3BucketSize(settings, (async () => new Response(body, { status })) as never);
    expect(await answer(page([]))).toBe(0);
    await expect(answer('<Error><Code>AccessDenied</Code></Error>', 403)).rejects.toThrow('Storage listing: 403 AccessDenied');
    await expect(answer('<html></html>')).rejects.toThrow('not an S3 answer');
  });

  it('signs the request without showing the secret', () => {
    const { url, headers } = signedListRequest(settings, null, new Date('2026-12-28T18:00:00.123Z'));
    expect(url).toBe('https://account.storage.example.test/chat?list-type=2');
    expect(headers['x-amz-date']).toBe('20261228T180000Z');
    expect(headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=key-id\/20261228\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
    );
    expect(JSON.stringify(headers)).not.toContain('secret-value');
  });
});
