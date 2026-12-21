import { Inject, Injectable } from '@nestjs/common';
import { ApiError } from '../../common/errors/api-error';
import { DbReaderExecutor } from '../db-reader/db-reader-executor';
import {
  DB_READER_EXECUTOR_CONTRACT_VERSION, DbReaderError, dbReaderHttpAnswer, type DbReaderRunOptions,
} from '../db-reader/db-reader.types';
import type { Operation } from './corel.queries';

export class CorelReaderError extends ApiError {
  constructor(status: number, code: string, message: string, readonly retryAfterSeconds?: number) {
    super(status, code, message);
  }
}

@Injectable()
export class CorelReader {
  constructor(@Inject(DbReaderExecutor) private readonly executor: DbReaderExecutor) {}

  get ready() {
    return DB_READER_EXECUTOR_CONTRACT_VERSION === '1.3.0' && this.executor.startupReady === true;
  }

  register(id: Operation, sql: string) {
    this.executor.register(id, sql);
  }

  async run(id: Operation, params: unknown[], options: DbReaderRunOptions) {
    try {
      return await this.executor.run(id, params, options);
    } catch (error) {
      if (!(error instanceof DbReaderError)) throw error;
      const answer = dbReaderHttpAnswer(error);
      if (error.code === 'QueryFailed' && answer.sqlState === '54000') {
        throw new CorelReaderError(422, 'COREL_LIMIT', 'Превышен предел запроса');
      }
      if (error.code === 'QueryFailed') throw new CorelReaderError(503, 'COREL_QUERY', 'Не удалось прочитать заказ');
      throw new CorelReaderError(answer.status, answer.body.code, answer.body.message, answer.retryAfterSeconds);
    }
  }
}
