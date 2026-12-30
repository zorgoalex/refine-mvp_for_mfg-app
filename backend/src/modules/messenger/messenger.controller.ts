import { Body, Controller, Get, Headers, HttpCode, Inject, Post, Query, Req, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { SchemaObject } from '@nestjs/swagger/dist/interfaces/open-api-spec.interface';
import type { Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { RequestWithCurrentUser } from '../../permissions/current-user';
import type { MattermostSession } from './mattermost.client';
import type { MessengerRecipients } from './messenger-share';
import type { MessengerStatus } from './messenger-status';
import { type MessengerEntry, MessengerService } from './messenger.service';

const MAX_PICTURE_BYTES = 10 * 1024 * 1024;

type MessengerRequest = Request & RequestWithCurrentUser;

const colorSchema: SchemaObject = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const COLORS = ['surface', 'surfaceMuted', 'text', 'primary', 'success', 'warning', 'danger', 'hover'];
const paletteSchema: SchemaObject = {
  type: 'object',
  required: ['dark', ...COLORS],
  properties: { dark: { type: 'boolean' }, ...Object.fromEntries(COLORS.map((name) => [name, colorSchema])) },
};

const recipientSchema: SchemaObject = {
  type: 'object',
  required: ['kind', 'id', 'name'],
  properties: { kind: { type: 'string', enum: ['channel', 'person'] }, id: { type: 'string' }, name: { type: 'string' } },
};
const recipientsSchema: SchemaObject = { type: 'array', items: recipientSchema };

/** «Чат» (feature flag BACKEND_ENABLE_MESSENGER; off → 404). */
@ApiTags('Messenger')
@Controller('messenger')
export class MessengerController {
  constructor(@Inject(MessengerService) private readonly messenger: MessengerService) {}

  @ApiBearerAuth('bearerAuth')
  @ApiBody({ schema: paletteSchema })
  @ApiResponse({
    status: 201,
    description: 'One-time address for the chat frame',
    schema: {
      type: 'object',
      required: ['url', 'quietUrl', 'sidebar'],
      properties: {
        url: { type: 'string' },
        quietUrl: { type: 'string', description: 'The same entry for a chat started ahead: nothing becomes read' },
        sidebar: { type: 'boolean', description: 'Whether the person keeps the list of talks open' },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 403, description: 'The ERP session or the user is no longer active (MESSENGER_ACCESS_DENIED)' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 422, description: 'Invalid colours' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerOpenSession', summary: 'Sign the ERP user in to the chat' })
  @Post('session')
  @HttpCode(201)
  open(@Req() request: MessengerRequest, @Body() body: unknown): Promise<MessengerEntry> {
    return this.messenger.openSession(request.user, body);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiBody({ schema: paletteSchema })
  @ApiResponse({ status: 204, description: 'The chat took the colours' })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 422, description: 'Invalid colours' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerUpdateLook', summary: 'Repaint the chat after the ERP theme was switched' })
  @Post('look')
  @HttpCode(204)
  look(@Req() request: MessengerRequest, @Body() body: unknown): Promise<void> {
    return this.messenger.updateLook(request.user, body);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiBody({ schema: { type: 'object', required: ['sidebar'], properties: { sidebar: { type: 'boolean' } } } })
  @ApiResponse({ status: 204, description: 'The choice is saved' })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 422, description: 'Invalid settings' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerUpdatePanel', summary: 'Remember whether the chat opens with the list of talks' })
  @Post('panel')
  @HttpCode(204)
  panel(@Req() request: MessengerRequest, @Body() body: unknown): Promise<void> {
    return this.messenger.updatePanel(request.user, body);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiResponse({
    status: 200,
    description: 'Addresses of the files',
    schema: { type: 'object', required: ['urls'], properties: { urls: { type: 'array', items: { type: 'string' } } } },
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiOperation({ operationId: 'messengerFiles', summary: 'Files of the chat to fetch before it is opened' })
  @Get('files')
  files(@Req() request: MessengerRequest): { urls: string[] } {
    return this.messenger.files(request.user);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiResponse({
    status: 200,
    description: 'What is new in the chat',
    schema: {
      type: 'object',
      required: ['unread', 'waiting', 'last'],
      properties: {
        unread: { type: 'integer', description: 'New messages and talks with new replies' },
        waiting: { type: 'integer', description: 'Of them direct messages and mentions' },
        last: {
          type: 'object',
          nullable: true,
          required: ['postId', 'author', 'channel', 'text'],
          properties: {
            postId: { type: 'string' },
            author: { type: 'string' },
            channel: { type: 'string', nullable: true, description: 'null — a direct message' },
            text: { type: 'string' },
          },
        },
      },
    },
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerStatus', summary: 'New messages for the status bar' })
  @Get('status')
  status(@Req() request: MessengerRequest): Promise<MessengerStatus> {
    return this.messenger.status(request.user);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiResponse({
    status: 200,
    description: 'Channels, recent talks and everybody else',
    schema: {
      type: 'object',
      required: ['channels', 'recent', 'people'],
      properties: { channels: recipientsSchema, recent: recipientsSchema, people: recipientsSchema },
    },
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerRecipients', summary: 'Whom the user can write to' })
  @Get('recipients')
  recipients(@Req() request: MessengerRequest): Promise<MessengerRecipients> {
    return this.messenger.recipients(request.user);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['to', 'message'],
      properties: {
        to: {
          type: 'object',
          required: ['kind', 'id'],
          properties: { kind: { type: 'string', enum: ['channel', 'person'] }, id: { type: 'string' } },
        },
        message: { type: 'string', maxLength: 4000 },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'The message is written',
    schema: { type: 'object', required: ['postId'], properties: { postId: { type: 'string' } } },
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 403, description: 'The ERP session or the user is no longer active (MESSENGER_ACCESS_DENIED)' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 422, description: 'Invalid message, or the recipient cannot be written to (MESSENGER_RECIPIENT_REFUSED)' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerShare', summary: 'Write to the chat from an ERP screen' })
  @Post('share')
  @HttpCode(201)
  share(@Req() request: MessengerRequest, @Body() body: unknown): Promise<{ postId: string }> {
    return this.messenger.share(request.user, body);
  }

  @ApiBearerAuth('bearerAuth')
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['kind', 'id', 'file'],
      properties: {
        kind: { type: 'string', enum: ['channel', 'person'] },
        id: { type: 'string' },
        message: { type: 'string', maxLength: 4000 },
        file: { type: 'string', format: 'binary', description: 'PNG or JPEG, up to 10 MB' },
      },
    },
  })
  @ApiResponse({
    status: 201,
    description: 'The message is written',
    schema: { type: 'object', required: ['postId'], properties: { postId: { type: 'string' } } },
  })
  @ApiResponse({ status: 401, description: 'Authentication required' })
  @ApiResponse({ status: 403, description: 'The ERP session or the user is no longer active (MESSENGER_ACCESS_DENIED)' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 413, description: 'The picture is too large, or the attachments have reached the common limit (MESSENGER_STORAGE_FULL)' })
  @ApiResponse({ status: 422, description: 'Not a picture, or the recipient cannot be written to (MESSENGER_RECIPIENT_REFUSED)' })
  @ApiResponse({ status: 429, description: 'Too many requests' })
  @ApiResponse({ status: 503, description: 'The messenger does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerSharePicture', summary: 'Write to the chat with a picture, such as a screenshot of the page' })
  @Post('share-picture')
  @HttpCode(201)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PICTURE_BYTES, files: 1 } }))
  sharePicture(
    @Req() request: MessengerRequest,
    @Body() body: unknown,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ): Promise<{ postId: string }> {
    return this.messenger.sharePicture(request.user, { ...(body as object) }, file?.buffer);
  }

  /**
   * Opened by the chat frame as `https://<messenger host>/erp-enter?code=…`: the proxy hands exactly that path of the
   * messenger host to this backend, so the cookies belong to the messenger host.
   */
  @ApiResponse({ status: 303, description: 'Signed in; on to the chat' })
  @ApiResponse({ status: 400, description: 'The code is unknown, used or expired' })
  @ApiResponse({ status: 404, description: 'The chat is disabled, or another host' })
  @ApiOperation({ operationId: 'messengerEnter', summary: 'Exchange the one-time code for the chat cookies' })
  @Get('enter')
  enter(
    @Headers('host') host: string | undefined,
    @Headers('sec-fetch-dest') destination: string | undefined,
    @Query('code') code: unknown,
    @Query('quiet') quiet: unknown,
    @Res() response: Response,
  ): void {
    // only inside a frame: a link sent to somebody must not sign them in under a foreign name
    const session = destination === undefined || destination === 'iframe' ? this.messenger.enter(host, code) : null;
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Referrer-Policy', 'no-referrer');
    if (!session) {
      response.status(400).type('text/plain; charset=utf-8').send('Ссылка входа в чат устарела. Откройте чат из ERP ещё раз.');
      return;
    }
    response.setHeader('Set-Cookie', messengerCookies(session, this.messenger.isSecure()));
    response.redirect(303, quiet === '1' ? this.messenger.quietPath() : '/');
  }

  /**
   * The proxy hands `/login` of the messenger host here instead of the messenger's own sign-in form, useless to people
   * without a messenger password: the chat goes there when its session has ended, and the ERP page signs in again.
   */
  @ApiResponse({ status: 200, description: 'A page that tells the ERP page around it to sign in again' })
  @ApiResponse({ status: 404, description: 'The chat is disabled, or another host' })
  @ApiOperation({ operationId: 'messengerSignedOut', summary: 'Replace the sign-in form of the chat' })
  @Get('signed-out')
  signedOut(@Headers('host') host: string | undefined, @Res() response: Response): void {
    this.messenger.assertMessengerHost(host);
    response.setHeader('Cache-Control', 'no-store');
    response.status(200).type('text/html; charset=utf-8').send(SIGNED_OUT_PAGE);
  }

  /**
   * Asked by the proxy (Traefik ForwardAuth) with the cookies of an upload before the upload reaches the messenger.
   * A refusal goes to the chat as it is, so it has the form of the messenger's own errors: the chat shows `message`.
   */
  @ApiResponse({ status: 204, description: 'The upload may go on' })
  @ApiResponse({ status: 401, description: 'Not signed in to the chat' })
  @ApiResponse({ status: 404, description: 'The chat is disabled' })
  @ApiResponse({ status: 413, description: 'The attachments have reached the common limit (MESSENGER_STORAGE_FULL)' })
  @ApiResponse({ status: 503, description: 'The messenger or the storage does not answer (MESSENGER_UNAVAILABLE)' })
  @ApiOperation({ operationId: 'messengerAdmitUpload', summary: 'Hold the attachments of the chat within their limit' })
  @Get('upload-allowed')
  async admitUpload(@Headers('cookie') cookies: string | undefined, @Res() response: Response): Promise<void> {
    response.setHeader('Cache-Control', 'no-store');
    try {
      await this.messenger.admitUpload(/(?:^|;\s*)MMAUTHTOKEN=([^;\s]+)/.exec(cookies ?? '')?.[1]);
      response.status(204).end();
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      response.status(error.statusCode).json({ id: error.code, message: error.message, status_code: error.statusCode });
    }
  }
}

/** Nothing confidential in the message; the ERP page checks where it comes from (src/pages/messenger). */
const SIGNED_OUT_PAGE = `<!doctype html>
<html lang="ru"><meta charset="utf-8"><title>Чат</title>
<p style="font:16px sans-serif;text-align:center;margin-top:20vh">Сеанс чата завершён. Откройте чат из ERP.</p>
<script>if (window.parent !== window) window.parent.postMessage({source: 'erp-look', type: 'signed-out'}, '*');</script>
</html>
`;

/**
 * The cookies of the messenger's own sign-in. Partitioned: they work in a frame of the ERP also when the two hosts
 * belong to different sites, and only there.
 */
export function messengerCookies(session: MattermostSession, secure: boolean): string[] {
  const attributes = `Path=/; Max-Age=${session.maxAgeSeconds}; ${secure ? 'Secure; SameSite=None; Partitioned' : 'SameSite=Lax'}`;
  return [
    `MMAUTHTOKEN=${session.token}; ${attributes}; HttpOnly`,
    `MMUSERID=${session.userId}; ${attributes}`,
    `MMCSRF=${session.csrf}; ${attributes}`,
  ];
}
