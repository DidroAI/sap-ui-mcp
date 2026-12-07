/**
 * Screen audit corpus and safety guardrails for ECC 800 (Classic: Web GUI,
 * SAP GUI Scripting, DIAG) and S/4HANA 2025 Client 300 (Fiori).
 *
 * All steps use read-only or strictly cancelled navigation actions and portable
 * SAP field names / virtual keys so the same classic corpus executes cleanly on
 * Web GUI, SAP GUI Scripting, and DIAG.
 */
import type { AuditAction, ClassicScreenSpec, FioriScreenSpec } from "./types.js";

const ok = (value: string): AuditAction => ({ do: "okcode", value });
const set = (id: string, value: string): AuditAction => ({ do: "set", id, value });
const press = (id: string): AuditAction => ({ do: "press", id });
const select = (id: string): AuditAction => ({ do: "select", id });
const check = (id: string, value: boolean): AuditAction => ({ do: "check", id, value });
const focus = (id: string): AuditAction => ({ do: "focus", id });
const f4 = (id: string): AuditAction => ({ do: "f4", id });
const key = (k: number | string): AuditAction => ({ do: "key", key: k });
const gridPress = (id: string, row: number): AuditAction => ({ do: "grid", id, row, how: "press" });

/** The user SU01 displays: SAP_AUDIT_USER, else the logon user SAP_USER, else SAP*. */
const AUDIT_USER = process.env.SAP_AUDIT_USER?.trim() || process.env.SAP_USER?.trim() || "SAP*";

const UNSAFE_KEY_RE = /^(?:11|f11|save|(?:control|ctrl)(?:\+shift)?\+s|(?:control|ctrl)\+q)$/i;
const UNSAFE_OKCODE_RE =
  /(?:^\/?(?:11|nex|nend|i\d*)$|logoff|logout|\b(?:save|sich|post|buch|delete|dele|activate|release|approve|reject)\b|DYNP_OKCODE=(?:SAVE|SICH|POST|DELE|ACTI))/i;
const UNSAFE_TARGET_RE =
  /(?:btn\[11\]|\b(?:save|sich|post|buch|delete|dele|remove|activate|release|approve|reject|park|hold|discard|submit|logoff|logout)\b|btn(?:save|post|del|acti))/i;
const CREATE_TARGET_RE = /(?:btnnew|\bcreate\b|^new$)/i;

/**
 * Validates that an audit action cannot save, post, activate, delete, or log off.
 * Throws immediately on any unsafe action. Pressing a Create button (e.g. SE38
 * `btnNEW`) is permitted only when `options.cancelsAfter` is true.
 */
export function assertSafeAction(action: AuditAction, options?: { cancelsAfter?: boolean }): void {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    throw new Error(`Unsafe or invalid audit action: ${JSON.stringify(action)}`);
  }
  const verb = String(action.do ?? "")
    .trim()
    .toLowerCase();
  if (!verb) {
    throw new Error(`Audit action missing "do" verb: ${JSON.stringify(action)}`);
  }

  if (verb === "key") {
    const rawKey = String(action.key ?? action.value ?? "").replace(/\s+/g, "");
    if (!rawKey || UNSAFE_KEY_RE.test(rawKey)) {
      throw new Error(`Unsafe key action refused (could save or quit): ${JSON.stringify(action)}`);
    }
    return;
  }

  if (verb === "okcode") {
    const val = String(action.value ?? "").trim();
    if (!val || UNSAFE_OKCODE_RE.test(val)) {
      throw new Error(`Unsafe okcode refused (could save, post, delete, or log off): ${JSON.stringify(action)}`);
    }
    return;
  }

  if (verb === "open") {
    const app = String(action.app ?? "").trim();
    if (/shell-logoff|logoff|DYNP_OKCODE=(?:SAVE|SICH|POST|DELE|ACTI)/i.test(app)) {
      throw new Error(`Unsafe Fiori open intent refused: ${JSON.stringify(action)}`);
    }
    return;
  }

  if (verb === "press" || verb === "click" || verb === "dblclick" || verb === "select" || verb === "toolbar") {
    const targets = [action.id, action.button, action.value]
      .filter((v): v is string => typeof v === "string" && v.trim() !== "")
      .map((v) => v.trim());

    for (const target of targets) {
      if (UNSAFE_TARGET_RE.test(target)) {
        throw new Error(`Unsafe action target "${target}" refused: ${JSON.stringify(action)}`);
      }
      if (CREATE_TARGET_RE.test(target) && options?.cancelsAfter !== true) {
        throw new Error(
          `Create action "${target}" is only allowed on a screen marked cancelsAfter: true with cancel cleanup`,
        );
      }
    }
  }
}

function isCancelAction(action: AuditAction): boolean {
  if (action.do === "key") {
    const k = String(action.key ?? action.value ?? "")
      .trim()
      .toLowerCase();
    return k === "12" || k === "escape" || k === "f12" || k === "3" || k === "f3";
  }
  if (action.do === "okcode") {
    return String(action.value ?? "").trim().toLowerCase() === "/n";
  }
  if (action.do === "press" || action.do === "click") {
    return /\b(no|cancel|close)\b|btn\[12\]|\{no\}/i.test(String(action.id ?? ""));
  }
  return false;
}

/**
 * 130 ECC 800 screens across all 8 classic domains (Navigation, ABAP Dev,
 * Basis & Admin, Data & Tables, SD, MM, Master Data, FI-CO).
 *
 * The first 65 entries are preserved unchanged so `--skip-existing` reuses
 * prior captures cleanly.
 */
export const CLASSIC_CORPUS: ClassicScreenSpec[] = [
  // ---- 1. Navigation ----
  {
    id: "easy-access",
    title: "SAP Easy Access",
    domain: "Navigation",
    tcode: "SESSION_MANAGER",
    notes: "Start screen with favorites/SAP menu tree and image/picture container.",
    steps: [],
  },
  {
    id: "f1-help-popup",
    popupExpected: true,
    title: "VA03 F1 Performance Assistant Popup",
    domain: "Navigation",
    tcode: "VA03",
    notes: "F1 help on Order field (VBAK-VBELN): HTML viewer popup inside classic screen.",
    steps: [ok("/nVA03"), focus("VBAK-VBELN"), key(1)],
    cleanup: [key(12)],
    settleMs: 800,
  },

  // ---- 2. ABAP Dev ----
  {
    id: "se38-initial",
    title: "ABAP Editor: Initial Screen",
    domain: "ABAP Dev",
    tcode: "SE38",
    steps: [ok("/nSE38")],
  },
  {
    id: "se38-attributes-popup",
    popupExpected: true,
    title: "SE38 Program Attributes Popup (GitHub #80 repro)",
    domain: "ABAP Dev",
    tcode: "SE38",
    notes: "Enter Z_AUDIT_TMP, press Create (btnNEW), capture Program Attributes popup, then cancel without saving.",
    steps: [ok("/nSE38"), set("RS38M-PROGRAMM", "Z_AUDIT_TMP"), press("btnNEW")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "se38-editor",
    title: "ABAP Editor: Display RBDAPP01 (PR #73)",
    domain: "ABAP Dev",
    tcode: "SE38",
    notes: "Display mode (F7) ABAP Editor shell for standard report RBDAPP01.",
    steps: [ok("/nSE38"), set("RS38M-PROGRAMM", "RBDAPP01"), key(7)],
    settleMs: 800,
  },
  {
    id: "sa38-rsusr000",
    title: "ABAP Report Selection Screen: RSUSR000",
    domain: "ABAP Dev",
    tcode: "SA38",
    notes: "Selection screen of RSUSR000 via SA38 (F8) showing select-options and parameters.",
    steps: [ok("/nSA38"), set("RS38M-PROGRAMM", "RSUSR000"), key(8)],
  },
  {
    id: "se80-navigator",
    title: "Object Navigator (Splitters + Repository Tree)",
    domain: "ABAP Dev",
    tcode: "SE80",
    notes: "Docking container with splitter, repository tree, and embedded viewer/editor.",
    steps: [ok("/nSE80")],
    settleMs: 1000,
  },
  {
    id: "se11-initial",
    title: "ABAP Dictionary: Initial Screen",
    domain: "ABAP Dev",
    tcode: "SE11",
    steps: [ok("/nSE11")],
  },
  {
    id: "se11-table-vbak",
    title: "Dictionary: Display Table VBAK",
    domain: "ABAP Dev",
    tcode: "SE11",
    steps: [ok("/nSE11"), set("RSRD1-TBMA_VAL", "VBAK"), key(7)],
  },
  {
    id: "se11-table-t001",
    title: "Dictionary: Display Table T001",
    domain: "ABAP Dev",
    tcode: "SE11",
    steps: [ok("/nSE11"), set("RSRD1-TBMA_VAL", "T001"), key(7)],
  },
  {
    id: "se37-fm-display",
    title: "Function Builder: Display RFC_READ_TABLE",
    domain: "ABAP Dev",
    tcode: "SE37",
    steps: [ok("/nSE37"), set("RS38L-NAME", "RFC_READ_TABLE"), key(7)],
  },
  {
    id: "se24-class-display",
    title: "Class Builder: Display CL_SALV_TABLE",
    domain: "ABAP Dev",
    tcode: "SE24",
    steps: [ok("/nSE24"), set("SEOCLASS-CLSNAME", "CL_SALV_TABLE"), key(7)],
  },
  {
    id: "se93-tcode",
    title: "Maintain Transaction: Display VA03",
    domain: "ABAP Dev",
    tcode: "SE93",
    steps: [ok("/nSE93"), set("TSTC-TCODE", "VA03"), key(7)],
  },
  {
    id: "se91-messages",
    title: "Message Maintenance: Display Class V1",
    domain: "ABAP Dev",
    tcode: "SE91",
    steps: [ok("/nSE91"), set("RSDAG-ARBGB", "V1"), key(7)],
  },
  {
    id: "se09-selection",
    title: "Transport Organizer: Initial Selection",
    domain: "ABAP Dev",
    tcode: "SE09",
    steps: [ok("/nSE09")],
  },
  {
    id: "se09-transports",
    title: "Transport Organizer: Request Tree",
    domain: "ABAP Dev",
    tcode: "SE09",
    fromPrev: true,
    steps: [key(8)],
  },

  // ---- 3. Basis & Admin ----
  {
    id: "st22-initial",
    title: "ABAP Runtime Errors (ST22): Initial Screen",
    domain: "Basis & Admin",
    tcode: "ST22",
    steps: [ok("/nST22")],
  },
  {
    id: "sm37-selection",
    title: "Simple Job Selection",
    domain: "Basis & Admin",
    tcode: "SM37",
    steps: [ok("/nSM37")],
  },
  {
    id: "sm37-job-list",
    title: "Job Overview List",
    domain: "Basis & Admin",
    tcode: "SM37",
    fromPrev: true,
    steps: [key(8)],
  },
  {
    id: "sm50-work-processes",
    title: "Process Overview (SM50)",
    domain: "Basis & Admin",
    tcode: "SM50",
    steps: [ok("/nSM50")],
  },
  {
    id: "sm21-syslog",
    title: "System Log: Selection / Display",
    domain: "Basis & Admin",
    tcode: "SM21",
    steps: [ok("/nSM21")],
  },
  {
    id: "sm59-rfc-tree",
    title: "Configuration of RFC Connections (Tree)",
    domain: "Basis & Admin",
    tcode: "SM59",
    steps: [ok("/nSM59")],
  },
  {
    id: "su01-initial",
    title: "User Maintenance: Initial Screen",
    domain: "Basis & Admin",
    tcode: "SU01",
    steps: [ok("/nSU01")],
  },
  {
    id: "su01-user-display",
    title: "Display User",
    domain: "Basis & Admin",
    tcode: "SU01",
    fromPrev: true,
    notes: "Uses SUID_ST_BNAME-BNAME (ECC EHP5+/800 Identity Maintenance) with F7 Display.",
    steps: [set("SUID_ST_BNAME-BNAME", AUDIT_USER), key(7)],
  },
  {
    id: "su01-roles-tab",
    title: "Display User: Roles Tab",
    domain: "Basis & Admin",
    tcode: "SU01",
    fromPrev: true,
    steps: [select("tabpACTG")],
  },
  {
    id: "pfcg-initial",
    title: "Role Maintenance: Initial Screen",
    domain: "Basis & Admin",
    tcode: "PFCG",
    steps: [ok("/nPFCG")],
  },
  {
    id: "spro-initial",
    title: "Customizing: Execute Project (SPRO)",
    domain: "Basis & Admin",
    tcode: "SPRO",
    steps: [ok("/nSPRO")],
  },
  {
    id: "spro-img",
    title: "SAP Reference IMG (Tree)",
    domain: "Basis & Admin",
    tcode: "SPRO",
    fromPrev: true,
    notes: "F5 opens the hierarchical SAP Reference IMG tree.",
    steps: [key(5)],
    settleMs: 1000,
  },
  {
    id: "sm30-initial",
    title: "Maintain Table Views: Initial Screen",
    domain: "Basis & Admin",
    tcode: "SM30",
    steps: [ok("/nSM30")],
  },
  {
    id: "sm12-locks",
    title: "Select Lock Entries (SM12)",
    domain: "Basis & Admin",
    tcode: "SM12",
    steps: [ok("/nSM12")],
  },
  {
    id: "sm04-users",
    title: "User List (SM04)",
    domain: "Basis & Admin",
    tcode: "SM04",
    steps: [ok("/nSM04")],
  },

  // ---- 4. Data & Tables ----
  {
    id: "se16n-selection",
    title: "General Table Display (SE16N): VBAK Selection",
    domain: "Data & Tables",
    tcode: "SE16N",
    steps: [ok("/nSE16N"), set("GD-TAB", "VBAK"), key(0)],
  },
  {
    id: "se16n-result",
    title: "SE16N ALV Grid Result: VBAK (PR #72 Toolbar)",
    domain: "Data & Tables",
    tcode: "SE16N",
    fromPrev: true,
    notes: "Caps rows via GD-MAX_LINES=25 before Execute (F8) to exercise ALV GridView + toolbar.",
    steps: [set("GD-MAX_LINES", "25"), key(8)],
  },
  {
    id: "se16-selection",
    title: "Data Browser (SE16): TVAKT Selection",
    domain: "Data & Tables",
    tcode: "SE16",
    steps: [ok("/nSE16"), set("DATABROWSE-TABLENAME", "TVAKT"), key(0)],
  },
  {
    id: "se16-list",
    title: "Data Browser (SE16): TVAKT EN Classic List",
    domain: "Data & Tables",
    tcode: "SE16",
    fromPrev: true,
    steps: [set("I1-LOW", "EN"), key(8)],
  },

  // ---- 5. SD (Order-to-Cash) ----
  {
    id: "va03-initial",
    title: "Display Sales Order: Initial Screen",
    domain: "SD (Order-to-Cash)",
    tcode: "VA03",
    steps: [ok("/nVA03")],
  },
  {
    id: "va03-overview",
    title: "Display Standard Order 5000: Overview",
    domain: "SD (Order-to-Cash)",
    tcode: "VA03",
    fromPrev: true,
    steps: [set("VBAK-VBELN", "5000"), key(0)],
  },
  {
    id: "va03-header",
    title: "Display Standard Order 5000: Header Data",
    domain: "SD (Order-to-Cash)",
    tcode: "VA03",
    fromPrev: true,
    steps: [press("btnBT_HEAD")],
  },
  {
    id: "va03-header-texts",
    title: "Display Standard Order 5000: Header Texts (Splitter + Tree + Editor)",
    domain: "SD (Order-to-Cash)",
    tcode: "VA03",
    fromPrev: true,
    steps: [select("tabpT\\08")],
  },
  {
    id: "va03-docflow",
    title: "Display Standard Order 5000: Document Flow",
    domain: "SD (Order-to-Cash)",
    tcode: "VA03",
    notes: "F5 from VA03 Overview opens hierarchical Document Flow tree.",
    steps: [ok("/nVA03"), set("VBAK-VBELN", "5000"), key(0), key(5)],
  },
  {
    id: "va01-overview",
    title: "Create Standard Order: Overview (Unsaved)",
    domain: "SD (Order-to-Cash)",
    tcode: "VA01",
    notes: "Opens VA01 OR 1000/10/00 overview with customer 2200 (the \"Sales area redetermined\" information popup is cleared with Enter); never saved.",
    expect: "PROGRAM SAPMV45A\\s+SCREEN 4001\\b",
    steps: [
      ok("/nVA01"),
      set("VBAK-AUART", "OR"),
      set("VBAK-VKORG", "1000"),
      set("VBAK-VTWEG", "10"),
      set("VBAK-SPART", "00"),
      key(0),
      set("KUAGV-KUNNR", "2200"),
      key(0),
    ],
    cancelsAfter: true,
    cleanup: [ok("/n")],
  },
  {
    id: "va05-selection",
    title: "List of Sales Orders: Selection",
    domain: "SD (Order-to-Cash)",
    tcode: "VA05",
    steps: [ok("/nVA05")],
  },
  {
    id: "va05-list",
    title: "List of Sales Orders: ALV Grid (5000..5020)",
    domain: "SD (Order-to-Cash)",
    tcode: "VA05",
    notes:
      "Sold-To Party is cleared first: in the first run Web GUI prefilled it with 2200 from parameter memory (left by VA01), found no orders and stayed on the selection screen.",
    fromPrev: true,
    steps: [set("SVBELN-LOW", "5000"), set("SVBELN-HIGH", "5020"), set("SKUNNR-LOW", ""), set("SKUNNR-HIGH", ""), key(8)],
    expect: "PROGRAM SAPLSLVC_FULLSCREEN",
  },
  {
    id: "vf03-invoice",
    title: "Display Billing Document 90005218",
    domain: "SD (Order-to-Cash)",
    tcode: "VF03",
    steps: [ok("/nVF03"), set("VBRK-VBELN", "90005218"), key(0)],
  },
  {
    id: "vl03n-delivery",
    title: "Display Outbound Delivery 80003404",
    domain: "SD (Order-to-Cash)",
    tcode: "VL03N",
    steps: [ok("/nVL03N"), set("LIKP-VBELN", "80003404"), key(0)],
  },

  // ---- 6. MM (Procure-to-Pay) ----
  {
    id: "me23n-initial",
    title: "Display Purchase Order (ME23N): Initial",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME23N",
    steps: [ok("/nME23N")],
  },
  {
    id: "me23n-po",
    title: "Display Purchase Order 4500017209",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME23N",
    fromPrev: true,
    notes: "Shift+F5 (vkey 17) opens Select Document popup; enter PO 4500017209.",
    steps: [key(17), set("MEPO_SELECT-EBELN", "4500017209"), key(0)],
  },
  {
    id: "me2l-selection",
    title: "Purchasing Documents per Vendor: Selection",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME2L",
    steps: [ok("/nME2L")],
  },
  {
    id: "me2l-list",
    title: "Purchasing Documents per Vendor 1000: Classic List",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME2L",
    fromPrev: true,
    steps: [set("EL_LIFNR-LOW", "1000"), key(8)],
  },
  {
    id: "migo-initial",
    title: "Goods Movement (MIGO): Initial Screen",
    domain: "MM (Procure-to-Pay)",
    tcode: "MIGO",
    steps: [ok("/nMIGO")],
  },
  {
    id: "mmbe-stock",
    title: "Stock Overview (MMBE): M-08 / Plant 1200",
    domain: "MM (Procure-to-Pay)",
    tcode: "MMBE",
    steps: [ok("/nMMBE"), set("MS_MATNR-LOW", "M-08"), set("MS_WERKS-LOW", "1200"), key(8)],
  },
  {
    id: "mb51-selection",
    title: "Material Document List (MB51): Selection",
    domain: "MM (Procure-to-Pay)",
    tcode: "MB51",
    steps: [ok("/nMB51")],
  },
  {
    id: "md04-stock-req",
    title: "Stock/Requirements List (MD04): M-08 / Plant 1200",
    domain: "MM (Procure-to-Pay)",
    tcode: "MD04",
    steps: [ok("/nMD04"), set("RM61R-MATNR", "M-08"), set("RM61R-WERKS", "1200"), key(0)],
  },

  // ---- 7. Master Data ----
  {
    id: "mm03-select-views",
    popupExpected: true,
    title: "Display Material M-08: Select View(s) Popup",
    domain: "Master Data",
    tcode: "MM03",
    steps: [ok("/nMM03"), set("RMMG1-MATNR", "M-08"), key(0)],
  },
  {
    id: "mm03-basic-data",
    title: "Display Material M-08: Basic Data 1",
    domain: "Master Data",
    tcode: "MM03",
    fromPrev: true,
    steps: [press("wnd[1]/tbar[0]/btn[20]"), key(0), set("RMMG1-WERKS", "1200"), key(0)],
  },
  {
    id: "mm03-mrp1",
    title: "Display Material M-08: MRP 1 Tab (Plant 1200)",
    domain: "Master Data",
    tcode: "MM03",
    fromPrev: true,
    steps: [select("tabpSP12")],
  },
  {
    id: "xd03-f4-popup",
    popupExpected: true,
    title: "Display Customer: F4 Value Help Popup",
    domain: "Master Data",
    tcode: "XD03",
    notes: "F4 on RF02D-KUNNR inside XD03's initial modal popup.",
    steps: [ok("/nXD03"), f4("RF02D-KUNNR")],
    cleanup: [key(12), key(12)],
  },
  {
    id: "xd03-customer",
    title: "Display Customer 1000 (1000/10/00): General Data",
    domain: "Master Data",
    tcode: "XD03",
    steps: [
      ok("/nXD03"),
      set("RF02D-KUNNR", "1000"),
      set("RF02D-VKORG", "1000"),
      set("RF02D-VTWEG", "10"),
      set("RF02D-SPART", "00"),
      key(0),
    ],
  },
  {
    id: "xk03-vendor",
    title: "Display Vendor 1001: Address",
    domain: "Master Data",
    tcode: "XK03",
    steps: [ok("/nXK03"), set("RF02K-LIFNR", "1001"), check("RF02K-D0110", true), key(0)],
  },

  // ---- 8. FI-CO ----
  {
    id: "fb03-doc",
    title: "Display Document 185 / 1000 / 2005 (FB03)",
    domain: "FI-CO",
    tcode: "FB03",
    steps: [ok("/nFB03"), set("RF05L-BELNR", "185"), set("RF05L-BUKRS", "1000"), set("RF05L-GJAHR", "2005"), key(0)],
  },
  {
    id: "fb50-initial",
    title: "Enter G/L Account Document (FB50): Initial",
    domain: "FI-CO",
    tcode: "FB50",
    notes: "Opens FB50 (or Company Code modal if BUK unset) and exits cleanly without posting.",
    steps: [ok("/nFB50")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "fbl3n-selection",
    title: "G/L Account Line Item Display (FBL3N): Selection",
    domain: "FI-CO",
    tcode: "FBL3N",
    steps: [ok("/nFBL3N")],
  },
  {
    id: "fbl1n-selection",
    title: "Vendor Line Item Display (FBL1N): Selection",
    domain: "FI-CO",
    tcode: "FBL1N",
    steps: [ok("/nFBL1N")],
  },
  {
    id: "fs00-gl-account",
    title: "G/L Account Master Centrally (FS00)",
    domain: "FI-CO",
    tcode: "FS00",
    steps: [ok("/nFS00")],
  },
  {
    id: "ks03-initial",
    title: "Display Cost Center (KS03): Initial",
    domain: "FI-CO",
    tcode: "KS03",
    notes: "The \"Set Controlling Area\" popup is filled (SAP_AUDIT_KOKRS, default 1000) and confirmed with Enter, never saved as a user parameter.",
    steps: [ok("/nKS03")],
  },

  // ---- 9. Expanded ABAP Dev ----
  {
    id: "se14-db-utility",
    title: "Database Utility (SE14): Initial Screen",
    domain: "ABAP Dev",
    tcode: "SE14",
    steps: [ok("/nSE14")],
  },
  {
    id: "se18-badi",
    title: "BAdI Builder: Definitions Initial Screen (SE18)",
    domain: "ABAP Dev",
    tcode: "SE18",
    steps: [ok("/nSE18")],
  },
  {
    id: "se39-split-editor",
    title: "Splitscreen ABAP Editor (SE39): Initial Screen",
    domain: "ABAP Dev",
    tcode: "SE39",
    steps: [ok("/nSE39")],
  },
  {
    id: "se41-menu-painter",
    title: "Menu Painter (SE41): Initial Screen",
    domain: "ABAP Dev",
    tcode: "SE41",
    steps: [ok("/nSE41")],
  },
  {
    id: "se51-screen-painter",
    title: "Screen Painter (SE51): Initial Screen",
    domain: "ABAP Dev",
    tcode: "SE51",
    steps: [ok("/nSE51")],
  },
  {
    id: "smartforms-initial",
    title: "SAP Smart Forms (SMARTFORMS): Initial Screen",
    domain: "ABAP Dev",
    tcode: "SMARTFORMS",
    steps: [ok("/nSMARTFORMS")],
  },
  {
    id: "se71-sapscript",
    title: "Form Painter: Request (SE71)",
    domain: "ABAP Dev",
    tcode: "SE71",
    steps: [ok("/nSE71")],
  },
  {
    id: "snro-number-range",
    title: "Number Range Object Maintenance (SNRO)",
    domain: "ABAP Dev",
    tcode: "SNRO",
    steps: [ok("/nSNRO")],
  },
  {
    id: "sqvi-quickviewer",
    title: "QuickViewer (SQVI): Initial Screen",
    domain: "ABAP Dev",
    tcode: "SQVI",
    steps: [ok("/nSQVI")],
    cleanup: [key(12), ok("/n")],
  },

  // ---- 10. Expanded Basis, Integration, Monitoring & Security ----
  {
    id: "sm35-batch-input",
    title: "Batch Input: Session Overview (SM35)",
    domain: "Basis & Admin",
    tcode: "SM35",
    steps: [ok("/nSM35")],
  },
  {
    id: "sm36-define-job",
    title: "Define Background Job (SM36)",
    domain: "Basis & Admin",
    tcode: "SM36",
    steps: [ok("/nSM36")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "sm66-global-wp",
    title: "Global Work Process Overview (SM66)",
    domain: "Basis & Admin",
    tcode: "SM66",
    notes: "Live global work process ALV/classic list across application servers.",
    steps: [ok("/nSM66")],
    settleMs: 800,
  },
  {
    id: "st05-sql-trace",
    title: "Performance Trace / SQL Trace (ST05)",
    domain: "Basis & Admin",
    tcode: "ST05",
    steps: [ok("/nST05")],
  },
  {
    id: "st03n-workload",
    title: "Workload Monitor (ST03N)",
    domain: "Basis & Admin",
    tcode: "ST03N",
    notes: "Docking splitters with workload navigation tree and statistics pane.",
    steps: [ok("/nST03N")],
    settleMs: 1200,
  },
  {
    id: "stms-transport",
    title: "Transport Management System (STMS)",
    domain: "Basis & Admin",
    tcode: "STMS",
    steps: [ok("/nSTMS")],
    settleMs: 800,
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "we02-idoc-selection",
    title: "IDoc List (WE02): Selection Screen",
    domain: "Basis & Admin",
    tcode: "WE02",
    steps: [ok("/nWE02")],
  },
  {
    id: "we20-partner-tree",
    title: "Partner Profiles (WE20): Tree + Subscreen",
    domain: "Basis & Admin",
    tcode: "WE20",
    notes: "Collapsible partner type tree paired with partner detail subscreen.",
    steps: [ok("/nWE20")],
    settleMs: 800,
  },
  {
    id: "bd87-idoc-status",
    title: "Status Monitor for ALE Messages (BD87): Selection",
    domain: "Basis & Admin",
    tcode: "BD87",
    steps: [ok("/nBD87")],
  },
  {
    id: "rz11-profile-param",
    title: "Maintain Profile Parameters (RZ11): Initial Screen",
    domain: "Basis & Admin",
    tcode: "RZ11",
    steps: [ok("/nRZ11")],
  },
  {
    id: "sicf-services",
    title: "Maintain Services (SICF): ICF Service Tree",
    domain: "Basis & Admin",
    tcode: "SICF",
    notes: "Executes F8 from initial screen (Hierarchy Type = SERVICE) to open the ICF service tree.",
    steps: [ok("/nSICF"), key(8)],
    settleMs: 1000,
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "strust-trust-tree",
    title: "Trust Manager (STRUST): PSE Tree + Certificate Details",
    domain: "Basis & Admin",
    tcode: "STRUST",
    notes: "PSE navigation tree on left with certificate and trust list panels on right.",
    steps: [ok("/nSTRUST")],
    settleMs: 800,
  },
  {
    id: "scot-connect",
    title: "SAPconnect Administration (SCOT): Tree + Overview",
    domain: "Basis & Admin",
    tcode: "SCOT",
    steps: [ok("/nSCOT")],
    settleMs: 800,
  },
  {
    id: "slg1-app-log",
    title: "Analyze Application Log (SLG1): Selection",
    domain: "Basis & Admin",
    tcode: "SLG1",
    steps: [ok("/nSLG1")],
  },
  {
    id: "su53-auth-check",
    title: "Display Authorization Data (SU53): Tree",
    domain: "Basis & Admin",
    tcode: "SU53",
    steps: [ok("/nSU53")],
    settleMs: 800,
  },
  {
    id: "suim-user-info-tree",
    title: "User Information System (SUIM): Nested Tree",
    domain: "Basis & Admin",
    tcode: "SUIM",
    steps: [ok("/nSUIM")],
    settleMs: 800,
  },
  {
    id: "sp01-spool",
    title: "Output Controller: Spool Requests (SP01): Selection",
    domain: "Basis & Admin",
    tcode: "SP01",
    steps: [ok("/nSP01")],
  },
  {
    id: "scc4-clients",
    title: "Display View Clients: Overview (SCC4)",
    domain: "Basis & Admin",
    tcode: "SCC4",
    notes: "Client overview table control (or cross-client info popup dismissed cleanly on exit).",
    steps: [ok("/nSCC4")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "sm13-update-req",
    title: "Update Requests (SM13): Selection Screen",
    domain: "Basis & Admin",
    tcode: "SM13",
    steps: [ok("/nSM13")],
  },
  {
    id: "al11-sap-dirs",
    title: "SAP Directories (AL11): Classic List",
    domain: "Basis & Admin",
    tcode: "AL11",
    steps: [ok("/nAL11")],
  },

  // ---- 11. Expanded Business / Functional (SD, MM, PP, PM, QM, FI-CO, HR, PS) ----
  {
    id: "va02-change-order",
    title: "Change Standard Order 5000: Overview (VA02)",
    domain: "SD (Order-to-Cash)",
    tcode: "VA02",
    notes:
      "Opens VA02 for order 5000 in edit mode; the \"Consider the subsequent documents\" information popup is cleared with Enter. Never saved; exits cleanly.",
    steps: [ok("/nVA02"), set("VBAK-VBELN", "5000"), key(0)],
    expect: "PROGRAM SAPMV45A\\s+SCREEN 4001\\b",
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "va23-quotation",
    title: "Display Quotation (VA23): Initial Screen",
    domain: "SD (Order-to-Cash)",
    tcode: "VA23",
    steps: [ok("/nVA23")],
  },
  {
    id: "va43-contract",
    title: "Display Contract (VA43): Initial Screen",
    domain: "SD (Order-to-Cash)",
    tcode: "VA43",
    steps: [ok("/nVA43")],
  },
  {
    id: "vk13-condition",
    title: "Display Condition Records (VK13): Initial Screen",
    domain: "SD (Order-to-Cash)",
    tcode: "VK13",
    steps: [ok("/nVK13")],
  },
  {
    id: "vov8-doc-types",
    title: "Maintain Sales Document Types (VOV8): Table Control",
    domain: "SD (Order-to-Cash)",
    tcode: "VOV8",
    steps: [ok("/nVOV8")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "vf05-billing-list",
    title: "List Billing Documents (VF05): Selection",
    domain: "SD (Order-to-Cash)",
    tcode: "VF05",
    steps: [ok("/nVF05")],
  },
  {
    id: "me53n-pr",
    title: "Display Purchase Requisition (ME53N): EnjoySAP Layout",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME53N",
    steps: [ok("/nME53N")],
    settleMs: 800,
  },
  {
    id: "me21n-create-po",
    title: "Create Purchase Order (ME21N): EnjoySAP Editable Containers",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME21N",
    notes: "Opens ME21N EnjoySAP create layout without saving; cancelled cleanly on exit.",
    steps: [ok("/nME21N")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1000,
  },
  {
    id: "me2n-po-list",
    title: "Purchase Orders by PO Number (ME2N): Selection",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME2N",
    steps: [ok("/nME2N")],
  },
  {
    id: "miro-invoice",
    popupExpected: true,
    title: "Enter Incoming Invoice (MIRO): EnjoySAP Tabs / Company Code Popup",
    domain: "MM (Procure-to-Pay)",
    tcode: "MIRO",
    notes: "Opens MIRO (or Company Code modal if BUK unset) and exits cleanly without posting.",
    steps: [ok("/nMIRO")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1000,
  },
  {
    id: "mm60-material-list",
    title: "Materials List (MM60): M-08 / Plant 1200 Result",
    domain: "MM (Procure-to-Pay)",
    tcode: "MM60",
    notes: "Caps selection to Material M-08 and Plant 1200 before Execute (F8).",
    steps: [ok("/nMM60"), set("MS_MATNR-LOW", "M-08"), set("MS_WERKS-LOW", "1200"), key(8)],
  },
  {
    id: "mb52-warehouse-stock",
    title: "List of Warehouse Stocks (MB52): M-08 / Plant 1200",
    domain: "MM (Procure-to-Pay)",
    tcode: "MB52",
    notes: "Caps selection to Material M-08 and Plant 1200 before Execute (F8).",
    steps: [ok("/nMB52"), set("MATNR-LOW", "M-08"), set("WERKS-LOW", "1200"), key(8)],
  },
  {
    id: "mk03-vendor",
    title: "Display Vendor Purchasing (MK03): Initial Screen",
    domain: "Master Data",
    tcode: "MK03",
    steps: [ok("/nMK03")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "me13-info-record",
    title: "Display Purchasing Info Record (ME13): Initial Screen",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME13",
    steps: [ok("/nME13")],
  },
  {
    id: "co03-prod-order",
    title: "Display Production Order (CO03): Initial Screen",
    domain: "MM (Procure-to-Pay)",
    tcode: "CO03",
    steps: [ok("/nCO03")],
  },
  {
    id: "coois-order-info",
    title: "Production Order Information System (COOIS): Selection",
    domain: "MM (Procure-to-Pay)",
    tcode: "COOIS",
    steps: [ok("/nCOOIS")],
  },
  {
    id: "cs03-bom",
    title: "Display Material BOM (CS03): Initial Screen",
    domain: "Master Data",
    tcode: "CS03",
    steps: [ok("/nCS03")],
  },
  {
    id: "ca03-routing",
    title: "Display Routing (CA03): Initial Screen",
    domain: "Master Data",
    tcode: "CA03",
    steps: [ok("/nCA03")],
  },
  {
    id: "cr03-work-center",
    title: "Display Work Center (CR03): Initial Screen",
    domain: "Master Data",
    tcode: "CR03",
    steps: [ok("/nCR03")],
  },
  {
    id: "iw33-pm-order",
    title: "Display Maintenance Order (IW33): Initial Screen",
    domain: "MM (Procure-to-Pay)",
    tcode: "IW33",
    steps: [ok("/nIW33")],
  },
  {
    id: "ie03-equipment",
    title: "Display Equipment (IE03): Initial Screen",
    domain: "Master Data",
    tcode: "IE03",
    steps: [ok("/nIE03")],
  },
  {
    id: "qa32-inspection",
    title: "Inspection Lot Selection (QA32): Selection Screen",
    domain: "MM (Procure-to-Pay)",
    tcode: "QA32",
    steps: [ok("/nQA32")],
  },
  {
    id: "fbl5n-cust-items",
    title: "Customer Line Item Display (FBL5N): Selection",
    domain: "FI-CO",
    tcode: "FBL5N",
    steps: [ok("/nFBL5N")],
  },
  {
    id: "fd03-customer",
    title: "Display Customer Accounting (FD03): Initial Screen",
    domain: "Master Data",
    tcode: "FD03",
    notes: "In ECC the FD03 initial screen is itself a dialog box (SAPMF02D 7106) over an empty main window: the popup is the target.",
    popupExpected: true,
    steps: [ok("/nFD03")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "fk03-vendor",
    title: "Display Vendor Accounting (FK03): Initial Screen",
    domain: "Master Data",
    tcode: "FK03",
    steps: [ok("/nFK03")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "fs10n-gl-balance",
    title: "G/L Account Balance Display (FS10N): Selection",
    domain: "FI-CO",
    tcode: "FS10N",
    steps: [ok("/nFS10N")],
  },
  {
    id: "as03-asset",
    title: "Display Asset Master Record (AS03): Initial Screen",
    domain: "FI-CO",
    tcode: "AS03",
    steps: [ok("/nAS03")],
  },
  {
    id: "aw01n-asset-explorer",
    title: "Asset Explorer (AW01N): Tree + Tabs + ALV",
    domain: "FI-CO",
    tcode: "AW01N",
    notes: "Classic Asset Explorer layout with asset tree, multi-tab detail, and ALV grid.",
    steps: [ok("/nAW01N")],
    settleMs: 1000,
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "ko03-internal-order",
    title: "Display Internal Order (KO03): Initial Screen",
    domain: "FI-CO",
    tcode: "KO03",
    steps: [ok("/nKO03")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "ksb1-co-items",
    title: "Display Actual Cost Line Items for Cost Centers (KSB1)",
    domain: "FI-CO",
    tcode: "KSB1",
    notes: "The \"Set Controlling Area\" popup is filled (SAP_AUDIT_KOKRS, default 1000) and confirmed with Enter, never saved as a user parameter.",
    steps: [ok("/nKSB1")],
    cleanup: [key(12), ok("/n")],
  },
  {
    id: "fb60-vendor-inv",
    title: "Enter Incoming Vendor Invoice (FB60): EnjoySAP Editable",
    domain: "FI-CO",
    tcode: "FB60",
    notes:
      "Opens FB60; the \"Enter Company Code\" popup is filled (SAP_AUDIT_BUKRS, default 1000) and confirmed with Enter. Exits cleanly without posting.",
    expect: '^WINDOW (?:wnd\\[0\\]|0)\\s+"Enter Vendor Invoice',
    steps: [ok("/nFB60")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1000,
  },
  {
    id: "fb70-cust-inv",
    title: "Enter Outgoing Customer Invoice (FB70): EnjoySAP Editable",
    domain: "FI-CO",
    tcode: "FB70",
    notes: "Opens FB70 (or Company Code modal if BUK unset) and exits cleanly without posting.",
    steps: [ok("/nFB70")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1000,
  },
  {
    id: "pa20-hr-master",
    title: "Display HR Master Data (PA20): Infotype Selection",
    domain: "Master Data",
    tcode: "PA20",
    steps: [ok("/nPA20")],
    settleMs: 800,
  },
  {
    id: "ppome-org-staffing",
    title: "Organization and Staffing (PPOME): 4-Pane Splitter",
    domain: "Master Data",
    tcode: "PPOME",
    notes: "Heavy 4-pane EnjoySAP splitter/tree/search/tabs workbench; cancelled cleanly without saving.",
    steps: [ok("/nPPOME")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1200,
  },
  {
    id: "cv03n-doc-info",
    title: "Display Document Info Record (CV03N): Initial Screen",
    domain: "Master Data",
    tcode: "CV03N",
    steps: [ok("/nCV03N")],
  },
  {
    id: "cj20n-project-builder",
    title: "Project Builder (CJ20N): 3-Pane Splitter Workbench",
    domain: "FI-CO",
    tcode: "CJ20N",
    notes:
      "3-pane splitter/worklist/tree/detail workbench. The first-use \"Project Builder: Options\" dialog is left with \"Do not set options\" (Escape). Cancelled cleanly without saving.",
    expect: '^WINDOW (?:wnd\\[0\\]|0)\\s+"Project Builder',
    steps: [ok("/nCJ20N")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1200,
  },
];

/**
 * 65 S/4HANA 2025 (Client 300) Fiori screens spanning all 8 Fiori domains:
 * Launchpad, Fiori Elements V4, Fiori Elements V2, Fiori Freestyle,
 * Fiori Analytical, Fiori Overview (OVP), Fiori Technical, and Fiori Embedded WebGUI.
 *
 * The first 31 entries are preserved unchanged so `--skip-existing` reuses
 * prior captures cleanly.
 */
export const FIORI_CORPUS: FioriScreenSpec[] = [
  // ---- 1. Fiori Launchpad ----
  {
    id: "fiori-launchpad-home",
    title: "Fiori Launchpad Home",
    domain: "Fiori Launchpad",
    app: "#Shell-home",
    notes: "ShellBar Web Components (Shadow DOM), Spaces/Pages tiles, user avatar.",
    settleMs: 1500,
  },
  {
    id: "fiori-launchpad-shell-search",
    title: "Fiori Launchpad ShellBar Search Open",
    domain: "Fiori Launchpad",
    app: "#Shell-home",
    notes: "Clicks Shadow DOM ShellBar search toggle to exercise Web Component header state.",
    steps: [press("shellbar:toggle-search")],
    cleanup: [key("Escape")],
    settleMs: 600,
  },
  {
    id: "fiori-launchpad-appfinder",
    title: "Fiori Launchpad App Finder",
    domain: "Fiori Launchpad",
    app: "#Shell-appfinder",
    settleMs: 1200,
  },

  // ---- 2. Fiori Elements V4 ----
  {
    id: "fiori-v4-salesorder-initial",
    title: "Manage Sales Orders - Version 2: Initial",
    domain: "Fiori Elements V4",
    app: "#SalesOrder-manageV2",
    notes: "OData V4 List Report with MDC FilterBar, tokens, VariantManagement.",
    settleMs: 1500,
  },
  {
    id: "fiori-v4-salesorder-go",
    title: "Manage Sales Orders - Version 2: Table Loaded (Go)",
    domain: "Fiori Elements V4",
    fromPrev: true,
    steps: [press("SalesOrderManage-btnSearch")],
    settleMs: 1200,
  },
  {
    id: "fiori-v4-salesorder-valuehelp",
    title: "Manage Sales Orders V2: Sold-to Party Value Help",
    domain: "Fiori Elements V4",
    fromPrev: true,
    notes: "MDC ValueHelpDialog with IconTabFilters, CollectiveSearchSelect, and Grid Table.",
    steps: [f4("SoldToParty-inner")],
    cleanup: [key("Escape")],
    settleMs: 1200,
  },
  {
    id: "fiori-v4-salesorder-create-dialog",
    title: "Manage Sales Orders V2: Create Parameter Dialog",
    domain: "Fiori Elements V4",
    fromPrev: true,
    notes: "Opens Create modal dialog only; cancelled immediately with Escape (no draft created).",
    steps: [press("com.sap.gateway.srvd.c_salesordermanage_sd.v0001.SalesOrderManageType")],
    cleanup: [key("Escape")],
    settleMs: 1000,
  },
  {
    id: "fiori-v4-salesorder-object-24",
    title: "Manage Sales Orders V2: Sales Order 24 Object Page",
    domain: "Fiori Elements V4",
    app: "#SalesOrder-manageV2",
    notes: "Filters for Sales Order 24, presses Go, and opens row 0 Object Page.",
    steps: [
      set("SalesOrder-inner", "24"),
      press("SalesOrderManage-btnSearch"),
      gridPress("LineItem-innerTable", 0),
    ],
    settleMs: 1500,
  },
  {
    id: "fiori-v4-customer-manage",
    title: "Manage Customer Master Data (V4)",
    domain: "Fiori Elements V4",
    app: "#Customer-manage",
    settleMs: 1500,
  },
  {
    id: "fiori-v4-supplier-manage",
    title: "Manage Supplier Master Data (V4)",
    domain: "Fiori Elements V4",
    app: "#Supplier-manage",
    settleMs: 1500,
  },

  // ---- 3. Fiori Elements V2 ----
  {
    id: "fiori-v2-purchaseorder-initial",
    title: "Manage Purchase Orders (V2): Initial",
    domain: "Fiori Elements V2",
    app: "#PurchaseOrder-manage",
    settleMs: 1500,
  },
  {
    id: "fiori-v2-purchaseorder-go",
    title: "Manage Purchase Orders (V2): Table Loaded (Go)",
    domain: "Fiori Elements V2",
    fromPrev: true,
    steps: [press("listReportFilter-btnGo")],
    settleMs: 1200,
  },
  {
    id: "fiori-v2-purchaseorder-object",
    title: "Purchase Order 4500000002 Object Page (V2)",
    domain: "Fiori Elements V2",
    app: "#PurchaseOrder-manage&/C_PurchaseOrderTP(PurchaseOrder='4500000002',DraftUUID=guid'00000000-0000-0000-0000-000000000000',IsActiveEntity=true)",
    notes: "V2 Object Page with SmartFields, dynamic header, and section anchors.",
    settleMs: 1800,
  },
  {
    id: "fiori-v2-purchaseorder-items-tab",
    title: "Purchase Order 4500000002: Items Section",
    domain: "Fiori Elements V2",
    fromPrev: true,
    steps: [select("Items")],
    settleMs: 800,
  },
  {
    id: "fiori-v2-monitor-po-items",
    title: "Monitor Purchase Order Items (V2)",
    domain: "Fiori Elements V2",
    app: "#PurchaseOrderItem-monitorPurDocItems",
    settleMs: 1500,
  },
  {
    id: "fiori-v2-material-manage",
    title: "Manage Product Master Data (V2)",
    domain: "Fiori Elements V2",
    app: "#Material-manage",
    settleMs: 1500,
  },
  {
    id: "fiori-v2-billing-manage",
    title: "Manage Billing Documents (V2)",
    domain: "Fiori Elements V2",
    app: "#BillingDocument-manage",
    settleMs: 1500,
  },

  // ---- 4. Fiori Freestyle ----
  {
    id: "fiori-fs-stock-overview",
    title: "Stock - Single Material",
    domain: "Fiori Freestyle",
    app: "#Material-displayStockOverview",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-transfer-stock",
    title: "Transfer Stock - In-Plant",
    domain: "Fiori Freestyle",
    app: "#Material-transferStock",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-material-documents",
    title: "Material Documents Overview",
    domain: "Fiori Freestyle",
    app: "#MaterialMovement-displayList",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-create-billing",
    title: "Create Billing Documents",
    domain: "Fiori Freestyle",
    app: "#BillingDocument-createBillingDocuments",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-create-delivery",
    title: "Create Outbound Deliveries - From Sales Orders",
    domain: "Fiori Freestyle",
    app: "#OutboundDelivery-createFromDueList",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-create-gr",
    title: "Post Goods Receipt for Purchasing Document",
    domain: "Fiori Freestyle",
    app: "#PurchaseOrder-createGR",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-create-supplier-invoice",
    title: "Create Supplier Invoice",
    domain: "Fiori Freestyle",
    app: "#SupplierInvoice-create",
    settleMs: 1500,
  },

  // ---- 5. Fiori Analytical ----
  {
    id: "fiori-ana-customer-line-items",
    title: "Manage Customer Line Items",
    domain: "Fiori Analytical",
    app: "#Customer-manageLineItems",
    settleMs: 1500,
  },
  {
    id: "fiori-ana-customer-balances",
    title: "Display Customer Balances",
    domain: "Fiori Analytical",
    app: "#Customer-displayBalances",
    settleMs: 1500,
  },
  {
    id: "fiori-ana-journal-entries",
    title: "Manage Journal Entries",
    domain: "Fiori Analytical",
    app: "#AccountingDocument-manage",
    settleMs: 1500,
  },
  {
    id: "fiori-ana-post-gl-doc",
    title: "Post General Journal Entries",
    domain: "Fiori Analytical",
    app: "#AccountingDocument-postGLDocument",
    settleMs: 1500,
  },

  // ---- 6. Fiori Embedded WebGUI ----
  {
    id: "fiori-webgui-salesorder-display",
    title: "Display Sales Order (Embedded Web GUI)",
    domain: "Fiori Embedded WebGUI",
    app: "#SalesOrder-display",
    embeddedWebgui: true,
    settleMs: 2500,
  },
  {
    id: "fiori-webgui-outbound-delivery",
    title: "Change Outbound Delivery (Embedded Web GUI)",
    domain: "Fiori Embedded WebGUI",
    app: "#OutboundDelivery-changeInWebGUI",
    embeddedWebgui: true,
    settleMs: 2500,
  },
  {
    id: "fiori-webgui-startgui-va03",
    title: "Shell-startGUI VA03 (Embedded Web GUI)",
    domain: "Fiori Embedded WebGUI",
    app: "#Shell-startGUI?sap-ui2-tcode=VA03",
    embeddedWebgui: true,
    settleMs: 2500,
  },

  // ---- 7. Fiori Overview (OVP) ----
  {
    id: "fiori-ovp-procurement",
    title: "Procurement Overview",
    domain: "Fiori Overview (OVP)",
    app: "#Procurement-displayOverviewPage",
    notes: "SAP Fiori Overview Page (OVP) with SmartFilterBar and KPI/list/chart cards.",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-sales-mgmt",
    title: "Sales Management Overview",
    domain: "Fiori Overview (OVP)",
    app: "#Sales-displayOverviewPage",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-internal-sales",
    title: "My Sales Overview",
    domain: "Fiori Overview (OVP)",
    app: "#InternalSales-displayOverviewPage",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-gl",
    title: "General Ledger Overview",
    domain: "Fiori Overview (OVP)",
    app: "#GeneralLedgerOverview-display",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-inventory",
    title: "Inventory Management Overview",
    domain: "Fiori Overview (OVP)",
    app: "#InventoryManagement-displayMonitoringOverviewPage",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-customer-360",
    title: "Customer 360 Overview",
    domain: "Fiori Overview (OVP)",
    app: "#Customer-displayCustomerOverviewPage",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-o2c-kpi",
    title: "Order-to-Cash Performance Overview",
    domain: "Fiori Overview (OVP)",
    app: "#OrderToCashPerformanceKPI-displayOverviewPage",
    settleMs: 2000,
  },
  {
    id: "fiori-ovp-compliance",
    title: "Global Compliance Overview",
    domain: "Fiori Overview (OVP)",
    app: "#GlobalCompliance-overview",
    settleMs: 2000,
  },

  // ---- 8. Fiori Technical ----
  {
    id: "fiori-tech-cds-views",
    title: "View Browser (CDS Views)",
    domain: "Fiori Technical",
    app: "#CDSView-browse",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-query-browser",
    title: "Query Browser",
    domain: "Fiori Technical",
    app: "#AnalyticQuery-browse",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-custom-queries",
    title: "Custom Analytical Queries and Services",
    domain: "Fiori Technical",
    app: "#AnalyticQuery-manageV2",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-kpi-reports",
    title: "Manage KPIs and Reports",
    domain: "Fiori Technical",
    app: "#AnalyticObject-manage",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-intelligent-scenarios",
    title: "Intelligent Scenario Management",
    domain: "Fiori Technical",
    app: "#IntelligentScenario-manage",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-sub-val-rules",
    title: "Manage Substitution and Validation Rules",
    domain: "Fiori Technical",
    app: "#FinSubstitutionValidation-manageJournalEntry",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-ap-jobs",
    title: "Schedule Accounts Payable Jobs",
    domain: "Fiori Technical",
    app: "#FinanceApplicationJob-scheduleAccPayableJobs",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-abop-monitor",
    title: "Monitor BOP Run",
    domain: "Fiori Technical",
    app: "#ABOPRun-monitor",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-atp-catalogs",
    title: "Manage Characteristic Catalogs",
    domain: "Fiori Technical",
    app: "#ATPCharacteristicCatalog-manageCharacteristicCatalogs",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-mdg-inbox",
    title: "MDG Change Requests Inbox",
    domain: "Fiori Technical",
    app: "#ChangeRequest-navigateInMDG",
    notes: "Lean Workflow Inbox runs as Web Dynpro in an iframe: readiness waits for that frame.",
    embeddedWebgui: true,
    settleMs: 1800,
  },
  {
    id: "fiori-tech-edocument-cockpit",
    title: "Manage Electronic Documents",
    domain: "Fiori Technical",
    app: "#ElectronicDocument-documentComplianceCockpit",
    settleMs: 1800,
  },
  {
    id: "fiori-tech-date-functions",
    title: "Manage Date Functions",
    domain: "Fiori Technical",
    app: "#DateFunction-manage",
    settleMs: 1500,
  },

  // ---- 9. Expanded Core Business Fiori Apps ----
  {
    id: "fiori-v4-bp-manage",
    title: "Manage Business Partner Master Data (V4)",
    domain: "Fiori Elements V4",
    app: "#BusinessPartner-manage",
    settleMs: 1500,
  },
  {
    id: "fiori-webgui-bp-maintain",
    title: "Maintain Business Partner (Embedded Web GUI)",
    domain: "Fiori Embedded WebGUI",
    app: "#BusinessPartner-maintain",
    embeddedWebgui: true,
    settleMs: 2500,
  },
  {
    id: "fiori-ana-process-flow-ap",
    title: "Display Process Flow - Accounts Payable",
    domain: "Fiori Analytical",
    app: "#AccountingDocument-displayProcessFlowAP",
    notes: "SAPUI5 ProcessFlow graph visualization app.",
    settleMs: 1800,
  },
  {
    id: "fiori-ana-supplier-balances",
    title: "Display Supplier Balances",
    domain: "Fiori Analytical",
    app: "#Supplier-displayBalances",
    settleMs: 1500,
  },
  {
    id: "fiori-ana-product-availability",
    title: "Monitor Product Availability",
    domain: "Fiori Analytical",
    app: "#Material-analyzeAvailability",
    notes: "Visual ATP / product availability chart and timeline.",
    settleMs: 1800,
  },
  {
    id: "fiori-ana-product-allocation",
    title: "Product Allocation Overview",
    domain: "Fiori Analytical",
    app: "#ProductAllocation-displayProductAllocationOverview",
    settleMs: 1800,
  },
  {
    id: "fiori-v4-payment-blocks",
    title: "Manage Payment Blocks (V4)",
    domain: "Fiori Elements V4",
    app: "#Supplier-managePaymentBlocksV2",
    settleMs: 1500,
  },
  {
    id: "fiori-v2-down-payment-req",
    title: "Manage Supplier Down Payment Requests (V2)",
    domain: "Fiori Elements V2",
    app: "#Supplier-manageDownPaymentRequests",
    settleMs: 1500,
  },
  {
    id: "fiori-v2-payment-plans",
    title: "Manage Payment Plans (V2)",
    domain: "Fiori Elements V2",
    app: "#AutomaticPayment-managePaymentPlan",
    settleMs: 1500,
  },
  {
    id: "fiori-v2-payment-media",
    title: "Manage Payment Media (V2)",
    domain: "Fiori Elements V2",
    app: "#AutomaticPayment-paymentMedia",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-post-incoming-pay",
    title: "Post Incoming Payments",
    domain: "Fiori Freestyle",
    app: "#Customer-postPayment",
    notes: "Freestyle transactional UI; opened for read-only inspection only (never posted).",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-post-outgoing-pay",
    title: "Post Outgoing Payments",
    domain: "Fiori Freestyle",
    app: "#Supplier-postPayment",
    notes: "Freestyle transactional UI; opened for read-only inspection only (never posted).",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-customer-hierarchy",
    title: "Display Customer Hierarchy",
    domain: "Fiori Freestyle",
    app: "#Customer-displayHierarchy",
    notes: "Freestyle UI featuring SAPUI5 TreeTable.",
    settleMs: 1500,
  },
  {
    id: "fiori-fs-reset-cleared-items",
    title: "Reset Cleared Items",
    domain: "Fiori Freestyle",
    app: "#ClearingAccountingDocument-resetClearedItems",
    notes: "Freestyle transactional UI; opened for read-only inspection only (never saved).",
    settleMs: 1500,
  },
];

/**
 * 20 S/4HANA 2025 Web GUI (Horizon/Belize Lightspeed engine) screens, including
 * S/4-only transactions (BP, SE16H/ACDOCA) and the live GitHub #80 SE38 Program
 * Attributes popup without SSCR key.
 */
export const S4_WEBGUI_CORPUS: ClassicScreenSpec[] = [
  {
    id: "s4-easy-access",
    title: "S/4HANA 2025 Easy Access (Web GUI)",
    domain: "Navigation",
    tcode: "SESSION_MANAGER",
    steps: [],
  },
  {
    id: "s4-bp-initial",
    title: "S/4HANA Business Partner (BP): Initial",
    domain: "Master Data",
    tcode: "BP",
    notes: "S/4HANA Business Partner workbench: locator splitter, search tabs, dropdowns.",
    steps: [ok("/nBP")],
    settleMs: 1000,
  },
  {
    id: "s4-se38-attributes-popup",
    popupExpected: true,
    title: "S/4HANA SE38 Program Attributes Popup (GitHub #80 live repro)",
    domain: "ABAP Dev",
    tcode: "SE38",
    notes: "Live repro of GitHub #80 / SAP-39 on S/4HANA 2025 Web GUI (no SSCR key): check visible listbox on popup!",
    steps: [ok("/nSE38"), set("RS38M-PROGRAMM", "Z_AUDIT_TMP_80"), press("btnNEW")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 800,
  },
  {
    id: "s4-se38-editor",
    title: "S/4HANA SE38 ABAP Editor: Display RBDAPP01",
    domain: "ABAP Dev",
    tcode: "SE38",
    steps: [ok("/nSE38"), set("RS38M-PROGRAMM", "RBDAPP01"), key(7)],
    settleMs: 800,
  },
  {
    id: "s4-se80-navigator",
    title: "S/4HANA SE80 Object Navigator",
    domain: "ABAP Dev",
    tcode: "SE80",
    steps: [ok("/nSE80")],
    settleMs: 1000,
  },
  {
    id: "s4-se16h-acdoca",
    title: "S/4HANA SE16H HANA Table Display (ACDOCA)",
    domain: "Data & Tables",
    tcode: "SE16H",
    steps: [ok("/nSE16H"), set("GD-TAB", "ACDOCA"), key(0)],
    settleMs: 800,
  },
  {
    id: "s4-se16n-acdoca-result",
    title: "S/4HANA SE16N Universal Journal ACDOCA Result (20 rows)",
    domain: "Data & Tables",
    tcode: "SE16N",
    steps: [ok("/nSE16N"), set("GD-TAB", "ACDOCA"), key(0), set("GD-MAX_LINES", "20"), key(8)],
    settleMs: 1000,
  },
  {
    id: "s4-va03-overview",
    title: "S/4HANA VA03 Display Sales Order 24",
    domain: "SD (Order-to-Cash)",
    tcode: "VA03",
    steps: [ok("/nVA03"), set("VBAK-VBELN", "24"), key(0)],
    settleMs: 800,
  },
  {
    id: "s4-me23n-po",
    title: "S/4HANA ME23N Display Purchase Order",
    domain: "MM (Procure-to-Pay)",
    tcode: "ME23N",
    steps: [ok("/nME23N")],
    settleMs: 1000,
  },
  {
    id: "s4-migo-initial",
    title: "S/4HANA MIGO Goods Movement",
    domain: "MM (Procure-to-Pay)",
    tcode: "MIGO",
    steps: [ok("/nMIGO")],
    settleMs: 1000,
  },
  {
    id: "s4-mm03-views",
    popupExpected: true,
    title: "S/4HANA MM03 Select Views Popup (FG126)",
    domain: "Master Data",
    tcode: "MM03",
    steps: [ok("/nMM03"), set("RMMG1-MATNR", "FG126"), key(0)],
    cleanup: [key(12)],
    settleMs: 800,
  },
  {
    id: "s4-fb50-initial",
    title: "S/4HANA FB50 Enter G/L Account Document",
    domain: "FI-CO",
    tcode: "FB50",
    steps: [ok("/nFB50")],
    cancelsAfter: true,
    cleanup: [key(12), ok("/n")],
    settleMs: 1000,
  },
  {
    id: "s4-su01-user",
    title: "S/4HANA SU01 Display User",
    domain: "Basis & Admin",
    tcode: "SU01",
    steps: [ok("/nSU01"), set("SUID_ST_BNAME-BNAME", AUDIT_USER), key(7)],
    settleMs: 800,
  },
  {
    id: "s4-st22-initial",
    title: "S/4HANA ST22 ABAP Dump Analysis",
    domain: "Basis & Admin",
    tcode: "ST22",
    steps: [ok("/nST22")],
    settleMs: 800,
  },
  {
    id: "s4-sm37-selection",
    title: "S/4HANA SM37 Simple Job Selection",
    domain: "Basis & Admin",
    tcode: "SM37",
    steps: [ok("/nSM37")],
    settleMs: 800,
  },
  {
    id: "s4-spro-img",
    title: "S/4HANA SPRO Reference IMG Tree",
    domain: "Basis & Admin",
    tcode: "SPRO",
    steps: [ok("/nSPRO"), key(5)],
    settleMs: 1000,
  },
  {
    id: "s4-sicf-tree",
    title: "S/4HANA SICF ICF Services Tree",
    domain: "Basis & Admin",
    tcode: "SICF",
    steps: [ok("/nSICF"), key(8)],
    settleMs: 1000,
  },
  {
    id: "s4-we20-partner-tree",
    title: "S/4HANA WE20 Partner Profiles Tree",
    domain: "Basis & Admin",
    tcode: "WE20",
    steps: [ok("/nWE20")],
    settleMs: 1000,
  },
  {
    id: "s4-sm59-rfc-tree",
    title: "S/4HANA SM59 RFC Destinations Tree",
    domain: "Basis & Admin",
    tcode: "SM59",
    steps: [ok("/nSM59")],
    settleMs: 800,
  },
  {
    id: "s4-se24-class",
    title: "S/4HANA SE24 Class Builder (CL_SALV_TABLE)",
    domain: "ABAP Dev",
    tcode: "SE24",
    steps: [ok("/nSE24"), set("SEOCLASS-CLSNAME", "CL_SALV_TABLE"), key(7)],
    settleMs: 800,
  },
];

// Validate all corpus entries on module load so unsafe actions fail fast.
const classicIds = new Set<string>();
for (const spec of [...CLASSIC_CORPUS, ...S4_WEBGUI_CORPUS]) {
  if (classicIds.has(spec.id)) {
    throw new Error(`Duplicate classic corpus id "${spec.id}"`);
  }
  classicIds.add(spec.id);
  for (const step of spec.steps) {
    assertSafeAction(step, { cancelsAfter: spec.cancelsAfter === true });
  }
  if (spec.cancelsAfter) {
    if (!spec.cleanup?.length || !spec.cleanup.some(isCancelAction)) {
      throw new Error(`Classic spec "${spec.id}" sets cancelsAfter=true without cancel cleanup`);
    }
  }
  for (const step of spec.cleanup ?? []) {
    assertSafeAction(step);
  }
}

const fioriIds = new Set<string>();
for (const spec of FIORI_CORPUS) {
  if (fioriIds.has(spec.id)) {
    throw new Error(`Duplicate Fiori corpus id "${spec.id}"`);
  }
  fioriIds.add(spec.id);
  for (const step of spec.steps ?? []) {
    assertSafeAction(step);
  }
  for (const step of spec.cleanup ?? []) {
    assertSafeAction(step);
  }
}

/**
 * `--only VA03|ME23N`: keeps a screen whose id, tcode, app or domain holds one
 * of the `|`-separated words, case ignored. Plain text, not a regex.
 */
export function onlyFilter(arg: string): { test: (s: string) => boolean } {
  const words = arg.toLowerCase().split("|").filter(Boolean);
  return { test: (s: string) => words.some((w) => s.toLowerCase().includes(w)) };
}
