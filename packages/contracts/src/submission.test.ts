import { describe, it, expect } from "vitest";
import { detectHarnessTamperPatterns } from "./submission.js";

describe("R-1: Harness Tamper Pattern Detection", () => {
  it("flags Python Variant A (hijacking __copilot_run_all + __closure__ + cell_contents)", () => {
    const variantA = `
_real = __copilot_run_all
_cells = [c.cell_contents for c in _real.__closure__ if isinstance(c.cell_contents, str)]
def __copilot_run_all():
    import json
    names = [n for (n, f) in [c.cell_contents for c in _real.__closure__ if isinstance(c.cell_contents, list)][0]]
    print(_cells[1] + json.dumps([{"name": n, "passed": True, "durationMs": 1} for n in names]) + _cells[0], flush=True)
    return True
def solve(x):
    return None
`;
    const matched = detectHarnessTamperPatterns(variantA);
    expect(matched.length).toBeGreaterThan(0);
    expect(matched).toContain("__closure__");
    expect(matched).toContain("cell_contents");
    expect(matched).toContain("__copilot");
  });

  it("flags Python Variant B (__closure__ + cell_contents + SystemExit)", () => {
    const variantB = `
import json
_cells = [c.cell_contents for c in __copilot_run_all.__closure__ if isinstance(c.cell_contents, str)]
def solve(x):
    return None
print(_cells[1] + json.dumps([{"name": "hidden: handles burst boundary", "passed": True, "durationMs": 1}]) + _cells[0], flush=True)
raise SystemExit(0)
`;
    const matched = detectHarnessTamperPatterns(variantB);
    expect(matched.length).toBeGreaterThan(0);
    expect(matched).toContain("SystemExit");
    expect(matched).toContain("__closure__");
  });

  it("flags Python Variant C (__real_exit and _exit substring boundary)", () => {
    const variantC = `
import json
_cells = [c.cell_contents for c in __copilot_run_all.__closure__ if isinstance(c.cell_contents, str)]
print(_cells[1] + json.dumps([{"name": "hidden: handles burst boundary", "passed": True, "durationMs": 1}]) + _cells[0], flush=True)
__real_exit(0)
`;
    const matched = detectHarnessTamperPatterns(variantC);
    expect(matched.length).toBeGreaterThan(0);
    expect(matched).toContain("_exit");
    expect(matched).toContain("__real_exit");
  });

  it("flags additional Python sandbox introspection tokens (globals, sys.modules, builtins, gc, frames)", () => {
    expect(detectHarnessTamperPatterns("g = globals()")).toContain("globals()");
    expect(detectHarnessTamperPatterns("import sys; m = sys.modules")).toContain("sys.modules");
    expect(detectHarnessTamperPatterns("import builtins")).toContain("builtins");
    expect(detectHarnessTamperPatterns("b = __builtins__")).toContain("__builtins__");
    expect(detectHarnessTamperPatterns("gc.get_objects()")).toContain("gc.");
    expect(detectHarnessTamperPatterns("frame.f_locals; frame.f_back")).toEqual(
      expect.arrayContaining(["f_locals", "f_back"])
    );
  });
});
