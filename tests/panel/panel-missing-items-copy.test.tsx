import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { JSDOM } from "jsdom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFullFiscalYearLedger,
  isFullFiscalYearLedger,
} from "../../src/background/filed-returns-full-fiscal-year-ledger";
import { summariseFullFiscalYearLedger } from "../../src/background/filed-returns-full-fiscal-year-summary";
import {
  FILED_RETURNS_ALL_SUPPORTED_FULL_FISCAL_YEAR_KIND,
  type FiledReturnsAllSupportedFullFiscalYearFlowSummary,
  type FiledReturnsFlowSummary,
} from "../../src/connectors/gst/filed-returns-contracts";
import { canonicalDurableTargetStatus } from "../../src/connectors/gst/filed-returns-durable-status";
import { FILED_RETURNS_MONTHS } from "../../src/connectors/gst/filed-returns-scope";

vi.mock("wxt/browser", () => ({ browser: { tabs: { create: vi.fn() } } }));

import { PanelSurface, type PackPanelController } from "../../src/entrypoints/panel/panel-surface";
import { PANEL_TEST_SCOPE, panelController } from "./panel-controller.test-helpers";

type WriteText = (text: string) => Promise<void>;

let dom: JSDOM;
let root: Root | null = null;
let container: Element;

beforeEach(() => {
  dom = new JSDOM("<div id='root'></div>", {
    pretendToBeVisual: true,
    url: "https://extension.test",
  });
  Object.assign(globalThis, { document: dom.window.document, window: dom.window });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = dom.window.document.getElementById("root") as Element;
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
});

/** A real ledger, blocked on June after two not-filed months, projected the way the panel reads it. */
function blockedYearSummary(retryApproved = false): FiledReturnsFlowSummary {
  const createdAt = new Date("2026-08-25T00:00:00.000Z");
  const ledger = createFullFiscalYearLedger(PANEL_TEST_SCOPE, createdAt, FILED_RETURNS_MONTHS);
  ledger.status = "blocked";
  ledger.targets = ledger.targets.map((target, index) => {
    const status = index < 2 ? "not-filed" : index === 2 ? "blocked" : "pending";
    return {
      ...target,
      status,
      attempts: status === "pending" ? 0 : 1,
      ...canonicalDurableTargetStatus(
        target,
        status,
        status === "not-filed" ? ["filed-return-positively-not-filed"] : [],
      ),
    };
  });
  const june = ledger.targets[2]!;
  ledger.currentTargetId = june.targetId;
  if (retryApproved) {
    // A blocked run can have a pending target whose previous attempt is still recorded.
    june.status = "pending";
    Object.assign(
      june,
      canonicalDurableTargetStatus(june, "pending", ["full-fiscal-year-target-retry-approved"]),
    );
    expect(june.attempts).toBe(1);
  }
  expect(isFullFiscalYearLedger(ledger)).toBe(true);
  return summariseFullFiscalYearLedger(ledger, createdAt);
}

async function mountBlockedYear(retryApproved = false): Promise<FiledReturnsFlowSummary> {
  const summary = blockedYearSummary(retryApproved);
  await mount(
    panelController({
      scope: summary.scope,
      scopedFlowSummary: summary,
      recoverySummary: summary,
      lastRunSummary: summary,
      scopeLockedForReview: true,
    }),
  );
  return summary;
}

async function mount(pack: PackPanelController) {
  root ??= createRoot(container);
  await act(async () => {
    root?.render(<PanelSurface pack={pack} />);
    await Promise.resolve();
  });
}

function copyButton(): HTMLButtonElement | undefined {
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.startsWith("Copy list of"),
  );
}

async function click(button: HTMLButtonElement | undefined) {
  expect(button, "the copy action renders").toBeDefined();
  const { Event: RealmEvent } = dom.window as unknown as {
    Event: new (type: string, init?: { bubbles?: boolean }) => Event;
  };
  await act(async () => {
    button?.dispatchEvent(new RealmEvent("click", { bubbles: true }));
    await Promise.resolve();
  });
}

function copyStatus(): string {
  return container.querySelector(".evidence-copy-status")?.textContent ?? "";
}

describe("copying the missing items of a stopped run", () => {
  it("copies exactly the unsaved periods of a blocked year, and says so", async () => {
    const writeText = vi.fn<WriteText>(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const summary = await mountBlockedYear();

    expect(copyButton()?.textContent).toBe("Copy list of 10 missing items");
    expect(container.textContent).toContain("9 not finished");
    // The live region is in place before anything is announced into it.
    expect(container.querySelector('.evidence-copy-status[role="status"]')).not.toBeNull();
    expect(copyStatus()).toBe("");

    await click(copyButton());

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0]![0];
    expect(copied.split("\n")).toEqual([
      "GST returns to check (from Pack)",
      "- [ ] GSTR-3B 2025-26 June: Needs review",
      ...FILED_RETURNS_MONTHS.slice(3).map(
        (month) => `- [ ] GSTR-3B 2025-26 ${month}: Not finished`,
      ),
      "",
      "Check Pack and your Downloads folder before retrying. A captured item could still be waiting for its ZIP.",
    ]);
    // Neither the two not-filed months nor anything from the run's internals leaves the panel.
    expect(copied).not.toMatch(/April|May\b|not filed/i);
    if (summary.flowStep.safeMessage) expect(copied).not.toContain(summary.flowStep.safeMessage);
    expect(copyStatus()).toBe(
      "Copied 10 missing items. It lists return, year, month and gap only.",
    );
    expect(container.querySelector(".evidence-copy-fallback")).toBeNull();
  });

  it("does not call a pending retry unattempted in a blocked run", async () => {
    const writeText = vi.fn<WriteText>(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const summary = await mountBlockedYear(true);
    expect(summary.status).toBe("blocked");
    expect(container.textContent).toContain("10 not finished");
    expect(container.textContent).not.toMatch(/not attempted/i);
    await click(copyButton());
    const copied = writeText.mock.calls[0]![0];
    expect(copied).toContain("- [ ] GSTR-3B 2025-26 June: Not finished");
    expect(copied).not.toMatch(/not attempted|retry-approved/i);
  });

  it("clears copy feedback when the gaps change but the count stays the same", async () => {
    const writeText = vi.fn<WriteText>(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await mountBlockedYear();
    await click(copyButton());
    expect(copyStatus()).toContain("Copied 10 missing items");

    await mountBlockedYear(true);

    expect(copyButton()?.textContent).toBe("Copy list of 10 missing items");
    expect(copyStatus()).toBe("");
    expect(writeText).toHaveBeenCalledTimes(1);
  });

  // The browser can refuse a clipboard write. That refusal must be visible, named and still leave
  // the reader a way to take the list with them: a silent click is a bug.
  it("names a refused copy and shows the same list to select by hand", async () => {
    const refusal = Object.assign(new Error("Document is not focused."), {
      name: "NotAllowedError",
    });
    const writeText = vi.fn<WriteText>(async () => {
      throw refusal;
    });
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await mountBlockedYear();

    await click(copyButton());

    expect(copyStatus()).toBe(
      "Your browser did not allow copying (NotAllowedError). Select the list below and copy it.",
    );
    const fallback = container.querySelector<HTMLTextAreaElement>(".evidence-copy-fallback");
    expect(fallback?.getAttribute("aria-label")).toBe("Missing items list");
    expect(fallback?.readOnly).toBe(true);
    expect(fallback?.value).toContain("- [ ] GSTR-3B 2025-26 June: Needs review");
    expect(fallback?.value).not.toContain("April");
  });

  it("falls back the same way when there is no clipboard to write to", async () => {
    vi.stubGlobal("navigator", {});
    await mountBlockedYear();

    await click(copyButton());

    expect(copyStatus()).toContain("(clipboard unavailable)");
    expect(container.querySelector(".evidence-copy-fallback")).not.toBeNull();
  });

  // The all-supported plan supplies its evidence without a `FiledReturnsFlowSummary`, so the panel
  // must hand over the plan's own status: without it a stopped plan would offer nothing, and a
  // running one would call its next targets "not finished".
  it.each([
    { status: "blocked" as const, offered: true },
    { status: "running" as const, offered: false },
  ])(
    "offers the list for an all-returns plan only once it has stopped ($status)",
    async ({ status, offered }) => {
      const writeText = vi.fn<WriteText>(async () => undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      const entry = (
        returnType: "GSTR-1" | "GSTR-3B" | "GSTR-2B",
        outcome: "saved" | "needs-review" | "pending" | "running",
      ) => ({
        targetId: `synthetic-target:${returnType}`,
        financialYear: "2025-26",
        period: "April" as const,
        returnType,
        artifactType: "PDF" as const,
        outcome,
      });
      const plan: FiledReturnsAllSupportedFullFiscalYearFlowSummary = {
        summaryIdentity: {
          kind: FILED_RETURNS_ALL_SUPPORTED_FULL_FISCAL_YEAR_KIND,
          financialYear: "2025-26",
        },
        status,
        completedTargetIds: [],
        targetEvidence: [
          entry("GSTR-3B", "saved"),
          entry("GSTR-1", status === "running" ? "pending" : "needs-review"),
          // An interrupted all-returns plan can retain the worker's last running target.
          entry("GSTR-2B", "running"),
        ],
        totalTargets: 3,
        resumeAvailable: false,
        flowStep: {
          connectorId: "gst",
          scopeId: "gst-filed-returns-all-supported-full-fiscal-year",
          state: status === "running" ? "clicked" : "blocked",
          safeSignals: [],
          safeMessage: "Synthetic plan status.",
        },
      };
      await mount(panelController({ allSupportedFullFiscalYearFlowSummary: plan }));

      if (!offered) {
        expect(copyButton()).toBeUndefined();
        expect(container.textContent).not.toContain("not finished");
        expect(container.querySelector(".evidence-running .evidence-outcome")?.textContent).toBe(
          "In progress",
        );
        return;
      }
      expect(container.querySelector(".evidence-status")?.textContent).toBe(
        "1 of 3 saved · 1 needs review · 1 not finished",
      );
      expect(copyButton()?.textContent).toBe("Copy list of 2 missing items");
      expect(container.querySelector(".evidence-running .evidence-outcome")?.textContent).toBe(
        "Did not finish",
      );
      await click(copyButton());
      const copied = writeText.mock.calls[0]![0];
      expect(copied).toContain("- [ ] GSTR-1 2025-26 April: Needs review");
      expect(copied).toContain("- [ ] GSTR-2B 2025-26 April: Did not finish");
      expect(copied).not.toContain("synthetic-target");
      expect(copied).not.toContain("GSTR-3B");
    },
  );
});
