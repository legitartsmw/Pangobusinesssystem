import type { LoggerService } from '@nestjs/common';
import type { Logger } from '@sme/kernel';

const text = (message: unknown): string => {
  if (typeof message === 'string') return message;
  if (message instanceof Error) return message.message;
  try {
    return JSON.stringify(message) ?? String(message);
  } catch {
    return String(message);
  }
};

/** Routes the framework's own log lines through the structured, redacting kernel logger. */
export class NestLoggerAdapter implements LoggerService {
  constructor(private readonly logger: Logger) {}

  private fields(params: unknown[]): Record<string, unknown> | undefined {
    const strings = params.filter((p): p is string => typeof p === 'string');
    const context = strings.at(-1);
    return context === undefined ? undefined : { context };
  }

  log(message: unknown, ...params: unknown[]): void {
    this.logger.info(text(message), this.fields(params));
  }

  error(message: unknown, ...params: unknown[]): void {
    const strings = params.filter((p): p is string => typeof p === 'string');
    const stack = strings.length >= 2 ? strings[0] : undefined;
    this.logger.error(text(message), { ...this.fields(params), ...(stack ? { stack } : {}) });
  }

  warn(message: unknown, ...params: unknown[]): void {
    this.logger.warn(text(message), this.fields(params));
  }

  debug(message: unknown, ...params: unknown[]): void {
    this.logger.debug(text(message), this.fields(params));
  }

  verbose(message: unknown, ...params: unknown[]): void {
    this.logger.debug(text(message), this.fields(params));
  }
}
