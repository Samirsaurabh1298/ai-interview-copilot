import type {
  ReplayAIInteraction,
  ReplayHighlightLevel,
  ReplayInflectionPoint,
  ReplayKeyframe,
  ReplayTestResult,
  SessionEvent,
  SessionReplayTimeline,
  SubmissionArtifact,
  TaskAIPolicyMode,
} from "@ai-copilot/contracts";
import type { AssessmentSessionService } from "./session.js";
import type { SessionEventsService } from "./session-events.js";
import type { SubmissionService } from "./submission.js";
import type { AssessmentTemplateService } from "./template.js";

function toStringFileMap(input: unknown): Record<string, string> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string") {
      result[k] = v;
    }
  }
  return result;
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asOptionalPolicyMode(value: unknown): TaskAIPolicyMode | undefined {
  if (
    value === "prohibited" ||
    value === "restricted_explainer" ||
    value === "flawed_junior" ||
    value === "full_copilot"
  ) {
    return value;
  }
  return undefined;
}

function defaultPrimaryFilename(language?: string): string {
  return language === "python" ? "solution.py" : "solution.ts";
}

function applyCodeChanges(
  files: Record<string, string>,
  rawChanges: unknown,
  fallbackPrimaryFile: string
): void {
  if (Array.isArray(rawChanges)) {
    for (const item of rawChanges) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>;
        const target =
          asOptionalString(rec.filePath) ??
          asOptionalString(rec.path) ??
          asOptionalString(rec.filename) ??
          fallbackPrimaryFile;
        const content =
          typeof rec.content === "string"
            ? rec.content
            : typeof rec.code === "string"
              ? rec.code
              : typeof rec.newContent === "string"
                ? rec.newContent
                : undefined;
        if (content !== undefined) {
          files[target] = content;
        }
      }
    }
    return;
  }

  const recordChanges = toStringFileMap(rawChanges);
  for (const [k, v] of Object.entries(recordChanges)) {
    files[k] = v;
  }
}

export class SessionReplayService {
  constructor(
    private readonly sessionService: AssessmentSessionService,
    private readonly eventsService: SessionEventsService,
    private readonly submissionService?: SubmissionService,
    private readonly templateService?: AssessmentTemplateService
  ) {}

  /**
   * Reconstructs a chronological, read-only SessionReplayTimeline from stored
   * session_events, template starter files, and immutable submission artifacts.
   * Strictly adheres to AD #10: factual markers only, zero composite risk/cheat scores.
   */
  public async buildReplayTimeline(sessionId: string): Promise<SessionReplayTimeline> {
    const session = this.sessionService.getSession(sessionId);

    let rawEvents = this.eventsService.getEvents(sessionId);
    if (rawEvents.length === 0) {
      await this.eventsService.loadFromDatabase(sessionId);
      rawEvents = this.eventsService.getEvents(sessionId);
    }

    const events = [...rawEvents].sort((a, b) => a.sequenceNumber - b.sequenceNumber);

    let artifact: SubmissionArtifact | undefined;
    if (this.submissionService) {
      try {
        artifact = this.submissionService.getSubmission(sessionId);
      } catch {
        artifact = undefined;
      }
    }

    const template = this.templateService?.getTemplateById(
      session.organizationId,
      session.templateId
    );

    const primaryFilePath = this.resolvePrimaryFilePath(template, artifact);
    const currentFiles = this.resolveInitialFiles(template, artifact, primaryFilePath);
    const sessionAiPolicyMode = this.resolveSessionAiPolicyMode(template, events);

    const startedAt =
      events.length > 0 ? new Date(events[0]!.timestamp) : new Date(session.startedAt);
    const rawEnd =
      events.length > 0
        ? new Date(events[events.length - 1]!.timestamp)
        : artifact
          ? new Date(artifact.submittedAt)
          : session.submittedAt
            ? new Date(session.submittedAt)
            : startedAt;
    const endedAt = rawEnd.getTime() < startedAt.getTime() ? startedAt : rawEnd;
    const durationSeconds = Math.max(
      0,
      Math.round(((endedAt.getTime() - startedAt.getTime()) / 1000) * 10) / 10
    );

    const keyframes: ReplayKeyframe[] = [];
    const inflectionPoints: ReplayInflectionPoint[] = [];

    let pendingProposal: ReplayAIInteraction | undefined;
    let lastPrompt: string | undefined;
    let seenFirstPassingTest = false;

    for (const evt of events) {
      // Blind reviewer protection: omit internal accommodation metadata events
      if (evt.type === "accommodation_applied") {
        continue;
      }
      const prevFiles = { ...currentFiles };
      const payload = (evt.payload ?? {}) as Record<string, unknown>;
      const evtTime = new Date(evt.timestamp);
      const offsetSeconds = Math.max(
        0,
        Math.round(((evtTime.getTime() - startedAt.getTime()) / 1000) * 10) / 10
      );

      let highlightLevel: ReplayHighlightLevel = "normal";
      let summary = this.defaultSummaryForEvent(evt);
      let aiInteraction: ReplayAIInteraction | undefined;
      let testResult: ReplayTestResult | undefined;

      switch (evt.type) {
        case "session_started": {
          summary = "Assessment session started";
          break;
        }

        case "code_snapshot": {
          const snapshotFiles = toStringFileMap(payload.files);
          if (Object.keys(snapshotFiles).length > 0) {
            Object.assign(currentFiles, snapshotFiles);
          } else {
            const targetFile =
              asOptionalString(payload.filePath) ??
              asOptionalString(payload.path) ??
              primaryFilePath;
            const codeText =
              typeof payload.code === "string"
                ? payload.code
                : typeof payload.currentCode === "string"
                  ? payload.currentCode
                  : typeof payload.content === "string"
                    ? payload.content
                    : undefined;
            if (codeText !== undefined) {
              currentFiles[targetFile] = codeText;
            }
          }

          const changedCount = Object.keys(currentFiles).filter(
            (k) => prevFiles[k] !== currentFiles[k]
          ).length;
          const linesCount =
            typeof payload.lines === "number"
              ? payload.lines
              : Object.values(currentFiles).join("\n").split("\n").length;
          summary =
            changedCount > 0
              ? `Code snapshot saved (${changedCount} file${changedCount === 1 ? "" : "s"} updated)`
              : `Code checkpoint captured (${linesCount} lines)`;
          break;
        }

        case "ai_query": {
          const prompt = asOptionalString(payload.question) ?? asOptionalString(payload.prompt);
          const responseSummary =
            asOptionalString(payload.responseSummary) ?? asOptionalString(payload.summary);
          const framePolicy = asOptionalPolicyMode(payload.policyMode) ?? sessionAiPolicyMode;
          if (prompt) lastPrompt = prompt;
          aiInteraction = {
            ...(prompt ? { prompt } : {}),
            ...(responseSummary ? { responseSummary } : {}),
            policyMode: framePolicy,
          };
          summary = prompt
            ? `Asked AI Copilot: "${prompt.slice(0, 90)}${prompt.length > 90 ? "..." : ""}"`
            : "Candidate queried AI Copilot";
          break;
        }

        case "ai_patch_proposed": {
          const prompt = asOptionalString(payload.prompt) ?? asOptionalString(payload.question) ?? lastPrompt;
          const responseSummary =
            asOptionalString(payload.responseSummary) ??
            asOptionalString(payload.explanation) ??
            asOptionalString(payload.summary);
          const patchCode =
            asOptionalString(payload.patchCode) ?? asOptionalString(payload.code);
          const targetFile =
            asOptionalString(payload.targetFile) ??
            asOptionalString(payload.filePath) ??
            primaryFilePath;
          const framePolicy = asOptionalPolicyMode(payload.policyMode) ?? sessionAiPolicyMode;

          pendingProposal = {
            ...(prompt ? { prompt } : {}),
            ...(responseSummary ? { responseSummary } : {}),
            ...(patchCode ? { patchCode } : {}),
            ...(targetFile ? { targetFile } : {}),
            policyMode: framePolicy,
          };
          aiInteraction = { ...pendingProposal };
          highlightLevel = "key_moment";
          summary =
            framePolicy === "flawed_junior"
              ? `Flawed Junior AI proposed patch for ${targetFile}`
              : `AI Copilot proposed patch for ${targetFile}`;
          break;
        }

        case "ai_patch_decision": {
          const decision = payload.decision === "rejected" ? "rejected" : "accepted";
          const targetFile =
            asOptionalString(payload.targetFile) ??
            asOptionalString(payload.filePath) ??
            pendingProposal?.targetFile ??
            primaryFilePath;
          const patchCode =
            asOptionalString(payload.patchCode) ??
            asOptionalString(payload.code) ??
            pendingProposal?.patchCode;
          const prompt =
            asOptionalString(payload.prompt) ??
            asOptionalString(payload.question) ??
            pendingProposal?.prompt ??
            lastPrompt;
          const responseSummary =
            asOptionalString(payload.responseSummary) ??
            asOptionalString(payload.summary) ??
            pendingProposal?.responseSummary;
          const framePolicy =
            asOptionalPolicyMode(payload.policyMode) ??
            pendingProposal?.policyMode ??
            sessionAiPolicyMode;
          const isFlawedJunior = framePolicy === "flawed_junior";

          if (decision === "accepted") {
            const payloadFiles = toStringFileMap(payload.files);
            if (Object.keys(payloadFiles).length > 0) {
              Object.assign(currentFiles, payloadFiles);
            }
            if (payload.codeChanges) {
              applyCodeChanges(currentFiles, payload.codeChanges, targetFile);
            }
            if (patchCode !== undefined) {
              currentFiles[targetFile] = patchCode;
            }
          }

          aiInteraction = {
            ...(prompt ? { prompt } : {}),
            ...(responseSummary ? { responseSummary } : {}),
            ...(patchCode ? { patchCode } : {}),
            targetFile,
            patchDecision: decision,
            policyMode: framePolicy,
          };
          pendingProposal = undefined;

          highlightLevel = decision === "accepted" && isFlawedJunior ? "flag" : "key_moment";
          summary =
            decision === "accepted"
              ? isFlawedJunior
                ? `Candidate ACCEPTED Flawed Junior AI patch on ${targetFile}`
                : `Candidate accepted AI patch on ${targetFile}`
              : isFlawedJunior
                ? `Candidate REJECTED Flawed Junior AI patch on ${targetFile}`
                : `Candidate rejected AI patch on ${targetFile}`;

          inflectionPoints.push({
            id: `inf_seq_${evt.sequenceNumber}`,
            sequenceNumber: evt.sequenceNumber,
            frameIndex: keyframes.length,
            offsetSeconds,
            timestamp: evtTime,
            kind: decision === "accepted" ? "ai_patch_accepted" : "ai_patch_rejected",
            label:
              decision === "accepted"
                ? isFlawedJunior
                  ? "AI Patch Accepted (Flawed Junior)"
                  : "AI Patch Accepted"
                : isFlawedJunior
                  ? "AI Patch Rejected (Flawed Junior)"
                  : "AI Patch Rejected",
            description: summary,
            severity:
              decision === "accepted"
                ? isFlawedJunior
                  ? "flag"
                  : "attention"
                : "positive",
          });
          break;
        }

        case "test_run": {
          const passedCount = Math.max(0, Number(payload.passedCount ?? 0));
          const totalCount = Math.max(0, Number(payload.totalCount ?? 0));
          const explicitPassed = payload.passed === true || payload.status === "passed";
          const passed =
            explicitPassed || (totalCount > 0 && passedCount === totalCount);
          const status: ReplayTestResult["status"] = passed
            ? "passed"
            : payload.status === "error"
              ? "error"
              : "failed";
          const durationMs =
            typeof payload.durationMs === "number" ? Math.max(0, payload.durationMs) : undefined;

          testResult = {
            status,
            passedCount,
            totalCount,
            ...(durationMs !== undefined ? { durationMs } : {}),
          };

          if (status === "passed" && !seenFirstPassingTest) {
            seenFirstPassingTest = true;
            highlightLevel = "key_moment";
            summary = `First passing test run (${passedCount}/${totalCount} passed)`;
            inflectionPoints.push({
              id: `inf_seq_${evt.sequenceNumber}`,
              sequenceNumber: evt.sequenceNumber,
              frameIndex: keyframes.length,
              offsetSeconds,
              timestamp: evtTime,
              kind: "first_tests_passed",
              label: "Tests Passed",
              description: summary,
              severity: "positive",
            });
          } else {
            summary =
              status === "passed"
                ? `Verification tests passed (${passedCount}/${totalCount})`
                : `Verification tests failed (${passedCount}/${totalCount} passed)`;
          }
          break;
        }

        case "paste_detected": {
          const isFromPatch = Boolean(payload.isFromCopilotPatch);
          const rawCharCount =
            payload.characterCount ?? payload.charactersInserted ?? payload.length;
          const charCount = rawCharCount !== undefined ? Number(rawCharCount) : undefined;
          const isSignificantUnattributed =
            !isFromPatch && (charCount === undefined || charCount > 20);

          if (isSignificantUnattributed) {
            highlightLevel = "flag";
            summary =
              charCount !== undefined
                ? `Unattributed external paste detected (${charCount} characters)`
                : "Unattributed external paste detected";
            inflectionPoints.push({
              id: `inf_seq_${evt.sequenceNumber}`,
              sequenceNumber: evt.sequenceNumber,
              frameIndex: keyframes.length,
              offsetSeconds,
              timestamp: evtTime,
              kind: "unattributed_paste",
              label: "External Paste",
              description: summary,
              severity: "flag",
            });
          } else {
            summary = isFromPatch
              ? "Attributed Copilot patch inserted"
              : `Minor paste event (${charCount ?? 0} chars)`;
          }
          break;
        }

        case "session_paused": {
          const reason = asOptionalString(payload.reason) ?? "Proctor intervention pause";
          highlightLevel = "flag";
          summary = `Session paused (${reason})`;
          inflectionPoints.push({
            id: `inf_seq_${evt.sequenceNumber}`,
            sequenceNumber: evt.sequenceNumber,
            frameIndex: keyframes.length,
            offsetSeconds,
            timestamp: evtTime,
            kind: "session_paused",
            label: "Session Paused",
            description: summary,
            severity: "attention",
          });
          break;
        }

        case "session_resumed": {
          const pauseSecs =
            typeof payload.pauseDurationMs === "number"
              ? Math.round(payload.pauseDurationMs / 1000)
              : undefined;
          highlightLevel = "key_moment";
          summary =
            pauseSecs !== undefined
              ? `Session resumed (+${pauseSecs}s added to deadline)`
              : "Session resumed by proctor";
          inflectionPoints.push({
            id: `inf_seq_${evt.sequenceNumber}`,
            sequenceNumber: evt.sequenceNumber,
            frameIndex: keyframes.length,
            offsetSeconds,
            timestamp: evtTime,
            kind: "session_resumed",
            label: "Session Resumed",
            description: summary,
            severity: "neutral",
          });
          break;
        }

        case "session_submitted": {
          const payloadFiles = toStringFileMap(payload.files);
          if (Object.keys(payloadFiles).length > 0) {
            Object.assign(currentFiles, payloadFiles);
          } else if (typeof payload.finalCode === "string") {
            currentFiles[primaryFilePath] = payload.finalCode;
          } else if (artifact?.multiFileChanges) {
            const artFiles = toStringFileMap(artifact.multiFileChanges);
            if (Object.keys(artFiles).length > 0) {
              Object.assign(currentFiles, artFiles);
            } else if (artifact.finalCode) {
              currentFiles[primaryFilePath] = artifact.finalCode;
            }
          } else if (artifact?.finalCode) {
            currentFiles[primaryFilePath] = artifact.finalCode;
          }
          highlightLevel = "key_moment";
          summary = "Assessment submitted and sealed";
          break;
        }

        case "window_blur": {
          const blurDurationMs =
            Number(payload.durationMs ?? payload.offScreenDurationMs ?? 0);
          summary =
            blurDurationMs > 0
              ? `Editor window unfocused (${Math.round(blurDurationMs / 1000)}s)`
              : "Editor window lost focus";
          break;
        }

        default: {
          summary = this.defaultSummaryForEvent(evt);
          break;
        }
      }

      const changedFiles = Array.from(
        new Set([...Object.keys(prevFiles), ...Object.keys(currentFiles)])
      ).filter((key) => prevFiles[key] !== currentFiles[key]);

      keyframes.push({
        sequenceNumber: evt.sequenceNumber,
        timestamp: evtTime,
        offsetSeconds,
        eventType: evt.type,
        summary,
        highlightLevel,
        codeFiles: { ...currentFiles },
        changedFiles,
        ...(aiInteraction ? { aiInteraction } : {}),
        ...(testResult ? { testResult } : {}),
      });
    }

    return {
      sessionId,
      durationSeconds,
      startedAt,
      endedAt,
      aiPolicyMode: sessionAiPolicyMode,
      keyframes,
      inflectionPoints,
    };
  }

  private resolvePrimaryFilePath(
    template: ReturnType<AssessmentTemplateService["getTemplateById"]> | undefined,
    artifact?: SubmissionArtifact
  ): string {
    if (template?.tasks) {
      for (const task of template.tasks) {
        const cfg = task.config as Record<string, unknown> | undefined;
        const primary = asOptionalString(cfg?.primaryFilePath);
        if (primary) return primary;
        const starterFiles = toStringFileMap(cfg?.starterFiles);
        const firstStarterKey = Object.keys(starterFiles)[0];
        if (firstStarterKey) return firstStarterKey;
      }
    }
    if (artifact?.multiFileChanges) {
      const firstArtifactKey = Object.keys(toStringFileMap(artifact.multiFileChanges))[0];
      if (firstArtifactKey) return firstArtifactKey;
    }
    return defaultPrimaryFilename(template?.language);
  }

  private resolveInitialFiles(
    template: ReturnType<AssessmentTemplateService["getTemplateById"]> | undefined,
    artifact: SubmissionArtifact | undefined,
    primaryFilePath: string
  ): Record<string, string> {
    const initial: Record<string, string> = {};

    if (template?.tasks) {
      for (const task of template.tasks) {
        const cfg = task.config as Record<string, unknown> | undefined;
        if (!cfg) continue;

        if (Array.isArray(cfg.fileTree)) {
          for (const node of cfg.fileTree) {
            if (
              node &&
              typeof node === "object" &&
              typeof (node as { path?: unknown }).path === "string" &&
              typeof (node as { content?: unknown }).content === "string"
            ) {
              initial[(node as { path: string }).path] = (node as { content: string }).content;
            }
          }
        }

        const starterFiles = toStringFileMap(cfg.starterFiles);
        Object.assign(initial, starterFiles);

        if (typeof cfg.starterCode === "string" && !initial[primaryFilePath]) {
          initial[primaryFilePath] = cfg.starterCode;
        }
      }
    }

    if (Object.keys(initial).length === 0) {
      if (template?.starterCode) {
        initial[primaryFilePath] = template.starterCode;
      } else if (artifact?.starterCode) {
        initial[primaryFilePath] = artifact.starterCode;
      }
    }

    return initial;
  }

  private resolveSessionAiPolicyMode(
    template: ReturnType<AssessmentTemplateService["getTemplateById"]> | undefined,
    events: SessionEvent[]
  ): TaskAIPolicyMode {
    const taskModes: TaskAIPolicyMode[] = [];
    if (template?.tasks) {
      for (const t of template.tasks) {
        const mode = asOptionalPolicyMode(t.aiPolicy?.mode);
        if (mode) taskModes.push(mode);
      }
    }
    if (taskModes.includes("flawed_junior")) return "flawed_junior";
    if (taskModes.includes("full_copilot")) return "full_copilot";
    if (taskModes.includes("restricted_explainer")) return "restricted_explainer";
    if (taskModes.length > 0) return taskModes[0]!;

    for (const evt of events) {
      const mode = asOptionalPolicyMode((evt.payload as Record<string, unknown> | undefined)?.policyMode);
      if (mode) return mode;
    }

    return "full_copilot";
  }

  private defaultSummaryForEvent(evt: SessionEvent): string {
    return evt.type.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
}
