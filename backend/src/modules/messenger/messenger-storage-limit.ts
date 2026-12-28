import { Logger } from '@nestjs/common';
import { ApiError } from '../../common/errors/api-error';

/** Several files are usually sent at once: one listing of the bucket serves them all. */
const MEASURE_EVERY_MS = 10_000;
const WARN_SHARE = 0.8;

/**
 * The common limit of the chat attachments, by what the storage really holds. Once it is reached new files are
 * refused; messages and the files already there are not touched. The proxy does not tell the size of an upload, so the
 * files on their way at that moment still get in: the storage may go over the limit by them.
 */
export class MessengerStorageLimit {
  private readonly logger = new Logger(MessengerStorageLimit.name);
  private measured: { bytes: number; at: number } | null = null;
  private measuring: Promise<number> | null = null;

  constructor(
    private readonly limitBytes: number,
    private readonly measure: () => Promise<number>,
    private readonly now: () => number = Date.now,
  ) {}

  async assertRoom(): Promise<void> {
    const used = await this.used();
    if (used < this.limitBytes) return;
    throw new ApiError(413, 'MESSENGER_STORAGE_FULL',
      `Хранилище файлов чата заполнено: занято ${gigabytes(used)} из ${gigabytes(this.limitBytes)} ГБ. `
      + 'Сообщения без файлов отправляются как обычно. Сообщите администратору.');
  }

  private async used(): Promise<number> {
    if (this.measured && this.now() - this.measured.at < MEASURE_EVERY_MS) return this.measured.bytes;
    this.measuring ??= this.refresh().finally(() => { this.measuring = null; });
    return this.measuring;
  }

  private async refresh(): Promise<number> {
    const at = this.now();
    const bytes = await this.measure();
    this.measured = { bytes, at };
    if (bytes >= this.limitBytes * WARN_SHARE) this.logger.warn(`Chat attachments take ${bytes} of ${this.limitBytes} bytes`);
    return bytes;
  }
}

function gigabytes(bytes: number): string {
  return (bytes / 1e9).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
}
