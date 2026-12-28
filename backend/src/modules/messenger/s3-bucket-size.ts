import { createHash, createHmac } from 'node:crypto';

export interface S3BucketSettings {
  /** Scheme and host of the storage, without the bucket. */
  url: string;
  region: string;
  bucket: string;
  accessKey: string;
  secretKey: string;
}

const PAGE_TIMEOUT_MS = 10_000;
const EMPTY_BODY_SHA256 = sha256('');

/**
 * How many bytes the bucket holds: the sum over its listing (1000 objects a page). Only the listing is true: the
 * messenger's own figure leaves out the previews of pictures and the files of deleted messages.
 */
export async function s3BucketSize(settings: S3BucketSettings, fetchImpl: typeof fetch = fetch, now: () => Date = () => new Date()): Promise<number> {
  let total = 0;
  let next: string | null = null;
  do {
    const { url, headers } = signedListRequest(settings, next, now());
    const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(PAGE_TIMEOUT_MS) });
    const xml = await response.text();
    if (!response.ok) throw new Error(`Storage listing: ${response.status} ${/<Code>(\w+)<\/Code>/.exec(xml)?.[1] ?? 'unknown'}`);
    if (!xml.includes('<ListBucketResult')) throw new Error('Storage listing: not an S3 answer');
    for (const [, size] of xml.matchAll(/<Size>(\d+)<\/Size>/g)) total += Number(size);
    next = /<IsTruncated>true<\/IsTruncated>/.test(xml)
      ? unescapeXml(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(xml)?.[1] ?? '')
      : null;
    if (next === '') throw new Error('Storage listing: the next page has no address');
  } while (next !== null);
  return total;
}

/** ListObjectsV2 signed with AWS Signature Version 4. */
export function signedListRequest(settings: S3BucketSettings, continuation: string | null, date: Date) {
  const base = new URL(settings.url);
  const path = `/${encode(settings.bucket)}`;
  const query = [...(continuation ? [['continuation-token', continuation]] : []), ['list-type', '2']]
    .map(([name, value]) => `${encode(name!)}=${encode(value!)}`).join('&');
  const timestamp = date.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = timestamp.slice(0, 8);
  const scope = `${day}/${settings.region}/s3/aws4_request`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const request = [
    'GET', path, query,
    `host:${base.host}`, `x-amz-content-sha256:${EMPTY_BODY_SHA256}`, `x-amz-date:${timestamp}`, '',
    signedHeaders, EMPTY_BODY_SHA256,
  ].join('\n');
  const key = [day, settings.region, 's3', 'aws4_request']
    .reduce<string | Buffer>((secret, part) => hmac(secret, part), `AWS4${settings.secretKey}`);
  const signature = hmac(key, ['AWS4-HMAC-SHA256', timestamp, scope, sha256(request)].join('\n')).toString('hex');
  return {
    url: `${base.origin}${path}?${query}`,
    headers: {
      'x-amz-content-sha256': EMPTY_BODY_SHA256,
      'x-amz-date': timestamp,
      authorization: `AWS4-HMAC-SHA256 Credential=${settings.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
  };
}

function encode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function unescapeXml(value: string): string {
  return value.replace(/&quot;|&#34;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function hmac(key: string | Buffer, value: string): Buffer {
  return createHmac('sha256', key).update(value).digest();
}
