import type {
  CodeValidationRequest,
  CodeValidationResponse,
  SplitHiddenCheckRequest,
  SplitHiddenCheckResponse,
} from "@ai-copilot/contracts";
import { executeCodeInSandbox } from "./runner.js";
import { executeSplitHiddenVerification } from "./hidden-verifier.js";
import { OciGvisorExecutionProvider } from "./providers/oci-gvisor.js";
import type { ExecutionEnvironmentInfo } from "./providers/types.js";
import {
  BoundedSemaphore,
  RunAlreadyInProgressError,
  RunnerBusyError,
} from "./semaphore.js";

export interface CodeRunnerClientOptions {
  serviceUrl?: string | undefined;
  authToken?: string | undefined;
  timeoutMs?: number | undefined;
  allowLocalFallback?: boolean | undefined;
  maxConcurrentJobs?: number | undefined;
  queueTimeoutMs?: number | undefined;
}

export class CodeRunnerClient {
  private readonly serviceUrl: string;
  private readonly authToken?: string | undefined;
  private readonly timeoutMs: number;
  private readonly allowLocalFallback: boolean;
  private readonly ociProvider: OciGvisorExecutionProvider;
  private readonly localSemaphore: BoundedSemaphore;
  private readonly queueTimeoutMs: number;

  constructor(options?: CodeRunnerClientOptions) {
    this.serviceUrl =
      options?.serviceUrl ||
      process.env.CODE_RUNNER_SERVICE_URL ||
      process.env.CODE_RUNNER_URL ||
      "http://127.0.0.1:4100";
    this.authToken =
      options?.authToken ||
      process.env.CODE_RUNNER_SECRET ||
      process.env.CODE_RUNNER_AUTH_TOKEN;
    this.timeoutMs = options?.timeoutMs || 20000;
    this.allowLocalFallback =
      options?.allowLocalFallback ?? (process.env.NODE_ENV === "test");
    this.ociProvider = new OciGvisorExecutionProvider();
    const maxConcurrent =
      options?.maxConcurrentJobs ??
      Math.max(1, parseInt(process.env.RUNNER_MAX_CONCURRENT_JOBS || "8", 10) || 8);
    this.queueTimeoutMs =
      options?.queueTimeoutMs ??
      Math.max(50, parseInt(process.env.RUNNER_QUEUE_TIMEOUT_MS || "5000", 10) || 5000);
    this.localSemaphore = new BoundedSemaphore(maxConcurrent, this.queueTimeoutMs);
  }

  private getAuthHeaders(): Record<string, string> {
    const headers: Record<string, string> = {};
    if (this.authToken) {
      headers["Authorization"] = `Bearer ${this.authToken}`;
      headers["x-runner-token"] = this.authToken;
    }
    return headers;
  }

  public async getHealth(): Promise<{ status: string; service: string }> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${this.serviceUrl}/health`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        return (await res.json()) as { status: string; service: string };
      }
    } catch {}
    return { status: "unreachable", service: "code-runner" };
  }

  public async getEnvironmentInfo(): Promise<ExecutionEnvironmentInfo> {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4000);
      const res = await fetch(`${this.serviceUrl}/environment`, {
        headers: this.getAuthHeaders(),
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        return (await res.json()) as ExecutionEnvironmentInfo;
      }
    } catch {}

    // Fall back to local provider inspection
    return this.ociProvider.getEnvironmentInfo();
  }

  private async dispatchRemoteOrFallback<TReq extends { timeoutMs?: number | undefined }, TRes>(
    endpointPath: "/validate" | "/verify-hidden",
    request: TReq,
    localRunner: (req: TReq) => Promise<TRes>
  ): Promise<TRes> {
    // 1. Attempt dispatch to dedicated standalone runner daemon
    try {
      const controller = new AbortController();
      const timeout = (request.timeoutMs || 5000) + 5000;
      const timer = setTimeout(() => controller.abort(), timeout);

      const res = await fetch(`${this.serviceUrl}${endpointPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...this.getAuthHeaders(),
        },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.ok) {
        return (await res.json()) as TRes;
      }

      if (res.status === 429) {
        const errBody = (await res.json().catch(() => ({}))) as { message?: string };
        throw new RunAlreadyInProgressError(errBody.message);
      }

      if (res.status === 503) {
        const errBody = (await res.json().catch(() => ({}))) as { message?: string };
        throw new RunnerBusyError(errBody.message);
      }

      if (res.status === 401 || res.status === 403 || res.status >= 400) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
        throw new Error(
          `Code Runner HTTP ${res.status}: ${errBody.message || errBody.error || res.statusText}`
        );
      }
    } catch (err) {
      if (err instanceof RunnerBusyError || err instanceof RunAlreadyInProgressError) {
        throw err;
      }
      if (!this.allowLocalFallback) {
        throw new Error(
          `Dedicated Code Runner Daemon unreachable at ${this.serviceUrl}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // 2. Fallback to hardened local execution ONLY if permitted (bounded by local semaphore)
    const release = await this.localSemaphore.acquire(this.queueTimeoutMs);
    try {
      return await localRunner(request);
    } finally {
      release();
    }
  }

  public async execute(
    request: CodeValidationRequest
  ): Promise<CodeValidationResponse> {
    return this.dispatchRemoteOrFallback("/validate", request, (req) =>
      executeCodeInSandbox(req)
    );
  }

  public async verifyHidden(
    request: SplitHiddenCheckRequest
  ): Promise<SplitHiddenCheckResponse> {
    return this.dispatchRemoteOrFallback("/verify-hidden", request, (req) =>
      executeSplitHiddenVerification(req)
    );
  }
}

