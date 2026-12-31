import { useState } from "react";
import type {
  FiledReturnsAllSupportedFullFiscalYearTargetEvidence,
  FiledReturnsFlowSummary,
  FiledReturnsTargetOutcome,
} from "../../connectors/gst/filed-returns-contracts";
import { isFiledReturnsReturnType } from "../../connectors/gst/filed-returns-return-types";
import {
  FILED_RETURNS_MONTHS,
  isFiledReturnsFinancialYear,
} from "../../connectors/gst/filed-returns-scope";

type TargetEvidenceEntry =
  | NonNullable<FiledReturnsFlowSummary["targetEvidence"]>[number]
  | FiledReturnsAllSupportedFullFiscalYearTargetEvidence;

type RunStatus = FiledReturnsFlowSummary["status"];

/**
 * One row per planned period, saying what Pack can prove about each.
 *
 * A full-year run reported a single aggregate -- "12 periods saved as one ZIP"
 * -- and an aggregate cannot express a partially-settled run. Worse, the count
 * behind it treats a period the taxpayer never filed as a saved file, because
 * `completedPeriods` groups `downloaded` with `not-filed`. A reader deciding
 * whether anything needs their attention got one number that could not answer
 * the question.
 *
 * Only `saved` asserts correlated download evidence. Everything the runtime
 * cannot prove reads as needing review, including a manual observation -- the
 * runtime already refuses to complete a target on one, and this is that refusal
 * made visible.
 */

const OUTCOME_LABELS: Readonly<Record<FiledReturnsTargetOutcome, string>> = {
  saved: "Saved",
  // Every format missing from such a period is one the portal said does not exist -- the bundle
  // ledger only records a declined-artifact reason as unavailable. "Partly saved" read as a failure
  // and sent the reader looking for a file the portal never had.
  // Short enough for one line at panel width; the count line above names the reason in full.
  "partly-saved": "Saved · format n/a",
  captured: "Captured",
  "not-filed": "Not filed",
  // Not "Not filed": an auto-drafted statement is never filed by the taxpayer, and saying so
  // would put a claim about them on screen that the portal never made.
  "not-generated": "Not generated",
  // A quarterly (QRMP) filer's month 1-2: nothing is missing, the quarter's return covers it.
  "quarterly-no-monthly-return": "In quarterly return",
  "needs-review": "Needs review",
  running: "In progress",
  pending: "Waiting",
};

/**
 * The portal auto-drafts a GSTR-2B statement; nobody files one. A 2B period with no statement --
 * one the Returns Dashboard does not offer -- is recorded under the shared `not-filed` outcome, and
 * reading it out as "Not filed" put a claim about the taxpayer on screen that the portal never made.
 */
function outcomeLabel(outcome: FiledReturnsTargetOutcome, returnType: string | undefined): string {
  const autoDraftedStatement = returnType === "GSTR-2B";
  if (outcome === "not-filed" && autoDraftedStatement) return OUTCOME_LABELS["not-generated"];
  return OUTCOME_LABELS[outcome];
}

// Text, not colour alone. The panel is read in a side strip beside a dense
// portal page, and a glyph that only differs by hue says nothing to a reader who
// cannot separate the hues.
const OUTCOME_GLYPHS: Readonly<Record<FiledReturnsTargetOutcome, string>> = {
  saved: "✓",
  // A tick: everything the portal offered was saved, and nothing here is wrong.
  "partly-saved": "✓",
  // A filled mark for a file Pack holds, an outline for one the browser has
  // confirmed. The difference is the whole point of the column.
  captured: "•",
  "not-filed": "–",
  "not-generated": "–",
  "quarterly-no-monthly-return": "–",
  "needs-review": "!",
  running: "…",
  pending: "·",
};

/**
 * What a stopped run leaves for a person to chase, by outcome. `null` is not a gap.
 *
 * Exhaustive by type, like the outcome tables above: a new outcome must be placed here, and the
 * reassuring default is the one a missing entry would otherwise get.
 *
 * `needs-review` is deliberately one label. It collapses failed, blocked, cancelled,
 * download-unconfirmed and manually-observed targets, and splitting it into "failed" and
 * "unconfirmed" here would claim a distinction the evidence no longer carries. Not filed, not
 * generated and in-quarterly-return are answers from the portal, and a format the portal does not
 * offer is not missing, so none of those is a gap.
 */
const GAP_LABELS: Readonly<Record<FiledReturnsTargetOutcome, string | null>> = {
  saved: null,
  "partly-saved": null,
  "not-filed": null,
  "not-generated": null,
  "quarterly-no-monthly-return": null,
  captured: "Captured, ZIP not confirmed",
  "needs-review": "Needs review",
  running: "Did not finish",
  // Both a new target and one returned to the queue after a retry or resume
  // can be pending. The evidence does not include the number of attempts.
  pending: "Not finished",
};

export interface MissingItemsChecklist {
  itemCount: number;
  text: string;
}

/**
 * A plain-text checklist of the targets a stopped run did not confirm as saved, for the reader to paste
 * wherever they track their filing work.
 *
 * Minimal on purpose: return type, financial year, month and gap only. Those are the reader's own
 * scope selections. Target and ledger IDs, signals, step messages, filenames and anything taken
 * from the portal page are never included. Each field must also pass the same validator that
 * admits it as a scope, and a row that fails is counted but not named. An unexpected value is not
 * copied out just because a typed field held it.
 *
 * `null` while a run is still going or its state is unknown. A waiting target in a live run is not
 * a gap yet.
 */
export function buildMissingItemsChecklist(
  evidence: readonly TargetEvidenceEntry[],
  scope: { financialYear?: string; returnType?: string },
  runStatus: RunStatus | undefined,
): MissingItemsChecklist | null {
  if (!runStatus || !["complete", "partial", "blocked", "cancelled"].includes(runStatus))
    return null;
  const lines: string[] = [];
  let unnamed = 0;
  for (const entry of evidence) {
    const gap = GAP_LABELS[entry.outcome];
    if (gap === null) continue;
    if (!Object.hasOwn(GAP_LABELS, entry.outcome)) {
      unnamed += 1;
      continue;
    }
    const returnType = "returnType" in entry ? entry.returnType : scope.returnType;
    const financialYear = "financialYear" in entry ? entry.financialYear : scope.financialYear;
    const month = FILED_RETURNS_MONTHS.find((candidate) => candidate === entry.period);
    if (
      !isFiledReturnsReturnType(returnType) ||
      !isFiledReturnsFinancialYear(financialYear) ||
      month === undefined
    ) {
      unnamed += 1;
      continue;
    }
    lines.push(`- [ ] ${returnType} ${financialYear} ${month}: ${gap}`);
  }
  if (unnamed > 0) {
    lines.push(
      `- [ ] ${unnamed} more ${unnamed === 1 ? "item" : "items"} Pack cannot name here: see the Pack panel`,
    );
  }
  const itemCount = lines.length - (unnamed > 0 ? 1 : 0) + unnamed;
  if (itemCount === 0) return null;
  return {
    itemCount,
    text: [
      "GST returns to check (from Pack)",
      ...lines,
      "",
      "Check Pack and your Downloads folder before retrying. A captured item could still be waiting for its ZIP.",
    ].join("\n"),
  };
}

export function TargetEvidence({
  summary,
  evidence: suppliedEvidence,
  runStatus: suppliedRunStatus,
  groupByReturn = false,
  foldRows = false,
}: {
  summary?: FiledReturnsFlowSummary | null;
  evidence?: readonly TargetEvidenceEntry[];
  /** The status of the run `evidence` belongs to. Read from `summary` when that is given. */
  runStatus?: RunStatus;
  groupByReturn?: boolean;
  /** A settled run's rows are history: keep the count line, fold the rows. */
  foldRows?: boolean;
}) {
  const evidence = suppliedEvidence ?? summary?.targetEvidence;
  if (!evidence || evidence.length === 0) return null;

  const runStatus = suppliedRunStatus ?? summary?.status;
  const saved = evidence.filter((entry) => entry.outcome === "saved").length;
  const partlySaved = evidence.filter((entry) => entry.outcome === "partly-saved").length;
  const captured = evidence.filter((entry) => entry.outcome === "captured").length;
  const needsReview = evidence.filter((entry) => entry.outcome === "needs-review").length;
  const checklist = buildMissingItemsChecklist(
    evidence,
    {
      ...(summary?.scope.financialYear ? { financialYear: summary.scope.financialYear } : {}),
      ...(summary?.scope.returnType ? { returnType: summary.scope.returnType } : {}),
    },
    runStatus,
  );

  // A stopped plan can retain a running target as well as pending ones. Use the same
  // total as the copy button and account for the two groups already called out above.
  const unfinishedCount = checklist ? checklist.itemCount - captured - needsReview : 0;

  const rowsView = groupByReturn ? (
    <div className="evidence-groups">
      {groupAllSupportedEvidenceByReturn(evidence).map(([returnType, returnEvidence]) => (
        <section className="evidence-group" key={returnType} aria-label={`${returnType} results`}>
          <h3>{returnType}</h3>
          <EvidenceList
            evidence={returnEvidence}
            returnType={returnType}
            stopped={checklist !== null}
          />
        </section>
      ))}
    </div>
  ) : (
    <EvidenceList
      evidence={evidence}
      returnType={summary?.scope.returnType}
      stopped={checklist !== null}
    />
  );

  return (
    <section
      className="evidence"
      aria-label={groupByReturn ? "Per return and period result" : "Per-period result"}
    >
      <p className="evidence-status">
        {/* Counts rows that reached a saved outcome, not periods the plan
            covers: a run of twelve periods where nine were never filed shows
            three, and "12 of 12" would be true of the plan and false of the
            ZIP.

            One row is one planned target, which is not the same as one file --
            a bundle artifact such as `PDF_AND_EXCEL` saves several files from
            a single row, and an all-supported row is one return-period rather
            than one period. The line therefore carries no noun: naming these
            "files" would overstate a single-return run and understate an
            all-supported one, and the ZIP is where a file count is answerable. */}
        <strong>
          {saved + partlySaved} of {evidence.length} saved
        </strong>
        {/* Such a period holds everything the portal offered, so it is in the saved total. Its own
            clause says why some formats are absent, so a reader comparing the line with the ZIP
            can account for them. */}
        {partlySaved > 0 ? (
          <span className="evidence-partly">
            {" "}
            · {partlySaved} without a format the portal does not have
          </span>
        ) : null}
        {captured > 0 ? (
          <span className="evidence-captured"> · {captured} captured, ZIP not confirmed</span>
        ) : null}
        {needsReview > 0 ? (
          <span className="evidence-review"> · {needsReview} needs review</span>
        ) : null}
        {unfinishedCount > 0 ? (
          <span className="evidence-review"> · {unfinishedCount} not finished</span>
        ) : null}
      </p>
      {/* Keyed by the text: a refreshed summary with different gaps must not keep saying the
          previous list was copied. */}
      {checklist ? <MissingItemsCopy checklist={checklist} key={checklist.text} /> : null}
      {foldRows ? (
        <details className="panel-finished-run">
          <summary>Show what this run saved</summary>
          {rowsView}
        </details>
      ) : (
        rowsView
      )}
    </section>
  );
}

type CopyState = { kind: "idle" } | { kind: "copied" } | { kind: "blocked"; reason: string };

/**
 * Copies the checklist on an explicit click, and nowhere else.
 *
 * No `clipboardWrite` permission: a user-initiated write from the focused panel does not need one,
 * and the package verifier forbids it. If the browser refuses anyway, the same text is shown as a
 * selectable field and the refusal is named. A click that changes nothing on screen would be a
 * silent no-op.
 */
function MissingItemsCopy({ checklist }: { checklist: MissingItemsChecklist }) {
  const [state, setState] = useState<CopyState>({ kind: "idle" });
  const noun = checklist.itemCount === 1 ? "item" : "items";

  const copy = async () => {
    const clipboard = globalThis.navigator?.clipboard;
    if (typeof clipboard?.writeText !== "function") {
      setState({ kind: "blocked", reason: "clipboard unavailable" });
      return;
    }
    try {
      await clipboard.writeText(checklist.text);
      setState({ kind: "copied" });
    } catch (error) {
      setState({
        kind: "blocked",
        reason: error instanceof Error && error.name ? error.name : "copy refused",
      });
    }
  };

  return (
    <div className="evidence-gaps">
      <button className="evidence-copy" type="button" onClick={() => void copy()}>
        Copy list of {checklist.itemCount} missing {noun}
      </button>
      {/* Always mounted so the result is announced when it appears. */}
      <p className="evidence-copy-status" role="status">
        {state.kind === "copied"
          ? `Copied ${checklist.itemCount} missing ${noun}. It lists return, year, month and gap only.`
          : state.kind === "blocked"
            ? `Your browser did not allow copying (${state.reason}). Select the list below and copy it.`
            : ""}
      </p>
      {state.kind === "blocked" ? (
        <textarea
          className="evidence-copy-fallback"
          aria-label="Missing items list"
          readOnly
          rows={Math.min(checklist.text.split("\n").length, 8)}
          value={checklist.text}
          onFocus={(event) => event.currentTarget.select()}
        />
      ) : null}
    </div>
  );
}

function EvidenceList({
  evidence,
  returnType,
  stopped,
}: {
  evidence: readonly TargetEvidenceEntry[];
  returnType: string | undefined;
  stopped: boolean;
}) {
  return (
    <ul className="evidence-list">
      {evidence.map((entry) => (
        <li className={`evidence-row evidence-${entry.outcome}`} key={evidenceKey(entry)}>
          <span className="evidence-glyph" aria-hidden="true">
            {OUTCOME_GLYPHS[entry.outcome]}
          </span>
          <span className="evidence-period">{entry.period}</span>
          <span className="evidence-outcome">
            {stopped && entry.outcome === "running"
              ? GAP_LABELS.running
              : outcomeLabel(entry.outcome, "returnType" in entry ? entry.returnType : returnType)}
          </span>
        </li>
      ))}
    </ul>
  );
}

function groupAllSupportedEvidenceByReturn(
  evidence: readonly TargetEvidenceEntry[],
): readonly [string, readonly TargetEvidenceEntry[]][] {
  const groups = new Map<string, TargetEvidenceEntry[]>();
  for (const entry of evidence) {
    const returnType = "returnType" in entry ? entry.returnType : "Selected return";
    groups.set(returnType, [...(groups.get(returnType) ?? []), entry]);
  }
  return [...groups.entries()];
}

function evidenceKey(entry: TargetEvidenceEntry): string {
  return "targetId" in entry ? entry.targetId : entry.period;
}
