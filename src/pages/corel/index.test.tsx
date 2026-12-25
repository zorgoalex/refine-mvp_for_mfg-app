import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { authSession } from '../../api/authSession';
import { httpClient } from '../../api/httpClient';
import { CorelConnection } from './index';

afterEach(() => {
  authSession.setUser(null);
  vi.restoreAllMocks();
});

it('does not expose approval with one missing permission', () => {
  authSession.setUser({ id: '917223', username: 'constructor', role: 'manager', permissions: ['orders.view'] });
  const html = renderToStaticMarkup(<CorelConnection />);
  expect(html).toContain('нужны права');
  expect(html).not.toContain('corel-code');
});

it('shows only a name and a disabled confirmation until a code is entered', () => {
  const post = vi.spyOn(httpClient, 'post');
  authSession.setUser({ id: '917223', username: 'constructor', role: 'manager', permissions: ['orders.view', 'orders.export'] });
  const html = renderToStaticMarkup(<CorelConnection />);
  expect(html).toContain('constructor');
  expect(html).toContain('corel-code');
  expect(html).toContain('На смену (до 24 часов)');
  expect(html).toContain('Разрешить на 30 минут');
  expect(html).not.toMatch(/<input[^>]*checked/);
  expect(html).toContain('перед передачей смены');
  expect(html).toMatch(/<button[^>]*disabled/);
  expect(html).not.toContain('917223');
  expect(post).not.toHaveBeenCalled();
});
