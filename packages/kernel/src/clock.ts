/** Injected so business rules never read the system clock directly (testable, replayable). */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export class ManualClock implements Clock {
  private current: number;

  constructor(start: Date | string | number = 0) {
    this.current = new Date(start).getTime();
  }

  now(): Date {
    return new Date(this.current);
  }

  set(value: Date | string | number): void {
    this.current = new Date(value).getTime();
  }

  advance(milliseconds: number): void {
    this.current += milliseconds;
  }
}
