import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../common/errors/api-error';
import { MessengerController } from './messenger.controller';

function response() {
  const sent = { status: 200, headers: {} as Record<string, unknown>, body: '', redirect: '' };
  const api = {
    setHeader: (name: string, value: unknown) => { sent.headers[name] = value; return api; },
    status: (code: number) => { sent.status = code; return api; },
    type: () => api,
    json: (body: unknown) => { sent.body = JSON.stringify(body); return api; },
    end: () => api,
    send: (body: string) => { sent.body = body; return api; },
    redirect: (code: number, to: string) => { sent.status = code; sent.redirect = to; },
  };
  return { sent, api: api as never };
}

const session = { userId: 'u', token: 't', csrf: 'c', maxAgeSeconds: 60 };

describe('MessengerController', () => {
  it('sets the cookies and goes on to the chat', () => {
    const { sent, api } = response();
    new MessengerController({ enter: () => session, isSecure: () => true } as never).enter('chat', 'iframe', 'code', undefined, api);
    expect(sent).toMatchObject({ status: 303, redirect: '/' });

    // a chat started ahead opens a page without messages: nothing becomes read
    const quiet = { enter: () => session, isSecure: () => true, quietPath: () => '/erp/drafts' };
    const second = response();
    new MessengerController(quiet as never).enter('chat', 'iframe', 'code', '1', second.api);
    expect(second.sent.redirect).toBe('/erp/drafts');
    expect(sent.headers['Set-Cookie']).toHaveLength(3);
    expect(sent.headers['Cache-Control']).toBe('no-store');
  });

  it('does not spend the code outside a frame', () => {
    const { sent, api } = response();
    const enter = vi.fn(() => session);
    new MessengerController({ enter, isSecure: () => true } as never).enter('chat', 'document', 'code', undefined, api);
    expect(sent.status).toBe(400);
    expect(sent.headers['Set-Cookie']).toBeUndefined();
    expect(enter).not.toHaveBeenCalled();
  });

  it('asks the ERP page to sign in again, on the messenger host only', () => {
    const { sent, api } = response();
    const assertMessengerHost = vi.fn();
    new MessengerController({ assertMessengerHost } as never).signedOut('chat', api);
    expect(assertMessengerHost).toHaveBeenCalledWith('chat');
    expect(sent.body).toContain("type: 'signed-out'");
  });

  it('answers the proxy about an upload, a refusal in the form the chat shows', async () => {
    const admitUpload = vi.fn(async () => undefined);
    const controller = new MessengerController({ admitUpload } as never);
    const allowed = response();
    await controller.admitUpload('MMUSERID=u; MMAUTHTOKEN=tok; MMCSRF=c', allowed.api);
    expect(admitUpload).toHaveBeenCalledWith('tok');
    expect(allowed.sent.status).toBe(204);
    admitUpload.mockRejectedValue(new ApiError(413, 'MESSENGER_STORAGE_FULL', 'Места нет'));
    const refused = response();
    await controller.admitUpload(undefined, refused.api);
    expect(refused.sent.status).toBe(413);
    expect(JSON.parse(refused.sent.body)).toEqual({ id: 'MESSENGER_STORAGE_FULL', message: 'Места нет', status_code: 413 });
  });
});
