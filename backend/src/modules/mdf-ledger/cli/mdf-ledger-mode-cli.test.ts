import { describe, expect, it } from 'vitest';
import { ModeSwitchRefusal } from '../application/mdf-ledger-mode-switch';
import { parseModeCliArgs } from './mdf-ledger-mode-cli';

const valid = ['--to', 'shadow', '--expect', 'legacy', '--expect-version', '3', '--operator', 'admin1', '--reason', 'E2E reason', '--operation', 'op-1'];

describe('mdf-ledger-mode-cli arguments', () => {
  it('parses the six required options (both `--name value` and `--name=value`)', () => {
    const expected = { to: 'shadow', expect: 'legacy', expectVersion: 3, operator: 'admin1', reason: 'E2E reason', operation: 'op-1' };
    expect(parseModeCliArgs(valid)).toEqual(expected);
    expect(parseModeCliArgs(valid.map((t, i) => (i % 2 === 0 ? `${t}=${valid[i + 1]}` : null)).filter((t): t is string => t !== null)))
      .toEqual(expected);
  });

  const refused = (argv: string[]) => {
    try { parseModeCliArgs(argv); } catch (error) {
      expect(error).toBeInstanceOf(ModeSwitchRefusal);
      return (error as ModeSwitchRefusal).code;
    }
    throw new Error('expected a refusal');
  };
  const without = (name: string) => { const i = valid.indexOf(name); return [...valid.slice(0, i), ...valid.slice(i + 2)]; };
  const replace = (name: string, value: string) => { const copy = [...valid]; copy[copy.indexOf(name) + 1] = value; return copy; };

  it('refuses a missing option, an unknown option, a repeated option and a missing value', () => {
    for (const name of ['--to', '--expect', '--expect-version', '--operator', '--reason', '--operation']) {
      expect(refused(without(name))).toBe('INVALID_ARGUMENTS');
    }
    expect(refused([...valid, '--force', '1'])).toBe('INVALID_ARGUMENTS');
    expect(refused([...valid, '--to', 'legacy'])).toBe('INVALID_ARGUMENTS');
    expect(refused([...valid, '--reason'])).toBe('INVALID_ARGUMENTS');
    expect(refused(['--to', '--expect', 'legacy'])).toBe('INVALID_ARGUMENTS');
  });

  it('refuses active, an unknown mode and a bad version', () => {
    expect(refused(replace('--to', 'active'))).toBe('INVALID_ARGUMENTS');
    expect(refused(replace('--to', 'whatever'))).toBe('INVALID_ARGUMENTS');
    expect(refused(replace('--expect', 'bogus'))).toBe('INVALID_ARGUMENTS');
    for (const version of ['0', '-1', '1.5', 'abc', '', '12345678901234567890']) {
      expect(refused(replace('--expect-version', version))).toBe('INVALID_ARGUMENTS');
    }
  });

  it('refuses an empty, multi-line or longer than 500 characters reason; accepts exactly 500', () => {
    for (const reason of ['', '   ', 'a\nb', 'a\rb', 'a b', 'я'.repeat(501)]) {
      expect(refused(replace('--reason', reason))).toBe('INVALID_ARGUMENTS');
    }
    expect(parseModeCliArgs(replace('--reason', 'я'.repeat(500))).reason).toHaveLength(500);
  });

  it('refuses an operation key with spaces or without characters', () => {
    for (const key of ['', 'has space', 'a/b', 'x'.repeat(129)]) {
      expect(refused(replace('--operation', key))).toBe('INVALID_ARGUMENTS');
    }
  });
});
