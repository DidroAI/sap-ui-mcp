// What several files of the worker use: errors as the relay reads them, a pause, a text cut to a length.

export function rpcError(message, code = -32000) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// An answer's error as the relay reads it: the reason (a logon's outcome, other_copy) and the copy that holds the tab.
export function errorOf(e) {
  return {
    message: (e && e.message) || String(e),
    code: typeof e?.code === "number" ? e.code : -32000,
    ...(typeof e?.reason === "string" ? { reason: e.reason } : {}),
    ...(Number.isInteger(e?.copy) ? { copy: e.copy } : {}),
  };
}

export function cdpError(e) {
  const text = (e && e.message) || String(e);
  try {
    const j = JSON.parse(text);
    if (j && typeof j.message === "string") return rpcError(j.message, typeof j.code === "number" ? j.code : -32000);
  } catch {}
  return rpcError(text);
}

export const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
