import crypto from "node:crypto";
import type {
  CodeValidationRequest,
  CodeValidationResponse,
  SplitHiddenCheckRequest,
  SplitHiddenCheckResponse,
} from "@ai-copilot/contracts";
import {
  BoundedSemaphore,
  CodeRunnerClient,
  RunAlreadyInProgressError,
  RunnerBusyError,
} from "@ai-copilot/code-runner";
import { RunnerJobRepository } from "../repositories/runner-job.repo.js";

export { RunAlreadyInProgressError, RunnerBusyError };

export interface RunnerCoordinatorOptions {
  maxConcurrentJobs?: number | undefined;
  queueTimeoutMs?: number | undefined;
  staleJobTtlMs?: number | undefined;
  allowLocalFallback?: boolean | undefined;
  repo?: RunnerJobRepository | undefined;
  runnerClient?: CodeRunnerClient | undefined;
}

export class RunnerExecutionCoordinator {
  private readonly semaphore: BoundedSemaphore;
  private readonly queueTimeoutMs: number;
  private readonly staleJobTtlMs: number;
  private readonly repo: RunnerJobRepository;
  private readonly runnerClient: CodeRunnerClient;
  private readonly inFlightSessions = new Set<string>();

  constructor(options?: RunnerCoordinatorOptions) {
    const maxConcurrent =
      options?.maxConcurrentJobs ??
      Math.max(1, parseInt(process.env.RUNNER_MAX_CONCURRENT_JOBS || "8", 10) || 8);
    this.queueTimeoutMs =
      options?.queueTimeoutMs ??
      Math.max(50, parseInt(process.env.RUNNER_QUEUE_TIMEOUT_MS || "5000", 10) || 5000);
    this.staleJobTtlMs =
      options?.staleJobTtlMs ??
      Math.max(30000, this.queueTimeoutMs + 25000);

    this.semaphore = new BoundedSemaphore(maxConcurrent, this.queueTimeoutMs);
    this.repo = options?.repo ?? new RunnerJobRepository();
    this.runnerClient =
      options?.runnerClient ??
      new CodeRunnerClient({
        maxConcurrentJobs: maxConcurrent,
        queueTimeoutMs: this.queueTimeoutMs,
        allowLocalFallback: options?.allowLocalFallback ?? (process.env.NODE_ENV === "test"),
      });
  }

  public getActiveCount(): number {
    return this.semaphore.getActiveCount();
  }

  public getCapacity(): number {
    return this.semaphore.getCapacity();
  }

  public getJobRepo(): RunnerJobRepository {
    return this.repo;
  }

  public async reclaimStaleJobs(sessionId?: string): Promise<number> {
    return this.repo.reclaimStaleActiveJobs(sessionId, this.staleJobTtlMs);
  }

  private async persistWithRetry(fn: () => Promise<void>, label: string): Promise<void> {
    try {
      await fn();
    } catch (firstErr) {
      try {
        await new Promise((r) => setTimeout(r, 25));
        await fn();
      } catch (retryErr) {
        console.error(`[RunnerExecutionCoordinator] Failed to persist ${label}:`, retryErr ?? firstErr);
      }
    }
  }

  public async executeValidation(params: {
    request: CodeValidationRequest;
    sessionId?: string | undefined;
    orgId?: string | undefined;
    executeFn?: ((req: CodeValidationRequest) => Promise<CodeValidationResponse>) | undefined;
  }): Promise<CodeValidationResponse> {
    const { request, sessionId, orgId, executeFn } = params;
    const payloadHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          language: request.language,
          code: request.code,
          files: request.files ?? null,
          entryTestFile: request.entryTestFile ?? null,
          testCode: request.testCode,
        })
      )
      .digest("hex");

    const runner = executeFn ?? ((req: CodeValidationRequest) => this.runnerClient.execute(req));
    return this.executeCoordinated({
      payloadHash,
      sessionId,
      orgId,
      run: () => runner(request),
    });
  }

  public async executeHiddenVerification(params: {
    request: SplitHiddenCheckRequest;
    sessionId?: string | undefined;
    orgId?: string | undefined;
    verifyFn?: ((req: SplitHiddenCheckRequest) => Promise<SplitHiddenCheckResponse>) | undefined;
  }): Promise<SplitHiddenCheckResponse> {
    const { request, sessionId, orgId, verifyFn } = params;
    const payloadHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          kind: "verify-hidden",
          language: request.language,
          files: request.files,
          probeEntryFile: request.probeEntryFile ?? null,
        })
      )
      .digest("hex");

    const verifier = verifyFn ?? ((req: SplitHiddenCheckRequest) => this.runnerClient.verifyHidden(req));
    return this.executeCoordinated({
      payloadHash,
      sessionId,
      orgId,
      run: () => verifier(request),
    });
  }

  private async executeCoordinated<TRes>(params: {
    payloadHash: string;
    sessionId?: string | undefined;
    orgId?: string | undefined;
    run: () => Promise<TRes>;
  }): Promise<TRes> {
    const { payloadHash, sessionId, orgId, run } = params;
    const jobId = `rjob_${crypto.randomUUID()}`;

    if (sessionId) {
      if (this.inFlightSessions.has(sessionId)) {
        await this.persistWithRetry(
          () =>
            this.repo.recordRejectedJob({
              id: jobId,
              sessionId,
              orgId,
              payloadHash,
              reason: { error: "RUN_ALREADY_IN_PROGRESS" },
            }),
          "rejected duplicate job"
        );
        throw new RunAlreadyInProgressError();
      }
      this.inFlightSessions.add(sessionId);
    }

    try {
      let enqueueRes = await this.repo.tryEnqueueJob({
        id: jobId,
        sessionId,
        orgId,
        payloadHash,
      });

      if (!enqueueRes.enqueued && sessionId) {
        // Attempt stale lock recovery in case an earlier pod crashed mid-run
        const reclaimed = await this.repo
          .reclaimStaleActiveJobs(sessionId, this.staleJobTtlMs)
          .catch(() => 0);
        if (reclaimed > 0) {
          enqueueRes = await this.repo.tryEnqueueJob({
            id: jobId,
            sessionId,
            orgId,
            payloadHash,
          });
        }
      }

      if (!enqueueRes.enqueued) {
        await this.persistWithRetry(
          () =>
            this.repo.recordRejectedJob({
              id: `rjob_rej_${crypto.randomUUID()}`,
              sessionId,
              orgId,
              payloadHash,
              reason: { error: "RUN_ALREADY_IN_PROGRESS" },
            }),
          "rejected concurrent DB job"
        );
        throw new RunAlreadyInProgressError();
      }

      let releaseSlot: () => void;
      try {
        releaseSlot = await this.semaphore.acquire(this.queueTimeoutMs);
      } catch (err: unknown) {
        if (err instanceof RunnerBusyError) {
          await this.persistWithRetry(
            () =>
              this.repo.markRejected(jobId, {
                error: "RUNNER_BUSY",
                testExecutionStatus: "UNAVAILABLE",
                message: err.message,
              }),
            "markRejected RUNNER_BUSY"
          );
        } else {
          await this.persistWithRetry(
            () =>
              this.repo.markFailed(jobId, {
                error: err instanceof Error ? err.message : String(err),
              }),
            "markFailed acquire"
          );
        }
        throw err;
      }

      try {
        await this.persistWithRetry(() => this.repo.markRunning(jobId), "markRunning");
        const response = await run();
        await this.persistWithRetry(
          () => this.repo.markCompleted(jobId, response as unknown as Record<string, unknown>),
          "markCompleted"
        );
        return response;
      } catch (err: unknown) {
        if (err instanceof RunnerBusyError) {
          await this.persistWithRetry(
            () =>
              this.repo.markRejected(jobId, {
                error: "RUNNER_BUSY",
                testExecutionStatus: "UNAVAILABLE",
                message: err.message,
              }),
            "markRejected remote RUNNER_BUSY"
          );
        } else {
          await this.persistWithRetry(
            () =>
              this.repo.markFailed(jobId, {
                error: err instanceof Error ? err.message : String(err),
              }),
            "markFailed execution"
          );
        }
        throw err;
      } finally {
        releaseSlot();
      }
    } finally {
      if (sessionId) {
        this.inFlightSessions.delete(sessionId);
      }
    }
  }
}
