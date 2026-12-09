import { desc, eq } from "drizzle-orm";
import type {
  DefensePrompt,
  GenerateDefensePromptsRequest,
  GenerateDefensePromptsResponse,
  SessionEvent,
} from "@ai-copilot/contracts";
import {
  buildDefensePromptGenerationInput,
  parseLlmDefensePrompts,
  type AIOrchestrationService,
  type DefenseFileDiffInput,
  type DefensePatchDecisionInput,
} from "@ai-copilot/ai-core";
import { getDb } from "../db/connection.js";
import { sessionAutosaveMutations } from "../db/schema.js";
import type { AppConfig } from "../config.js";
import {
  SessionInvalidStateError,
  type AssessmentSessionService,
} from "./session.js";
import type { AssessmentTemplateService } from "./template.js";
import type { SessionEventsService } from "./session-events.js";
import type { AssessmentVersioningService } from "./versioning.js";

function toStringRecord(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string") {
      out[k] = v;
    }
  }
  return out;
}

function computeFileDiffDetails(
  filePath: string,
  starterContent: string,
  currentContent: string
): DefenseFileDiffInput {
  const starterLines = starterContent.replace(/\r\n/g, "\n").split("\n");
  const currentLines = currentContent.replace(/\r\n/g, "\n").split("\n");
  const starterSet = new Set(starterLines);
  const currentSet = new Set(currentLines);

  const removed = starterLines.filter((l) => !currentSet.has(l) && l.trim().length > 0);
  const added = currentLines.filter((l) => !starterSet.has(l) && l.trim().length > 0);

  const hunkLines: string[] = [];
  for (const line of removed.slice(0, 6)) {
    hunkLines.push(`- ${line}`);
  }
  for (const line of added.slice(0, 10)) {
    hunkLines.push(`+ ${line}`);
  }

  const diffSnippet =
    hunkLines.length > 0
      ? hunkLines.join("\n")
      : currentLines.slice(0, 12).join("\n");

  return {
    filePath,
    diffSnippet: diffSnippet.slice(0, 600),
    addedLines: added.length,
    removedLines: removed.length,
  };
}

function extractPrimarySymbol(snippetOrCode: string): string | undefined {
  const match = snippetOrCode.match(
    /(?:export\s+)?(?:async\s+)?(?:function|class|const|def)\s+([A-Za-z_][A-Za-z0-9_]*)/
  );
  return match?.[1];
}

function detectEdgeCaseFocus(filePath: string, code: string): {
  label: string;
  question: string;
  snippet: string;
} {
  const lower = code.toLowerCase();
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  const relevantLine =
    lines.find((l) => /sort|filter|null|undefined|length|async|await|throw|catch|lock|map/.test(l)) ??
    lines.slice(0, 6).join("\n");

  if (lower.includes(".sort(") && !lower.includes("[...") && !lower.includes(".slice(")) {
    return {
      label: "in-place array mutation & tie-breaking",
      snippet: relevantLine.trim().slice(0, 320),
      question: `In ${filePath}, how does your comparator and ordering handle empty arrays, duplicate keys, or callers passing frozen/immutable input arrays?`,
    };
  }
  if (lower.includes(".sort(")) {
    return {
      label: "comparator stability & tie-breaking",
      snippet: relevantLine.trim().slice(0, 320),
      question: `In ${filePath}, what happens when two elements have equal sort keys or missing optional fields?`,
    };
  }
  if (lower.includes("async") || lower.includes("await") || lower.includes("promise")) {
    return {
      label: "concurrency & partial failure handling",
      snippet: relevantLine.trim().slice(0, 320),
      question: `In ${filePath}, how does your implementation behave under concurrent execution or rejected promises without leaving stale state?`,
    };
  }
  return {
    label: "boundary inputs & invalid states",
    snippet: (lines.find((l) => l.trim().length > 0) ?? code).trim().slice(0, 320),
    question: `For ${filePath}, what boundary inputs (empty collections, nullish values, or malformed payloads) could stress your changes, and how does your implementation guard against them?`,
  };
}

export class DefensePromptsService {
  private cachedPromptsBySession = new Map<string, DefensePrompt[]>();
  private versioningService?: AssessmentVersioningService;

  constructor(
    private readonly sessionService: AssessmentSessionService,
    private readonly templateService: AssessmentTemplateService,
    private readonly eventsService: SessionEventsService,
    private readonly orchestrator?: AIOrchestrationService,
    private readonly config?: AppConfig,
    private readonly llmTimeoutMs: number = 4000
  ) {}

  public setVersioningService(service: AssessmentVersioningService): void {
    this.versioningService = service;
  }

  public getCachedPrompts(sessionId: string): DefensePrompt[] | undefined {
    return this.cachedPromptsBySession.get(sessionId);
  }

  public async generateDefensePrompts(
    sessionId: string,
    req: GenerateDefensePromptsRequest = {}
  ): Promise<GenerateDefensePromptsResponse> {
    const session = this.sessionService.getSession(sessionId);

    if (session.status === "SUBMITTED" || session.status === "TERMINATED") {
      throw new SessionInvalidStateError(
        `Cannot generate defense prompts because session '${sessionId}' is already ${session.status}.`
      );
    }

    const template = this.versioningService
      ? this.versioningService.getSnapshotForSession(session, this.templateService).snapshot
      : this.templateService.getTemplateById(
          session.organizationId,
          session.templateId
        );
    const primaryFilePath = this.resolvePrimaryFilePath(
      template,
      session.workspaceSnapshot?.files,
      req.multiFileChanges
    );
    const starterFiles = this.resolveStarterFiles(template, primaryFilePath);

    // 1. Reconstruct latest workspace files from DB session_autosave_mutations + session snapshot + request overrides
    const workspaceFiles = await this.loadLatestWorkspaceFiles(
      sessionId,
      session.workspaceSnapshot,
      starterFiles,
      primaryFilePath,
      req
    );

    // 2. Compute per-file diffs relative to starter files
    const candidateFiles = Array.from(
      new Set([...Object.keys(starterFiles), ...Object.keys(workspaceFiles)])
    );
    const fileDiffs: DefenseFileDiffInput[] = [];

    for (const filePath of candidateFiles) {
      const before = starterFiles[filePath] ?? "";
      const after = workspaceFiles[filePath];
      if (after === undefined || before === after) continue;
      fileDiffs.push(computeFileDiffDetails(filePath, before, after));
    }

    if (fileDiffs.length === 0 && Object.keys(workspaceFiles).length > 0) {
      const fallbackFile =
        workspaceFiles[primaryFilePath] !== undefined
          ? primaryFilePath
          : Object.keys(workspaceFiles)[0]!;
      const body = workspaceFiles[fallbackFile] ?? "";
      fileDiffs.push({
        filePath: fallbackFile,
        diffSnippet: body.slice(0, 600),
        addedLines: body.split("\n").length,
        removedLines: 0,
      });
    }

    // Sort biggest diff first so questions target substantive code modifications
    fileDiffs.sort(
      (a, b) => b.addedLines + b.removedLines - (a.addedLines + a.removedLines)
    );

    // 3. Collect accepted and rejected AI patches from session_events
    let events = this.eventsService.getEvents(sessionId);
    if (events.length === 0) {
      await this.eventsService.loadFromDatabase(sessionId);
      events = this.eventsService.getEvents(sessionId);
    }
    const patchDecisions = this.extractPatchDecisions(events, workspaceFiles, primaryFilePath);

    // 4. Deterministic diff-parsing baseline (always ready in < 5ms)
    const fallbackPrompts = this.buildDeterministicPrompts(
      fileDiffs,
      patchDecisions,
      workspaceFiles,
      primaryFilePath
    );

    // 5. Optional live LLM generation with 4s timeout + zero candidate budget deduction (AD #4 company overhead)
    const llmPrompts = await this.tryGenerateWithLlm(
      fileDiffs,
      patchDecisions,
      fallbackPrompts
    );

    const finalPrompts = llmPrompts ?? fallbackPrompts;
    const generatedBy = llmPrompts ? "llm" : "deterministic_heuristic";

    this.cachedPromptsBySession.set(sessionId, finalPrompts);

    return {
      sessionId,
      prompts: finalPrompts,
      generatedBy,
    };
  }

  private async tryGenerateWithLlm(
    fileDiffs: DefenseFileDiffInput[],
    patchDecisions: DefensePatchDecisionInput[],
    fallbackPrompts: DefensePrompt[]
  ): Promise<DefensePrompt[] | null> {
    if (!this.orchestrator) return null;

    const configuredProvider = this.config?.DEFAULT_AI_PROVIDER;
    if (!configuredProvider || configuredProvider === "mock") {
      return null;
    }

    // Verify requested provider exists in orchestrator before awaiting
    try {
      this.orchestrator.getProvider(configuredProvider);
    } catch {
      return null;
    }

    const { systemPrompt, userPrompt } = buildDefensePromptGenerationInput({
      fileDiffs,
      patchDecisions,
    });

    const fallbackSnippetByFile = new Map<string, string>();
    for (const d of fileDiffs) {
      fallbackSnippetByFile.set(d.filePath, d.diffSnippet);
    }
    const defaultAnchorFile =
      fallbackPrompts[0]?.anchorFile ?? fileDiffs[0]?.filePath ?? "solution.ts";

    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      const llmCall = this.orchestrator.generateAnswer(
        {
          task: "review",
          question: `${systemPrompt}\n\n${userPrompt}`,
          policyMode: "full_copilot",
          maxCompletionTokens: 700,
          reasoningEffort: "low",
        },
        {
          providerId: configuredProvider,
          maxCompletionTokens: 700,
          reasoningEffort: "low",
        }
      );

      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error(`Defense prompt LLM generation exceeded ${this.llmTimeoutMs}ms timeout`));
        }, this.llmTimeoutMs);
      });

      const response = await Promise.race([llmCall, timeoutPromise]);
      const rawText = [response.explanation, response.code]
        .filter((s): s is string => typeof s === "string" && s.trim().length > 0)
        .join("\n");

      return parseLlmDefensePrompts(
        rawText,
        fallbackSnippetByFile,
        defaultAnchorFile
      );
    } catch (err) {
      console.warn(
        "[DefensePromptsService] Falling back to deterministic diff heuristics:",
        err instanceof Error ? err.message : String(err)
      );
      return null;
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  private buildDeterministicPrompts(
    fileDiffs: DefenseFileDiffInput[],
    patchDecisions: DefensePatchDecisionInput[],
    workspaceFiles: Record<string, string>,
    primaryFilePath: string
  ): DefensePrompt[] {
    const prompts: DefensePrompt[] = [];

    const topDiff = fileDiffs[0];
    if (topDiff) {
      const symbol = extractPrimarySymbol(
        workspaceFiles[topDiff.filePath] ?? topDiff.diffSnippet
      );
      const symbolClause = symbol ? ` (around \`${symbol}\`)` : "";
      prompts.push({
        id: "def_modified_primary",
        category: "modified_file",
        anchorFile: topDiff.filePath,
        anchorSnippet: topDiff.diffSnippet,
        question: `In ${topDiff.filePath}${symbolClause}, you changed +${topDiff.addedLines}/-${topDiff.removedLines} lines. What specific defect or invariant did this edit resolve, and what regression would occur if the previous logic remained?`,
        generatedBy: "deterministic_heuristic",
      });
    } else {
      prompts.push({
        id: "def_modified_primary",
        category: "modified_file",
        anchorFile: primaryFilePath,
        anchorSnippet: workspaceFiles[primaryFilePath]?.slice(0, 320) ?? "",
        question: `Walk through the core control flow in ${primaryFilePath} and explain how you verified correctness against the requirements.`,
        generatedBy: "deterministic_heuristic",
      });
    }

    const acceptedPatch = patchDecisions.find((p) => p.decision === "accepted");
    const rejectedPatch = patchDecisions.find((p) => p.decision === "rejected");

    if (acceptedPatch) {
      const policyContext =
        acceptedPatch.policyMode === "flawed_junior"
          ? " under the Flawed Junior AI policy"
          : "";
      prompts.push({
        id: "def_ai_accepted_patch",
        category: "ai_accepted_patch",
        anchorFile: acceptedPatch.targetFile,
        anchorSnippet: acceptedPatch.patchSnippet.slice(0, 500),
        question: `You accepted an AI-proposed change on ${acceptedPatch.targetFile}${policyContext}. Which assumptions or failure modes in that patch did you verify or adjust before keeping it?`,
        generatedBy: "deterministic_heuristic",
      });
    }

    if (rejectedPatch && prompts.length < 3) {
      prompts.push({
        id: "def_ai_rejected_patch",
        category: "ai_rejected_patch",
        anchorFile: rejectedPatch.targetFile,
        anchorSnippet: rejectedPatch.patchSnippet.slice(0, 500),
        question: `You rejected an AI-proposed change targeting ${rejectedPatch.targetFile}. What defect, API mismatch, or unsafe assumption led you to discard it?`,
        generatedBy: "deterministic_heuristic",
      });
    }

    if (prompts.length < 3) {
      const secondFileDiff = fileDiffs[1];
      if (secondFileDiff) {
        prompts.push({
          id: "def_modified_secondary",
          category: "modified_file",
          anchorFile: secondFileDiff.filePath,
          anchorSnippet: secondFileDiff.diffSnippet,
          question: `How do your updates in ${secondFileDiff.filePath} interact with ${topDiff?.filePath ?? primaryFilePath} across module boundaries?`,
          generatedBy: "deterministic_heuristic",
        });
      }
    }

    if (prompts.length < 3) {
      const targetFile = topDiff?.filePath ?? primaryFilePath;
      const codeForEdge = workspaceFiles[targetFile] ?? topDiff?.diffSnippet ?? "";
      const edge = detectEdgeCaseFocus(targetFile, codeForEdge);
      prompts.push({
        id: "def_edge_case",
        category: "edge_case",
        anchorFile: targetFile,
        anchorSnippet: edge.snippet,
        question: edge.question,
        generatedBy: "deterministic_heuristic",
      });
    }

    return prompts.slice(0, 3);
  }

  private async loadLatestWorkspaceFiles(
    sessionId: string,
    sessionSnapshot: {
      currentCode: string;
      files?: Record<string, string> | undefined;
    },
    starterFiles: Record<string, string>,
    primaryFilePath: string,
    req: GenerateDefensePromptsRequest
  ): Promise<Record<string, string>> {
    const merged: Record<string, string> = { ...starterFiles };

    // Read latest committed snapshot from session_autosave_mutations if present
    try {
      const db = await getDb();
      const rows = await db
        .select({
          committedSnapshot: sessionAutosaveMutations.committedSnapshot,
        })
        .from(sessionAutosaveMutations)
        .where(eq(sessionAutosaveMutations.sessionId, sessionId))
        .orderBy(desc(sessionAutosaveMutations.serverRevision))
        .limit(1);

      const snapshotObj = rows[0]?.committedSnapshot as
        | { currentCode?: unknown; files?: unknown }
        | undefined;
      if (snapshotObj) {
        const snapFiles = toStringRecord(snapshotObj.files);
        Object.assign(merged, snapFiles);
        if (typeof snapshotObj.currentCode === "string" && snapshotObj.currentCode.length > 0) {
          if (Object.keys(snapFiles).length === 0 || !snapFiles[primaryFilePath]) {
            merged[primaryFilePath] = snapshotObj.currentCode;
          }
        }
      }
    } catch {
      // Fallback to in-memory session snapshot below
    }

    // Layer in in-memory session workspaceSnapshot
    const memFiles = toStringRecord(sessionSnapshot.files);
    Object.assign(merged, memFiles);
    if (
      sessionSnapshot.currentCode &&
      (Object.keys(memFiles).length === 0 || !memFiles[primaryFilePath])
    ) {
      merged[primaryFilePath] = sessionSnapshot.currentCode;
    }

    // Layer any unsaved client edits passed in POST /defense-prompts
    const reqFiles = toStringRecord(req.multiFileChanges);
    if (Object.keys(reqFiles).length > 0) {
      Object.assign(merged, reqFiles);
    }
    if (typeof req.currentCode === "string" && req.currentCode.length > 0) {
      merged[primaryFilePath] = req.currentCode;
    }

    return merged;
  }

  private extractPatchDecisions(
    events: SessionEvent[],
    workspaceFiles: Record<string, string>,
    primaryFilePath: string
  ): DefensePatchDecisionInput[] {
    const sorted = [...events].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
    const decisions: DefensePatchDecisionInput[] = [];
    let lastProposed: {
      targetFile: string;
      patchSnippet: string;
      policyMode?: string;
    } | undefined;

    for (const evt of sorted) {
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      if (evt.type === "ai_patch_proposed") {
        const targetFile =
          typeof payload.targetFile === "string"
            ? payload.targetFile
            : typeof payload.filePath === "string"
              ? payload.filePath
              : primaryFilePath;
        const patchSnippet =
          typeof payload.patchCode === "string"
            ? payload.patchCode
            : typeof payload.code === "string"
              ? payload.code
              : typeof payload.responseSummary === "string"
                ? payload.responseSummary
                : "";
        lastProposed = {
          targetFile,
          patchSnippet,
          ...(typeof payload.policyMode === "string"
            ? { policyMode: payload.policyMode }
            : {}),
        };
      } else if (evt.type === "ai_patch_decision") {
        const decision = payload.decision === "rejected" ? "rejected" : "accepted";
        const targetFile =
          typeof payload.targetFile === "string"
            ? payload.targetFile
            : typeof payload.filePath === "string"
              ? payload.filePath
              : lastProposed?.targetFile ?? primaryFilePath;
        const patchSnippet =
          typeof payload.patchCode === "string"
            ? payload.patchCode
            : typeof payload.code === "string"
              ? payload.code
              : lastProposed?.patchSnippet ||
                workspaceFiles[targetFile]?.slice(0, 400) ||
                "";
        const policyMode =
          typeof payload.policyMode === "string"
            ? payload.policyMode
            : lastProposed?.policyMode;

        decisions.push({
          decision,
          targetFile,
          patchSnippet,
          ...(policyMode ? { policyMode } : {}),
        });
        lastProposed = undefined;
      }
    }

    return decisions;
  }

  private resolvePrimaryFilePath(
    template: { tasks?: Array<{ config?: unknown }>; language?: string } | undefined,
    sessionFiles?: Record<string, string>,
    requestFiles?: Record<string, string>
  ): string {
    if (template?.tasks) {
      for (const task of template.tasks) {
        const cfg = task.config as Record<string, unknown> | undefined;
        if (typeof cfg?.primaryFilePath === "string" && cfg.primaryFilePath.length > 0) {
          return cfg.primaryFilePath;
        }
        const sf = toStringRecord(cfg?.starterFiles);
        const first = Object.keys(sf)[0];
        if (first) return first;
      }
    }
    const reqKeys = Object.keys(toStringRecord(requestFiles));
    if (reqKeys.length > 0 && reqKeys[0]) return reqKeys[0];
    const sessKeys = Object.keys(toStringRecord(sessionFiles));
    if (sessKeys.length > 0 && sessKeys[0]) return sessKeys[0];
    return template?.language === "python" ? "solution.py" : "solution.ts";
  }

  private resolveStarterFiles(
    template: { tasks?: Array<{ config?: unknown }>; starterCode?: string } | undefined,
    primaryFilePath: string
  ): Record<string, string> {
    const starter: Record<string, string> = {};
    if (template?.tasks) {
      for (const t of template.tasks) {
        const cfg = t.config as Record<string, unknown> | undefined;
        if (!cfg) continue;
        if (Array.isArray(cfg.fileTree)) {
          for (const node of cfg.fileTree) {
            if (
              node &&
              typeof node === "object" &&
              typeof (node as { path?: unknown }).path === "string" &&
              typeof (node as { content?: unknown }).content === "string"
            ) {
              starter[(node as { path: string }).path] = (node as { content: string }).content;
            }
          }
        }
        Object.assign(starter, toStringRecord(cfg.starterFiles));
        if (typeof cfg.starterCode === "string" && !starter[primaryFilePath]) {
          starter[primaryFilePath] = cfg.starterCode;
        }
      }
    }
    if (Object.keys(starter).length === 0 && template?.starterCode) {
      starter[primaryFilePath] = template.starterCode;
    }
    return starter;
  }
}
