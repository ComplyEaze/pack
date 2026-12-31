import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type {
  FiledReturnsFlowSummary,
  FiledReturnsTargetEvidence,
} from "../../src/connectors/gst/filed-returns-contracts";
import { FULL_FISCAL_YEAR_PERIOD } from "../../src/connectors/gst/filed-returns-scope";
import {
  TargetEvidence,
  buildMissingItemsChecklist,
} from "../../src/entrypoints/popup/target-evidence";

describe("per-target evidence", () => {
  const summaryWith = (targetEvidence: FiledReturnsTargetEvidence[]): FiledReturnsFlowSummary => ({
    scope: {
      artifactType: "PDF",
      financialYear: "2026-27",
      period: FULL_FISCAL_YEAR_PERIOD,
      returnType: "GSTR-3B",
    },
    status: "partial",
    completedPeriods: targetEvidence
      .filter((entry) => entry.outcome === "saved" || entry.outcome === "not-filed")
      .map((entry) => entry.period),
    targetEvidence,
    totalPeriods: targetEvidence.length,
    updatedAt: "2026-08-23T12:00:00.000Z",
    flowStep: {
      connectorId: "gst",
      scopeId: "gst-filed-returns-gstr3b-pdf-private-v0",
      state: "downloaded",
      safeMessage: "",
      safeSignals: [],
    },
  });

  // The count behind "12 periods saved as one ZIP" groups `downloaded` with
  // `not-filed`, so a year where the taxpayer filed nothing read as twelve saved
  // files. The status line here counts saved files only.
  it("counts saved files rather than finished periods", () => {
    const markup = renderToStaticMarkup(
      <TargetEvidence
        summary={summaryWith([
          { period: "April", outcome: "saved" },
          { period: "May", outcome: "not-filed" },
          { period: "June", outcome: "not-filed" },
        ])}
      />,
    );

    expect(markup).toContain("1 of 3 saved");
    expect(markup).not.toContain("3 of 3");
  });

  // An aggregate cannot express a partially-settled run. This is the case #190
  // was filed from: something finished, something did not, and one number
  // cannot say both.
  it("names the period that needs review beside the ones that did not", () => {
    const markup = renderToStaticMarkup(
      <TargetEvidence
        summary={summaryWith([
          { period: "April", outcome: "saved" },
          { period: "May", outcome: "needs-review" },
        ])}
      />,
    );

    expect(markup).toContain("1 needs review");
    expect(markup).toContain("May");
    expect(markup).toContain("Needs review");
  });

  // Only `saved` asserts correlated download evidence. A manual observation is
  // a person's report, and the runtime already refuses to complete a target on
  // one -- this is that refusal made visible rather than a second opinion.
  it("does not present a manual observation as a saved file", () => {
    const markup = renderToStaticMarkup(
      <TargetEvidence summary={summaryWith([{ period: "April", outcome: "needs-review" }])} />,
    );

    expect(markup).toContain("0 of 1 saved");
    expect(markup).not.toContain("Saved");
  });

  it("names a not-generated statement without counting it as a saved file", () => {
    const summary = summaryWith([{ period: "April", outcome: "not-generated" }]);
    summary.scope = { ...summary.scope, artifactType: "EXCEL", returnType: "GSTR-2B" };

    const markup = renderToStaticMarkup(<TargetEvidence summary={summary} />);

    expect(markup).toContain("April");
    expect(markup).toContain("Not generated");
    expect(markup).toContain("0 of 1 saved");
    expect(markup).not.toContain("Saved");
    expect(markup).not.toContain("Needs review");
  });

  // A quarterly (QRMP) filer has no GSTR-3B for months 1-2 of a quarter. That is neither a claim
  // that the taxpayer failed to file nor something to review.
  it("names a quarterly filer's month 1-2 without saying not filed or counting it saved", () => {
    const markup = renderToStaticMarkup(
      <TargetEvidence
        summary={summaryWith([
          { period: "April", outcome: "quarterly-no-monthly-return" },
          { period: "May", outcome: "quarterly-no-monthly-return" },
        ])}
      />,
    );

    expect(markup.match(/In quarterly return/g)).toHaveLength(2);
    expect(markup).toContain("0 of 2 saved");
    expect(markup).not.toContain("Not filed");
    expect(markup).not.toContain("Needs review");
  });

  // Live 2026-09-22: a taxpayer registered from July read "Not filed" for GSTR-2B April-June,
  // periods the Returns Dashboard does not offer. Nobody files an auto-drafted statement.
  it("never says a GSTR-2B statement was not filed, in a single-return run", () => {
    const summary = summaryWith([
      { period: "April", outcome: "not-filed" },
      { period: "May", outcome: "not-filed" },
    ]);
    summary.scope = { ...summary.scope, artifactType: "EXCEL", returnType: "GSTR-2B" };

    const markup = renderToStaticMarkup(<TargetEvidence summary={summary} />);

    expect(markup).not.toContain("Not filed");
    expect(markup.match(/Not generated/g)).toHaveLength(2);
    expect(markup).toContain("0 of 2 saved");
  });

  it("says not generated for GSTR-2B and not filed for a filed return, grouped by return", () => {
    const entry = (returnType: "GSTR-1" | "GSTR-2B") => ({
      targetId: `${returnType}-April`,
      financialYear: "2025-26",
      period: "April" as const,
      returnType,
      artifactType: "PDF" as const,
      outcome: "not-filed" as const,
    });

    const markup = renderToStaticMarkup(
      <TargetEvidence evidence={[entry("GSTR-1"), entry("GSTR-2B")]} groupByReturn />,
    );

    expect(markup.match(/Not filed/g)).toHaveLength(1);
    expect(markup.match(/Not generated/g)).toHaveLength(1);
    expect(markup.indexOf("Not filed")).toBeLessThan(markup.indexOf("GSTR-2B"));
  });

  it("renders nothing when the run carries no per-target evidence", () => {
    const summary = summaryWith([{ period: "April", outcome: "saved" }]);
    delete summary.targetEvidence;

    expect(renderToStaticMarkup(<TargetEvidence summary={summary} />)).toBe("");
    expect(renderToStaticMarkup(<TargetEvidence summary={null} />)).toBe("");
  });
  // Every artifact missing from a `partly-saved` period is one the portal itself said does not
  // exist (a GSTR-1 period without e-invoice details has no Excel). "Partly saved" read as a
  // failure to a reader (2026-09-17), so the period counts as saved and the line says why some
  // formats are absent, instead of sending the reader looking for a missing file.
  it("counts a period with everything the portal offered as saved, and says why formats are missing", () => {
    const markup = renderToStaticMarkup(
      <TargetEvidence
        summary={summaryWith([
          { period: "April", outcome: "saved" },
          { period: "May", outcome: "partly-saved" },
        ])}
      />,
    );

    expect(markup).toContain("2 of 2 saved");
    expect(markup).toContain("1 without a format the portal does not have");
    expect(markup).not.toMatch(/partly saved/i);
  });

  // The word carries the meaning, not the hue: the row reads the same to someone
  // who cannot separate the colours.
  it("names the period saved in the row, with the reason formats are missing", () => {
    const markup = renderToStaticMarkup(
      <TargetEvidence summary={summaryWith([{ period: "April", outcome: "partly-saved" }])} />,
    );

    // One line at panel width: the count line above carries the full reason.
    expect(markup).toContain(">Saved · format n/a<");
    expect(markup).not.toMatch(/partly saved/i);
    expect(markup).toContain("evidence-partly-saved");
  });
});

describe("missing-items checklist", () => {
  const allSupported = (
    returnType: "GSTR-1" | "GSTR-3B" | "GSTR-2B",
    period: "April" | "May" | "June",
    outcome: FiledReturnsTargetEvidence["outcome"],
  ) => ({
    targetId: `ledger-synthetic-7f3a:${returnType}:${period}`,
    financialYear: "2025-26",
    period,
    returnType,
    artifactType: "PDF" as const,
    outcome,
  });

  // Saved, partly-saved (a format the portal does not have), not filed, not generated and
  // in-quarterly-return are all answered. Only what Pack has no confirmed file for is listed.
  it("lists only the targets a stopped run has no confirmed file for", () => {
    const checklist = buildMissingItemsChecklist(
      [
        allSupported("GSTR-3B", "April", "saved"),
        allSupported("GSTR-3B", "May", "partly-saved"),
        allSupported("GSTR-3B", "June", "quarterly-no-monthly-return"),
        allSupported("GSTR-1", "April", "not-filed"),
        allSupported("GSTR-1", "May", "needs-review"),
        allSupported("GSTR-1", "June", "captured"),
        allSupported("GSTR-2B", "April", "not-generated"),
        allSupported("GSTR-2B", "May", "running"),
        allSupported("GSTR-2B", "June", "pending"),
      ],
      {},
      "blocked",
    );

    expect(checklist).toEqual({
      itemCount: 4,
      text: [
        "GST returns to check (from Pack)",
        "- [ ] GSTR-1 2025-26 May: Needs review",
        "- [ ] GSTR-1 2025-26 June: Captured, ZIP not confirmed",
        "- [ ] GSTR-2B 2025-26 May: Did not finish",
        "- [ ] GSTR-2B 2025-26 June: Not finished",
        "",
        "Check Pack and your Downloads folder before retrying. A captured item could still be waiting for its ZIP.",
      ].join("\n"),
    });
    // Redaction: no IDs, and no portal answer about whether the taxpayer filed.
    expect(checklist?.text).not.toContain("ledger-synthetic");
    expect(checklist?.text).not.toMatch(/not filed|not generated|quarterly/i);
  });

  it("distinguishes a captured file from a delivered ZIP", () => {
    const checklist = buildMissingItemsChecklist(
      [allSupported("GSTR-1", "June", "captured")],
      {},
      "blocked",
    );
    expect(checklist?.text).toContain("Captured, ZIP not confirmed");
    expect(checklist?.text).toContain("A captured item could still be waiting for its ZIP.");
    expect(checklist?.text).not.toContain("download again");
  });

  // `needs-review` collapses failed, blocked, cancelled, unconfirmed and manually observed. The
  // checklist must not invent the distinction the evidence dropped.
  it("never splits needs review into failed or unconfirmed", () => {
    const checklist = buildMissingItemsChecklist(
      [allSupported("GSTR-1", "April", "needs-review")],
      {},
      "partial",
    );

    expect(checklist?.text).toContain("GSTR-1 2025-26 April: Needs review");
    expect(checklist?.text).not.toMatch(/failed|download unconfirmed/i);
  });

  it("offers nothing while the run is still going or its status is unknown", () => {
    const evidence = [allSupported("GSTR-1", "April", "pending")];

    expect(buildMissingItemsChecklist(evidence, {}, "running")).toBeNull();
    expect(buildMissingItemsChecklist(evidence, {}, undefined)).toBeNull();
  });

  it("offers nothing when every target is answered", () => {
    expect(
      buildMissingItemsChecklist(
        [allSupported("GSTR-3B", "April", "saved"), allSupported("GSTR-1", "April", "not-filed")],
        {},
        "complete",
      ),
    ).toBeNull();
  });

  // Fail closed: a typed field is not proof of a safe value. A row whose identity does not pass
  // the scope validators is counted, so the total stays honest, but nothing from it is copied.
  it("counts a row it cannot validate without copying any of its fields", () => {
    const checklist = buildMissingItemsChecklist(
      [
        { period: "April", outcome: "needs-review" },
        { period: "April 27AAAAA0000A1Z5", outcome: "needs-review" },
      ],
      { financialYear: "2025-26", returnType: "GSTR-3B" },
      "blocked",
    );

    expect(checklist?.itemCount).toBe(2);
    expect(checklist?.text).toContain("- [ ] GSTR-3B 2025-26 April: Needs review");
    expect(checklist?.text).toContain(
      "- [ ] 1 more item Pack cannot name here: see the Pack panel",
    );
    expect(checklist?.text).not.toContain("27AAAAA0000A1Z5");

    expect(
      buildMissingItemsChecklist(
        [{ period: "April", outcome: "pending" }],
        { financialYear: "FY 2025-26 (Acme Traders)", returnType: "GSTR-3B" },
        "cancelled",
      )?.text,
    ).not.toContain("Acme");
  });

  it("counts unfinished targets only after a run stops", () => {
    const evidence = [
      { period: "April", outcome: "needs-review" as const },
      { period: "May", outcome: "pending" as const },
      { period: "June", outcome: "pending" as const },
    ];
    const blocked = { ...summaryWithStatus(evidence), status: "blocked" as const };
    const running = { ...summaryWithStatus(evidence), status: "running" as const };

    const blockedMarkup = renderToStaticMarkup(<TargetEvidence summary={blocked} />);
    expect(blockedMarkup).toContain("2 not finished");
    expect(blockedMarkup).toContain("Copy list of 3 missing items");

    const runningMarkup = renderToStaticMarkup(<TargetEvidence summary={running} />);
    expect(runningMarkup).not.toContain("not finished");
    expect(runningMarkup).not.toContain("Copy list");
  });

  function summaryWithStatus(
    targetEvidence: FiledReturnsTargetEvidence[],
  ): FiledReturnsFlowSummary {
    return {
      scope: {
        artifactType: "PDF",
        financialYear: "2025-26",
        period: FULL_FISCAL_YEAR_PERIOD,
        returnType: "GSTR-3B",
      },
      status: "partial",
      completedPeriods: [],
      targetEvidence,
      totalPeriods: targetEvidence.length,
      flowStep: {
        connectorId: "gst",
        scopeId: "gst-filed-returns-gstr3b-pdf-private-v0",
        state: "blocked",
        safeMessage: "",
        safeSignals: [],
      },
    };
  }
});
