// Which SAP_* variables of the shell reach the tests: test/setup.ts deletes the rest before any
// test file runs, and test/repo/hermetic.test.ts checks it with the same rule.
//
// The product reads SAP_* settings (SAP_WRITE, SAP_CODE_TOOLS, SAP_URL...), and a developer or an
// agent shell often has them set; tests must give the same verdict there as on CI. Kept:
// - SAP_TEST_* (SAP_TEST_CHROME): they configure the test run itself.
// - SAP_GUARD_INVENTORY, SAP_GUARD_LABELS: they switch on scripts/dev/guard-inventory/inventory.test.ts.
// - every SAP_* when SAP_CONTRACT_LAB is set: the lab smoke (test/contract/lab.test.ts) logs on to
//   the SAP session open now with the shell's settings, and is run on its own.
const OPT_IN = new Set(["SAP_GUARD_INVENTORY", "SAP_GUARD_LABELS"]);

export function keepsSapVar(key: string, env: Record<string, string | undefined>): boolean {
  if (!key.startsWith("SAP_")) return true;
  if (key.startsWith("SAP_TEST_") || OPT_IN.has(key)) return true;
  return Boolean(env.SAP_CONTRACT_LAB);
}
