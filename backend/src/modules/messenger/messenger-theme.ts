import { z } from 'zod';

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** The colours of the ERP screen the chat is opened on (the frontend owns the palettes of its interface variants). */
export const messengerPaletteSchema = z.strictObject({
  dark: z.boolean(),
  surface: color,
  surfaceMuted: color,
  text: color,
  primary: color,
  success: color,
  warning: color,
  danger: color,
  hover: color,
});

export type MessengerPalette = z.infer<typeof messengerPaletteSchema>;

/** WCAG relative luminance. */
function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

/** White or near-black, whichever reads better on the colour. */
function textOn(background: string): string {
  const value = luminance(background);
  return 1.05 / (value + 0.05) >= (value + 0.05) / 0.05 ? '#ffffff' : '#111111';
}

/** A Mattermost custom theme (the value of the preference `theme`). */
export function mattermostTheme(palette: MessengerPalette): Record<string, string> {
  const onPrimary = textOn(palette.primary);
  return {
    type: 'custom',
    sidebarBg: palette.surfaceMuted,
    sidebarText: palette.text,
    sidebarUnreadText: palette.text,
    sidebarTextHoverBg: palette.hover,
    sidebarTextActiveBorder: palette.primary,
    sidebarTextActiveColor: palette.text,
    sidebarHeaderBg: palette.surfaceMuted,
    sidebarHeaderTextColor: palette.text,
    sidebarTeamBarBg: palette.surfaceMuted,
    onlineIndicator: palette.success,
    awayIndicator: palette.warning,
    dndIndicator: palette.danger,
    mentionBg: palette.primary,
    mentionBj: palette.primary,
    mentionColor: onPrimary,
    centerChannelBg: palette.surface,
    centerChannelColor: palette.text,
    newMessageSeparator: palette.warning,
    linkColor: palette.primary,
    buttonBg: palette.primary,
    buttonColor: onPrimary,
    errorTextColor: palette.danger,
    mentionHighlightBg: palette.hover,
    mentionHighlightLink: palette.primary,
    codeTheme: palette.dark ? 'monokai' : 'github',
  };
}
