// Preloaded by bun test (bunfig.toml [test] preload) in every worker, before any test file.
// The product reads SAP_* settings from the environment, and a developer or an agent shell often
// has them set (SAP_WRITE, SAP_CODE_TOOLS, SAP_URL...). Tests must give the same verdict there
// as on CI, so they start without any of them; a test that needs one sets it and restores it.
// SAP_TEST_* (SAP_TEST_CHROME) configure the test run itself and stay.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("SAP_") && !key.startsWith("SAP_TEST_")) delete process.env[key];
}
