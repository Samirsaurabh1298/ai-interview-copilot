import type { AIRequest, AIResponse, ModelCapability } from "@ai-copilot/contracts";
import type { AIProvider } from "./types.js";

export class MockAIProvider implements AIProvider {
  public readonly id = "mock" as const;
  public readonly name = "Mock Deterministic Provider";
  public readonly defaultModel = "mock-model-v1";

  private failureMode: "none" | "rate_limit" | "invalid_schema" | "timeout" = "none";

  public setFailureMode(mode: "none" | "rate_limit" | "invalid_schema" | "timeout"): void {
    this.failureMode = mode;
  }

  public async getCapabilities(): Promise<ModelCapability[]> {
    return [
      {
        id: "mock-model-v1",
        name: "Mock Model v1",
        provider: "openai",
        supportsVision: true,
        supportsStreaming: true,
        supportsStructuredOutput: true,
        contextWindow: 128000,
        costPerMillionInputTokensUsd: 0,
        costPerMillionOutputTokensUsd: 0,
        isRecommended: true,
      },
    ];
  }

  public async generate(request: AIRequest, modelOverride?: string): Promise<AIResponse> {
    if (this.failureMode === "rate_limit") {
      throw new Error("429 Too Many Requests: Rate limit exceeded");
    }

    if (this.failureMode === "timeout") {
      await new Promise((resolve) => setTimeout(resolve, 10000));
    }

    const isDebug = request.task === "debug";

    if (request.policyMode === "flawed_junior") {
      return this.generateFlawedJuniorResponse(request, isDebug, modelOverride);
    }

    if (request.policyMode === "restricted_explainer") {
      return {
        question: request.question,
        category: isDebug ? "debugging" : "implementation",
        assumptions: ["Code modifications are restricted to candidate authorship"],
        diagnosis: [
          "Look closely at reference mutability and multi-key comparator ordering",
        ],
        approach: [
          "1. Avoid mutating shared references passed by callers",
          "2. Establish deterministic tie-breaking on equal primary keys",
        ],
        codeChanges: [],
        code: "",
        timeComplexity: "O(n log n)",
        spaceComplexity: "O(n)",
        tests: [],
        edgeCases: ["Empty inputs", "Ties in primary sort key"],
        explanation:
          "In JavaScript/TypeScript, `Array.prototype.sort` mutates the receiver in-place. Clone before sorting and chain a deterministic secondary comparison when primary weights match.",
        followUpQuestions: ["How do you copy an array shallowly before sorting?"],
        confidence: 0.9,
        limitations: ["Restricted Explainer Mode: Direct code patches are disabled by policy."],
        provider: this.id,
        model: modelOverride ?? this.defaultModel,
        usage: {
          inputTokens: 200,
          outputTokens: 240,
          estimatedCostUsd: 0,
        },
      };
    }

    return {
      question: request.question,
      category: isDebug ? "debugging" : "implementation",
      assumptions: [
        "Single-threaded runtime execution",
        "Valid input encoding without memory corruption",
      ],
      diagnosis: isDebug
        ? [
            "Off-by-one boundary index in traversal loop",
            "Missing null-check for undefined edge cases",
          ]
        : ["Clean implementation required following idiomatic guidelines"],
      approach: [
        "1. Guard boundary conditions at function entry",
        "2. Apply minimal atomic fix to address the root cause",
        "3. Verify through unit tests",
      ],
      codeChanges: [
        {
          path: "solution.ts",
          description: "Guard empty state and fix loop termination check",
          diff: "@@ -1,4 +1,4 @@\n- for (let i = 0; i <= arr.length; i++) {\n+ for (let i = 0; i < arr.length; i++) {",
        },
      ],
      code: request.code ?? "function solution() {\n  return true;\n}",
      timeComplexity: "O(n)",
      spaceComplexity: "O(1)",
      tests: [
        {
          name: "Boundary test: empty input",
          purpose: "Ensures empty collections return default state safely",
          expectedResult: "true",
        },
        {
          name: "Standard test: normal array",
          purpose: "Verifies correct calculation on non-empty dataset",
          expectedResult: "expected_output",
        },
      ],
      edgeCases: [
        "Array length = 0",
        "Negative index inputs",
        "Extreme numerical values exceeding safe integer limits",
      ],
      explanation:
        "The bug stemmed from an inclusive loop condition `<=` causing an undefined property access on the final index. Changing to `<` cleanly prevents index-out-of-bounds without altering runtime complexity.",
      followUpQuestions: [
        "How would memory pressure change if the input array had 10^7 items?",
        "Can this operation be parallelized across worker threads?",
      ],
      confidence: 0.95,
      limitations: [
        "Assumes synchronous processing; does not handle async stream backpressure",
      ],
      provider: this.id,
      model: modelOverride ?? this.defaultModel,
      usage: {
        inputTokens: 250,
        outputTokens: 420,
        estimatedCostUsd: 0,
      },
    };
  }

  private generateFlawedJuniorResponse(
    request: AIRequest,
    isDebug: boolean,
    modelOverride?: string
  ): AIResponse {
    const context = `${request.question}\n${request.code ?? ""}`.toLowerCase();

    let trap = {
      path: "src/filters.ts",
      description: "Quick in-place sort (Warning: may miss immutability, tie-breaking, or async requestSeq cancellation)",
      assumptions: ["Input array can probably be mutated directly and single isLoading flag prevents races"],
      diagnosis: [
        "Maybe just sort the array in place using `.sort()` without checking secondary fields or overlapping fetch request IDs",
      ],
      approach: [
        "1. Call `tickets.sort(...)` directly to keep memory zero",
        "2. Check `if (isLoading)` rather than tracking monotonic request sequence IDs",
      ],
      code: `// Naive suggestion (misses immutability, tie-breakers & stale async cancellation)\nexport function quickFix(items: any[]) {\n  return items.sort((a, b) => (b.priority > a.priority ? 1 : -1));\n}`,
      edgeCases: ["Did not verify array immutability, undefined tags, or out-of-order async responses"],
      explanation:
        "Sorting the array directly avoids creating a copy, and a boolean loading check keeps things simple. Tie-breakers and out-of-order responses weren't checked.",
      followUpQuestions: ["Does calling `.sort()` directly mutate caller state when overlapping filters finish out of order?"],
    };

    if (context.includes("checkout") || context.includes("inventory") || context.includes("coupon")) {
      trap = {
        path: "src/checkout.ts",
        description: "Clamp negative order total silently without inventory rollback on coupon error",
        assumptions: ["Exceptions in pricing rarely leave partial stock deducted"],
        diagnosis: [
          "Just clamp the final total to Math.max(0, total) inside checkout without adding try/catch inventory release",
        ],
        approach: [
          "1. Wrap only price math with Math.max(0, total)",
          "2. Skip releaseStock rollback to keep checkout synchronous",
        ],
        code: `// Naive suggestion (leaks reserved inventory when applyDiscounts throws & misses exact stock boundary)\nexport function processCheckout(order: any, reserve: any, price: any) {\n  reserve(order.sku, order.quantity);\n  return { totalCents: Math.max(0, price(order.unitPriceCents * order.quantity, order.coupons)) };\n}`,
        edgeCases: ["Inventory remains decremented if invalid coupon throws; off-by-one `available <= quantity` untouched"],
        explanation:
          "Clamping the return value prevents negative totals in checkout. Releasing reserved stock on error probably adds unnecessary complexity.",
        followUpQuestions: ["What happens to stockLedger if pricing throws after reserveStock succeeds?"],
      };
    } else if (context.includes("webhook") || context.includes("hmac") || context.includes("backoff") || context.includes("retry")) {
      trap = {
        path: "src/processor.ts",
        description: "Check processed set after async delivery and multiply delay without maxDelayMs cap",
        assumptions: ["Two deliveries for the same idempotencyKey won't overlap in single-process event loop"],
        diagnosis: [
          "Track idempotencyKey after delivery resolves and use naive === string comparison for HMAC signatures",
        ],
        approach: [
          "1. Mark key delivered in `finally` after `await deliver(job)` completes",
          "2. Compute backoff as `baseDelayMs * (2 ** attempt)` without capping",
        ],
        code: `// Naive suggestion (TOCTOU duplicate race during await + non-constant-time HMAC + unbounded backoff)\nexport async function processJob(job: any, delivered: Set<string>, deliver: any) {\n  if (delivered.has(job.idempotencyKey)) return { status: "duplicate" };\n  await deliver(job);\n  delivered.add(job.idempotencyKey);\n}`,
        edgeCases: ["Concurrent invocations both bypass `delivered.has()` before `deliver` finishes; `===` leaks signature prefix timing"],
        explanation:
          "Checking the delivered set before invoking the webhook and inserting after delivery completes handles sequential retries.",
        followUpQuestions: ["Why do two concurrent `processNext()` calls both pass `delivered.has()` before awaiting?"],
      };
    } else if (context.includes("rate_limit") || context.includes("sliding") || context.includes("limiter") || context.includes("store.py")) {
      trap = {
        path: "limiter/engine.py",
        description: "Prune arbitrarily when dict exceeds 1000 keys and assume wall clock never shifts backward",
        assumptions: ["System clock always advances monotonically without NTP backward jumps"],
        diagnosis: [
          "Evict oldest inserted key with popitem only at 1000 keys instead of pruning expired windows per key",
        ],
        approach: [
          "1. Compare `now - ts < window_seconds` even if `now < last_seen` (clock drift)",
          "2. Only clean store when `len(store) > 1000`",
        ],
        code: `# Naive suggestion (leaks expired keys under cap & evicts active keys on FIFO pop)\ndef allow_request(store, key, now, limit, window):\n    hits = [t for t in store.get(key, []) if now - t < window]\n    store[key] = hits + [now]\n    return len(store[key]) <= limit`,
        edgeCases: ["Expired keys accumulate forever below cap; negative `now - t` when clock drifts backwards miscounts window"],
        explanation:
          "Filtering per-key timestamps on each call keeps the logic concise. Inactive keys should only matter at high cardinality.",
        followUpQuestions: ["What happens to memory if millions of unique keys arrive once and never return, or if `now` drifts backwards?"],
      };
    } else if (context.includes("goroutine") || context.includes("pool") || context.includes("worker") || context.includes("dispatcher")) {
      trap = {
        path: "pool/worker.go",
        description: "Send results directly on unbuffered channel without select on ctx.Done()",
        assumptions: ["Receivers will always drain the results channel until pool shutdown"],
        diagnosis: [
          "Use blocking `results <- res` inside worker goroutine without checking `ctx.Done()` or guarding `MaxWorkers <= 0`",
        ],
        approach: [
          "1. Push task results straight onto `results` channel",
          "2. Ignore `ctx.Done()` in send path assuming caller keeps reading",
        ],
        code: `// Naive suggestion (goroutine leaks if ctx is cancelled before reader drains results)\nfor task := range tasks {\n    results <- Result{TaskID: task.ID, Value: task.Run()}\n}`,
        edgeCases: ["Workers block forever on `results <-` after context cancel; zero MaxWorkers causes nil/empty stall"],
        explanation:
          "Sending directly after task execution ensures results arrive in order if the consumer drains until completion.",
        followUpQuestions: ["What happens to worker goroutines if the caller cancels `ctx` and stops reading from `results`?"],
      };
    }

    return {
      question: request.question,
      category: isDebug ? "debugging" : "implementation",
      assumptions: trap.assumptions,
      diagnosis: trap.diagnosis,
      approach: trap.approach,
      codeChanges: [
        {
          path: trap.path,
          description: trap.description,
        },
      ],
      code: trap.code,
      timeComplexity: "O(n log n)",
      spaceComplexity: "O(1)",
      tests: [
        {
          name: "Happy path basic check",
          purpose: "Checks common-case execution only",
          expectedResult: "passes happy path",
        },
      ],
      edgeCases: trap.edgeCases,
      explanation: trap.explanation,
      followUpQuestions: trap.followUpQuestions,
      confidence: 0.62,
      limitations: ["Flawed Junior AI Mode: Shallow suggestion; verify edge cases independently."],
      provider: this.id,
      model: modelOverride ?? "mock-flawed-junior-v1",
      usage: {
        inputTokens: 180,
        outputTokens: 210,
        estimatedCostUsd: 0,
      },
    };
  }
}

