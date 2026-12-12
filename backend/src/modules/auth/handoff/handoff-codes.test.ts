import { describe, expect, it } from 'vitest';
import {
  bearerFrom, boardCallbackUrl, generateHandoffCode, isUuid, isValidCode, isValidExpect, isValidState, secretMatches,
} from './handoff-codes';

describe('handoff code helpers', () => {
  it('generates 256-bit base64url codes', () => {
    const a = generateHandoffCode();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(isValidCode(a)).toBe(true);
    expect(generateHandoffCode()).not.toBe(a);
  });

  it('validates state, expect and session ids', () => {
    expect(isValidState('a'.repeat(43))).toBe(true);
    expect(isValidState('a'.repeat(42))).toBe(false);
    expect(isValidState('a'.repeat(129))).toBe(false);
    expect(isValidState('a'.repeat(42) + '/')).toBe(false);
    expect(isValidExpect('42')).toBe(true);
    expect(isValidExpect('042')).toBe(false);
    expect(isValidExpect('1'.repeat(21))).toBe(false);
    expect(isUuid('11111111-2222-4333-8444-555555555555')).toBe(true);
    expect(isUuid('x')).toBe(false);
  });

  it('compares the secret in constant time and never matches an empty value', () => {
    expect(secretMatches('s'.repeat(40), 's'.repeat(40))).toBe(true);
    expect(secretMatches('s'.repeat(41), 's'.repeat(40))).toBe(false);
    expect(secretMatches(undefined, 's'.repeat(40))).toBe(false);
    expect(secretMatches('', 's'.repeat(40))).toBe(false);
  });

  it('reads only a Bearer value', () => {
    expect(bearerFrom('Bearer abc')).toBe('abc');
    expect(bearerFrom('bearer abc ')).toBe('abc');
    expect(bearerFrom('Basic abc')).toBeUndefined();
    expect(bearerFrom(undefined)).toBeUndefined();
  });

  it('builds the callback from the board origin (path, query and fragment of the setting are ignored)', () => {
    expect(boardCallbackUrl('https://tasks.example/app/?x=1#frag/', 'c'.repeat(43), 's'.repeat(43)))
      .toBe(`https://tasks.example/auth/erp?code=${'c'.repeat(43)}&state=${'s'.repeat(43)}`);
  });
});
