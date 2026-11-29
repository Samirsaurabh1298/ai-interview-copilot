export class RunnerBusyError extends Error {
  public readonly code = "RUNNER_BUSY" as const;
  public readonly statusCode = 503 as const;

  constructor(message = "Code runner capacity saturated; please retry shortly.") {
    super(message);
    this.name = "RunnerBusyError";
    Object.setPrototypeOf(this, RunnerBusyError.prototype);
  }
}

export class RunAlreadyInProgressError extends Error {
  public readonly code = "RUN_ALREADY_IN_PROGRESS" as const;
  public readonly statusCode = 429 as const;

  constructor(
    message = "A test run is already in progress for this session. Wait for it to finish before starting another."
  ) {
    super(message);
    this.name = "RunAlreadyInProgressError";
    Object.setPrototypeOf(this, RunAlreadyInProgressError.prototype);
  }
}

/**
 * Bounded async concurrency semaphore with FIFO queueing and clean timeout backpressure.
 */
export class BoundedSemaphore {
  private active = 0;
  private waiters: Array<{
    resolve: () => void;
    reject: (err: Error) => void;
    timer: NodeJS.Timeout;
  }> = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly defaultQueueTimeoutMs: number = 5000
  ) {
    if (!Number.isFinite(maxConcurrent) || maxConcurrent < 1) {
      throw new Error(`BoundedSemaphore requires maxConcurrent >= 1 (received ${maxConcurrent})`);
    }
  }

  public getActiveCount(): number {
    return this.active;
  }

  public getQueuedCount(): number {
    return this.waiters.length;
  }

  public getCapacity(): number {
    return this.maxConcurrent;
  }

  public async acquire(timeoutMs: number = this.defaultQueueTimeoutMs): Promise<() => void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return this.createReleaseFn();
    }

    await new Promise<void>((resolve, reject) => {
      const waiter = {
        resolve: () => {
          resolve();
        },
        reject: (err: Error) => {
          reject(err);
        },
        timer: setTimeout(() => {
          const idx = this.waiters.indexOf(waiter);
          if (idx >= 0) {
            this.waiters.splice(idx, 1);
          }
          reject(
            new RunnerBusyError(
              `Code runner saturated (${this.active}/${this.maxConcurrent} jobs running); queued request timed out after ${timeoutMs}ms.`
            )
          );
        }, timeoutMs),
      };

      this.waiters.push(waiter);
    });

    return this.createReleaseFn();
  }

  private createReleaseFn(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;

      const next = this.waiters.shift();
      if (next) {
        clearTimeout(next.timer);
        // Transfer active slot directly to next queued waiter
        next.resolve();
      } else {
        this.active = Math.max(0, this.active - 1);
      }
    };
  }
}
