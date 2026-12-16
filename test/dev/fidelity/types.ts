/**
 * Shared types for the screen fidelity audit capture & HTML report (SAP-1 / SAP-2).
 */

export type AuditMethod = "webgui" | "fiori" | "sapgui" | "diag" | "webdynpro";

export type ScreenDomain =
  | "Navigation"
  | "ABAP Dev"
  | "Basis & Admin"
  | "Data & Tables"
  | "SD (Order-to-Cash)"
  | "MM (Procure-to-Pay)"
  | "Master Data"
  | "FI-CO"
  | "Fiori Launchpad"
  | "Fiori Elements V4"
  | "Fiori Elements V2"
  | "Fiori Freestyle"
  | "Fiori Analytical"
  | "Fiori Overview (OVP)"
  | "Fiori Technical"
  | "Fiori Embedded WebGUI";

export type AuditAction = Record<string, unknown>;

export interface ClassicScreenSpec {
  id: string;
  title: string;
  domain: ScreenDomain;
  tcode: string;
  notes?: string;
  /** Actions to reach this screen from Easy Access (or from the previous screen if `fromPrev` is true). */
  steps: AuditAction[];
  /** If true, run `steps` directly from the previous screen without resetting to Easy Access first. */
  fromPrev?: boolean;
  /** Optional extra cleanup steps after capturing (e.g. close a popup before next screen). */
  cleanup?: AuditAction[];
  /** Optional wait (ms) after the final step before capturing. */
  settleMs?: number;
  /** True if the step temporarily enters a create/change popup that must be cancelled (never saved). */
  cancelsAfter?: boolean;
  /**
   * True if the target is a popup (F1 help, F4, Select Views, a dialog-box
   * initial screen). Otherwise first-use popups are cleared before the
   * capture, and a popup left on top marks the capture not ready.
   */
  popupExpected?: boolean;
  /** Regex (case-insensitive, multiline) the compact view must match to count as the target, e.g. "PROGRAM SAPLSLVC_FULLSCREEN". */
  expect?: string;
}

export interface FioriScreenSpec {
  id: string;
  title: string;
  domain: ScreenDomain;
  /** Launchpad hash intent, e.g. "#SalesOrder-manageV2". Omit when `fromPrev` is true. */
  app?: string;
  notes?: string;
  /** Optional actions to execute after the app loads (e.g. press Go, open Value Help, click first row). */
  steps?: AuditAction[];
  /** If true, stay on the current page from the previous screen instead of navigating to `app`. */
  fromPrev?: boolean;
  /** Optional cleanup actions after capture (e.g. Escape to close dialog/popover). */
  cleanup?: AuditAction[];
  /** Optional wait (ms) after load/steps before capturing. */
  settleMs?: number;
  /** True if an embedded Web GUI iframe is expected inside the Fiori launchpad. */
  embeddedWebgui?: boolean;
}

export interface Anomaly {
  severity: "high" | "medium" | "low";
  code: string;
  message: string;
}

export interface GuardAuditEntry {
  actionLabel: string;
  action: AuditAction;
  risk: "read" | "navigate" | "commit";
  allowedUnderWriteOff: boolean;
  reason: string;
  /** Rated by this file's own label and key rules, not by the surface's assess: a heuristic, not the product guard. */
  heuristic?: true;
}

export interface CaptureMetrics {
  compactChars: number;
  compactLines: number;
  compactTokens: number;
  fullChars: number;
  fullLines: number;
  fullTokens: number;
  rawChars: number;
  rawNodes: number;
  compactSavingsPct: number;
  /** Estimated visible interactive/content elements in the compact view. */
  viewElements: number;
  /** Compact tokens per estimated view element. */
  tokensPerElement: number;
  /** Elapsed milliseconds for sap_look (compact) and full capture. */
  lookCompactMs: number;
  lookFullMs: number;
  rawDumpMs: number;
  screenshotMs: number;
}

/** Whether the capture shows the target, as the runner judged it before capturing. */
export interface CaptureReadiness {
  ready: boolean;
  reason?: string;
  /** Fiori: view lines that are not launchpad chrome. */
  appLines?: number;
  /** Classic: first-use popups cleared before the capture. */
  dismissed?: string[];
}

export interface ScreenRecord {
  id: string;
  method: AuditMethod;
  system: string;
  title: string;
  domain: ScreenDomain;
  /** Tcode or Fiori app intent. */
  target: string;
  notes?: string;
  capturedAt: string;
  ok: boolean;
  error?: string;
  stepWarnings?: string[];
  /** Relative paths from the run output directory. */
  files: {
    screenshot?: string;
    compact: string;
    full: string;
    rawJson?: string;
    rawHtml?: string;
    rawExtra?: string;
    meta: string;
  };
  metrics: CaptureMetrics;
  anomalies: Anomaly[];
  guardAudit?: {
    totalChecked: number;
    blockedUnderWriteOff: number;
    allowedUnderWriteOff: number;
    /** Entries rated by a heuristic, not by the product guard (see GuardAuditEntry.heuristic). */
    heuristic?: number;
    sample: GuardAuditEntry[];
  };
  /** Absent on captures made before readiness was recorded; `--skip-existing` retakes those. */
  readiness?: CaptureReadiness;
  /** Short raw dump metadata summary for fast table rendering. */
  rawSummary?: Record<string, unknown>;
}

export interface CrossMethodRow {
  id: string;
  title: string;
  domain: ScreenDomain;
  target: string;
  methods: Partial<
    Record<
      AuditMethod,
      {
        ok: boolean;
        compactTokens: number;
        fullTokens: number;
        compactLines: number;
        rawNodes: number;
        viewElements: number;
        tokensPerElement: number;
        anomalies: number;
        highAnomalies: number;
      }
    >
  >;
  parityFlags: string[];
}

export interface RunManifest {
  runId: string;
  generatedAt: string;
  tokenUnit: string;
  tokenModel: string;
  methods: AuditMethod[];
  records: ScreenRecord[];
  crossMethod: CrossMethodRow[];
}
