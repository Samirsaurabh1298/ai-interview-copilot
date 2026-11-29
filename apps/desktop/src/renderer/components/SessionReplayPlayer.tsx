import React, { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  ClipboardPaste,
  Code2,
  FileCode,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  Terminal,
  X,
} from "lucide-react";
import type {
  ReplayInflectionKind,
  ReplayInflectionPoint,
  ReplayKeyframe,
  SessionReplayTimeline,
} from "@ai-copilot/contracts";

export interface SessionReplayPlayerProps {
  timeline: SessionReplayTimeline | null;
  isLoading?: boolean;
  error?: string | null;
  onReload?: () => void;
}

type PlaybackSpeed = 1 | 2 | 4;

const SPEED_OPTIONS: PlaybackSpeed[] = [1, 2, 4];

function formatDurationOffset(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function getInflectionStyles(kind: ReplayInflectionKind): {
  buttonClass: string;
  dotClass: string;
  badgeText: string;
} {
  switch (kind) {
    case "ai_patch_accepted":
      return {
        buttonClass:
          "bg-amber-100 text-amber-950 border-amber-400 hover:bg-amber-200 dark:bg-amber-950/70 dark:text-amber-100 dark:border-amber-600 dark:hover:bg-amber-900/70",
        dotClass: "bg-amber-600 dark:bg-amber-400",
        badgeText: "AI Patch Accepted",
      };
    case "ai_patch_rejected":
      return {
        buttonClass:
          "bg-slate-200 text-slate-900 border-slate-400 hover:bg-slate-300 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-500 dark:hover:bg-slate-700",
        dotClass: "bg-slate-700 dark:bg-slate-300",
        badgeText: "AI Patch Rejected",
      };
    case "first_tests_passed":
      return {
        buttonClass:
          "bg-emerald-100 text-emerald-950 border-emerald-400 hover:bg-emerald-200 dark:bg-emerald-950/70 dark:text-emerald-100 dark:border-emerald-600 dark:hover:bg-emerald-900/70",
        dotClass: "bg-emerald-600 dark:bg-emerald-400",
        badgeText: "Tests Passed",
      };
    case "unattributed_paste":
      return {
        buttonClass:
          "bg-rose-100 text-rose-950 border-rose-400 hover:bg-rose-200 dark:bg-rose-950/70 dark:text-rose-100 dark:border-rose-500 dark:hover:bg-rose-900/70",
        dotClass: "bg-rose-600 dark:bg-rose-400",
        badgeText: "External Paste",
      };
    case "session_paused":
      return {
        buttonClass:
          "bg-amber-100 text-amber-950 border-amber-400 hover:bg-amber-200 dark:bg-amber-950/60 dark:text-amber-100 dark:border-amber-600",
        dotClass: "bg-amber-600 dark:bg-amber-400",
        badgeText: "Session Paused",
      };
    case "session_resumed":
      return {
        buttonClass:
          "bg-indigo-100 text-indigo-950 border-indigo-400 hover:bg-indigo-200 dark:bg-indigo-950/70 dark:text-indigo-100 dark:border-indigo-500",
        dotClass: "bg-indigo-600 dark:bg-indigo-400",
        badgeText: "Session Resumed",
      };
  }
}

function renderInflectionIcon(kind: ReplayInflectionKind): React.ReactNode {
  switch (kind) {
    case "ai_patch_accepted":
      return <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case "ai_patch_rejected":
      return <X className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case "first_tests_passed":
      return <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case "unattributed_paste":
      return <ClipboardPaste className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case "session_paused":
      return <Pause className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
    case "session_resumed":
      return <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />;
  }
}

export const SessionReplayPlayer: React.FC<SessionReplayPlayerProps> = ({
  timeline,
  isLoading = false,
  error = null,
  onReload,
}) => {
  const keyframes = timeline?.keyframes ?? [];
  const inflectionPoints = timeline?.inflectionPoints ?? [];

  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<PlaybackSpeed>(1);
  const [selectedFile, setSelectedFile] = useState<string>("");

  // Reset cursor cleanly when switching sessions
  useEffect(() => {
    setCurrentIndex(0);
    setIsPlaying(false);
    setSelectedFile("");
  }, [timeline?.sessionId]);

  const activeFrame: ReplayKeyframe | undefined = keyframes[currentIndex];
  const fileNames = useMemo(
    () => (activeFrame ? Object.keys(activeFrame.codeFiles) : []),
    [activeFrame]
  );

  // Sync active code tab to the file modified at this keyframe or first available file
  useEffect(() => {
    if (!activeFrame) {
      setSelectedFile("");
      return;
    }
    if (activeFrame.changedFiles.length > 0 && activeFrame.changedFiles[0]) {
      setSelectedFile(activeFrame.changedFiles[0]);
      return;
    }
    if (
      activeFrame.aiInteraction?.targetFile &&
      activeFrame.aiInteraction.targetFile in activeFrame.codeFiles
    ) {
      setSelectedFile(activeFrame.aiInteraction.targetFile);
      return;
    }
    if (!selectedFile || !(selectedFile in activeFrame.codeFiles)) {
      setSelectedFile(fileNames[0] ?? "");
    }
  }, [activeFrame, fileNames, selectedFile]);

  // Bounded ~90-second compressed synchronized playback loop
  useEffect(() => {
    if (!isPlaying || keyframes.length <= 1) return;
    if (currentIndex >= keyframes.length - 1) {
      setIsPlaying(false);
      return;
    }

    const baseIntervalMs = Math.min(
      1800,
      Math.max(450, Math.round(90000 / Math.max(1, keyframes.length)))
    );
    const intervalMs = Math.max(120, Math.round(baseIntervalMs / playbackSpeed));

    const timer = window.setTimeout(() => {
      setCurrentIndex((prev) => {
        if (prev + 1 >= keyframes.length) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);

    return () => window.clearTimeout(timer);
  }, [isPlaying, currentIndex, keyframes.length, playbackSpeed]);

  const handleJumpToFrame = (frameIndex: number) => {
    if (keyframes.length === 0) return;
    const clamped = Math.max(0, Math.min(frameIndex, keyframes.length - 1));
    setIsPlaying(false);
    setCurrentIndex(clamped);
  };

  const handleTogglePlay = () => {
    if (keyframes.length <= 1) return;
    setIsPlaying((prev) => {
      if (!prev && currentIndex >= keyframes.length - 1) {
        setCurrentIndex(0);
      }
      return !prev;
    });
  };

  const handleRegionKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const isRangeInput =
      target instanceof HTMLInputElement && target.type === "range";
    const isInteractiveControl =
      target instanceof HTMLButtonElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLInputElement && target.type !== "range");

    if (e.key === "ArrowLeft" && !isRangeInput) {
      e.preventDefault();
      handleJumpToFrame(currentIndex - 1);
      return;
    }
    if (e.key === "ArrowRight" && !isRangeInput) {
      e.preventDefault();
      handleJumpToFrame(currentIndex + 1);
      return;
    }
    if (e.key === " " && !isInteractiveControl) {
      e.preventDefault();
      handleTogglePlay();
    }
  };

  if (isLoading) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="p-8 rounded-2xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f] text-center space-y-2"
      >
        <Activity className="w-6 h-6 text-indigo-600 dark:text-indigo-400 animate-pulse mx-auto" aria-hidden="true" />
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          Reconstructing 90-second synchronized session replay...
        </p>
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="p-6 rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-950 dark:text-rose-100 flex items-center justify-between gap-4"
      >
        <div className="flex items-center gap-2.5 text-xs">
          <AlertTriangle className="w-4 h-4 text-rose-700 dark:text-rose-300 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
        {onReload && (
          <button
            type="button"
            onClick={onReload}
            className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-xs font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500"
          >
            Retry Replay
          </button>
        )}
      </div>
    );
  }

  if (!timeline || keyframes.length === 0 || !activeFrame) {
    return (
      <div className="p-8 rounded-2xl border border-dashed border-slate-300 dark:border-gray-700 bg-white dark:bg-[#0d131f] text-center space-y-2">
        <FileCode className="w-8 h-8 text-slate-500 dark:text-slate-400 mx-auto" aria-hidden="true" />
        <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
          No synchronized replay frames captured yet
        </p>
        <p className="text-xs text-slate-600 dark:text-slate-300">
          Keyframes appear automatically as the candidate edits files, queries AI, runs verification tests, or submits.
        </p>
      </div>
    );
  }

  const displayedCode =
    (selectedFile && activeFrame.codeFiles[selectedFile]) ??
    "// No code snapshot captured at this checkpoint yet.";
  const priorAiEntries = keyframes.slice(0, currentIndex + 1).filter(
    (kf) => Boolean(kf.aiInteraction) || Boolean(kf.testResult) || kf.highlightLevel !== "normal"
  );

  return (
    <div
      role="region"
      aria-label="Synchronized Session Replay"
      tabIndex={0}
      onKeyDown={handleRegionKeyDown}
      className="rounded-2xl border border-slate-200 dark:border-gray-800 bg-white dark:bg-[#0d131f] shadow-xs overflow-hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
    >
      {/* Screen-reader live state announcement */}
      <div className="sr-only" role="status" aria-live="polite">
        Frame {currentIndex + 1} of {keyframes.length}: {activeFrame.summary} at{" "}
        {formatDurationOffset(activeFrame.offsetSeconds)}
      </div>

      {/* Header & Transport Bar */}
      <div className="p-4 border-b border-slate-200 dark:border-gray-800 bg-slate-50 dark:bg-[#111827] space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-bold bg-indigo-100 text-indigo-950 border border-indigo-300 dark:bg-indigo-950/70 dark:text-indigo-100 dark:border-indigo-700">
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>90s Replay</span>
            </span>
            <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
              Frame {currentIndex + 1} / {keyframes.length}
            </span>
            <span className="text-xs font-mono text-slate-700 dark:text-slate-300">
              {formatDurationOffset(activeFrame.offsetSeconds)} /{" "}
              {formatDurationOffset(timeline.durationSeconds)}
            </span>
            <span className="px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-200 text-slate-900 dark:bg-slate-800 dark:text-slate-100">
              Policy: {timeline.aiPolicyMode}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleJumpToFrame(currentIndex - 1)}
              disabled={currentIndex === 0}
              aria-label="Previous frame"
              className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              <SkipBack className="w-4 h-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleTogglePlay}
              aria-label={isPlaying ? "Pause replay" : "Play replay"}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-semibold shadow-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Play</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => handleJumpToFrame(currentIndex + 1)}
              disabled={currentIndex >= keyframes.length - 1}
              aria-label="Next frame"
              className="p-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-slate-900 dark:text-slate-100 hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              <SkipForward className="w-4 h-4" aria-hidden="true" />
            </button>

            <div
              role="group"
              aria-label="Playback speed"
              className="flex items-center rounded-lg border border-slate-300 dark:border-slate-700 overflow-hidden bg-white dark:bg-slate-900 ml-1"
            >
              {SPEED_OPTIONS.map((spd) => {
                const active = playbackSpeed === spd;
                return (
                  <button
                    key={spd}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPlaybackSpeed(spd)}
                    className={`px-2.5 py-1 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-600 ${
                      active
                        ? "bg-indigo-700 text-white"
                        : "text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    {spd}x
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Timeline Scrubber Track */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs">
            <label
              htmlFor="session-replay-scrubber"
              className="font-semibold text-slate-800 dark:text-slate-200"
            >
              Timeline Scrubber
            </label>
            <span className="text-slate-700 dark:text-slate-300">
              Shortcuts: Left/Right arrows step frames • Space toggles play
            </span>
          </div>

          <div className="relative pt-2 pb-1">
            <input
              id="session-replay-scrubber"
              aria-label="Timeline scrubber"
              type="range"
              min={0}
              max={Math.max(0, keyframes.length - 1)}
              step={1}
              value={currentIndex}
              aria-valuemin={0}
              aria-valuemax={Math.max(0, keyframes.length - 1)}
              aria-valuenow={currentIndex}
              aria-valuetext={`${activeFrame.summary} (${formatDurationOffset(activeFrame.offsetSeconds)})`}
              onChange={(e) => handleJumpToFrame(Number(e.target.value))}
              className="w-full accent-indigo-700 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 rounded"
            />

            {/* Proportional colored inflection marker dots along scrubber track */}
            {keyframes.length > 1 && inflectionPoints.length > 0 && (
              <div className="relative h-3 mt-0.5" aria-hidden="true">
                {inflectionPoints.map((pt) => {
                  const pct = Math.min(
                    100,
                    Math.max(0, (pt.frameIndex / Math.max(1, keyframes.length - 1)) * 100)
                  );
                  const style = getInflectionStyles(pt.kind);
                  return (
                    <span
                      key={`track_${pt.id}`}
                      style={{ left: `${pct}%` }}
                      className={`absolute -translate-x-1/2 w-2.5 h-2.5 rounded-full border border-white dark:border-slate-900 ${style.dotClass}`}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Clickable Inflection Quick-Jump Markers */}
        {inflectionPoints.length > 0 && (
          <div
            role="group"
            aria-label="Key inflection markers"
            className="flex flex-wrap items-center gap-2 pt-1"
          >
            {inflectionPoints.map((point: ReplayInflectionPoint) => {
              const style = getInflectionStyles(point.kind);
              const isCurrent = point.frameIndex === currentIndex;
              return (
                <button
                  key={point.id}
                  type="button"
                  onClick={() => handleJumpToFrame(point.frameIndex)}
                  aria-current={isCurrent ? "step" : undefined}
                  title={point.description}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                    style.buttonClass
                  } ${isCurrent ? "ring-2 ring-indigo-700 dark:ring-indigo-400" : ""}`}
                >
                  {renderInflectionIcon(point.kind)}
                  <span>{point.label}</span>
                  <span className="font-mono text-[11px] opacity-85">
                    @{formatDurationOffset(point.offsetSeconds)}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Synchronized Split View: Workspace Code State | Synchronized AI & Event Feed */}
      <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-gray-800">
        {/* Left Pane: Exact Code State at Selected Timestamp */}
        <section aria-label="Workspace code state" className="p-4 space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Code2 className="w-4 h-4 text-indigo-700 dark:text-indigo-400" aria-hidden="true" />
              <span>Code State (#{activeFrame.sequenceNumber})</span>
            </h4>
            <span className="text-[11px] font-mono text-slate-600 dark:text-slate-300">
              {new Date(activeFrame.timestamp).toLocaleTimeString()}
            </span>
          </div>

          {fileNames.length > 0 && (
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Workspace files">
              {fileNames.map((file) => {
                const isSelected = file === selectedFile;
                const isChanged = activeFrame.changedFiles.includes(file);
                return (
                  <button
                    key={file}
                    type="button"
                    role="tab"
                    aria-selected={isSelected}
                    onClick={() => setSelectedFile(file)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-mono border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                      isSelected
                        ? "bg-slate-900 text-white border-slate-900 dark:bg-indigo-700 dark:border-indigo-500"
                        : "bg-slate-100 text-slate-900 border-slate-300 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-700"
                    }`}
                  >
                    <span>{file}</span>
                    {isChanged && (
                      <span className="px-1 py-0.2 rounded text-[10px] font-sans font-bold bg-amber-300 text-slate-950">
                        edited
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <pre className="p-3.5 rounded-xl bg-slate-950 text-slate-100 text-xs font-mono overflow-x-auto max-h-[380px] overflow-y-auto border border-slate-800 leading-relaxed">
            <code>{displayedCode}</code>
          </pre>
        </section>

        {/* Right Pane: Synchronized AI Conversation & Event Feed */}
        <section
          aria-label="Synchronized AI conversation and event feed"
          className="p-4 space-y-3 min-w-0"
        >
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <Bot className="w-4 h-4 text-indigo-700 dark:text-indigo-400" aria-hidden="true" />
              <span>AI & Telemetry Feed</span>
            </h4>
            <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
              {activeFrame.eventType}
            </span>
          </div>

          {/* Active Frame Spotlight */}
          <div className="p-3.5 rounded-xl border border-indigo-300 dark:border-indigo-700 bg-indigo-50 dark:bg-indigo-950/40 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-950 dark:text-white">
                {activeFrame.summary}
              </span>
              <span className="text-[11px] font-mono text-slate-700 dark:text-slate-300 shrink-0">
                +{formatDurationOffset(activeFrame.offsetSeconds)}
              </span>
            </div>

            {activeFrame.aiInteraction && (
              <div className="p-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs">
                {activeFrame.aiInteraction.prompt && (
                  <p className="text-slate-900 dark:text-slate-100">
                    <span className="font-bold">Prompt:</span>{" "}
                    {activeFrame.aiInteraction.prompt}
                  </p>
                )}
                {activeFrame.aiInteraction.responseSummary && (
                  <p className="text-slate-800 dark:text-slate-200">
                    <span className="font-bold">AI Response:</span>{" "}
                    {activeFrame.aiInteraction.responseSummary}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {activeFrame.aiInteraction.patchDecision && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold border ${
                        activeFrame.aiInteraction.patchDecision === "accepted"
                          ? "bg-amber-100 text-amber-950 border-amber-400 dark:bg-amber-950/70 dark:text-amber-100 dark:border-amber-600"
                          : "bg-slate-200 text-slate-900 border-slate-400 dark:bg-slate-800 dark:text-slate-100 dark:border-slate-500"
                      }`}
                    >
                      {activeFrame.aiInteraction.patchDecision === "accepted" ? (
                        <Check className="w-3 h-3" aria-hidden="true" />
                      ) : (
                        <X className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>
                        Patch Decision:{" "}
                        {activeFrame.aiInteraction.patchDecision.toUpperCase()}
                      </span>
                    </span>
                  )}
                  {activeFrame.aiInteraction.targetFile && (
                    <span className="text-[11px] font-mono text-slate-700 dark:text-slate-300">
                      Target: {activeFrame.aiInteraction.targetFile}
                    </span>
                  )}
                  {activeFrame.aiInteraction.policyMode && (
                    <span className="text-[11px] font-mono text-slate-700 dark:text-slate-300">
                      Mode: {activeFrame.aiInteraction.policyMode}
                    </span>
                  )}
                </div>
              </div>
            )}

            {activeFrame.testResult && (
              <div
                className={`p-2.5 rounded-lg border text-xs flex items-center justify-between ${
                  activeFrame.testResult.status === "passed"
                    ? "bg-emerald-100 text-emerald-950 border-emerald-400 dark:bg-emerald-950/60 dark:text-emerald-100 dark:border-emerald-700"
                    : "bg-rose-100 text-rose-950 border-rose-400 dark:bg-rose-950/60 dark:text-rose-100 dark:border-rose-700"
                }`}
              >
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <Terminal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    Test Run: {activeFrame.testResult.passedCount}/
                    {activeFrame.testResult.totalCount} passed (
                    {activeFrame.testResult.status.toUpperCase()})
                  </span>
                </span>
                {activeFrame.testResult.durationMs !== undefined && (
                  <span className="font-mono text-[11px]">
                    {activeFrame.testResult.durationMs}ms
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Synchronized Key Event Log up to Current Timestamp */}
          <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1">
            {(priorAiEntries.length > 0 ? priorAiEntries : keyframes.slice(0, currentIndex + 1)).map(
              (kf) => {
                const idx = keyframes.findIndex(
                  (candidate) => candidate.sequenceNumber === kf.sequenceNumber
                );
                const isSelected = idx === currentIndex;
                return (
                  <button
                    key={kf.sequenceNumber}
                    type="button"
                    onClick={() => handleJumpToFrame(idx)}
                    aria-current={isSelected ? "step" : undefined}
                    className={`w-full text-left p-2.5 rounded-xl border text-xs transition-colors flex items-start justify-between gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 ${
                      isSelected
                        ? "border-indigo-600 bg-indigo-50 text-slate-950 dark:bg-indigo-950/60 dark:text-white dark:border-indigo-400"
                        : "border-slate-200 dark:border-gray-800 bg-slate-50 dark:bg-slate-900/60 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    }`}
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-semibold truncate">{kf.summary}</div>
                      {kf.aiInteraction?.patchDecision && (
                        <div className="text-[11px] font-medium text-slate-700 dark:text-slate-300">
                          Decision: {kf.aiInteraction.patchDecision}
                        </div>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-slate-600 dark:text-slate-300 shrink-0">
                      #{kf.sequenceNumber}
                    </span>
                  </button>
                );
              }
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
