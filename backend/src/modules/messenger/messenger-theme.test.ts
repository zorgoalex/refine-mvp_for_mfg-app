import { describe, expect, it } from 'vitest';
import { mattermostTheme, messengerPaletteSchema } from './messenger-theme';

const palette = {
  dark: false, surface: '#ffffff', surfaceMuted: '#f5f7f7', text: '#1f2937', primary: '#2563eb',
  success: '#16a34a', warning: '#d97706', danger: '#dc2626', hover: '#e5e7eb',
};

describe('messenger theme', () => {
  it('accepts solid colours only and no other keys', () => {
    expect(messengerPaletteSchema.safeParse(palette).success).toBe(true);
    for (const text of ['red', '#fff', 'rgba(0,0,0,.5)', '#1f2937;}']) {
      expect(messengerPaletteSchema.safeParse({ ...palette, text }).success).toBe(false);
    }
    expect(messengerPaletteSchema.safeParse({ ...palette, extra: '#ffffff' }).success).toBe(false);
  });

  it('picks a readable text on the primary colour and the code theme of the mode', () => {
    expect(mattermostTheme(palette)).toMatchObject({ type: 'custom', buttonBg: '#2563eb', buttonColor: '#ffffff', codeTheme: 'github' });
    expect(mattermostTheme({ ...palette, dark: true, primary: '#fde047' })).toMatchObject({ buttonColor: '#111111', codeTheme: 'monokai' });
  });
});
