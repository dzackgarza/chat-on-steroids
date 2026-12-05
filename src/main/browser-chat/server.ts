import { startBrowserChat } from "./service.js";

const [interfaceDir, libraryRoot] = process.argv.slice(2);
if (!interfaceDir || !libraryRoot)
  throw new Error(
    "Usage: server.ts BUILT_INTERFACE_DIRECTORY EXPORT_LIBRARY_ROOT",
  );

startBrowserChat({
  interfaceDir,
  libraryRoot,
  chrome: process.env.COS_BROWSER_CHAT_CHROME ?? "chromium",
  chromeFlags: (process.env.COS_BROWSER_CHAT_CHROME_FLAGS ?? "")
    .split(" ")
    .filter(Boolean),
  loopback: false,
  evidence: null,
})
  .then((service) => {
    const stop = () => void service.stop().then(() => process.exit(0));
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  })
  .catch((error) => {
    console.error(
      "Private browser chat startup failed:",
      error instanceof Error ? error.name : "Error",
    );
    process.exitCode = 1;
  });
