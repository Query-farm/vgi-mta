import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { subprocessConnect } from "@query-farm/vgi-rpc";
import { strToU8, zipSync } from "fflate";
import { columnsFromRows } from "../src/data.ts";
import { AGENCY, type Agency, FEEDS } from "../src/feeds.ts";
import { credential, loadFeed, requestBytes, retryDelay } from "../src/http.ts";
import { decodeRealtime, REALTIME_COLUMNS, realtimeRows } from "../src/realtime.ts";
import { extractMember, staticBatches } from "../src/static.ts";
import { encodeRealtime, fixtureServer, realtimeFixture, scheduleFixture } from "./fixtures.ts";

const mock = fixtureServer();
afterAll(() => mock.server.stop(true));
async function collect<T>(source: AsyncIterable<T[]>): Promise<T[]> {
  const rows: T[] = [];
  for await (const batch of source) rows.push(...batch);
  return rows;
}

test("CSV: quoted commas/newlines, BOM, leading zero IDs, blanks, numeric types", async () => {
  const rows = await collect(staticBatches(scheduleFixture(), "stops"));
  expect(rows[0]).toMatchObject({
    stop_id: "001",
    stop_name: "Grand Central, Main",
    stop_lat: 40.75,
    parent_station: null,
  });
  expect(rows[1]).toMatchObject({ stop_id: "002", stop_name: "Newark\nPenn", stop_lat: null, stop_lon: null });
});
test("schedule batches, times after midnight, exact filters, missing optional calendar", async () => {
  const sizes: number[] = [];
  for await (const rows of staticBatches(scheduleFixture(), "stop_times")) {
    sizes.push(rows.length);
    expect(rows[0]?.arrival_time).toBe("25:10:00");
  }
  expect(sizes).toEqual([2048, 2048, 909]);
  expect(await collect(staticBatches(scheduleFixture(), "stop_times", { trip_id: "missing" }))).toEqual([]);
  expect(await collect(staticBatches(scheduleFixture(), "calendar"))).toEqual([]);
  expect(() => extractMember(zipSync({}), "stops")).toThrow(/missing stops/);
});
test("malformed archives and CSV fail explicitly", async () => {
  expect(() => extractMember(strToU8("<html>login</html>"), "stops")).toThrow(/ZIP/);
  const badHeader = zipSync({ "stops.txt": strToU8("foo,bar\na,b\n") });
  await expect(collect(staticBatches(badHeader, "stops"))).rejects.toThrow(/Invalid GTFS CSV/);
  const badNumber = zipSync({ "stops.txt": strToU8("stop_id,stop_name,stop_lat\n1,Test,NaN\n") });
  await expect(collect(staticBatches(badNumber, "stops"))).rejects.toThrow(/Invalid GTFS CSV/);
});
test("protobuf absence is NULL, known zero survives, cancellations survive, delays stay distinct", () => {
  const feed = decodeRealtime(realtimeFixture());
  const arrivals = [...realtimeRows(feed, "arrivals")];
  expect(arrivals[0]).toMatchObject({
    trip_id: "0007",
    direction_id: 0,
    arrival_time: "1796580060",
    departure_time: null,
    arrival_delay: 0,
    departure_delay: -30,
  });
  expect(arrivals[1]).toMatchObject({ arrival_time: null, arrival_delay: null, stop_relationship: "SKIPPED" });
  expect([...realtimeRows(feed, "trip_updates")][1]).toMatchObject({
    trip_id: "0008",
    trip_relationship: "CANCELED",
    stop_update_count: 0,
    delay: null,
  });
  expect([...realtimeRows(feed, "vehicles")][1]).toMatchObject({
    latitude: null,
    longitude: null,
    current_status: null,
  });
  const columns = columnsFromRows(arrivals, REALTIME_COLUMNS.arrivals ?? []);
  expect(columns.arrival_time).toEqual([1796580060n, null, null]);
});
test("alerts keep every translation, selector, and active period", () => {
  const alert = [...realtimeRows(decodeRealtime(realtimeFixture()), "alerts")][0];
  expect(alert?.header_text).toBe("Track work");
  expect(JSON.parse(String(alert?.informed_entities_json))).toHaveLength(2);
  expect(JSON.parse(String(alert?.active_periods_json))).toHaveLength(2);
  expect(String(alert?.translations_json)).toContain("Retrasos");
});
test("invalid/differential protobuf fails; empty feed returns zero rows", () => {
  expect(() => decodeRealtime(strToU8('{"errorMessage":"Invalid token"}'))).toThrow(/Invalid GTFS-Realtime/);
  expect(() =>
    decodeRealtime(encodeRealtime({ header: { gtfsRealtimeVersion: "2.0", incrementality: "DIFFERENTIAL" } })),
  ).toThrow(/Differential/);
  expect([
    ...realtimeRows(decodeRealtime(encodeRealtime({ header: { gtfsRealtimeVersion: "2.0" } })), "arrivals"),
  ]).toEqual([]);
});
test("secrets override environment and distinguish rail and bus", () => {
  expect(
    credential(
      { account: { type: "njtransit", rail_token: "rail", bus_token: "bus" } },
      "njtransit",
      "rail_token",
      "UNUSED_TRANSIT_TEST_TOKEN",
    ),
  ).toBe("rail");
  expect(() => credential({}, "njtransit", "rail_token", "UNUSED_TRANSIT_TEST_TOKEN")).toThrow(/Missing credentials/);
});
test("timeouts/retries redact response bodies and Retry-After supports both forms", async () => {
  await expect(requestBytes(`${mock.url}/bad`)).rejects.toThrow("Feed HTTP 403");
  try {
    await requestBytes(`${mock.url}/bad`);
  } catch (err) {
    expect(String(err)).not.toContain("secret-token");
  }
  const waits: number[] = [];
  expect(
    (
      await requestBytes(`${mock.url}/retry.zip`, undefined, async (ms) => {
        waits.push(ms);
      })
    ).length,
  ).toBeGreaterThan(0);
  expect(waits).toEqual([0]);
  expect(retryDelay("2", 0)).toBe(2000);
  expect(retryDelay("Sun, 06 Dec 2026 12:00:00 GMT", 0, Date.UTC(2026, 11, 6, 11, 59, 58))).toBe(2000);
  await expect(requestBytes(`${mock.url}/redirect`, undefined, async () => {})).rejects.toThrow(/redirect/);
});
test("NJ POST form token, MTA query key, and source overrides without credentials", async () => {
  const savedRail = process.env.NJTRANSIT_RAIL_URL;
  const savedBus = process.env.MTA_BUS_VEHICLES_URL;
  process.env.NJTRANSIT_RAIL_URL = `${mock.url}/nj/rail/getGTFS`;
  process.env.MTA_BUS_VEHICLES_URL = `${mock.url}/mta-bus/vehicles`;
  try {
    await loadFeed(
      "njtransit",
      {
        id: "rail",
        dataset: "rail",
        name: "Fixture rail",
        kind: "static",
        url: "https://example.org",
        auth: "njt_rail",
        products: ["schedule"],
      },
      "",
      {
        s: { type: "njtransit", rail_token: "fixture-token" },
      },
    );
    expect(mock.requests.at(-1)).toMatchObject({ method: "POST", token: "fixture-token" });
    await loadFeed(
      "mta",
      {
        id: "bus_vehicles",
        dataset: "bus",
        name: "Fixture bus",
        kind: "realtime",
        url: "https://example.org",
        auth: "mta_bus",
        products: ["vehicles"],
      },
      "",
      { s: { type: "mta_bus", api_key: "fixture-key" } },
    );
    expect(mock.requests.at(-1)?.key).toBe("fixture-key");
    await loadFeed(
      "njtransit",
      {
        id: "rail",
        dataset: "rail",
        name: "Fixture rail",
        kind: "static",
        url: "https://example.org",
        auth: "njt_rail",
        products: ["schedule"],
      },
      `${mock.url}/data.zip`,
      {},
    );
    expect(mock.requests.at(-1)).toMatchObject({ method: "GET", token: null, key: null });
  } finally {
    if (savedRail === undefined) delete process.env.NJTRANSIT_RAIL_URL;
    else process.env.NJTRANSIT_RAIL_URL = savedRail;
    if (savedBus === undefined) delete process.env.MTA_BUS_VEHICLES_URL;
    else process.env.MTA_BUS_VEHICLES_URL = savedBus;
  }
});

for (const provider of [AGENCY] as Agency[])
  describe(`${provider} worker transport`, () => {
    const client = new VgiClient(
      subprocessConnect([process.execPath, "run", join(import.meta.dir, "../src/worker.ts")]),
    );
    afterAll(() => client.close());
    async function table(name: string, args: unknown[], named: Record<string, unknown> = {}) {
      return collect(
        client.tableFunctionRows({
          functionName: name,
          arguments: new Arguments(args, new Map(Object.entries(named))),
          int64: "bigint",
        }),
      );
    }
    const staticId = FEEDS.find((f) => f.kind === "static")?.id;
    const rtId = FEEDS.find((f) => f.products.includes("trip_updates"))?.id;
    test("discovery and streaming schedule snapshot", async () => {
      const rows = await table("stop_times", [staticId], { source: `${mock.url}/data.zip` });
      expect(rows).toHaveLength(5005);
      expect(rows.at(-1)).toMatchObject({ agency: provider, stop_sequence: 5005, arrival_time: "25:10:00" });
    });
    test("streaming realtime snapshot, empty results, missing credentials do not affect offline input", async () => {
      const rows = await table("arrivals", [rtId], { source: `${mock.url}/large.pb` });
      expect(rows).toHaveLength(5005);
      expect(rows[0]?.arrival_time).toBe(1796580060n);
      expect(await table("arrivals", [rtId], { source: `${mock.url}/empty.pb` })).toEqual([]);
      expect(await table("arrivals", [rtId], { source: `${mock.url}/data.pb`, stop_id: "missing" })).toEqual([]);
    });
    test("invalid feed, capability, and NULL parameters fail", async () => {
      await expect(table("stops", ["missing"])).rejects.toThrow();
      await expect(table("stops", [rtId])).rejects.toThrow();
      await expect(table("stops", [staticId], { source: null })).rejects.toThrow();
    });
  });
