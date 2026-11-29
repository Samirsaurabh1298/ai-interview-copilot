import crypto from "node:crypto";
import type {
  CodeValidationRequest,
  CodeValidationResponse,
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
  repo?: RunnerJobRepository | undefined;
  runnerClient?: CodeRunnerClient | undefined;
}

export class RunnerExecutionCoordinator {
  private readonly semaphore: BoundedSemaphore;
  private readonly queueTimeoutMs: number;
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

    this.semaphore = new BoundedSemaphore(maxConcurrent, this.queueTimeoutMs);
    this.repo = options?.repo ?? new RunnerJobRepository();
    this.runnerClient =
      options?.runnerClient ??
      new CodeRunnerClient({
        maxConcurrentJobs: maxConcurrent,
        queueTimeoutMs: this.queueTimeoutMs,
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

    const jobId = `rjob_${crypto.randomUUID()}`;

    if (sessionId) {
      if (this.inFlightSessions.has(sessionId)) {
        await this.repo
          .recordRejectedJob({
            id: jobId,
            sessionId,
            orgId,
            payloadHash,
            reason: { error: "RUN_ALREADY_IN_PROGRESS" },
          })
          .catch(() => {});
        throw new RunAlreadyInProgressError();
      }
      this.inFlightSessions.add(sessionId);
    }

    try {
      const enqueueRes = await this.repo.tryEnqueueJob({
        id: jobId,
        sessionId,
        orgId,
        payloadHash,
      });

      if (!enqueueRes.enqueued) {
        await this.repo
          .recordRejectedJob({
            id: `rjob_rej_${crypto.randomUUID()}`,
            sessionId,
            orgId,
            payloadHash,
            reason: { error: "RUN_ALREADY_IN_PROGRESS" },
          })
          .catch(() => {});
        throw new RunAlreadyInProgressError();
      }

      let releaseSlot: () => void;
      try {
        releaseSlot = await this.semaphore.acquire(this.queueTimeoutMs);
      } catch (err: unknown) {
        if (err instanceof RunnerBusyError) {
          await this.repo
            .markRejected(jobId, {
              error: "RUNNER_BUSY",
              testExecutionStatus: "UNAVAILABLE",
              message: err.message,
            })
            .catch(() => {});
        } else {
          await this.repo
            .markFailed(jobId, {
              error: err instanceof Error ? err.message : String(err),
            })
            .catch(() => {});
        }
        throw err;
      }

      try {
        await this.repo.markRunning(jobId).catch(() => {});
        const runner = executeFn ?? ((req: CodeValidationRequest) => this.runnerClient.execute(req));
        const response = await runner(request);
        await this.repo
          .markCompleted(jobId, response as unknown as Record<string, unknown>)
          .catch(() => {});
        return response;
      } catch (err: unknown) {
        if (err instanceof RunnerBusyError) {
          await this.repo
            .markRejected(jobId, {
              error: "RUNNER_BUSY",
              testExecutionStatus: "UNAVAILABLE",
              message: err.message,
            })
            .catch(() => {});
        } else {
          await this.repo
            .markFailed(jobId, {
              error: err instanceof Error ? err.message : String(err),
            })
            .catch(() => {});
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
