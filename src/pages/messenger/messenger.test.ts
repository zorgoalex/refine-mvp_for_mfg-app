import { afterEach, describe, expect, it } from 'vitest';
import { applyRuntimeConfig } from '../../config/runtimeConfig';
import { isMessengerActive } from '../../config/messengerAccess';
import { solidColor } from './messengerPalette';

afterEach(() => applyRuntimeConfig(null, {}));

describe('messenger access', () => {
  it('is on only with the runtime flag and the backend sign-in', () => {
    expect(isMessengerActive({ useBackendAuth: true })).toBe(false);
    applyRuntimeConfig({ ui: { messenger: true } }, {});
    expect(isMessengerActive({ useBackendAuth: false })).toBe(false);
    expect(isMessengerActive({ useBackendAuth: true })).toBe(true);
  });
});

describe('messenger colours', () => {
  it('turns the tokens of the theme into solid colours', () => {
    expect(solidColor('#FFF', '#000000')).toBe('#ffffff');
    expect(solidColor('rgb(37, 99, 235)', '#ffffff')).toBe('#2563eb');
    expect(solidColor('rgba(0,0,0,0.5)', '#ffffff')).toBe('#808080');
    expect(solidColor('rgba(255,255,255,0.1)', '#000000')).toBe('#1a1a1a');
  });
});
