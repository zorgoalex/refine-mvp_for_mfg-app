import 'reflect-metadata';
import { Inject, Injectable, Module, Optional, type OnModuleInit } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { validateEnvForNest } from '../../config/env.validation';
import { describe, expect, it, vi } from 'vitest';

// The lifecycle test needs only the module wiring: the database and the rate limits are replaced by stubs, so the
// test does not depend on how other modules declare their injections (the root vitest config emits no decorator
// metadata).
vi.mock('../../database/database.module', async () => {
  const { Module: NestModule } = await import('@nestjs/common');
  const { DatabaseService } = await import('../../database/database.service');
  // no decorator syntax inside a mock factory (the root config compiles without it)
  class DatabaseModule {}
  NestModule({ providers: [{ provide: DatabaseService, useValue: {} }], exports: [DatabaseService] })(DatabaseModule);
  return { DatabaseModule };
});
vi.mock('../../rate-limit/rate-limit.module', async () => {
  const { Global, Module: NestModule } = await import('@nestjs/common');
  const { RateLimitService } = await import('../../rate-limit/rate-limit.service');
  class RateLimitModule {}
  NestModule({ providers: [{ provide: RateLimitService, useValue: {} }], exports: [RateLimitService] })(RateLimitModule);
  Global()(RateLimitModule);
  return { RateLimitModule };
});
import { DbReaderAdhocRunner, DbReaderExecutor, DisabledDbReaderAdhocRunner, DisabledDbReaderExecutor, OperationRegistry } from './db-reader-executor';
import { DbReaderModule } from './db-reader.module';
import {
  DB_READER_EXECUTOR_CONTRACT_VERSION,
  DbReaderAgentRevokedError,
  DbReaderAuditUnavailableError,
  DbReaderCanceledError,
  DbReaderDisabledError,
  DbReaderOverloadedError,
  DbReaderPausedError,
  DbReaderQueryError,
  DbReaderSourceMismatchError,
  DbReaderTimeoutError,
  DbReaderResultTooLargeError,
  DbReaderStaleError,
  DbReaderUnknownOperationError,
  dbReaderHttpAnswer,
  type DbReaderRunOptions,
} from './db-reader.types';

const options = (calls: string[]): DbReaderRunOptions => ({
  lane: 'interactive',
  freshness: 'strict',
  result: 'complete',
  maxRows: 1000,
  maxBytes: 1_000_000,
  deadlineMs: 5000,
  requestId: 'req-1',
  signal: new AbortController().signal,
  audit: {
    onAdmit: async () => { calls.push('admit'); },
    onFinish: async () => { calls.push('finish'); },
  },
});

describe('DB reader executor contract', () => {
  it('has a contract version the consumers check', () => {
    expect(DB_READER_EXECUTOR_CONTRACT_VERSION).toBe('1.3.0');
  });

  it('registers dotted lowercase operation ids once, with non-empty SQL, only before the bootstrap', () => {
    const registry = new OperationRegistry();
    registry.register('corel.orders.search', 'SELECT 1');
    expect(registry.has('corel.orders.search')).toBe(true);
    expect(() => registry.register('corel.orders.search', 'SELECT 2')).toThrow(/twice/);
    expect(() => registry.register('Corel.Search', 'SELECT 1')).toThrow(/Invalid/);
    expect(() => registry.register('corel', 'SELECT 1')).toThrow(/Invalid/);
    expect(() => registry.register('corel.orders.details', '  ')).toThrow(/Empty/);
    registry.seal();
    expect(() => registry.register('corel.orders.details', 'SELECT 1')).toThrow(/only at startup/);
  });

  it('the disabled executor refuses every run with 503 Disabled and never calls the audit hooks', async () => {
    const executor = new DisabledDbReaderExecutor();
    executor.register('corel.orders.details', 'SELECT 1');
    executor.onApplicationBootstrap();
    expect(executor.startupReady).toBe(false);
    const calls: string[] = [];
    const error = await executor.run('corel.orders.details', [1], options(calls)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbReaderDisabledError);
    expect(error).toMatchObject({ code: 'Disabled', httpStatus: 503, retryAfterSeconds: 300 });
    expect(calls).toEqual([]);
  });

  it('an unregistered operation is a programming error (500), not a silent refusal', async () => {
    const executor = new DisabledDbReaderExecutor();
    executor.onApplicationBootstrap();
    const error = await executor.run('corel.orders.unknown', [], options([])).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbReaderUnknownOperationError);
    expect(error).toMatchObject({ code: 'UnknownOperation', httpStatus: 500 });
  });

  it('registration after the bootstrap fails (operations are fixed at startup)', () => {
    const executor = new DisabledDbReaderExecutor();
    executor.onApplicationBootstrap();
    expect(() => executor.register('corel.orders.search', 'SELECT 1')).toThrow(/only at startup/);
  });

  it('maps executor errors to safe HTTP answers with Retry-After (consumers must use it — the global filter answers 500)', () => {
    expect(dbReaderHttpAnswer(new DbReaderDisabledError())).toEqual({
      status: 503, retryAfterSeconds: 300, body: { code: 'DB_READER_DISABLED', message: 'Чтение базы временно выключено' },
    });
    expect(dbReaderHttpAnswer(new DbReaderStaleError())).toMatchObject({ status: 503, retryAfterSeconds: 5 });
    expect(dbReaderHttpAnswer(new DbReaderOverloadedError())).toMatchObject({ status: 429, retryAfterSeconds: 2 });
    expect(dbReaderHttpAnswer(new DbReaderResultTooLargeError())).toEqual({
      status: 422, body: { code: 'DB_READER_RESULT_TOO_LARGE', message: 'Результат слишком большой' },
    });
    expect(JSON.stringify(dbReaderHttpAnswer(new DbReaderUnknownOperationError('corel.x.y')))).not.toContain('corel.x.y');
  });

  it('maps every executor error; QueryFailed exposes only the SQLSTATE', () => {
    const answers = [
      new DbReaderPausedError(), new DbReaderSourceMismatchError(), new DbReaderAuditUnavailableError(),
      new DbReaderTimeoutError(), new DbReaderCanceledError(), new DbReaderQueryError('42501'),
      new DbReaderAgentRevokedError(), new DbReaderQueryError(null),
    ].map((error) => dbReaderHttpAnswer(error));
    expect(answers.map((answer) => [answer.status, answer.body.code])).toEqual([
      [503, 'DB_READER_PAUSED'], [503, 'DB_READER_SOURCE_MISMATCH'], [503, 'DB_READER_AUDIT_UNAVAILABLE'],
      [503, 'DB_READER_TIMEOUT'], [499, 'DB_READER_CANCELED'], [400, 'DB_READER_QUERY_FAILED'],
      [401, 'DB_READER_AGENT_REVOKED'], [400, 'DB_READER_QUERY_FAILED'],
    ]);
    expect(answers[0]).toMatchObject({ retryAfterSeconds: 30 });
    expect(answers[5]).toMatchObject({ sqlState: '42501' });
    expect(answers[7]).not.toHaveProperty('sqlState');
    expect(answers[2].body.message).toBe('Журнал недоступен, результат не выдан');
  });

  it('the disabled ad-hoc runner refuses with 503 and calls neither audit hooks nor isAgentActive', async () => {
    const calls: string[] = [];
    const error = await new DisabledDbReaderAdhocRunner().runAdhoc('SELECT 1', [], {
      ...options(calls), operationId: 'db_reader.query', agentId: 'a1',
      isAgentActive: async () => { calls.push('active'); return true; },
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DbReaderDisabledError);
    expect(calls).toEqual([]);
  });
});

describe('DB reader in the NestJS lifecycle', () => {
  @Injectable()
  class ConsumerOperations implements OnModuleInit {
    constructor(
      @Inject(DbReaderExecutor) readonly executor: DbReaderExecutor,
      // constructor injection checks module exports: the SQL runner must not reach an ERP consumer
      @Optional() @Inject(DbReaderAdhocRunner) readonly adhoc?: DbReaderAdhocRunner,
    ) {}
    onModuleInit(): void {
      this.executor.register('corel.orders.search', 'SELECT 1');
    }
  }
  @Module({
    imports: [ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, validate: validateEnvForNest }), DbReaderModule],
    providers: [ConsumerOperations],
  })
  class ConsumerModule {}

  it('a consumer registers at onModuleInit; after init the injected executor is sealed and disabled; SQL runner is not exported', async () => {
    const app = await NestFactory.createApplicationContext(ConsumerModule, { logger: false, abortOnError: false });
    try {
      const executor = app.get(DbReaderExecutor);
      expect(() => executor.register('corel.orders.details', 'SELECT 1')).toThrow(/only at startup/);
      await expect(executor.run('corel.orders.search', [], options([]))).rejects.toBeInstanceOf(DbReaderDisabledError);
      expect(app.get(ConsumerOperations).adhoc).toBeUndefined();
    } finally {
      await app.close();
    }
  });
});
