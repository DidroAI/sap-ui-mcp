/** Runs `f` as if the CLI had been started by npx: the entry setup writes then starts the server with npx. */
export const viaNpx = <T>(f: () => T): T => {
  const was = process.argv[1];
  process.argv[1] = "/x/_npx/1/node_modules/sap-ui-automation/dist/cli.js";
  try {
    return f();
  } finally {
    process.argv[1] = was as string;
  }
};
