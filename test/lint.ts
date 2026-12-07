import { join } from "node:path";
import { AGENCY, FEEDS } from "../src/feeds.ts";
import { fixtureServer } from "../tests/fixtures.ts";

// Run the full metadata/executable-example gate against deterministic upstream responses.
// Published metadata still advertises the actual official URLs and SQL examples.
const mock = fixtureServer();
const env: Record<string, string | undefined> = {
  ...process.env,
  MTA_BUS_API_KEY: "fixture-key",
  NJTRANSIT_RAIL_TOKEN: "fixture-token",
  NJTRANSIT_BUS_TOKEN: "fixture-token",
};
for (const provider of [AGENCY]) {
  for (const feed of FEEDS) {
    const path =
      feed.id === "subway_alerts"
        ? "/subway-status.pb"
        : feed.auth === "mta_bus"
          ? `/mta-bus/${feed.id}`
          : feed.auth.startsWith("njt_")
            ? `/nj/${feed.auth.slice(4)}/${feed.kind === "static" ? "getGTFS" : "getTripUpdates"}`
            : feed.kind === "static"
              ? "/data.zip"
              : "/data.pb";
    env[`${provider}_${feed.id}_URL`.toUpperCase()] = mock.url + path;
  }
}
try {
  for (const provider of [AGENCY]) {
    const proc = Bun.spawn(
      [
        "uvx",
        "--prerelease=allow",
        "--from",
        "vgi-lint-check>=2,<3",
        "vgi-lint",
        "lint",
        `${join(import.meta.dir, "../bin/vgi-mta-worker")}`,
        "--agent-tasks-file",
        `test/agent/${provider}.yaml`,
        ...process.argv.slice(2),
      ],
      { env, stdout: "inherit", stderr: "inherit" },
    );
    const code = await proc.exited;
    if (code !== 0) {
      process.exitCode = code;
      break;
    }
  }
} finally {
  mock.server.stop(true);
}
