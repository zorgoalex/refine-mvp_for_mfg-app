import type { theme } from 'antd';
import type { MessengerPalette } from '../../api/messengerApi';
import type { ThemeMode } from '../../theme/themeTypes';

type GlobalToken = ReturnType<typeof theme.useToken>['token'];
type Rgba = [number, number, number, number];

function parseColor(value: string): Rgba {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex;
    return [0, 2, 4].map((start) => parseInt(full.slice(start, start + 2), 16)).concat(1) as Rgba;
  }
  const parts = /^rgba?\(([^)]+)\)$/i.exec(value.trim())?.[1]?.split(',').map(Number) ?? [];
  const [r = 0, g = 0, b = 0, alpha = 1] = parts;
  return [r, g, b, alpha];
}

/** Ant Design tokens may be translucent, the chat theme takes only solid colours: the colour as seen on `background`. */
export function solidColor(value: string, background: string): string {
  const [r, g, b, alpha] = parseColor(value);
  const under = parseColor(background);
  return `#${[r, g, b]
    .map((channel, index) => Math.round(channel * alpha + under[index]! * (1 - alpha)).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** The chat takes the colours of the current interface variant and theme from the same tokens as the ERP screens. */
export function messengerPalette(token: GlobalToken, mode: ThemeMode): MessengerPalette {
  const surface = solidColor(token.colorBgContainer, '#ffffff');
  const solid = (value: string) => solidColor(value, surface);
  return {
    dark: mode === 'dark',
    surface,
    surfaceMuted: solid(token.colorFillAlter),
    text: solid(token.colorText),
    primary: solid(token.colorPrimary),
    success: solid(token.colorSuccess),
    warning: solid(token.colorWarning),
    danger: solid(token.colorError),
    hover: solid(token.controlItemBgActive),
  };
}
