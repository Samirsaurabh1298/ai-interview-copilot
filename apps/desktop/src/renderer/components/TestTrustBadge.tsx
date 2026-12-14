import React from "react";
import { ShieldCheck, AlertTriangle } from "lucide-react";
import {
  TRUST_LEVEL_VERIFIED_OUT_OF_PROCESS,
  TRUST_LEVEL_IN_PROCESS_ADVISORY,
  type TestVerificationTrustLevel,
} from "@ai-copilot/contracts";

export interface TestTrustBadgeProps {
  trustLevel?: TestVerificationTrustLevel | undefined;
}

export const TestTrustBadge: React.FC<TestTrustBadgeProps> = ({ trustLevel }) => {
  const effectiveLabel = trustLevel ?? TRUST_LEVEL_IN_PROCESS_ADVISORY;
  const isVerifiedOutOfProcess = effectiveLabel === TRUST_LEVEL_VERIFIED_OUT_OF_PROCESS;

  return (
    <span
      data-testid="test-trust-badge"
      className={
        isVerifiedOutOfProcess
          ? "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/60"
          : "inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/60"
      }
    >
      {isVerifiedOutOfProcess ? (
        <ShieldCheck className="w-3 h-3 shrink-0" />
      ) : (
        <AlertTriangle className="w-3 h-3 shrink-0" />
      )}
      <span>{effectiveLabel}</span>
    </span>
  );
};
