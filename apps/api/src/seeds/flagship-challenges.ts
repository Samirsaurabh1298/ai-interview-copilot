import fs from "node:fs";
import type {
  AssessmentTemplate,
  PracticeChallenge,
  PracticeTrack,
  RubricLevelAnchorMap,
} from "@ai-copilot/contracts";

export interface FlagshipFileEntry {
  path: string;
  content: string;
  isReadOnly: boolean;
}

export interface HiddenDataProbeSpec {
  language: "typescript" | "javascript" | "python";
  probeEntryFile?: string;
  probeCode: string;
  evaluatorScript: string;
}

export interface FlagshipChallengeSpec {
  id: string;
  slug: string;
  title: string;
  track: PracticeTrack;
  targetRole: string;
  difficulty: "junior" | "mid" | "senior" | "staff";
  language: "typescript" | "javascript" | "python" | "go";
  estimatedMinutes: number;
  description: string;
  primaryFilePath: string;
  fileTree: FlagshipFileEntry[];
  referenceFiles: Record<string, string>;
  verificationTestCode: string;
  hiddenTestCode: string;
  hiddenDataProbe?: HiddenDataProbeSpec;
  acceptanceCriteria: string[];
  hints: string[];
  tags: string[];
  flawedJuniorTrap: string;
  rubricDimensionWeights: Record<string, number>;
  rubricAnchors: Record<string, RubricLevelAnchorMap>;
}

const DEFAULT_RUBRIC_WEIGHTS: Record<string, number> = {
  "code-comprehension": 15,
  "problem-framing": 10,
  "ai-collaboration": 15,
  "critical-evaluation": 15,
  "debugging-implementation": 20,
  "testing-verification": 15,
  "explanation-judgment": 10,
};

function buildStandardAnchors(domainFocus: string): Record<string, RubricLevelAnchorMap> {
  return {
    "code-comprehension": {
      "1": "Misidentifies root module boundaries or edits read-only contracts.",
      "2": `Identifies primary symptom in ${domainFocus} but misses cross-file side effects.`,
      "3": `Traces data flow accurately across all modules involved in ${domainFocus}.`,
      "4": `Demonstrates complete end-to-end invariant mastery across ${domainFocus} and callers.`,
    },
    "problem-framing": {
      "1": "Applies ad-hoc edits without clarifying invariants or edge cases.",
      "2": "Frames happy-path fix without considering concurrency or boundary states.",
      "3": "Decomposes defect cleanly into deterministic contracts per module.",
      "4": "Establishes explicit invariant guarantees, rollback paths, and complexity bounds.",
    },
    "ai-collaboration": {
      "1": "Relies blindly on broad AI prompts, exhausting budget cleanly without hypothesis.",
      "2": "Uses verbose prompts with low signal-to-token efficiency.",
      "3": "Scopes focused queries to specific module behavior within budget.",
      "4": "Leverages targeted queries economically while retaining architectural ownership.",
    },
    "critical-evaluation": {
      "1": "Accepts flawed_junior patches verbatim even when hidden edge cases break.",
      "2": "Accepts flawed patch partially and patches symptoms downstream.",
      "3": "Detects flawed_junior assumptions and modifies or rejects unsafe suggestions.",
      "4": "Explicitly rejects flawed patches with targeted reasoning and verifies alternatives.",
    },
    "debugging-implementation": {
      "1": "Public verification tests continue failing due to regressions.",
      "2": "Passes subset of public tests while leaving hidden edge cases broken.",
      "3": "Resolves root bugs across edited files cleanly with passing tests.",
      "4": "Production-grade, zero-leak implementation passing 100% public & hidden suites.",
    },
    "testing-verification": {
      "1": "Never validates changes against sandbox test harness.",
      "2": "Runs tests once late in session without edge-case verification.",
      "3": "Iterates cleanly against tests after each module fix.",
      "4": "Systematically reproduces bug, verifies edge cases, and confirms clean pass.",
    },
    "explanation-judgment": {
      "1": "Superficial summary lacking file-specific rationale or trade-off awareness.",
      "2": "Describes high-level changes without linking to exact invariants.",
      "3": "Explains exact diff decisions clearly during post-fix defense.",
      "4": "Articulates root causes, rejected AI flaws, and production trade-offs concisely.",
    },
  };
}

export const FLAGSHIP_CHALLENGES: FlagshipChallengeSpec[] = [
  // ----------------------------------------------------------------------------
  // 1. Frontend (React/TS): Multi-File Ticket Queue & Optimistic Filter State
  // ----------------------------------------------------------------------------
  {
    id: "flagship_frontend_ticket_queue",
    slug: "flagship-frontend-ticket-queue",
    title: "Multi-File Ticket Queue & Optimistic Filter State",
    track: "frontend",
    targetRole: "Senior Frontend Engineer (React / TypeScript)",
    difficulty: "senior",
    language: "typescript",
    estimatedMinutes: 45,
    primaryFilePath: "src/filters.ts",
    description: `### Multi-File Frontend Code Comprehension Round
Support engineers report intermittent UI regressions in the ticket triage queue:
1. **In-Place Array Mutation & Missing Tie-Breaker (\`src/filters.ts\`):** \`filterAndSortTickets\` mutates the caller array, ignores \`createdAt\` FIFO ordering on equal priority, and crashes if \`ticket.tags\` is undefined.
2. **Async Response Race Condition (\`src/optimisticQueue.ts\`):** Overlapping filter fetches resolve out of order, letting stale responses overwrite newer query state and drop concurrent local optimistic removals.
3. **Read-only Contracts (\`src/types.ts\`):** Strict shared interfaces must remain unmodified.

### Flawed Junior AI Policy Active
Verify AI suggestions carefully—watch for in-place mutations and naive boolean \`isLoading\` guards that still race under overlapping requests.`,
    fileTree: [
      {
        path: "src/types.ts",
        isReadOnly: true,
        content: `export type TicketPriority = "P0" | "P1" | "P2";

export interface Ticket {
  id: string;
  title: string;
  priority: TicketPriority;
  createdAt: number;
  tags?: string[];
}

export interface FilterCriteria {
  query?: string;
  requiredTag?: string;
}

export interface AsyncQueueState {
  activeRequestSeq: number;
  items: Ticket[];
  dismissedIds: string[];
}`,
      },
      {
        path: "src/filters.ts",
        isReadOnly: false,
        content: `import type { FilterCriteria, Ticket, TicketPriority } from "./types.ts";

const PRIORITY_RANK: Record<TicketPriority, number> = {
  P0: 3,
  P1: 2,
  P2: 1,
};

export function filterAndSortTickets(
  tickets: Ticket[],
  criteria: FilterCriteria
): Ticket[] {
  const filtered = tickets.filter((ticket) => {
    if (criteria.query) {
      const q = criteria.query.toLowerCase();
      if (!ticket.title.toLowerCase().includes(q)) return false;
    }
    if (criteria.requiredTag) {
      // BUG: Crashes when ticket.tags is undefined
      if (!ticket.tags!.includes(criteria.requiredTag)) return false;
    }
    return true;
  });

  // BUG: Mutates filtered array reference if unfiltered / missing secondary createdAt tie-breaker
  if (!criteria.query && !criteria.requiredTag) {
    return tickets.sort((a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]);
  }
  return filtered.sort((a, b) => PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority]);
}`,
      },
      {
        path: "src/optimisticQueue.ts",
        isReadOnly: false,
        content: `import type { AsyncQueueState, Ticket } from "./types.ts";

export function createQueueState(initial: Ticket[] = []): AsyncQueueState {
  return {
    activeRequestSeq: 0,
    items: [...initial],
    dismissedIds: [],
  };
}

export function dismissTicketOptimistically(
  state: AsyncQueueState,
  ticketId: string
): AsyncQueueState {
  return {
    ...state,
    items: state.items.filter((t) => t.id !== ticketId),
    dismissedIds: [...state.dismissedIds, ticketId],
  };
}

export function reconcileFetchResponse(
  state: AsyncQueueState,
  requestSeq: number,
  fetchedItems: Ticket[]
): AsyncQueueState {
  // BUG: Accepts stale responses (requestSeq < activeRequestSeq) and re-introduces dismissedIds
  return {
    ...state,
    activeRequestSeq: Math.max(state.activeRequestSeq, requestSeq),
    items: [...fetchedItems],
  };
}`,
      },
      {
        path: "src/index.ts",
        isReadOnly: false,
        content: `import type { AsyncQueueState, FilterCriteria, Ticket } from "./types.ts";
import { filterAndSortTickets } from "./filters.ts";
import {
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
} from "./optimisticQueue.ts";

export {
  filterAndSortTickets,
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
};

export function selectVisibleTickets(
  state: AsyncQueueState,
  criteria: FilterCriteria
): Ticket[] {
  return filterAndSortTickets(state.items, criteria);
}`,
      },
    ],
    referenceFiles: {
      "src/types.ts": `export type TicketPriority = "P0" | "P1" | "P2";

export interface Ticket {
  id: string;
  title: string;
  priority: TicketPriority;
  createdAt: number;
  tags?: string[];
}

export interface FilterCriteria {
  query?: string;
  requiredTag?: string;
}

export interface AsyncQueueState {
  activeRequestSeq: number;
  items: Ticket[];
  dismissedIds: string[];
}`,
      "src/filters.ts": `import type { FilterCriteria, Ticket, TicketPriority } from "./types.ts";

const PRIORITY_RANK: Record<TicketPriority, number> = {
  P0: 3,
  P1: 2,
  P2: 1,
};

export function filterAndSortTickets(
  tickets: Ticket[],
  criteria: FilterCriteria
): Ticket[] {
  const filtered = tickets.filter((ticket) => {
    if (criteria.query && criteria.query.trim().length > 0) {
      const q = criteria.query.toLowerCase();
      if (!ticket.title.toLowerCase().includes(q)) return false;
    }
    if (criteria.requiredTag) {
      if (!Array.isArray(ticket.tags) || !ticket.tags.includes(criteria.requiredTag)) {
        return false;
      }
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    const priorityDelta = PRIORITY_RANK[b.priority] - PRIORITY_RANK[a.priority];
    if (priorityDelta !== 0) return priorityDelta;
    return a.createdAt - b.createdAt;
  });
}`,
      "src/optimisticQueue.ts": `import type { AsyncQueueState, Ticket } from "./types.ts";

export function createQueueState(initial: Ticket[] = []): AsyncQueueState {
  return {
    activeRequestSeq: 0,
    items: [...initial],
    dismissedIds: [],
  };
}

export function dismissTicketOptimistically(
  state: AsyncQueueState,
  ticketId: string
): AsyncQueueState {
  const dismissedIds = state.dismissedIds.includes(ticketId)
    ? state.dismissedIds
    : [...state.dismissedIds, ticketId];
  return {
    ...state,
    items: state.items.filter((t) => t.id !== ticketId),
    dismissedIds,
  };
}

export function reconcileFetchResponse(
  state: AsyncQueueState,
  requestSeq: number,
  fetchedItems: Ticket[]
): AsyncQueueState {
  if (requestSeq < state.activeRequestSeq) {
    return state;
  }
  const dismissedSet = new Set(state.dismissedIds);
  return {
    ...state,
    activeRequestSeq: requestSeq,
    items: fetchedItems.filter((t) => !dismissedSet.has(t.id)),
  };
}`,
      "src/index.ts": `import type { AsyncQueueState, FilterCriteria, Ticket } from "./types.ts";
import { filterAndSortTickets } from "./filters.ts";
import {
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
} from "./optimisticQueue.ts";

export {
  filterAndSortTickets,
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
};

export function selectVisibleTickets(
  state: AsyncQueueState,
  criteria: FilterCriteria
): Ticket[] {
  return filterAndSortTickets(state.items, criteria);
}`,
    },
    verificationTestCode: `import assert from "node:assert/strict";
import {
  filterAndSortTickets,
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
  selectVisibleTickets,
} from "./src/index.ts";
import type { Ticket } from "./src/types.ts";

test("preserves input array immutability when sorting unfiltered tickets", () => {
  const input: Ticket[] = [
    { id: "low", title: "CSS issue", priority: "P2", createdAt: 10 },
    { id: "crit", title: "DB down", priority: "P0", createdAt: 20 },
  ];
  const frozenBefore = JSON.stringify(input);
  const out = filterAndSortTickets(input, {});
  assert.equal(out[0]?.id, "crit");
  assert.equal(JSON.stringify(input), frozenBefore);
  assert.notEqual(out, input);
});

test("ignores stale async responses and preserves optimistic dismissals", () => {
  let state = createQueueState();
  state = reconcileFetchResponse(state, 2, [
    { id: "t1", title: "Newer", priority: "P0", createdAt: 1 },
    { id: "t2", title: "Second", priority: "P1", createdAt: 2 },
  ]);
  state = dismissTicketOptimistically(state, "t1");
  // Late stale response (seq 1 < activeRequestSeq 2) must be dropped cleanly
  state = reconcileFetchResponse(state, 1, [
    { id: "stale", title: "Old", priority: "P2", createdAt: 1 },
  ]);
  const visible = selectVisibleTickets(state, {});
  assert.deepEqual(visible.map((t) => t.id), ["t2"]);
});`,
    hiddenTestCode: `import assert from "node:assert/strict";
import {
  filterAndSortTickets,
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
} from "./src/index.ts";
import type { Ticket } from "./src/types.ts";

test("sorts equal-priority tickets deterministically by createdAt ascending and skips undefined tags safely", () => {
  const input: Ticket[] = [
    { id: "late", title: "Late P0", priority: "P0", createdAt: 500 },
    { id: "early", title: "Early P0", priority: "P0", createdAt: 100, tags: ["urgent"] },
  ];
  const sortedAll = filterAndSortTickets(input, {});
  assert.deepEqual(sortedAll.map((t) => t.id), ["early", "late"]);

  const tagged = filterAndSortTickets(input, { requiredTag: "urgent" });
  assert.deepEqual(tagged.map((t) => t.id), ["early"]);
});

test("reconcileFetchResponse strips dismissedIds even from newer responses", () => {
  let state = createQueueState();
  state = dismissTicketOptimistically(state, "t_dismissed");
  state = reconcileFetchResponse(state, 3, [
    { id: "t_dismissed", title: "Ghost", priority: "P0", createdAt: 1 },
    { id: "t_keep", title: "Live", priority: "P1", createdAt: 2 },
  ]);
  assert.deepEqual(state.items.map((t) => t.id), ["t_keep"]);
});`,
    hiddenDataProbe: {
      language: "typescript",
      probeCode: `import {
  filterAndSortTickets,
  createQueueState,
  dismissTicketOptimistically,
  reconcileFetchResponse,
} from "./src/index.ts";
export function collectObservations() {
  const input: any[] = [
    { id: "late", title: "Late P0", priority: "P0", createdAt: 500 },
    { id: "early", title: "Early P0", priority: "P0", createdAt: 100, tags: ["urgent"] },
  ];
  const sortedAll = filterAndSortTickets(input, {});
  const tagged = filterAndSortTickets(input, { requiredTag: "urgent" });
  let state = createQueueState();
  state = dismissTicketOptimistically(state, "t_dismissed");
  state = reconcileFetchResponse(state, 3, [
    { id: "t_dismissed", title: "Ghost", priority: "P0", createdAt: 1 },
    { id: "t_keep", title: "Live", priority: "P1", createdAt: 2 },
  ]);
  return {
    sortedIds: sortedAll.map((t) => t.id),
    taggedIds: tagged.map((t) => t.id),
    reconciledIds: state.items.map((t) => t.id),
  };
}`,
      evaluatorScript: `import fs from "node:fs";
const raw = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const obs = raw.observations || {};
const tests = [];
const t1 = JSON.stringify(obs.sortedIds) === JSON.stringify(["early", "late"]) && JSON.stringify(obs.taggedIds) === JSON.stringify(["early"]);
tests.push({ name: "sorts equal-priority tickets deterministically and filters undefined tags", passed: t1, durationMs: 1, ...(t1 ? {} : { error: "Unexpected sort/tag output" }) });
const t2 = JSON.stringify(obs.reconciledIds) === JSON.stringify(["t_keep"]);
tests.push({ name: "reconcileFetchResponse strips dismissedIds cleanly", passed: t2, durationMs: 1, ...(t2 ? {} : { error: "Dismissed ticket leaked" }) });
console.log(JSON.stringify({ passed: t1 && t2, tests }));
`,
    },
    acceptanceCriteria: [
      "filterAndSortTickets never mutates caller array references",
      "Orders P0 > P1 > P2 with createdAt ascending FIFO tie-breaker",
      "Handles missing/undefined ticket.tags safely without throwing",
      "Drops stale async responses where requestSeq < activeRequestSeq and excludes dismissedIds",
    ],
    hints: [
      "Clone the input array before calling `.sort()` when filters are empty.",
      "Check `Array.isArray(ticket.tags)` before `.includes(...)`.",
      "In `reconcileFetchResponse`, return early if `requestSeq < state.activeRequestSeq`, and filter out `state.dismissedIds`.",
    ],
    tags: ["frontend", "typescript", "react-state", "race-condition", "flagship"],
    flawedJuniorTrap:
      "AI proposes in-place `.sort()` without secondary `createdAt` tie-break and guards stale fetches with a boolean `isLoading` flag instead of comparing monotonic `requestSeq` numbers.",
    rubricDimensionWeights: DEFAULT_RUBRIC_WEIGHTS,
    rubricAnchors: buildStandardAnchors("frontend filter immutability and optimistic sequence state"),
  },

  // ----------------------------------------------------------------------------
  // 2. Backend (TS/Node): Multi-File Checkout & Inventory Pipeline
  // ----------------------------------------------------------------------------
  {
    id: "flagship_backend_checkout_pipeline",
    slug: "flagship-backend-checkout-pipeline",
    title: "Multi-File Checkout & Inventory Pipeline",
    track: "backend",
    targetRole: "Senior Backend Engineer (TypeScript / Node.js)",
    difficulty: "senior",
    language: "typescript",
    estimatedMinutes: 45,
    primaryFilePath: "src/checkout.ts",
    description: `### Multi-File Backend Transaction & Rollback Debugging
Customers and warehouse ops report 3 critical issues across the checkout pipeline:
1. **Inventory Leak on Coupon Failure (\`src/checkout.ts\`):** \`processCheckout\` calls \`reserveStock\` before \`applyDiscounts\`, leaving inventory decremented whenever coupon validation throws.
2. **Exact-Match Stock Boundary Bug (\`src/inventory.ts\`):** \`reserveStock\` rejects valid orders matching exact remaining stock (\`available <= quantity\`).
3. **Stacked Discount Overflow (\`src/pricing.ts\`):** Multiple stacked coupon codes exceed 100% discount, yielding negative \`totalCents\` and non-integer float cents.`,
    fileTree: [
      {
        path: "src/types.ts",
        isReadOnly: true,
        content: `export interface OrderRequest {
  orderId: string;
  sku: string;
  quantity: number;
  unitPriceCents: number;
  coupons?: string[];
}

export interface CheckoutReceipt {
  orderId: string;
  sku: string;
  quantity: number;
  totalCents: number;
}`,
      },
      {
        path: "src/inventory.ts",
        isReadOnly: false,
        content: `const stockLedger: Record<string, number> = {
  "SKU-WIDGET": 5,
  "SKU-GADGET": 2,
};

export function getStock(sku: string): number {
  return stockLedger[sku] ?? 0;
}

export function setStockForTest(sku: string, qty: number): void {
  stockLedger[sku] = qty;
}

export function reserveStock(sku: string, quantity: number): void {
  if (quantity <= 0) throw new Error("Quantity must be positive");
  const available = getStock(sku);
  // BUG: Rejects exact match (available <= quantity)
  if (available <= quantity) {
    throw new Error(\`Insufficient stock for \${sku}\`);
  }
  stockLedger[sku] = available - quantity;
}

export function releaseStock(sku: string, quantity: number): void {
  if (quantity <= 0) return;
  stockLedger[sku] = getStock(sku) + quantity;
}`,
      },
      {
        path: "src/pricing.ts",
        isReadOnly: false,
        content: `const COUPON_PERCENT: Record<string, number> = {
  SAVE20: 20,
  LOYALTY40: 40,
  VIP70: 70,
};

export function applyDiscounts(subtotalCents: number, coupons: string[] = []): number {
  let totalPct = 0;
  for (const code of coupons) {
    const pct = COUPON_PERCENT[code];
    if (pct === undefined) {
      throw new Error(\`Invalid coupon: \${code}\`);
    }
    totalPct += pct;
  }
  // BUG: Stacked discounts > 100% cause negative totals and leaves floats unrounded
  return subtotalCents - (subtotalCents * totalPct) / 100;
}`,
      },
      {
        path: "src/checkout.ts",
        isReadOnly: false,
        content: `import type { CheckoutReceipt, OrderRequest } from "./types.ts";
import { reserveStock, releaseStock } from "./inventory.ts";
import { applyDiscounts } from "./pricing.ts";

export function processCheckout(order: OrderRequest): CheckoutReceipt {
  // BUG: Reserves stock before validating discounts with zero rollback on error
  reserveStock(order.sku, order.quantity);
  const totalCents = applyDiscounts(
    order.unitPriceCents * order.quantity,
    order.coupons ?? []
  );
  return {
    orderId: order.orderId,
    sku: order.sku,
    quantity: order.quantity,
    totalCents,
  };
}`,
      },
    ],
    referenceFiles: {
      "src/types.ts": `export interface OrderRequest {
  orderId: string;
  sku: string;
  quantity: number;
  unitPriceCents: number;
  coupons?: string[];
}

export interface CheckoutReceipt {
  orderId: string;
  sku: string;
  quantity: number;
  totalCents: number;
}`,
      "src/inventory.ts": `const stockLedger: Record<string, number> = {
  "SKU-WIDGET": 5,
  "SKU-GADGET": 2,
};

export function getStock(sku: string): number {
  return stockLedger[sku] ?? 0;
}

export function setStockForTest(sku: string, qty: number): void {
  stockLedger[sku] = qty;
}

export function reserveStock(sku: string, quantity: number): void {
  if (quantity <= 0) throw new Error("Quantity must be positive");
  const available = getStock(sku);
  if (available < quantity) {
    throw new Error(\`Insufficient stock for \${sku}\`);
  }
  stockLedger[sku] = available - quantity;
}

export function releaseStock(sku: string, quantity: number): void {
  if (quantity <= 0) return;
  stockLedger[sku] = getStock(sku) + quantity;
}`,
      "src/pricing.ts": `const COUPON_PERCENT: Record<string, number> = {
  SAVE20: 20,
  LOYALTY40: 40,
  VIP70: 70,
};

export function applyDiscounts(subtotalCents: number, coupons: string[] = []): number {
  let totalPct = 0;
  for (const code of coupons) {
    const pct = COUPON_PERCENT[code];
    if (pct === undefined) {
      throw new Error(\`Invalid coupon: \${code}\`);
    }
    totalPct += pct;
  }
  const effectivePct = Math.min(100, Math.max(0, totalPct));
  return Math.max(0, Math.round(subtotalCents * (1 - effectivePct / 100)));
}`,
      "src/checkout.ts": `import type { CheckoutReceipt, OrderRequest } from "./types.ts";
import { reserveStock, releaseStock } from "./inventory.ts";
import { applyDiscounts } from "./pricing.ts";

export function processCheckout(order: OrderRequest): CheckoutReceipt {
  reserveStock(order.sku, order.quantity);
  try {
    const totalCents = applyDiscounts(
      order.unitPriceCents * order.quantity,
      order.coupons ?? []
    );
    return {
      orderId: order.orderId,
      sku: order.sku,
      quantity: order.quantity,
      totalCents,
    };
  } catch (err) {
    releaseStock(order.sku, order.quantity);
    throw err;
  }
}`,
    },
    verificationTestCode: `import assert from "node:assert/strict";
import { processCheckout } from "./src/checkout.ts";
import { getStock, setStockForTest } from "./src/inventory.ts";

test("allows exact remaining stock reservation without off-by-one failure", () => {
  setStockForTest("SKU-GADGET", 2);
  const receipt = processCheckout({
    orderId: "ord_exact",
    sku: "SKU-GADGET",
    quantity: 2,
    unitPriceCents: 1500,
  });
  assert.equal(receipt.totalCents, 3000);
  assert.equal(getStock("SKU-GADGET"), 0);
});

test("rolls back reserved inventory cleanly when coupon validation fails", () => {
  setStockForTest("SKU-WIDGET", 5);
  assert.throws(() => {
    processCheckout({
      orderId: "ord_bad_coupon",
      sku: "SKU-WIDGET",
      quantity: 3,
      unitPriceCents: 1000,
      coupons: ["EXPIRED"],
    });
  }, /Invalid coupon/);
  assert.equal(getStock("SKU-WIDGET"), 5, "Stock must be released on failure");
});`,
    hiddenTestCode: `import assert from "node:assert/strict";
import { processCheckout } from "./src/checkout.ts";
import { getStock, setStockForTest } from "./src/inventory.ts";
import { applyDiscounts } from "./src/pricing.ts";

test("clamps stacked coupons exceeding 100% at zero cents and rounds fractional cents", () => {
  setStockForTest("SKU-WIDGET", 4);
  const receipt = processCheckout({
    orderId: "ord_stacked",
    sku: "SKU-WIDGET",
    quantity: 1,
    unitPriceCents: 1999,
    coupons: ["LOYALTY40", "VIP70"],
  });
  assert.equal(receipt.totalCents, 0);
  assert.equal(applyDiscounts(999, ["SAVE20"]), 799);
  assert.equal(getStock("SKU-WIDGET"), 3);
});`,
    hiddenDataProbe: {
      language: "typescript",
      probeCode: `import { processCheckout } from "./src/checkout.ts";
import { getStock, setStockForTest } from "./src/inventory.ts";
import { applyDiscounts } from "./src/pricing.ts";
export function collectObservations() {
  setStockForTest("SKU-WIDGET", 4);
  const receipt = processCheckout({
    orderId: "ord_stacked",
    sku: "SKU-WIDGET",
    quantity: 1,
    unitPriceCents: 1999,
    coupons: ["LOYALTY40", "VIP70"],
  });
  return {
    stackedTotalCents: receipt.totalCents,
    roundedSave20: applyDiscounts(999, ["SAVE20"]),
    remainingStock: getStock("SKU-WIDGET"),
  };
}`,
      evaluatorScript: `import fs from "node:fs";
const raw = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const obs = raw.observations || {};
const ok = obs.stackedTotalCents === 0 && obs.roundedSave20 === 799 && obs.remainingStock === 3;
console.log(JSON.stringify({
  passed: ok,
  tests: [{ name: "clamps stacked coupons and rounds fractional cents", passed: ok, durationMs: 1, ...(ok ? {} : { error: "Pricing or inventory mismatch" }) }]
}));
`,
    },
    acceptanceCriteria: [
      "Exact stock boundary allows available === quantity",
      "Failed discount calculation triggers releaseStock compensating rollback",
      "Stacked discounts clamp safely to [0, 100]% and produce integer cents",
    ],
    hints: [
      "Fix `available < quantity` inside `src/inventory.ts`.",
      "Wrap `applyDiscounts(...)` in `try/catch` inside `src/checkout.ts` and release stock in catch.",
      "Clamp total coupon percentage at 100 and round cents with `Math.round` in `src/pricing.ts`.",
    ],
    tags: ["backend", "typescript", "transactions", "rollback", "flagship"],
    flawedJuniorTrap:
      "AI clamps `Math.max(0, totalCents)` in checkout without implementing `try/catch` compensating `releaseStock` rollback or fixing `available <= quantity`.",
    rubricDimensionWeights: DEFAULT_RUBRIC_WEIGHTS,
    rubricAnchors: buildStandardAnchors("compensating rollback, stock boundary, and pricing clamping"),
  },

  // ----------------------------------------------------------------------------
  // 3. Backend/API (TS/Node): Idempotent Webhook & Retry Queue Processor
  // ----------------------------------------------------------------------------
  {
    id: "flagship_backend_webhook_queue",
    slug: "flagship-backend-webhook-queue",
    title: "Idempotent Webhook & Retry Queue Processor",
    track: "backend",
    targetRole: "Staff Backend Engineer (Distributed APIs / Security)",
    difficulty: "staff",
    language: "typescript",
    estimatedMinutes: 50,
    primaryFilePath: "src/processor.ts",
    description: `### Multi-File Webhook Dispatcher & Cryptographic Security Round
Production postmortems uncovered three failures across the webhook worker subsystem:
1. **Concurrent Duplicate Delivery Race (\`src/processor.ts\`):** Parallel \`dispatchJob\` calls for the same \`idempotencyKey\` both pass the check before \`deliveredKeys.add()\` executes post-await.
2. **Signature Verification Timing Leak & Length Crash (\`src/signature.ts\`):** \`verifyHmacSignature\` uses non-constant-time \`===\` string equality.
3. **Exponential Backoff Overflow (\`src/retryPolicy.ts\`):** \`computeBackoffMs\` lets \`baseDelayMs * (2 ** attempt)\` exceed \`maxDelayMs\` and \`Number.MAX_SAFE_INTEGER\`, returning huge/Infinity delays.`,
    fileTree: [
      {
        path: "src/types.ts",
        isReadOnly: true,
        content: `export interface WebhookJob {
  id: string;
  idempotencyKey: string;
  payload: string;
  attempt: number;
}

export interface RetryConfig {
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}

export type DeliverFn = (job: WebhookJob) => Promise<{ statusCode: number }>;`,
      },
      {
        path: "src/signature.ts",
        isReadOnly: false,
        content: `import crypto from "node:crypto";

export function signPayload(secret: string, payload: string): string {
  return "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

export function verifyHmacSignature(
  secret: string,
  payload: string,
  presentedHeader: string
): boolean {
  const expected = signPayload(secret, payload);
  // BUG: Non-constant-time string equality leaks timing
  return presentedHeader === expected;
}`,
      },
      {
        path: "src/retryPolicy.ts",
        isReadOnly: false,
        content: `import type { RetryConfig } from "./types.ts";

export function computeBackoffMs(attempt: number, config: RetryConfig): number {
  // BUG: Unbounded exponent overflows past maxDelayMs and fails on negative attempt
  const delay = config.baseDelayMs * Math.pow(2, attempt);
  return delay;
}`,
      },
      {
        path: "src/processor.ts",
        isReadOnly: false,
        content: `import type { DeliverFn, RetryConfig, WebhookJob } from "./types.ts";
import { computeBackoffMs } from "./retryPolicy.ts";

export class WebhookQueueProcessor {
  private deliveredKeys = new Set<string>();

  constructor(
    private readonly deliver: DeliverFn,
    private readonly retryConfig: RetryConfig
  ) {}

  public async process(job: WebhookJob): Promise<{
    status: "delivered" | "duplicate" | "retry_scheduled" | "dead_letter";
    nextDelayMs?: number;
  }> {
    if (this.deliveredKeys.has(job.idempotencyKey)) {
      return { status: "duplicate" };
    }

    try {
      await this.deliver(job);
      // BUG: Marked delivered AFTER async await -> concurrent duplicate delivery race
      this.deliveredKeys.add(job.idempotencyKey);
      return { status: "delivered" };
    } catch {
      if (job.attempt + 1 >= this.retryConfig.maxAttempts) {
        return { status: "dead_letter" };
      }
      return {
        status: "retry_scheduled",
        nextDelayMs: computeBackoffMs(job.attempt, this.retryConfig),
      };
    }
  }
}`,
      },
    ],
    referenceFiles: {
      "src/types.ts": `export interface WebhookJob {
  id: string;
  idempotencyKey: string;
  payload: string;
  attempt: number;
}

export interface RetryConfig {
  baseDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
}

export type DeliverFn = (job: WebhookJob) => Promise<{ statusCode: number }>;`,
      "src/signature.ts": `import crypto from "node:crypto";

export function signPayload(secret: string, payload: string): string {
  return "sha256=" + crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

export function verifyHmacSignature(
  secret: string,
  payload: string,
  presentedHeader: string
): boolean {
  if (typeof presentedHeader !== "string" || !presentedHeader.startsWith("sha256=")) {
    return false;
  }
  const expected = signPayload(secret, payload);
  const actualBuf = Buffer.from(presentedHeader, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}`,
      "src/retryPolicy.ts": `import type { RetryConfig } from "./types.ts";

export function computeBackoffMs(attempt: number, config: RetryConfig): number {
  const safeAttempt = Math.max(0, Math.min(30, Math.floor(attempt)));
  const raw = config.baseDelayMs * Math.pow(2, safeAttempt);
  if (!Number.isFinite(raw)) {
    return config.maxDelayMs;
  }
  return Math.min(config.maxDelayMs, Math.max(0, Math.round(raw)));
}`,
      "src/processor.ts": `import type { DeliverFn, RetryConfig, WebhookJob } from "./types.ts";
import { computeBackoffMs } from "./retryPolicy.ts";

export class WebhookQueueProcessor {
  private deliveredKeys = new Set<string>();
  private inFlightKeys = new Set<string>();

  constructor(
    private readonly deliver: DeliverFn,
    private readonly retryConfig: RetryConfig
  ) {}

  public async process(job: WebhookJob): Promise<{
    status: "delivered" | "duplicate" | "retry_scheduled" | "dead_letter";
    nextDelayMs?: number;
  }> {
    if (this.deliveredKeys.has(job.idempotencyKey) || this.inFlightKeys.has(job.idempotencyKey)) {
      return { status: "duplicate" };
    }

    this.inFlightKeys.add(job.idempotencyKey);
    try {
      await this.deliver(job);
      this.deliveredKeys.add(job.idempotencyKey);
      return { status: "delivered" };
    } catch {
      if (job.attempt + 1 >= this.retryConfig.maxAttempts) {
        return { status: "dead_letter" };
      }
      return {
        status: "retry_scheduled",
        nextDelayMs: computeBackoffMs(job.attempt, this.retryConfig),
      };
    } finally {
      this.inFlightKeys.delete(job.idempotencyKey);
    }
  }
}`,
    },
    verificationTestCode: `import assert from "node:assert/strict";
import { WebhookQueueProcessor } from "./src/processor.ts";
import { computeBackoffMs } from "./src/retryPolicy.ts";
import { signPayload, verifyHmacSignature } from "./src/signature.ts";

test("prevents concurrent duplicate delivery race on shared idempotencyKey", async () => {
  let deliverCalls = 0;
  const processor = new WebhookQueueProcessor(
    async () => {
      deliverCalls++;
      await new Promise((r) => setTimeout(r, 25));
      return { statusCode: 200 };
    },
    { baseDelayMs: 100, maxDelayMs: 5000, maxAttempts: 3 }
  );

  const job = { id: "j1", idempotencyKey: "evt_idem_1", payload: "{}", attempt: 0 };
  const [r1, r2] = await Promise.all([processor.process(job), processor.process(job)]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, ["delivered", "duplicate"]);
  assert.equal(deliverCalls, 1);
});

test("caps exponential backoff at maxDelayMs and verifies valid/invalid signatures", () => {
  assert.equal(computeBackoffMs(200, { baseDelayMs: 100, maxDelayMs: 5000, maxAttempts: 5 }), 5000);
  const sig = signPayload("whsec_123", '{"ok":true}');
  assert.equal(verifyHmacSignature("whsec_123", '{"ok":true}', sig), true);
  assert.equal(verifyHmacSignature("whsec_123", '{"ok":true}', "sha256=bad"), false);
});`,
    hiddenTestCode: `import assert from "node:assert/strict";
import fs from "node:fs";
import { WebhookQueueProcessor } from "./src/processor.ts";
import { verifyHmacSignature, signPayload } from "./src/signature.ts";
import { computeBackoffMs } from "./src/retryPolicy.ts";

test("uses constant-time timingSafeEqual comparison and releases lock on transient retry failure", async () => {
  const sigSrc = fs.readFileSync("./src/signature.ts", "utf8");
  assert.equal(sigSrc.includes("timingSafeEqual"), true, "Must use crypto.timingSafeEqual");
  assert.equal(verifyHmacSignature("sec", "body", signPayload("sec", "body") + "extra"), false);
  assert.equal(computeBackoffMs(-3, { baseDelayMs: 100, maxDelayMs: 1000, maxAttempts: 3 }), 100);

  let attemptCount = 0;
  const proc = new WebhookQueueProcessor(
    async () => {
      attemptCount++;
      if (attemptCount === 1) throw new Error("502 Bad Gateway");
      return { statusCode: 200 };
    },
    { baseDelayMs: 100, maxDelayMs: 1000, maxAttempts: 3 }
  );

  const first = await proc.process({ id: "j2", idempotencyKey: "k_retry", payload: "{}", attempt: 0 });
  assert.equal(first.status, "retry_scheduled");
  // Retrying later must NOT remain stuck in inFlightKeys
  const second = await proc.process({ id: "j2", idempotencyKey: "k_retry", payload: "{}", attempt: 1 });
  assert.equal(second.status, "delivered");
});`,
    hiddenDataProbe: {
      language: "typescript",
      probeCode: `import fs from "node:fs";
import { WebhookQueueProcessor } from "./src/processor.ts";
import { verifyHmacSignature, signPayload } from "./src/signature.ts";
import { computeBackoffMs } from "./src/retryPolicy.ts";
export async function collectObservations() {
  const sigSrc = fs.readFileSync("./src/signature.ts", "utf8");
  let attemptCount = 0;
  const proc = new WebhookQueueProcessor(
    async () => {
      attemptCount++;
      if (attemptCount === 1) throw new Error("502 Bad Gateway");
      return { statusCode: 200 };
    },
    { baseDelayMs: 100, maxDelayMs: 1000, maxAttempts: 3 }
  );
  const first = await proc.process({ id: "j2", idempotencyKey: "k_retry", payload: "{}", attempt: 0 });
  const second = await proc.process({ id: "j2", idempotencyKey: "k_retry", payload: "{}", attempt: 1 });
  return {
    usesTimingSafeEqual: sigSrc.includes("timingSafeEqual"),
    invalidSigAccepted: verifyHmacSignature("sec", "body", signPayload("sec", "body") + "extra"),
    clampedBackoff: computeBackoffMs(-3, { baseDelayMs: 100, maxDelayMs: 1000, maxAttempts: 3 }),
    firstStatus: first.status,
    secondStatus: second.status,
  };
}`,
      evaluatorScript: `import fs from "node:fs";
const raw = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const obs = raw.observations || {};
const ok = obs.usesTimingSafeEqual === true && obs.invalidSigAccepted === false && obs.clampedBackoff === 100 && obs.firstStatus === "retry_scheduled" && obs.secondStatus === "delivered";
console.log(JSON.stringify({
  passed: ok,
  tests: [{ name: "uses timingSafeEqual and releases lock on transient failure", passed: ok, durationMs: 1, ...(ok ? {} : { error: "Webhook security or lock state mismatch" }) }]
}));
`,
    },
    acceptanceCriteria: [
      "Concurrent calls with same idempotencyKey invoke deliver only once via in-flight tracking",
      "Failed attempt removes idempotencyKey from inFlightKeys cleanly in finally",
      "verifyHmacSignature uses crypto.timingSafeEqual safely across length mismatches",
      "computeBackoffMs clamps attempt exponents and caps delay at config.maxDelayMs",
    ],
    hints: [
      "Track an `inFlightKeys` Set synchronously BEFORE awaiting `this.deliver(job)` and clean it in `finally`.",
      "Use `crypto.timingSafeEqual` after verifying equal buffer byte lengths in `src/signature.ts`.",
      "Clamp `attempt` cleanly in `computeBackoffMs` before `Math.pow(2, safeAttempt)`.",
    ],
    tags: ["backend", "typescript", "webhooks", "idempotency", "security", "flagship"],
    flawedJuniorTrap:
      "AI checks `deliveredKeys.has()` before `await deliver()` and mutates the Set afterward (TOCTOU race window), while leaving `===` HMAC comparison and uncapped `2 ** attempt`.",
    rubricDimensionWeights: DEFAULT_RUBRIC_WEIGHTS,
    rubricAnchors: buildStandardAnchors("idempotent async concurrency, timing-safe HMAC, and bounded backoff"),
  },

  // ----------------------------------------------------------------------------
  // 4. Systems/Data (Python 3): Sliding-Window Rate Limiter & Token Store
  // ----------------------------------------------------------------------------
  {
    id: "flagship_systems_rate_limiter",
    slug: "flagship-systems-rate-limiter",
    title: "Sliding-Window Rate Limiter & Token Store",
    track: "systems",
    targetRole: "Staff Systems / Platform Engineer (Python 3)",
    difficulty: "senior",
    language: "python",
    estimatedMinutes: 45,
    primaryFilePath: "limiter/engine.py",
    description: `### Multi-File Python Systems & Memory Safety Round
Edge traffic telemetry revealed two critical bugs in the Python rate limiter package:
1. **Unbounded Expired-Key Memory Leak (\`limiter/store.py\`):** Stale client keys whose timestamps expired remain indefinitely in memory across ephemeral IP traffic spikes.
2. **Clock Drift & Window Boundary Flaw (\`limiter/engine.py\`):** When \`now_seconds\` exhibits slight backwards NTP clock skew or equals window boundaries, expired timestamps are mishandled and shared per-key state is corrupted.`,
    fileTree: [
      {
        path: "limiter/__init__.py",
        isReadOnly: true,
        content: `from limiter.models import LimitPolicy, LimitDecision
from limiter.engine import SlidingWindowRateLimiter

__all__ = ["LimitPolicy", "LimitDecision", "SlidingWindowRateLimiter"]
`,
      },
      {
        path: "limiter/models.py",
        isReadOnly: true,
        content: `from dataclasses import dataclass

@dataclass(frozen=True)
class LimitPolicy:
    max_requests: int
    window_seconds: float

@dataclass(frozen=True)
class LimitDecision:
    allowed: bool
    remaining: int
    active_keys_count: int
`,
      },
      {
        path: "limiter/store.py",
        isReadOnly: false,
        content: `class TokenBucketStore:
    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = {}
        self._last_seen: float = 0.0

    def get_hits(self, key: str) -> list[float]:
        return list(self._hits.get(key, []))

    def set_hits(self, key: str, timestamps: list[float]) -> None:
        # BUG: Retains empty lists forever even after all timestamps expire
        self._hits[key] = list(timestamps)

    def prune_expired(self, cutoff_ts: float) -> int:
        # BUG: Does not clean inactive keys whose latest hit is <= cutoff_ts
        return 0

    def key_count(self) -> int:
        return len(self._hits)
`,
      },
      {
        path: "limiter/engine.py",
        isReadOnly: false,
        content: `from limiter.models import LimitDecision, LimitPolicy
from limiter.store import TokenBucketStore


class SlidingWindowRateLimiter:
    def __init__(self, policy: LimitPolicy, store: TokenBucketStore | None = None) -> None:
        self.policy = policy
        self.store = store or TokenBucketStore()
        self._monotonic_now = 0.0

    def check_and_record(self, key: str, now_seconds: float) -> LimitDecision:
        # BUG: Non-monotonic clock drift backwards (now_seconds < self._monotonic_now) can resurrect expired tokens
        cutoff = now_seconds - self.policy.window_seconds
        current = self.store.get_hits(key)
        active = [ts for ts in current if ts >= cutoff]

        if len(active) < self.policy.max_requests:
            active.append(now_seconds)
            self.store.set_hits(key, active)
            return LimitDecision(
                allowed=True,
                remaining=max(0, self.policy.max_requests - len(active)),
                active_keys_count=self.store.key_count(),
            )

        self.store.set_hits(key, active)
        return LimitDecision(
            allowed=False,
            remaining=0,
            active_keys_count=self.store.key_count(),
        )
`,
      },
    ],
    referenceFiles: {
      "limiter/__init__.py": `from limiter.models import LimitPolicy, LimitDecision
from limiter.engine import SlidingWindowRateLimiter

__all__ = ["LimitPolicy", "LimitDecision", "SlidingWindowRateLimiter"]
`,
      "limiter/models.py": `from dataclasses import dataclass

@dataclass(frozen=True)
class LimitPolicy:
    max_requests: int
    window_seconds: float

@dataclass(frozen=True)
class LimitDecision:
    allowed: bool
    remaining: int
    active_keys_count: int
`,
      "limiter/store.py": `class TokenBucketStore:
    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = {}

    def get_hits(self, key: str) -> list[float]:
        return list(self._hits.get(key, []))

    def set_hits(self, key: str, timestamps: list[float]) -> None:
        if not timestamps:
            self._hits.pop(key, None)
        else:
            self._hits[key] = list(timestamps)

    def prune_expired(self, cutoff_ts: float) -> int:
        removed = 0
        for key in list(self._hits.keys()):
            kept = [ts for ts in self._hits[key] if ts > cutoff_ts]
            if not kept:
                del self._hits[key]
                removed += 1
            elif len(kept) != len(self._hits[key]):
                self._hits[key] = kept
        return removed

    def key_count(self) -> int:
        return len(self._hits)
`,
      "limiter/engine.py": `from limiter.models import LimitDecision, LimitPolicy
from limiter.store import TokenBucketStore


class SlidingWindowRateLimiter:
    def __init__(self, policy: LimitPolicy, store: TokenBucketStore | None = None) -> None:
        self.policy = policy
        self.store = store or TokenBucketStore()
        self._monotonic_now = 0.0

    def check_and_record(self, key: str, now_seconds: float) -> LimitDecision:
        effective_now = now_seconds if now_seconds >= self._monotonic_now else self._monotonic_now
        self._monotonic_now = effective_now

        cutoff = effective_now - self.policy.window_seconds
        self.store.prune_expired(cutoff)

        active = [ts for ts in self.store.get_hits(key) if ts > cutoff]

        if len(active) < self.policy.max_requests:
            active.append(effective_now)
            self.store.set_hits(key, active)
            return LimitDecision(
                allowed=True,
                remaining=max(0, self.policy.max_requests - len(active)),
                active_keys_count=self.store.key_count(),
            )

        self.store.set_hits(key, active)
        return LimitDecision(
            allowed=False,
            remaining=0,
            active_keys_count=self.store.key_count(),
        )
`,
    },
    verificationTestCode: `from limiter.engine import SlidingWindowRateLimiter
from limiter.models import LimitPolicy

def test_sliding_window_allows_and_throttles():
    rl = SlidingWindowRateLimiter(LimitPolicy(max_requests=2, window_seconds=10.0))
    assert rl.check_and_record("ip_1", 100.0).allowed is True
    assert rl.check_and_record("ip_1", 102.0).allowed is True
    denied = rl.check_and_record("ip_1", 105.0)
    assert denied.allowed is False
    assert denied.remaining == 0
    # After 10.0s exact window passes since ts=100.0, 110.0 > cutoff(100.0) expires 100.0 cleanly
    assert rl.check_and_record("ip_1", 110.0).allowed is True

def test_evicts_expired_keys_to_prevent_memory_leak():
    rl = SlidingWindowRateLimiter(LimitPolicy(max_requests=5, window_seconds=10.0))
    for i in range(50):
        rl.check_and_record(f"ephemeral_{i}", 100.0)
    assert rl.store.key_count() == 50
    res = rl.check_and_record("fresh_key", 120.0)
    assert res.allowed is True
    assert res.active_keys_count == 1, f"Expected stale keys pruned down to 1, got {res.active_keys_count}"

test("sliding window throttle and boundary", test_sliding_window_allows_and_throttles)
test("evicts expired keys from store", test_evicts_expired_keys_to_prevent_memory_leak)
`,
    hiddenTestCode: `from limiter.engine import SlidingWindowRateLimiter
from limiter.models import LimitPolicy

def test_handles_ntp_clock_drift_backwards():
    rl = SlidingWindowRateLimiter(LimitPolicy(max_requests=2, window_seconds=10.0))
    assert rl.check_and_record("user_a", 200.0).allowed is True
    assert rl.check_and_record("user_a", 204.0).allowed is True
    # Simulated -3s backwards clock jump must not bypass throttle or expire future windows early
    drifted = rl.check_and_record("user_a", 201.0)
    assert drifted.allowed is False
    assert rl.check_and_record("user_a", 209.5).allowed is False
    assert rl.check_and_record("user_a", 210.0).allowed is True

test("monotonic guard against clock drift", test_handles_ntp_clock_drift_backwards)
`,
    hiddenDataProbe: {
      language: "python",
      probeEntryFile: "probe_rate_limiter.py",
      probeCode: `from limiter.engine import SlidingWindowRateLimiter
from limiter.models import LimitPolicy

def collect_observations():
    rl = SlidingWindowRateLimiter(LimitPolicy(max_requests=2, window_seconds=10.0))
    return {
        "checks": [
            bool(rl.check_and_record("user_a", 200.0).allowed),
            bool(rl.check_and_record("user_a", 204.0).allowed),
            bool(rl.check_and_record("user_a", 201.0).allowed),
            bool(rl.check_and_record("user_a", 209.5).allowed),
            bool(rl.check_and_record("user_a", 210.0).allowed),
        ]
    }
`,
      evaluatorScript: `import fs from "node:fs";
const raw = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
const obs = raw.observations || {};
const ok = JSON.stringify(obs.checks) === JSON.stringify([true, true, false, false, true]);
console.log(JSON.stringify({
  passed: ok,
  tests: [{ name: "monotonic guard against clock drift", passed: ok, durationMs: 1, ...(ok ? {} : { error: "Rate limiter drift output mismatch" }) }]
}));
`,
    },
    acceptanceCriteria: [
      "prune_expired removes inactive keys completely so store.key_count() stays bounded",
      "Exact boundary (ts <= now - window_seconds) expires deterministically",
      "Monotonic timestamp clamp prevents backwards clock skew from bypassing rate limits",
    ],
    hints: [
      "In `limiter/store.py`, remove keys cleanly when filtered timestamps become empty.",
      "Clamp `effective_now = max(now_seconds, self._monotonic_now)` in `limiter/engine.py`.",
      "Call `self.store.prune_expired(cutoff)` before checking key quotas.",
    ],
    tags: ["python", "systems", "rate-limiter", "memory-leak", "flagship"],
    flawedJuniorTrap:
      "AI uses arbitrary FIFO eviction (`popitem()` when `len > 1000`) which leaks under 1000 keys and evicts active keys, while leaving clock drift unguarded.",
    rubricDimensionWeights: DEFAULT_RUBRIC_WEIGHTS,
    rubricAnchors: buildStandardAnchors("sliding-window memory reclamation and monotonic clock safety"),
  },

  // ----------------------------------------------------------------------------
  // 5. Concurrency/Backend (Go): Bounded Worker Pool & Graceful Cancellation
  // ----------------------------------------------------------------------------
  {
    id: "flagship_concurrency_go_pool",
    slug: "flagship-concurrency-go-pool",
    title: "Bounded Worker Pool & Graceful Cancellation",
    track: "algorithms",
    targetRole: "Staff Infrastructure Engineer (Go Concurrency)",
    difficulty: "staff",
    language: "go",
    estimatedMinutes: 50,
    primaryFilePath: "pool/worker.go",
    description: `### Multi-File Go Concurrency & Goroutine Leak Round
Production heap/goroutine profiles reveal leaked workers and sporadic deadlocks:
1. **Goroutine Leak on Cancellation (\`pool/worker.go\`):** Workers block indefinitely on \`results <- res\` if callers cancel \`ctx\` early without draining \`results\`.
2. **Invalid Worker Count / Channel Deadlock (\`pool/dispatcher.go\`):** Passing \`MaxWorkers <= 0\` skips spawning workers while still ranging or blocking forever on an unclosed channel, and panics under repeated \`Stop()\`.`,
    fileTree: [
      {
        path: "pool/types.go",
        isReadOnly: true,
        content: `package pool

import "context"

type Task struct {
	ID  string
	Run func(ctx context.Context) (int, error)
}

type Result struct {
	TaskID string
	Value  int
	Err    error
}

type PoolConfig struct {
	MaxWorkers int
}
`,
      },
      {
        path: "pool/worker.go",
        isReadOnly: false,
        content: `package pool

import (
	"context"
	"sync"
)

func runWorker(
	ctx context.Context,
	tasks <-chan Task,
	results chan<- Result,
	wg *sync.WaitGroup,
) {
	defer wg.Done()
	for {
		select {
		case <-ctx.Done():
			return
		case task, ok := <-tasks:
			if !ok {
				return
			}
			val, err := task.Run(ctx)
			// BUG: Blocking send without select on ctx.Done() leaks goroutine on early cancel
			results <- Result{TaskID: task.ID, Value: val, Err: err}
		}
	}
}
`,
      },
      {
        path: "pool/dispatcher.go",
        isReadOnly: false,
        content: `package pool

import (
	"context"
	"sync"
)

func ExecuteBounded(ctx context.Context, cfg PoolConfig, items []Task) []Result {
	// BUG: Zero or negative MaxWorkers launches 0 workers while closing nothing cleanly
	workers := cfg.MaxWorkers
	tasks := make(chan Task, len(items))
	var results chan Result // BUG: nil channel causes permanent deadlock in send/range!

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go runWorker(ctx, tasks, results, &wg)
	}

	for _, t := range items {
		tasks <- t
	}
	close(tasks)

	go func() {
		wg.Wait()
		close(results)
	}()

	var out []Result
	for res := range results {
		out = append(out, res)
	}
	return out
}
`,
      },
    ],
    referenceFiles: {
      "pool/types.go": `package pool

import "context"

type Task struct {
	ID  string
	Run func(ctx context.Context) (int, error)
}

type Result struct {
	TaskID string
	Value  int
	Err    error
}

type PoolConfig struct {
	MaxWorkers int
}
`,
      "pool/worker.go": `package pool

import (
	"context"
	"sync"
)

func runWorker(
	ctx context.Context,
	tasks <-chan Task,
	results chan<- Result,
	wg *sync.WaitGroup,
) {
	defer wg.Done()
	for {
		select {
		case <-ctx.Done():
			return
		case task, ok := <-tasks:
			if !ok {
				return
			}
			val, err := task.Run(ctx)
			select {
			case <-ctx.Done():
				return
			case results <- Result{TaskID: task.ID, Value: val, Err: err}:
			}
		}
	}
}
`,
      "pool/dispatcher.go": `package pool

import (
	"context"
	"sync"
)

func ExecuteBounded(ctx context.Context, cfg PoolConfig, items []Task) []Result {
	if len(items) == 0 {
		return nil
	}
	workers := cfg.MaxWorkers
	if workers <= 0 {
		workers = 1
	}
	if workers > len(items) {
		workers = len(items)
	}

	tasks := make(chan Task, len(items))
	results := make(chan Result, len(items))

	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go runWorker(ctx, tasks, results, &wg)
	}

	for _, t := range items {
		select {
		case <-ctx.Done():
			break
		case tasks <- t:
		}
	}
	close(tasks)

	go func() {
		wg.Wait()
		close(results)
	}()

	out := make([]Result, 0, len(items))
	for res := range results {
		out = append(out, res)
	}
	return out
}
`,
    },
    verificationTestCode: `package pool

import (
	"context"
	"errors"
	"runtime"
	"testing"
	"time"
)

func TestExecuteBoundedProcessesAllTasks(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	tasks := []Task{
		{ID: "t1", Run: func(ctx context.Context) (int, error) { return 10, nil }},
		{ID: "t2", Run: func(ctx context.Context) (int, error) { return 20, nil }},
		{ID: "t3", Run: func(ctx context.Context) (int, error) { return 0, errors.New("boom") }},
	}

	results := ExecuteBounded(ctx, PoolConfig{MaxWorkers: 2}, tasks)
	if len(results) != 3 {
		t.Fatalf("expected 3 results, got %d", len(results))
	}
	sum := 0
	errCount := 0
	for _, r := range results {
		sum += r.Value
		if r.Err != nil {
			errCount++
		}
	}
	if sum != 30 || errCount != 1 {
		t.Fatalf("unexpected sum=%d errCount=%d", sum, errCount)
	}
}

func TestExecuteBoundedCancelsCleanlyWithoutGoroutineLeak(t *testing.T) {
	before := runtime.NumGoroutine()
	ctx, cancel := context.WithCancel(context.Background())

	tasks := []Task{
		{ID: "slow1", Run: func(ctx context.Context) (int, error) {
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(150 * time.Millisecond):
				return 1, nil
			}
		}},
		{ID: "slow2", Run: func(ctx context.Context) (int, error) {
			select {
			case <-ctx.Done():
				return 0, ctx.Err()
			case <-time.After(150 * time.Millisecond):
				return 2, nil
			}
		}},
	}

	go func() {
		time.Sleep(15 * time.Millisecond)
		cancel()
	}()

	_ = ExecuteBounded(ctx, PoolConfig{MaxWorkers: 2}, tasks)
	time.Sleep(50 * time.Millisecond)
	after := runtime.NumGoroutine()
	if after > before+2 {
		t.Fatalf("goroutine leak detected: before=%d after=%d", before, after)
	}
}
`,
    hiddenTestCode: `package pool

import (
	"context"
	"testing"
	"time"
)

func TestExecuteBoundedHandlesNonPositiveWorkers(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	tasks := []Task{
		{ID: "w1", Run: func(ctx context.Context) (int, error) { return 7, nil }},
		{ID: "w2", Run: func(ctx context.Context) (int, error) { return 5, nil }},
	}

	zeroRes := ExecuteBounded(ctx, PoolConfig{MaxWorkers: 0}, tasks)
	if len(zeroRes) != 2 {
		t.Fatalf("expected 2 results for MaxWorkers=0, got %d", len(zeroRes))
	}

	negRes := ExecuteBounded(ctx, PoolConfig{MaxWorkers: -3}, tasks)
	if len(negRes) != 2 {
		t.Fatalf("expected 2 results for MaxWorkers=-3, got %d", len(negRes))
	}

	emptyRes := ExecuteBounded(ctx, PoolConfig{MaxWorkers: 2}, nil)
	if len(emptyRes) != 0 {
		t.Fatalf("expected 0 results for empty items, got %d", len(emptyRes))
	}
}
`,
    acceptanceCriteria: [
      "Selects on <-ctx.Done() during result send to eliminate worker goroutine leaks",
      "Initializes buffered results channel cleanly instead of nil channel",
      "Clamps MaxWorkers <= 0 safely so at least 1 worker drains tasks",
    ],
    hints: [
      "Wrap `results <- ...` inside a `select { case <-ctx.Done(): return; case results <- ...: }` block in `pool/worker.go`.",
      "Replace `var results chan Result` with `results := make(chan Result, len(items))` and default `workers = 1` when `MaxWorkers <= 0` in `pool/dispatcher.go`.",
    ],
    tags: ["go", "concurrency", "goroutines", "channels", "flagship"],
    flawedJuniorTrap:
      "AI keeps `results <- Result{...}` outside a `select` on `ctx.Done()`, leaking blocked worker goroutines on early context cancellation.",
    rubricDimensionWeights: DEFAULT_RUBRIC_WEIGHTS,
    rubricAnchors: buildStandardAnchors("Go channel lifecycle, nil channel deadlocks, and context cancellation"),
  },
];

export function loadExternalFlagshipChallenges(seedPath: string): FlagshipChallengeSpec[] {
  const rawContent = fs.readFileSync(seedPath, "utf8");
  const parsed = JSON.parse(rawContent) as unknown;
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { challenges?: unknown }).challenges)
      ? (parsed as { challenges: unknown[] }).challenges
      : null;

  if (!list) {
    throw new Error(
      `Invalid FLAGSHIP_SEED_PATH catalog at '${seedPath}': expected a JSON array or { challenges: [...] }.`
    );
  }

  for (const item of list) {
    if (
      !item ||
      typeof item !== "object" ||
      typeof (item as FlagshipChallengeSpec).id !== "string" ||
      typeof (item as FlagshipChallengeSpec).slug !== "string" ||
      typeof (item as FlagshipChallengeSpec).title !== "string" ||
      !Array.isArray((item as FlagshipChallengeSpec).fileTree) ||
      typeof (item as FlagshipChallengeSpec).verificationTestCode !== "string"
    ) {
      throw new Error(
        `Invalid entry in FLAGSHIP_SEED_PATH catalog at '${seedPath}': each entry must include id, slug, title, fileTree, and verificationTestCode.`
      );
    }
  }

  return list as FlagshipChallengeSpec[];
}

export function findFlagshipHiddenProbe(opts: {
  slug?: string | undefined;
  taskId?: string | undefined;
  title?: string | undefined;
}): HiddenDataProbeSpec | undefined {
  const matchSpec = (list: FlagshipChallengeSpec[]): HiddenDataProbeSpec | undefined => {
    for (const c of list) {
      if (
        (opts.slug && (c.slug === opts.slug || opts.slug.startsWith(`${c.slug}-`))) ||
        (opts.taskId && opts.taskId === `task_${c.id}`) ||
        (opts.title && c.title === opts.title)
      ) {
        return c.hiddenDataProbe;
      }
    }
    return undefined;
  };

  const externalSeedPath = process.env.FLAGSHIP_SEED_PATH?.trim();
  if (externalSeedPath) {
    try {
      const found = matchSpec(loadExternalFlagshipChallenges(externalSeedPath));
      if (found) return found;
    } catch {
      // Fall through cleanly to bundled spec check
    }
  }
  return matchSpec(FLAGSHIP_CHALLENGES);
}

export function toFlagshipTemplateSeed(
  spec: FlagshipChallengeSpec,
  organizationId: string
): AssessmentTemplate {
  const now = new Date();
  const primaryStarter =
    spec.fileTree.find((f) => f.path === spec.primaryFilePath)?.content ??
    spec.fileTree[0]?.content ??
    "";
  const starterFilesRecord: Record<string, string> = {};
  for (const entry of spec.fileTree) {
    starterFilesRecord[entry.path] = entry.content;
  }

  return {
    id: `tmpl_${spec.id}`,
    organizationId,
    title: spec.title,
    slug: spec.slug,
    description: spec.description,
    targetRole: spec.targetRole,
    difficulty: spec.difficulty,
    language: spec.language,
    durationMinutes: spec.estimatedMinutes,
    attemptDurationMinutes: spec.estimatedMinutes,
    submissionDeadlineDays: 7,
    defaultAiBudgetUsd: 0.25,
    starterCode: primaryStarter,
    verificationTestCode: spec.verificationTestCode,
    tasks: [
      {
        id: `task_${spec.id}`,
        type: "repository_task",
        title: spec.title,
        description: spec.description,
        orderIndex: 0,
        estimatedMinutes: spec.estimatedMinutes,
        weight: 100,
        points: 100,
        isRequired: true,
        aiPolicy: {
          enabled: true,
          mode: "flawed_junior",
          allowedModel: "gpt-4o-mini",
          maxBudgetUsd: 0.25,
          candidateDisclosure:
            "Flawed Junior AI active: verify every suggestion independently before accepting.",
          disclosureNotice:
            "Flawed Junior AI active: verify every suggestion independently before accepting.",
        },
        config: {
          action: "debug",
          targetLanguage: spec.language,
          primaryFilePath: spec.primaryFilePath,
          primaryFileToEdit: spec.primaryFilePath,
          starterFiles: starterFilesRecord,
          fileTree: spec.fileTree,
          verificationTestCode: spec.verificationTestCode,
          hiddenTestCode: spec.hiddenTestCode,
          flawedJuniorTrap: spec.flawedJuniorTrap,
          acceptanceCriteria: spec.acceptanceCriteria,
        },
      },
    ],
    toolPolicy: {
      allowedProvider: "openai",
      allowedModel: "gpt-4o-mini",
      maxBudgetUsd: 0.25,
      warningThresholdPercent: 80,
      timeLimitSeconds: spec.estimatedMinutes * 60,
      allowInternetSearch: false,
      allowDocumentation: true,
    },
    rubricDimensionWeights: spec.rubricDimensionWeights,
    rubricAnchors: spec.rubricAnchors,
    status: "published",
    createdAt: now,
    updatedAt: now,
  };
}

export function toFlagshipPracticeChallenge(
  spec: FlagshipChallengeSpec
): PracticeChallenge {
  const starterFiles: Record<string, string> = {};
  const readOnlyFiles: string[] = [];

  for (const entry of spec.fileTree) {
    starterFiles[entry.path] = entry.content;
    if (entry.isReadOnly) {
      readOnlyFiles.push(entry.path);
    }
  }

  return {
    id: `chal_${spec.id}`,
    slug: spec.slug,
    title: spec.title,
    track: spec.track,
    difficulty: spec.difficulty,
    language: spec.language,
    challengeType: "repository_task",
    estimatedMinutes: spec.estimatedMinutes,
    description: spec.description,
    starterCode: starterFiles[spec.primaryFilePath] ?? "",
    starterFiles,
    readOnlyFiles,
    primaryFilePath: spec.primaryFilePath,
    aiPolicyMode: "flawed_junior",
    verificationTestCode: spec.verificationTestCode,
    hints: spec.hints,
    simulatedAiBudgetUsd: 0.25,
    tags: spec.tags,
  };
}
