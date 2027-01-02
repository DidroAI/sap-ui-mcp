/** 
 * SAP GUI's checks for doctor: whether Windows lets PowerShell run the host, and whether SAP GUI and the SAP system allow scripting.
  */
import { type DoctorCheck } from "../../core/types.js";
import type { DoctorEngine, DoctorLocal, Transport } from "./facts.js";
import { type PowershellPolicy } from "./host.js";

const OPTIONS = 'SAP Logon > Options > Accessibility & Scripting > Scripting';

function setting(local: DoctorLocal, name: string): { value: number | undefined; where: string } {
  const s = local.settings[name];
  return { value: s?.value, where: s ? (s.where === "HKLM" ? " (set machine-wide by an administrator)" : "") : " (SAP GUI's default)" };
}

const POLICY_HELP =
  "The host script calls SAP GUI's COM objects, which needs PowerShell's Full Language mode. Ask your IT team to allow this server's script (an AppLocker or App Control rule for its folder, or for its publisher once it is signed), or use Web GUI or Fiori in Chrome, which need no PowerShell";

/** What a Windows policy does to the PowerShell host, as a doctor line; undefined when PowerShell could not be asked and the host itself must tell. */
export function policyCheck(p: PowershellPolicy): DoctorCheck | undefined {
  const check = "PowerShell may run the host";
  const locker = p.appLocker ? "; AppLocker is active on this machine (its service AppIDSvc is running)" : "";
  if (p.languageMode === "FullLanguage") return { ok: true, check, detail: `yes, in Full Language mode${p.appLocker ? "; AppLocker is active and allows it" : ""}` };
  if (p.languageMode) return { ok: false, check, detail: `no, PowerShell runs in ${p.languageMode.replace(/Language$/, " Language")} mode: a Windows policy (AppLocker or App Control) restricts scripts${locker}`, fix: `${POLICY_HELP}.` };
  if (/blocked by group policy|AppLocker|Software Restriction|EPERM|EACCES|Access is denied/i.test(p.error ?? ""))
    return { ok: false, check, detail: `no, Windows blocked powershell.exe (${p.error?.replace(/\.$/, "")}): AppLocker or a software restriction policy stops it`, fix: `${POLICY_HELP}.` };
  return undefined;
}

/**
 * SAP GUI's checks, one line each: `detail` says what was found, `fix` what to do about a failed one
 * (doctor prints it after a →). The check names are what docs/faq.md lists them by; a name that is a
 * statement ("SAP GUI is running") gets an answer ("yes", "no, …") so the line reads as one sentence.
 */
export async function doctor(host: Transport, policy: () => Promise<PowershellPolicy | undefined> = async () => undefined): Promise<DoctorCheck[]> {
  const out: DoctorCheck[] = [];
  // First what Windows lets PowerShell do: under a restricting policy the host script cannot even start.
  const allowed = await policy()
    .then((p) => (p ? policyCheck(p) : undefined))
    .catch(() => undefined);
  if (allowed) out.push(allowed);
  if (allowed && !allowed.ok) return out;
  let local: DoctorLocal;
  try {
    local = await host.request<DoctorLocal>("doctor-local", {}, 30_000);
  } catch (e) {
    return [...out, { ok: false, check: "PowerShell host", detail: (e as Error).message.replace(/\.$/, ""), fix: "Allow Windows PowerShell 5.1 (powershell.exe) to run: the server talks to SAP GUI through it." }];
  }
  if (!allowed && local.languageMode && local.languageMode !== "FullLanguage")
    out.push({ ok: false, check: "PowerShell may run the host", detail: `no, PowerShell runs in ${local.languageMode} mode`, fix: `${POLICY_HELP}.` });
  // Constrained mode is said above; otherwise C# that does not compile hides a connection SAP dropped and slows each read.
  if (local.boxReader !== undefined && (!local.languageMode || local.languageMode === "FullLanguage"))
    out.push({ ok: false, check: "SAP GUI's message boxes can be read", detail: `no (${local.boxReader.replace(/\.$/, "") || "no reason given"}), so a connection SAP dropped is not seen, and screens are read more slowly`, fix: "Let Windows PowerShell compile C# (Add-Type); until then, check SAP GUI for a message when an action seems to do nothing." });
  const running = local.processes.length > 0;
  out.push(running ? { ok: true, check: "SAP GUI is running", detail: `yes (${local.processes.join(", ")})` } : { ok: false, check: "SAP GUI is running", detail: "no", fix: "Start SAP Logon and log on to a system." });

  const scripting = setting(local, "UserScripting");
  const attach = setting(local, "WarnOnAttach");
  const connection = setting(local, "WarnOnConnection");

  let engine: DoctorEngine | undefined;
  let engineError = "";
  if (running) {
    try {
      engine = await host.request<DoctorEngine>("doctor-engine", {}, 30_000);
    } catch (e) {
      engineError = (e as Error).message;
    }
  }
  const check = "Scripting is on in SAP GUI";
  const enable = `Tick "Enable scripting" in ${OPTIONS}, then restart SAP Logon`;
  out.push(
    scripting.value === 0
      ? { ok: false, check, detail: `no, it is off${scripting.where}`, fix: `${enable}.` }
      : !running
        ? { ok: true, check, detail: `yes in its settings${scripting.where} (SAP GUI does not run, so it is not checked there)` }
        : engine?.engine
          ? { ok: true, check, detail: `yes${scripting.where}` }
          : { ok: false, check, detail: `no, SAP GUI offers no scripting object (${(engineError || engine?.error || "no reason given").replace(/\.$/, "")})`, fix: `${enable}; run this server as the same Windows user, in the same desktop session, not as administrator.` },
  );

  // As discovery goes (sapguiSurface): one system whose sessions scripting sees is enough to read; the others are named.
  const cons = engine?.connections ?? [];
  const name = (c: { description: string }) => c.description || "a connection";
  const open = cons.filter((c) => !c.disabledByServer && c.sessions > 0);
  const blocked = cons.filter((c) => !open.includes(c));
  const visible = open.reduce((n, c) => n + c.sessions, 0);
  const system = "Scripting is allowed on the SAP system";
  const param = (names: string) => `Set profile parameter sapgui/user_scripting = TRUE on ${names} (transaction RZ11, and the default profile to keep it), then log on again.`;
  out.push(
    !engine?.engine
      ? { ok: false, check: system, detail: "not checked (SAP GUI scripting is not reachable)" }
      : !cons.length
        ? { ok: false, check: system, detail: "no SAP system is logged on", fix: "Log on to a system in SAP Logon." }
        : open.length
          ? { ok: true, check: system, detail: `yes, ${visible} session(s) on ${open.map(name).join(", ")}${blocked.length ? `; none visible on ${blocked.map(name).join(", ")}` : ""}` }
          : { ok: false, check: system, detail: `no, scripting sees no session on ${blocked.map(name).join(", ")}`, fix: param(blocked.map(name).join(", ")) },
  );

  // The host asks SAP GUI for its engine once; its reads on threads share it, or each asks again (host-lib.ps1 Share-Engine).
  const share = engine?.share;
  if (share && share.via !== "none") {
    const check = "Reads on threads share SAP GUI's engine";
    out.push(
      share.via === "git"
        ? { ok: true, check, detail: "yes (COM's Global Interface Table): the host asks SAP GUI for it once" }
        : {
            ok: false,
            check,
            detail: `no (${(share.why || "no reason given").replace(/\.$/, "")}): each asks SAP GUI again, and a SAP system that forces the scripting notice makes SAP GUI ask you each time`,
            ...(/compile|Add-Type/i.test(share.why ?? "") ? { fix: "Let Windows PowerShell compile C# (Add-Type)." } : {}),
          },
    );
  }

  const notice = (s: { value: number | undefined; where: string }, check: string, box: string, more = "") =>
    out.push(s.value === 0 ? { ok: true, check, detail: `yes${s.where}` } : { ok: false, check, detail: `no, it is on${s.where}, so SAP GUI asks for a click each time`, fix: `Untick "${box}" in ${OPTIONS}.${more}` });
  notice(attach, 'Notice "a script is attaching" is off', "Notify when a script attaches to SAP GUI", " If SAP GUI still asks each time, the SAP system forces it (sapgui/user_scripting_force_notification): ask your SAP basis team.");
  notice(connection, 'Notice "a script opens a connection" is off', "Notify when a script opens a connection");
  return out;
}
