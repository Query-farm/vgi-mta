import { AGENCY, FEEDS } from "../src/feeds.ts";
import { fixtureServer } from "../tests/fixtures.ts";

const mock = fixtureServer();
const env: Record<string, string> = {
  GTFS_FEEDS_JSON: JSON.stringify({ schedule: mock.url + "/data.zip", realtime: mock.url + "/data.pb" }),
  MTA_BUS_API_KEY: "fixture-key",
  NJTRANSIT_RAIL_TOKEN: "fixture-token",
  NJTRANSIT_BUS_TOKEN: "fixture-token",
};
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
  env[`${AGENCY}_${feed.id}_URL`.toUpperCase()] = mock.url + path;
}
console.log(JSON.stringify(env));
process.on("SIGTERM", () => {
  mock.server.stop(true);
  process.exit(0);
});
