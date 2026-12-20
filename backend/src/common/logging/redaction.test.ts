import { describe, expect, it } from 'vitest';
import { isSensitiveKey, redactLogFields, redactLogValue } from './redaction';

describe('redactLogFields with allowKeys (audit allowlist)', () => {
  const AUDIT_ALLOWLIST: ReadonlySet<string> = new Set(['inputTokens', 'outputTokens']);

  it('(a) preserves exact-matched allowed integers but still redacts substring-matched secrets', () => {
    const result = redactLogFields(
      {
        inputTokens: 10,
        outputTokens: 5,
        access_token: 'SECRET',
        apiToken: 'SECRET2',
        password: 'p',
      },
      AUDIT_ALLOWLIST,
    );
    expect(result).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      access_token: '[REDACTED]',
      apiToken: '[REDACTED]',
      password: '[REDACTED]',
    });
  });

  it('(b) without allowKeys (default), inputTokens is still [REDACTED]', () => {
    const result = redactLogFields({ inputTokens: 10, outputTokens: 5 });
    expect(result).toEqual({
      inputTokens: '[REDACTED]',
      outputTokens: '[REDACTED]',
    });
  });

  it('(c) allowlist works for a nested key', () => {
    const result = redactLogFields(
      { usage: { inputTokens: 10 } },
      AUDIT_ALLOWLIST,
    );
    expect(result).toEqual({ usage: { inputTokens: 10 } });
  });
});

describe('log redaction', () => {
  it('redacts sensitive object fields recursively', () => {
    expect(
      redactLogFields({
        username: 'manager',
        password: 'secret',
        nested: {
          refresh_token: 'refresh',
          GAS_API_KEY: 'gas',
        },
      }),
    ).toEqual({
      username: 'manager',
      password: '[REDACTED]',
      nested: {
        refresh_token: '[REDACTED]',
        GAS_API_KEY: '[REDACTED]',
      },
    });
  });

  it('redacts authorization headers and tokens inside strings', () => {
    expect(
      redactLogValue({
        message:
          'Authorization: Bearer abc.def.ghi access_token=abc123 refresh_token=def456 password=pw',
      }),
    ).toEqual({
      message:
        'Authorization: Bearer [REDACTED] access_token=[REDACTED] refresh_token=[REDACTED] password=[REDACTED]',
    });
  });

  it('redacts sensitive header-shaped values inside strings', () => {
    expect(
      redactLogValue(
        'Authorization: Basic basic-secret x-api-key: gas-secret Cookie: session=abc password: plain-secret',
      ),
    ).toBe(
      'Authorization: [REDACTED] x-api-key: [REDACTED] Cookie: [REDACTED] password: [REDACTED]',
    );
  });

  it('detects known sensitive keys', () => {
    expect(isSensitiveKey('password_hash')).toBe(true);
    expect(isSensitiveKey('AUTH0_M2M_CLIENT_SECRET')).toBe(true);
    expect(isSensitiveKey('order_name')).toBe(false);
  });

  it('handles circular objects safely', () => {
    const value: Record<string, unknown> = { id: 1 };
    value.self = value;

    expect(redactLogValue(value)).toEqual({
      id: 1,
      self: '[Circular]',
    });
  });
});

it.each(['Corel', 'CorelPair'])('hides %s credentials', scheme => {
  const credential = 'a'.repeat(64);
  expect(redactLogValue(`Authorization: ${scheme} ${credential}`)).not.toContain(credential);
  expect(redactLogValue(`${scheme} ${credential}`)).not.toContain(credential);
});
