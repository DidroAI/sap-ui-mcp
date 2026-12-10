/**
 * Raw-dump extractors for the screen fidelity audit (SAP-1 / SAP-2).
 *
 * Captures what SAP actually rendered BEFORE the MCP parser filters or formats
 * it across all 4 methods (Web GUI, Fiori, SAP GUI COM, DIAG), strictly
 * masking any password values as "***".
 */
import type { Frame, Page } from "playwright-core";

export interface RawExtractResult {
  json: Record<string, unknown>;
  html: string;
  nodeCount: number;
}

const MAX_HTML_CHARS = 500_000;

/** Checks whether a frame's frameElement is currently visible on its parent page. */
async function isFrameElementVisible(frame: Frame): Promise<boolean> {
  try {
    const el = await frame.frameElement();
    return await el.evaluate((node) => {
      const e = node as Element;
      const st = getComputedStyle(e);
      const r = e.getBoundingClientRect();
      return st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
    });
  } catch {
    return true;
  }
}

/**
 * Locates the active Web GUI frame on a Playwright page (checking `#ToolbarOkCode`,
 * `[data-ls]`, or `[lsdata]`, preferring visible frames), falling back to `page.mainFrame()`.
 */
export async function findWebguiFrame(page: Page): Promise<Frame> {
  const candidates: { frame: Frame; hasOkCode: boolean; hasLs: boolean; visible: boolean }[] = [];
  for (const frame of page.frames()) {
    if (frame.isDetached()) continue;
    const probe = await frame
      .evaluate(() => ({
        hasOkCode: !!document.querySelector("#ToolbarOkCode"),
        hasLs: !!document.querySelector("[data-ls], [lsdata]"),
      }))
      .catch(() => ({ hasOkCode: false, hasLs: false }));
    if (!probe.hasOkCode && !probe.hasLs) continue;
    const visible = frame === page.mainFrame() ? true : await isFrameElementVisible(frame);
    candidates.push({ frame, ...probe, visible });
  }
  const best =
    candidates.find((c) => c.visible && c.hasOkCode) ??
    candidates.find((c) => c.visible && c.hasLs) ??
    candidates.find((c) => c.hasOkCode) ??
    candidates[0];
  return best?.frame ?? page.mainFrame();
}

/**
 * Self-contained browser evaluation for extracting a raw Web GUI frame dump.
 * Avoids `String.prototype.trim()` and `String.prototype.matchAll()` because
 * SAP Web GUI overrides them with broken/slow implementations.
 */
function browserExtractWebguiRaw(maxHtmlChars: number): {
  json: Record<string, unknown>;
  html: string;
  nodeCount: number;
} {
  const trimStr = (s: unknown): string => String(s ?? "").replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, "");
  const norm = (s: unknown): string => trimStr(String(s ?? "").replace(/[\s\u00a0]+/g, " "));
  const roundRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  };
  const isVisible = (el: Element): boolean => {
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const h = el as HTMLElement & { checkVisibility?: () => boolean };
    if (typeof h.checkVisibility === "function" && h.checkVisibility() === false) return false;
    return true;
  };
  const inView = (el: Element): boolean => {
    if (!isVisible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
  };
  const isSecretControl = (el: Element, lsCombined: string): boolean => {
    const inp = el as HTMLInputElement;
    if (inp.type === "password") return true;
    if ((el.getAttribute("type") ?? "").toLowerCase() === "password") return true;
    if (lsCombined.indexOf("GuiPasswordField") >= 0) return true;
    const id = el.id ?? "";
    const name = el.getAttribute("name") ?? "";
    return /pwd/i.test(id) || /pwd/i.test(name) || /pwd/i.test(lsCombined);
  };
  const isLabelLike = (el: Element, lsCombined: string): boolean => {
    const ct = el.getAttribute("ct") ?? "";
    if (el.tagName === "LABEL" || ct === "L") return true;
    return lsCombined.indexOf("Type:'GuiLabel'") >= 0 || lsCombined.indexOf('"Type":"GuiLabel"') >= 0;
  };

  // 1. Frame metadata and same-origin iframes (e.g. F1 help, ME23N HTML viewer)
  const iframes: Record<string, unknown>[] = [];
  const iframeEls = Array.from(document.querySelectorAll("iframe, frame"));
  for (const ifr of iframeEls) {
    const dataLs = (ifr.getAttribute("data-ls") ?? "").slice(0, 300);
    const lsdata = (ifr.getAttribute("lsdata") ?? "").slice(0, 300);
    const entry: Record<string, unknown> = {
      tag: ifr.tagName.toLowerCase(),
      id: ifr.id || "",
      name: ifr.getAttribute("name") ?? "",
      src: ifr.getAttribute("src") ?? "",
      visible: isVisible(ifr),
      rect: roundRect(ifr),
      dataLs,
      lsdata,
      sameOrigin: false,
    };
    try {
      const doc = (ifr as HTMLIFrameElement).contentDocument;
      if (doc) {
        entry.sameOrigin = true;
        entry.docTitle = norm(doc.title);
        entry.textSample = norm(doc.body?.innerText ?? "").slice(0, 1000);
        const innerControls = Array.from(
          doc.querySelectorAll("input, textarea, select, button, a[href], [role], [data-ls], [lsdata]"),
        );
        entry.controlCount = innerControls.length;
        entry.controls = innerControls.slice(0, 100).map((c) => {
          const cLs = `${c.getAttribute("data-ls") ?? ""} ${c.getAttribute("lsdata") ?? ""}`;
          const secret = isSecretControl(c, cLs) && !isLabelLike(c, cLs);
          const rawVal = "value" in c ? String((c as HTMLInputElement).value ?? "") : (c.getAttribute("value") ?? "");
          return {
            tag: c.tagName.toLowerCase(),
            id: c.id || "",
            type: c.getAttribute("type") ?? "",
            name: c.getAttribute("name") ?? "",
            role: c.getAttribute("role") ?? "",
            text: secret ? (c.textContent ? "***" : "") : norm((c as HTMLElement).innerText || c.textContent).slice(0, 150),
            value: secret ? (rawVal !== "" ? "***" : "") : norm(rawVal).slice(0, 150),
            href: c.getAttribute("href") ?? "",
          };
        });
      }
    } catch {
      entry.sameOrigin = false;
    }
    iframes.push(entry);
  }

  // 2. SAP Lightspeed and interactive DOM elements
  const MAX_NODES = 4000;
  const matched = Array.from(
    document.querySelectorAll("[data-ls], [ct], [lsdata], [role], input, textarea, select, button, a[href], table, iframe"),
  );
  const totalMatched = matched.length;
  const truncated = totalMatched > MAX_NODES;
  const elements = matched.slice(0, MAX_NODES).map((el) => {
    const tag = el.tagName.toLowerCase();
    const ct = el.getAttribute("ct") ?? "";
    const role = el.getAttribute("role") ?? "";
    const rawCls = typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className : (el.getAttribute("class") ?? "");
    const fullDataLs = el.getAttribute("data-ls") ?? "";
    const fullLsdata = el.getAttribute("lsdata") ?? "";
    const lsCombined = `${fullDataLs} ${fullLsdata}`;
    const lsevents = (el.getAttribute("lsevents") ?? "").slice(0, 200);
    const vis = isVisible(el);
    const inVp = vis && inView(el);
    const secret = isSecretControl(el, lsCombined) && !isLabelLike(el, lsCombined);
    const inp = el as HTMLInputElement;
    const rawVal =
      tag === "input" || tag === "textarea" || tag === "select"
        ? String(inp.value ?? "")
        : (el.getAttribute("value") ?? "");
    const value = secret ? (rawVal !== "" ? "***" : "") : rawVal;
    const rawText = norm((el as HTMLElement).innerText || el.textContent).slice(0, 200);
    const text =
      secret &&
      rawText !== "" &&
      (tag === "input" ||
        tag === "textarea" ||
        el.getAttribute("role") === "textbox" ||
        lsCombined.indexOf("GuiPasswordField") >= 0)
        ? "***"
        : rawText;

    return {
      tag,
      id: el.id || "",
      ct,
      role,
      cls: rawCls.slice(0, 120),
      dataLs: fullDataLs.slice(0, 300),
      lsdata: fullLsdata.slice(0, 300),
      lsevents,
      visible: vis,
      inViewport: inVp,
      rect: roundRect(el),
      text,
      value,
      title: norm(el.getAttribute("title")),
      ariaLabel: norm(el.getAttribute("aria-label")),
      ariaExpanded: el.getAttribute("aria-expanded") ?? "",
      disabled: !!inp.disabled || el.getAttribute("aria-disabled") === "true" || /--disabled\b|Dsbl\b/.test(rawCls),
      readonly: !!inp.readOnly || el.getAttribute("aria-readonly") === "true" || /--readonly\b/.test(rawCls),
    };
  });

  // 3. Visible orphan text nodes in viewport not under [data-ls] or [ct]
  const MAX_ORPHANS = 300;
  const orphanTexts: Record<string, unknown>[] = [];
  let totalOrphans = 0;
  if (document.body) {
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) {
      const p = n.parentElement;
      if (!p) continue;
      if (p.closest("script, style, noscript, svg, xmp, template")) continue;
      if (p.closest("[data-ls], [ct]")) continue;
      const t = norm(n.nodeValue);
      if (!t) continue;
      const st = getComputedStyle(p);
      if (st.display === "none" || st.visibility === "hidden") continue;
      if (!inView(p)) continue;
      totalOrphans++;
      if (orphanTexts.length < MAX_ORPHANS) {
        const cls = typeof p.className === "string" ? p.className : (p.getAttribute("class") ?? "");
        orphanTexts.push({
          parentTag: p.tagName.toLowerCase(),
          parentId: p.id || "",
          parentCls: cls.slice(0, 120),
          rect: roundRect(p),
          text: t.slice(0, 200),
        });
      }
    }
  }

  // 4. Clean stripped HTML with password values masked
  let html = "";
  if (document.body) {
    const origPasswords = Array.from(
      document.body.querySelectorAll("input[type='password'], [data-ls*='GuiPasswordField'], [lsdata*='GuiPasswordField']"),
    );
    const hasNonEmptyPwdByIndex: boolean[] = origPasswords.map((orig) => {
      const v = (orig as HTMLInputElement).value ?? orig.getAttribute("value") ?? "";
      return v !== "";
    });
    const clone = document.body.cloneNode(true) as HTMLElement;
    for (const dead of Array.from(clone.querySelectorAll("script, style, noscript"))) dead.remove();
    for (const svg of Array.from(clone.querySelectorAll("svg"))) svg.innerHTML = "";
    const clonePasswords = Array.from(
      clone.querySelectorAll("input[type='password'], [data-ls*='GuiPasswordField'], [lsdata*='GuiPasswordField']"),
    );
    for (let i = 0; i < clonePasswords.length; i++) {
      const el = clonePasswords[i]!;
      const hadOrigVal = hasNonEmptyPwdByIndex[i] === true;
      const attrVal = el.getAttribute("value") ?? "";
      if (hadOrigVal || attrVal !== "") el.setAttribute("value", "***");
      if (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA" && norm(el.textContent) !== "") el.textContent = "***";
    }
    for (const el of Array.from(clone.querySelectorAll("input[id*='pwd' i], input[name*='pwd' i]"))) {
      if ((el.getAttribute("value") ?? "") !== "" || (el as HTMLInputElement).value !== "") el.setAttribute("value", "***");
    }
    const serialized = clone.outerHTML;
    html =
      serialized.length > maxHtmlChars
        ? `${serialized.slice(0, maxHtmlChars)}\n<!-- truncated from ${serialized.length} chars -->`
        : serialized;
  }

  const json: Record<string, unknown> = {
    meta: {
      url: location.href,
      title: norm(document.title),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scrollSize: {
        width: document.documentElement?.scrollWidth ?? 0,
        height: document.documentElement?.scrollHeight ?? 0,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
      },
      frameCount: window.frames.length,
    },
    iframes,
    totalMatched,
    truncated,
    elements,
    totalOrphanTexts: totalOrphans,
    orphanTexts,
  };

  return { json, html, nodeCount: elements.length };
}

/** Extracts raw Web GUI state from a specific Playwright Frame. */
export async function extractWebguiRawFromFrame(frame: Frame): Promise<RawExtractResult> {
  const result = await frame.evaluate(browserExtractWebguiRaw, MAX_HTML_CHARS);
  // Also summarize Playwright-visible child frames (catches cross-origin frames if any).
  const childSummaries: Record<string, unknown>[] = [];
  for (const child of frame.childFrames()) {
    if (child.isDetached()) continue;
    const visible = await isFrameElementVisible(child);
    const info = await child
      .evaluate(() => {
        const trimStr = (s: unknown): string => String(s ?? "").replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, "");
        const norm = (s: unknown): string => trimStr(String(s ?? "").replace(/[\s\u00a0]+/g, " "));
        return {
          url: location.href,
          title: norm(document.title),
          textSample: norm(document.body?.innerText ?? "").slice(0, 1000),
          controlCount: document.querySelectorAll("input, textarea, select, button, a[href], [role], [data-ls], [lsdata]").length,
        };
      })
      .catch(() => null);
    childSummaries.push({
      name: child.name(),
      url: child.url(),
      visible,
      ...(info ?? {}),
    });
  }
  if (childSummaries.length > 0) {
    result.json.playwrightChildFrames = childSummaries;
  }
  return result;
}

/** Captures the raw rendered DOM, metadata, iframes, and stripped HTML of the active Web GUI frame. */
export async function extractWebguiRaw(page: Page): Promise<RawExtractResult> {
  const frame = await findWebguiFrame(page);
  return extractWebguiRawFromFrame(frame);
}

/**
 * Self-contained browser evaluation for extracting a raw SAPUI5 + Web Component /
 * Shadow DOM dump from one frame.
 */
function browserExtractFioriRaw(maxHtmlChars: number): {
  json: Record<string, unknown>;
  html: string;
  nodeCount: number;
} {
  // biome-ignore lint/suspicious/noExplicitAny: UI5 runtime globals are untyped
  type AnyUi5 = any;
  const trimStr = (s: unknown): string => String(s ?? "").replace(/^[\s\u00a0]+|[\s\u00a0]+$/g, "");
  const norm = (s: unknown): string => trimStr(String(s ?? "").replace(/[\s\u00a0]+/g, " "));
  const roundRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.left),
      y: Math.round(r.top),
      w: Math.round(r.width),
      h: Math.round(r.height),
    };
  };
  const isDomVisible = (el: Element | null): boolean => {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 || r.height > 0)) return false;
    const h = el as HTMLElement & { checkVisibility?: (o?: Record<string, boolean>) => boolean };
    if (typeof h.checkVisibility === "function") {
      try {
        if (h.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === false) return false;
      } catch {
        // Ignore older browsers without options
      }
    }
    return true;
  };
  const inViewport = (el: Element | null): boolean => {
    if (!el || !isDomVisible(el)) return false;
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
  };

  const w = window as AnyUi5;
  const sap = w.sap;
  let ui5Version = "";
  try {
    ui5Version = String(sap?.ui?.version ?? sap?.ui?.getVersionInfo?.()?.version ?? "");
  } catch {
    ui5Version = "";
  }

  // 1. UI5 Element registry dump
  const El = sap?.ui?.require?.("sap/ui/core/Element") ?? sap?.ui?.core?.Element;
  const reg = El?.registry ?? sap?.ui?.getCore?.()?.mElements;
  const allControls: AnyUi5[] = reg?.all ? Object.values(reg.all()) : Object.values(reg ?? {});
  const totalRegistryControls = allControls.length;
  const registryIds = new Set<string>();
  for (const c of allControls) {
    try {
      const cid = String(c?.getId?.() ?? "");
      if (cid) registryIds.add(cid);
    } catch {
      // Ignore disposed controls
    }
  }

  const isPopupOpen = (c: AnyUi5): boolean => {
    try {
      if (typeof c?.isOpen === "function" && c.isOpen()) return true;
      for (let p = c?.getParent?.(), i = 0; p && i < 15; p = p?.getParent?.(), i++) {
        if (typeof p?.isOpen === "function" && p.isOpen()) return true;
      }
    } catch {
      return false;
    }
    return false;
  };

  const isPasswordControl = (c: AnyUi5, dom: Element | null, id: string, allProps: Record<string, unknown>): boolean => {
    try {
      if (allProps.type && c.getProperty?.("type") === "Password") return true;
      if ((c.getFocusDomRef?.() as HTMLInputElement | null)?.type === "password") return true;
      if (dom?.querySelector?.("input[type='password']")) return true;
    } catch {
      return true;
    }
    const typeName = String(c?.getMetadata?.()?.getName?.() ?? "");
    const isLabel = /Label$|Text$|Title$/i.test(typeName);
    return !isLabel && /pwd|password/i.test(id);
  };

  const MAX_UI5_CONTROLS = 3500;
  const renderedMatching: { c: AnyUi5; dom: Element | null; vis: boolean; inVp: boolean }[] = [];
  let visibleInViewportCount = 0;
  for (const c of allControls) {
    let dom: Element | null = null;
    try {
      dom = (c?.getDomRef?.() as Element | null) ?? null;
    } catch {
      dom = null;
    }
    const openPopup = !dom && isPopupOpen(c);
    if (!dom && !openPopup) continue;
    let ctrlVisible = true;
    try {
      ctrlVisible = c?.getVisible?.() !== false;
    } catch {
      ctrlVisible = true;
    }
    const vis = ctrlVisible && (dom ? isDomVisible(dom) : openPopup);
    const inVp = vis && !!dom && inViewport(dom);
    if (inVp) visibleInViewportCount++;
    renderedMatching.push({ c, dom, vis, inVp });
  }

  const controlsTruncated = renderedMatching.length > MAX_UI5_CONTROLS;
  const controls = renderedMatching.slice(0, MAX_UI5_CONTROLS).map(({ c, dom, vis, inVp }) => {
    let id = "";
    let type = "";
    let parentId = "";
    try {
      id = String(c.getId?.() ?? "");
      type = String(c.getMetadata?.()?.getName?.() ?? "");
      parentId = String(c.getParent?.()?.getId?.() ?? "");
    } catch {
      // Skip metadata failure
    }
    const allProps: Record<string, unknown> = (() => {
      try {
        return (c.getMetadata?.()?.getAllProperties?.() ?? {}) as Record<string, unknown>;
      } catch {
        return {};
      }
    })();
    const secret = isPasswordControl(c, dom, id, allProps);

    const properties: Record<string, unknown> = {};
    for (const key of Object.keys(allProps)) {
      try {
        const val = c.getProperty(key);
        if (val === null || val === undefined) continue;
        if (typeof val === "string") {
          const cleaned = norm(val);
          if (cleaned === "") continue;
          if (secret && (key === "value" || /value|text/i.test(key))) {
            properties[key] = "***";
          } else {
            properties[key] = cleaned.length > 500 ? `${cleaned.slice(0, 500)}...` : cleaned;
          }
        } else if (typeof val === "number" || typeof val === "boolean") {
          properties[key] = val;
        }
      } catch {
        // Property getter threw; skip
      }
    }

    const bindingPaths: Record<string, string> = {};
    try {
      const mbi = c.mBindingInfos as Record<string, AnyUi5> | undefined;
      if (mbi && typeof mbi === "object") {
        for (const [bKey, bi] of Object.entries(mbi)) {
          if (!bi) continue;
          const parts = Array.isArray(bi.parts)
            ? (bi.parts as AnyUi5[])
                .map((p) => `${p?.model ? `${String(p.model)}>` : ""}${String(p?.path ?? "")}`)
                .filter(Boolean)
            : [];
          const path = parts.length > 0 ? parts.join(" + ") : (typeof bi.path === "string" ? bi.path : "");
          if (path) bindingPaths[bKey] = path;
        }
      }
      const ctxPath = c.getBindingContext?.()?.getPath?.();
      if (typeof ctxPath === "string" && ctxPath) bindingPaths.$context = ctxPath;
    } catch {
      // Bindings optional
    }

    const events: string[] = [];
    try {
      const regEv = c.mEventRegistry as Record<string, unknown> | undefined;
      if (regEv && typeof regEv === "object") {
        for (const [evName, listeners] of Object.entries(regEv)) {
          if (Array.isArray(listeners) && listeners.length > 0) events.push(evName);
        }
      }
    } catch {
      // Events optional
    }

    let domText = dom ? norm((dom as HTMLElement).innerText || dom.textContent).slice(0, 200) : "";
    if (secret && domText !== "" && !/Label$|Text$|Title$/i.test(type)) domText = "***";

    return {
      id,
      type,
      parentId,
      visible: vis,
      inViewport: inVp,
      rect: dom ? roundRect(dom) : null,
      domTag: dom ? dom.tagName.toLowerCase() : "",
      domRole: dom ? (dom.getAttribute("role") ?? "") : "",
      domText,
      properties,
      bindingPaths,
      events,
    };
  });

  // 2. Visible non-UI5 / Web Component / Shadow DOM elements not directly owned by a UI5 registry control
  const MAX_NON_UI5 = 1500;
  const nonUi5Elements: Record<string, unknown>[] = [];
  let totalNonUi5Matched = 0;

  const isTargetNonUi5 = (el: Element): boolean => {
    const tag = el.tagName.toLowerCase();
    if (tag.indexOf("-") >= 0) return true;
    if (tag === "button" || tag === "input" || tag === "iframe") return true;
    if (tag === "a" && el.hasAttribute("href")) return true;
    if (el.hasAttribute("role") || el.hasAttribute("id")) return true;
    return false;
  };

  const walkNonUi5 = (root: ParentNode, shadowHostLabel: string): void => {
    const allEls = Array.from(root.querySelectorAll("*"));
    for (const el of allEls) {
      if (el.tagName === "SCRIPT" || el.tagName === "STYLE" || el.tagName === "NOSCRIPT" || el.tagName === "SVG") continue;

      const inShadow = shadowHostLabel !== "";
      const isCustom = el.tagName.indexOf("-") >= 0;
      const isIframe = el.tagName === "IFRAME";
      const ownedDirectly =
        !inShadow &&
        ((el.id !== "" && registryIds.has(el.id)) ||
          (el.hasAttribute("data-sap-ui") && registryIds.has(el.getAttribute("data-sap-ui") ?? "")));

      if (!ownedDirectly && isTargetNonUi5(el) && isDomVisible(el)) {
        // In light DOM, skip internal UI5 sub-DOM parts (e.g. `#btn-BDI-content`) unless custom element or iframe.
        let skipInternalUi5Part = false;
        if (!inShadow && !isCustom && !isIframe) {
          const ui5Ancestor = el.closest("[data-sap-ui]");
          if (ui5Ancestor && ui5Ancestor.id && el.id && el.id.startsWith(`${ui5Ancestor.id}-`)) {
            skipInternalUi5Part = true;
          }
        }
        if (!skipInternalUi5Part) {
          totalNonUi5Matched++;
          if (nonUi5Elements.length < MAX_NON_UI5) {
            const tag = el.tagName.toLowerCase();
            const rawCls = typeof (el as HTMLElement).className === "string" ? (el as HTMLElement).className : (el.getAttribute("class") ?? "");
            const inp = el as HTMLInputElement;
            const elType = (el.getAttribute("type") ?? inp.type ?? "").toLowerCase();
            const secret =
              elType === "password" ||
              (/pwd|password/i.test(el.id) && (tag === "input" || isCustom)) ||
              (/pwd|password/i.test(el.getAttribute("name") ?? "") && (tag === "input" || isCustom));
            const rawVal = tag === "input" || tag === "textarea" || isCustom ? String(inp.value ?? el.getAttribute("value") ?? "") : (el.getAttribute("value") ?? "");
            nonUi5Elements.push({
              tag,
              id: el.id || "",
              role: el.getAttribute("role") ?? "",
              cls: rawCls.slice(0, 120),
              inShadowOf: shadowHostLabel,
              visible: true,
              inViewport: inViewport(el),
              rect: roundRect(el),
              text: secret && (tag === "input" || tag === "textarea") ? (rawVal ? "***" : "") : norm((el as HTMLElement).innerText || el.textContent).slice(0, 200),
              value: secret ? (rawVal !== "" ? "***" : "") : rawVal,
              accessibleName: norm(el.getAttribute("accessible-name") || el.getAttribute("aria-label") || el.getAttribute("tooltip") || el.getAttribute("title")),
              dataUi5Stable: el.getAttribute("data-ui5-stable") ?? "",
            });
          }
        }
      }

      if (el.shadowRoot) {
        const hostLabel = `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}`;
        walkNonUi5(el.shadowRoot, shadowHostLabel ? `${shadowHostLabel} > ${hostLabel}` : hostLabel);
      }
    }
  };

  if (document.body) walkNonUi5(document.body, "");

  // 3. Clean stripped HTML
  let html = "";
  if (document.body) {
    const origPasswords = Array.from(document.body.querySelectorAll("input[type='password']"));
    const hasPwdVal = origPasswords.map((orig) => ((orig as HTMLInputElement).value ?? orig.getAttribute("value") ?? "") !== "");
    const clone = document.body.cloneNode(true) as HTMLElement;
    for (const dead of Array.from(clone.querySelectorAll("script, style, noscript"))) dead.remove();
    for (const svg of Array.from(clone.querySelectorAll("svg"))) svg.innerHTML = "";
    const clonePasswords = Array.from(clone.querySelectorAll("input[type='password']"));
    for (let i = 0; i < clonePasswords.length; i++) {
      const el = clonePasswords[i]!;
      if (hasPwdVal[i] || (el.getAttribute("value") ?? "") !== "") el.setAttribute("value", "***");
    }
    for (const el of Array.from(clone.querySelectorAll("input[id*='pwd' i], input[name*='pwd' i]"))) {
      if ((el.getAttribute("value") ?? "") !== "" || (el as HTMLInputElement).value !== "") el.setAttribute("value", "***");
    }
    const serialized = clone.outerHTML;
    html =
      serialized.length > maxHtmlChars
        ? `${serialized.slice(0, maxHtmlChars)}\n<!-- truncated from ${serialized.length} chars -->`
        : serialized;
  }

  const json: Record<string, unknown> = {
    meta: {
      url: location.href,
      hash: location.hash,
      title: norm(document.title),
      ui5Version,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scrollSize: {
        width: document.documentElement?.scrollWidth ?? 0,
        height: document.documentElement?.scrollHeight ?? 0,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
      },
      frameCount: window.frames.length,
    },
    totalRegistryControls,
    renderedControls: renderedMatching.length,
    visibleInViewport: visibleInViewportCount,
    truncated: controlsTruncated,
    controls,
    totalNonUi5Matched,
    nonUi5Truncated: totalNonUi5Matched > MAX_NON_UI5,
    nonUi5Elements,
  };

  return { json, html, nodeCount: controls.length + nonUi5Elements.length };
}

/**
 * Captures the raw Fiori (SAPUI5 + Web Components / Shadow DOM) state across the
 * main frame and child frames, automatically embedding raw Web GUI dumps when
 * an embedded Web GUI iframe is present.
 */
export async function extractFioriRaw(page: Page): Promise<RawExtractResult> {
  const main = await page.mainFrame().evaluate(browserExtractFioriRaw, MAX_HTML_CHARS);
  let totalNodes = main.nodeCount;

  const ui5ChildFrames: Record<string, unknown>[] = [];
  const webguiChildFrames: { frameUrl: string; frameName: string; visible: boolean; raw: RawExtractResult }[] = [];

  for (const frame of page.frames()) {
    if (frame === page.mainFrame() || frame.isDetached()) continue;
    const probe = await frame
      .evaluate(() => {
        const w = window as unknown as { sap?: { ui?: { getCore?: unknown } } };
        return {
          hasUi5: typeof w.sap?.ui?.getCore === "function",
          hasWebgui: !!document.querySelector("#ToolbarOkCode, [data-ls], [lsdata]"),
        };
      })
      .catch(() => ({ hasUi5: false, hasWebgui: false }));

    const visible = await isFrameElementVisible(frame);

    if (probe.hasWebgui) {
      const raw = await extractWebguiRawFromFrame(frame).catch((e: Error) => ({
        json: { error: e.message },
        html: "",
        nodeCount: 0,
      }));
      totalNodes += raw.nodeCount;
      webguiChildFrames.push({
        frameUrl: frame.url(),
        frameName: frame.name(),
        visible,
        raw,
      });
    } else if (probe.hasUi5) {
      const raw = await frame.evaluate(browserExtractFioriRaw, MAX_HTML_CHARS).catch((e: Error) => ({
        json: { error: e.message },
        html: "",
        nodeCount: 0,
      }));
      totalNodes += raw.nodeCount;
      ui5ChildFrames.push({
        frameUrl: frame.url(),
        frameName: frame.name(),
        visible,
        ...raw.json,
      });
    }
  }

  const json: Record<string, unknown> = { ...main.json };
  if (ui5ChildFrames.length > 0) json.ui5ChildFrames = ui5ChildFrames;
  if (webguiChildFrames.length > 0) {
    const primary = webguiChildFrames.find((f) => f.visible) ?? webguiChildFrames[0]!;
    json.embeddedWebgui = {
      frameUrl: primary.frameUrl,
      frameName: primary.frameName,
      visible: primary.visible,
      nodeCount: primary.raw.nodeCount,
      ...primary.raw.json,
      htmlLength: primary.raw.html.length,
    };
    if (webguiChildFrames.length > 1) {
      json.embeddedWebguiFrames = webguiChildFrames.map((f) => ({
        frameUrl: f.frameUrl,
        frameName: f.frameName,
        visible: f.visible,
        nodeCount: f.raw.nodeCount,
        ...f.raw.json,
      }));
    }
  }

  return { json, html: main.html, nodeCount: totalNodes };
}

/**
 * Self-contained Windows PowerShell 5.1 script that attaches to the running
 * SAP GUI Scripting ROT object (`SAPGUI`), selects `$env:AUDIT_SESSION_ID` or
 * the active session, and dumps every window (`wnd[0..N]`) and descendant COM
 * node (capped at depth 12 / 5000 nodes) to UTF-8 JSON on stdout.
 */
export const SAPGUI_RAW_COM_PS = String.raw`$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Web

function Write-Json($v, [System.Text.StringBuilder]$sb) {
  if ($null -eq $v) { [void]$sb.Append('null'); return }
  if ($v -is [string]) { [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$v, $true)); return }
  if ($v -is [bool]) { if ($v) { [void]$sb.Append('true') } else { [void]$sb.Append('false') }; return }
  if ($v -is [int] -or $v -is [long] -or $v -is [double] -or $v -is [decimal] -or $v -is [single] -or $v -is [int16] -or $v -is [byte]) {
    [void]$sb.Append(([System.IConvertible]$v).ToString([System.Globalization.CultureInfo]::InvariantCulture)); return
  }
  if ($v -is [System.Collections.IDictionary]) {
    [void]$sb.Append('{')
    $first = $true
    foreach ($k in $v.Keys) {
      if (-not $first) { [void]$sb.Append(',') }
      $first = $false
      [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$k, $true)).Append(':')
      Write-Json $v[$k] $sb
    }
    [void]$sb.Append('}')
    return
  }
  if ($v -is [System.Collections.IEnumerable]) {
    [void]$sb.Append('[')
    $first = $true
    foreach ($x in $v) {
      if (-not $first) { [void]$sb.Append(',') }
      $first = $false
      if ($x -is [string]) { [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$x, $true)) }
      else { Write-Json $x $sb }
    }
    [void]$sb.Append(']')
    return
  }
  [void]$sb.Append([System.Web.HttpUtility]::JavaScriptStringEncode([string]$v, $true))
}

function New-List { , (New-Object System.Collections.ArrayList) }

$BF = [System.Reflection.BindingFlags]
$GET = $BF::GetProperty -bor $BF::InvokeMethod
$COM = [System.__ComObject]

function G($o, [string]$name, $a) {
  $r = $COM.InvokeMember($name, $GET, $null, $o, $a)
  if ($r -is [System.DBNull]) { return , $null }
  , $r
}

function T($o, [string]$name, $a) {
  try {
    $r = $COM.InvokeMember($name, $GET, $null, $o, $a)
    if ($r -is [System.DBNull]) { return , $null }
    , $r
  } catch { , $null }
}

function Items($coll) {
  $out = New-List
  if ($null -eq $coll) { return , $out }
  $n = T $coll 'Count'
  if ($null -eq $n) { return , $out }
  for ($i = 0; $i -lt [int]$n; $i++) {
    $el = T $coll 'ElementAt' @($i)
    if ($null -ne $el) { [void]$out.Add($el) }
  }
  , $out
}

function Rel([string]$id) {
  if ($script:prefix -and $id.StartsWith($script:prefix)) { return $id.Substring($script:prefix.Length) }
  $id
}

function Get-SapGuiObject {
  [Environment]::CurrentDirectory = [Environment]::SystemDirectory
  try {
    return , [System.Runtime.InteropServices.Marshal]::BindToMoniker('SAPGUI')
  } catch {
    Add-Type -AssemblyName Microsoft.VisualBasic -ErrorAction SilentlyContinue
    return , [Microsoft.VisualBasic.Interaction]::GetObject('SAPGUI')
  }
}

$rot = Get-SapGuiObject
$eng = T $rot 'GetScriptingEngine'
if ($null -eq $eng) { throw 'NO_ENGINE: SAP GUI scripting engine is unavailable' }

$ses = $null
if ($env:AUDIT_SESSION_ID) {
  $ses = T $eng 'FindById' @([string]$env:AUDIT_SESSION_ID, $false)
}
if ($null -eq $ses) { $ses = T $eng 'ActiveSession' }
if ($null -eq $ses) {
  foreach ($con in (Items (T $eng 'Children'))) {
    foreach ($s in (Items (T $con 'Children'))) { $ses = $s; break }
    if ($null -ne $ses) { break }
  }
}
if ($null -eq $ses) { throw 'NO_SESSION: no active SAP GUI session found' }

for ($w = 0; $w -lt 100; $w++) {
  if (-not [bool](T $ses 'Busy')) { break }
  Start-Sleep -Milliseconds 100
}

$sesId = [string](T $ses 'Id')
$script:prefix = $sesId + '/'
$info = T $ses 'Info'
$meta = @{
  id = $sesId
  busy = [bool](T $ses 'Busy')
}
if ($null -ne $info) {
  $meta.system = [string](T $info 'SystemName')
  $meta.client = [string](T $info 'Client')
  $meta.user = [string](T $info 'User')
  $meta.transaction = [string](T $info 'Transaction')
  $meta.program = [string](T $info 'Program')
  $meta.screen = [string](T $info 'ScreenNumber')
  $meta.sessionNumber = T $info 'SessionNumber'
  $meta.language = [string](T $info 'Language')
}
$aw = T $ses 'ActiveWindow'
if ($null -ne $aw) {
  $meta.activeWindow = Rel ([string](T $aw 'Id'))
  $gf = T $aw 'GuiFocus'
  if ($null -ne $gf) { $meta.focus = Rel ([string](T $gf 'Id')) }
}

$MAX_DEPTH = 12
$MAX_NODES = 5000
$script:nodeCount = 0
$script:truncated = $false
$script:maxDepthHit = $false

function Walk-ComNode($o, [int]$depth) {
  if ($null -eq $o) { return $null }
  if ($script:nodeCount -ge $MAX_NODES) { $script:truncated = $true; return $null }
  $script:nodeCount++

  $rawId = [string](T $o 'Id')
  $id = Rel $rawId
  $type = [string](T $o 'Type')
  $subType = [string](T $o 'SubType')
  $name = [string](T $o 'Name')
  $isSecret = ($type -eq 'GuiPasswordField') -or (($name -match '(?i)pwd' -or $id -match '(?i)pwd') -and $type -match 'Field')

  $node = @{
    id = $id
    type = $type
    subType = $subType
    name = $name
    text = $(if ($isSecret) { '***' } else { [string](T $o 'Text') })
    tooltip = [string](T $o 'Tooltip')
    changeable = T $o 'Changeable'
    modified = T $o 'Modified'
    selected = T $o 'Selected'
    key = T $o 'Key'
    screenLeft = T $o 'ScreenLeft'
    screenTop = T $o 'ScreenTop'
    width = T $o 'Width'
    height = T $o 'Height'
  }

  $kids = T $o 'Children'
  $childCount = 0
  if ($null -ne $kids) {
    $cc = T $kids 'Count'
    if ($null -ne $cc) { $childCount = [int]$cc }
  }
  $node.childCount = $childCount

  if ($type -eq 'GuiMenubar') {
    $node.menuCount = $childCount
    $menus = New-List
    foreach ($m in (Items $kids)) {
      [void]$menus.Add(@{
        id = Rel ([string](T $m 'Id'))
        name = [string](T $m 'Name')
        text = [string](T $m 'Text')
      })
    }
    $node.menus = $menus
  }

  if ($type -eq 'GuiShell') {
    $shellDiag = @{
      subType = $subType
    }
    if ($subType -eq 'GridView') {
      $shellDiag.rowCount = T $o 'RowCount'
      $shellDiag.columnCount = T $o 'ColumnCount'
      $shellDiag.visibleRowCount = T $o 'VisibleRowCount'
      $shellDiag.toolbarButtonCount = T $o 'ToolbarButtonCount'
      if ($null -ne $shellDiag.toolbarButtonCount -and [int]$shellDiag.toolbarButtonCount -gt 0) {
        $btns = New-List
        $bc = [Math]::Min([int]$shellDiag.toolbarButtonCount, 60)
        for ($bi = 0; $bi -lt $bc; $bi++) {
          $bid = [string](T $o 'GetToolbarButtonId' @($bi))
          if ($bid) {
            [void]$btns.Add(@{
              id = $bid
              text = [string](T $o 'GetToolbarButtonText' @($bi))
              tip = [string](T $o 'GetToolbarButtonTooltip' @($bi))
              type = [string](T $o 'GetToolbarButtonType' @($bi))
            })
          }
        }
        $shellDiag.toolbarButtons = $btns
      }
    }
    elseif ($subType -eq 'Tree') {
      $nk = T $o 'GetAllNodeKeys'
      if ($null -ne $nk) {
        $nkCount = T $nk 'Count'
        if ($null -ne $nkCount) { $shellDiag.nodeCount = [int]$nkCount }
      } else {
        $nc = T $o 'NodeCount'
        if ($null -ne $nc) { $shellDiag.nodeCount = $nc }
      }
    }
    elseif ($subType -eq 'Toolbar') {
      $tbc = T $o 'ButtonCount'
      if ($null -ne $tbc) {
        $shellDiag.buttonCount = [int]$tbc
        $tbtns = New-List
        $lim = [Math]::Min([int]$tbc, 60)
        for ($bi = 0; $bi -lt $lim; $bi++) {
          $bid = [string](T $o 'GetButtonId' @($bi))
          if ($bid) {
            [void]$tbtns.Add(@{
              id = $bid
              text = [string](T $o 'GetButtonText' @($bi))
              tip = [string](T $o 'GetButtonTooltip' @($bi))
              type = [string](T $o 'GetButtonType' @($bi))
            })
          }
        }
        $shellDiag.buttons = $tbtns
      }
    }
    elseif ($subType -eq 'AbapEditor' -or $subType -eq 'TextEdit') {
      $shellDiag.lineCount = T $o 'GetLineCount'
      if ($null -eq $shellDiag.lineCount) { $shellDiag.lineCount = T $o 'LineCount' }
    }
    $node.shell = $shellDiag
  }

  if ($childCount -gt 0) {
    if ($depth -ge $MAX_DEPTH) {
      $script:maxDepthHit = $true
    } else {
      $children = New-List
      for ($i = 0; $i -lt $childCount; $i++) {
        if ($script:nodeCount -ge $MAX_NODES) { $script:truncated = $true; break }
        $childObj = T $kids 'ElementAt' @($i)
        $childNode = Walk-ComNode $childObj ($depth + 1)
        if ($null -ne $childNode) { [void]$children.Add($childNode) }
      }
      $node.children = $children
    }
  }

  return $node
}

$windows = New-List
foreach ($w in (Items (T $ses 'Children'))) {
  $wn = Walk-ComNode $w 0
  if ($null -ne $wn) { [void]$windows.Add($wn) }
}

$out = @{
  meta = $meta
  nodeCount = $script:nodeCount
  truncated = $script:truncated
  maxDepthHit = $script:maxDepthHit
  windows = $windows
}

$sb = New-Object System.Text.StringBuilder
Write-Json $out $sb
[Console]::Out.WriteLine($sb.ToString())
`;

function countComTreeNodes(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  const rec = node as Record<string, unknown>;
  let count = 1;
  if (Array.isArray(rec.children)) {
    for (const child of rec.children) count += countComTreeNodes(child);
  }
  return count;
}

/** Parses stdout JSON emitted by `SAPGUI_RAW_COM_PS` and resolves the total node count. */
export function parseRawComOutput(jsonText: string): { json: Record<string, unknown>; nodeCount: number } {
  const cleaned = jsonText.replace(/^\uFEFF/, "").trim();
  const braceAt = cleaned.indexOf("{");
  const candidate = braceAt > 0 ? cleaned.slice(braceAt) : cleaned;
  if (!candidate) throw new Error("parseRawComOutput: empty output from PowerShell COM extractor");

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch (e) {
    throw new Error(`parseRawComOutput: invalid JSON (${(e as Error).message})`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("parseRawComOutput: expected a top-level JSON object");
  }

  const record = parsed as Record<string, unknown>;
  const nodeCount =
    typeof record.nodeCount === "number" && Number.isFinite(record.nodeCount)
      ? record.nodeCount
      : Array.isArray(record.windows)
        ? record.windows.reduce((sum: number, w) => sum + countComTreeNodes(w), 0)
        : 0;

  return { json: record, nodeCount };
}

function countDiagMenus(entries: unknown): number {
  if (!Array.isArray(entries)) return 0;
  let total = 0;
  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    total += 1;
    const rec = item as Record<string, unknown>;
    if (Array.isArray(rec.children)) total += countDiagMenus(rec.children);
  }
  return total;
}

function sanitizeDiagValue(val: unknown, inheritedSecretCol = false): unknown {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) return val.map((item) => sanitizeDiagValue(item, inheritedSecretCol));
  if (typeof val !== "object") return val;

  const src = val as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = sanitizeDiagValue(v, false);
  }

  // If this object represents a table with columns, also redact cells in `/pwd/i` columns.
  if (Array.isArray(out.columns) && Array.isArray(out.rows)) {
    const pwdCols = new Set<number>();
    for (const col of out.columns) {
      if (col && typeof col === "object") {
        const c = col as Record<string, unknown>;
        if (typeof c.index === "number" && /pwd|passw/i.test(String(c.name ?? ""))) {
          pwdCols.add(c.index);
        }
      }
    }
    if (pwdCols.size > 0) {
      for (const row of out.rows) {
        if (!row || typeof row !== "object") continue;
        const cells = (row as Record<string, unknown>).cells;
        if (!Array.isArray(cells)) continue;
        for (const cell of cells) {
          if (!cell || typeof cell !== "object") continue;
          const cellRec = cell as Record<string, unknown>;
          if (typeof cellRec.column === "number" && pwdCols.has(cellRec.column)) {
            if (typeof cellRec.text === "string" && cellRec.text !== "") cellRec.text = "***";
            if (typeof cellRec.key === "string" && cellRec.key !== "") cellRec.key = "***";
            if (typeof cellRec.value === "string" && cellRec.value !== "") cellRec.value = "***";
          }
        }
      }
    }
  }

  const nameStr = typeof out.name === "string" ? out.name : "";
  const isTreeNode = "depth" in out && "folder" in out;
  const isLabel = out.kind === "label";
  const secretField =
    inheritedSecretCol ||
    out.invisible === true ||
    out.password === true ||
    (!isTreeNode && out.hidden === true) ||
    (!isLabel && /pwd/i.test(nameStr));

  if (secretField) {
    if (typeof out.text === "string" && out.text !== "") out.text = "***";
    if (typeof out.value === "string" && out.value !== "") out.value = "***";
    if (typeof out.key === "string" && out.key !== "") out.key = "***";
  }

  return out;
}

/**
 * Deep-clones a raw `DiagScreen` object, redacting any field where `invisible === true`,
 * `hidden === true` (for elements/cells), `password === true`, or `/pwd/i` in `name`,
 * attaches optional `health`, and computes total `nodeCount` across windows.
 */
export function sanitizeDiagScreen(
  screen: unknown,
  health?: unknown,
): { json: Record<string, unknown>; nodeCount: number } {
  if (!screen || typeof screen !== "object" || Array.isArray(screen)) {
    return {
      json: {
        screen: screen ?? null,
        ...(health !== undefined ? { health } : {}),
        nodeCount: 0,
      },
      nodeCount: 0,
    };
  }

  const sanitized = sanitizeDiagValue(screen) as Record<string, unknown>;
  let nodeCount = 0;

  if (Array.isArray(sanitized.windows)) {
    for (const w of sanitized.windows) {
      if (!w || typeof w !== "object") continue;
      const win = w as Record<string, unknown>;
      if (Array.isArray(win.elements)) nodeCount += win.elements.length;
      if (Array.isArray(win.tabstrips)) {
        for (const ts of win.tabstrips) {
          if (ts && typeof ts === "object" && Array.isArray((ts as Record<string, unknown>).tabs)) {
            nodeCount += ((ts as Record<string, unknown>).tabs as unknown[]).length;
          }
        }
      }
      if (Array.isArray(win.tables)) {
        for (const tbl of win.tables) {
          if (!tbl || typeof tbl !== "object") continue;
          const rows = (tbl as Record<string, unknown>).rows;
          if (Array.isArray(rows)) {
            for (const row of rows) {
              if (row && typeof row === "object" && Array.isArray((row as Record<string, unknown>).cells)) {
                nodeCount += ((row as Record<string, unknown>).cells as unknown[]).length;
              }
            }
          }
        }
      }
      if (Array.isArray(win.controls)) {
        nodeCount += win.controls.length;
        for (const ctrl of win.controls) {
          if (!ctrl || typeof ctrl !== "object") continue;
          const c = ctrl as Record<string, unknown>;
          if (c.grid && typeof c.grid === "object" && Array.isArray((c.grid as Record<string, unknown>).rows)) {
            nodeCount += ((c.grid as Record<string, unknown>).rows as unknown[]).length;
          }
          if (c.tree && typeof c.tree === "object" && Array.isArray((c.tree as Record<string, unknown>).nodes)) {
            nodeCount += ((c.tree as Record<string, unknown>).nodes as unknown[]).length;
          }
        }
      }
      if (win.list && typeof win.list === "object" && Array.isArray((win.list as Record<string, unknown>).rows)) {
        nodeCount += ((win.list as Record<string, unknown>).rows as unknown[]).length;
      }
      if (Array.isArray(win.menus)) nodeCount += countDiagMenus(win.menus);
      if (Array.isArray(win.keys)) nodeCount += win.keys.length;
      if (Array.isArray(win.toolbar)) nodeCount += win.toolbar.length;
    }
  }

  return {
    json: {
      ...sanitized,
      ...(health !== undefined ? { health } : {}),
      nodeCount,
    },
    nodeCount,
  };
}
