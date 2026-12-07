import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Arguments, VgiClient } from "@query-farm/vgi";
import { subprocessConnect } from "@query-farm/vgi-rpc";
import { decodeMercury } from "../src/mercury.ts";
import { activeAt, subwayStatusRows } from "../src/subway_status.ts";
import { SUBWAY_STATUS_SAMPLE } from "../src/subway_status_sample.ts";
import { encodeRealtime, fixtureServer } from "./fixtures.ts";
import { STATUS_TIME as now, STATUS_ALERTS, statusFixture } from "./subway_fixture.ts";

const bytes = statusFixture(STATUS_ALERTS);
const line = (data = bytes, at = now, route = "A", maxAge = 600) =>
  subwayStatusRows(data, at, maxAge).find((r) => r.route_id === route);

test("Mercury fields survive decoding; per-line priority beats alert-wide type", () => {
  expect(decodeMercury(bytes).get("a-delay")?.informedEntity?.[0]?.mercury?.sortOrder).toBe("MTASBWY:A:26");
  const multi = statusFixture([
    {
      id: "multi",
      alertType: "Delays",
      informedEntity: [
        { routeId: "A", sortOrder: "MTASBWY:A:26" },
        { routeId: "C", sortOrder: "MTASBWY:C:34" },
      ],
    },
  ]);
  expect(line(multi)).toMatchObject({ status: "Delays", priority: 26 });
  expect(line(multi, now, "C")).toMatchObject({ status: "Part Suspended", priority: 34 });
});

test("one row per route, distinct alert counts, deterministic priority and ties, scope retained", () => {
  expect(subwayStatusRows(bytes, now)).toHaveLength(29);
  expect(line()).toMatchObject({
    status: "Delays",
    status_source: "mta_priority",
    active_alert_count: 2,
    data_status: "fresh",
  });
  const alerts = JSON.parse(String(line()?.alerts_json));
  expect(alerts.map((a: { entity_id: string }) => a.entity_id)).toEqual(["a-delay", "a-work"]);
  expect(alerts[1].selectors).toHaveLength(2);
  const tied = statusFixture([
    { id: "z", informedEntity: [{ routeId: "A", sortOrder: "MTASBWY:A:26" }] },
    { id: "a", informedEntity: [{ routeId: "A", sortOrder: "MTASBWY:A:26" }] },
  ]);
  expect(JSON.parse(String(line(tied)?.alerts_json)).map((a: { entity_id: string }) => a.entity_id)).toEqual([
    "a",
    "z",
  ]);
  expect(line(bytes, now, "G")).toMatchObject({ status: "No active alerts", active_alert_count: 0 });
});

test("active periods are half open; future, expired and gap periods do not apply", () => {
  expect(activeAt([], now)).toBe(true);
  expect(activeAt([{ start: String(now), end: String(now + 1) }], now)).toBe(true);
  expect(activeAt([{ end: String(now) }], now)).toBe(false);
  expect(activeAt([{ start: String(now + 1) }], now)).toBe(false);
  expect(
    activeAt(
      [
        { start: "1", end: "10" },
        { start: "20", end: "30" },
      ],
      15,
    ),
  ).toBe(false);
  expect(line(bytes, now + 100, "C")).toMatchObject({ status: "No active alerts" });
  expect(line(bytes, now + 1, "G")).toMatchObject({ status: "Suspended", active_alert_count: 1 });
  for (const periods of [[{}], [{ start: "5", end: "5" }], [{ start: "bad" }], [{ end: "9007199254740992" }]])
    expect(() => activeAt(periods, now)).toThrow();
});

test("stale, missing, empty and future-dated feeds cannot produce a current status", () => {
  expect(line(bytes, now + 600)?.data_status).toBe("fresh");
  expect(line(bytes, now + 601)).toMatchObject({
    status: "Unknown",
    priority: null,
    data_status: "stale",
    active_alert_count: 2,
  });
  expect(line(bytes, now + 601, "A", 900)?.status).toBe("Delays");
  expect(line(statusFixture(STATUS_ALERTS, null))).toMatchObject({
    status: "Unknown",
    data_status: "missing_timestamp",
    feed_timestamp: null,
  });
  expect(line(statusFixture([], now))).toMatchObject({ status: "Unknown", data_status: "empty_feed" });
  expect(line(statusFixture(STATUS_ALERTS, now + 61))).toMatchObject({
    status: "Unknown",
    data_status: "future_timestamp",
  });
  expect(line(statusFixture(STATUS_ALERTS, now + 60))?.data_status).toBe("fresh");
});

test("standard GTFS fallback never calls a station-level no-service alert a whole-line suspension", () => {
  const standard = statusFixture([{ id: "station", effect: 1, informedEntity: [{ routeId: "A", stopId: "A01" }] }]);
  expect(line(standard)).toMatchObject({ status: "No service alert", status_source: "gtfs_effect", priority: null });
  const unknown = statusFixture([
    { id: "new", alertType: "New MTA status", informedEntity: [{ routeId: "A", sortOrder: "MTASBWY:A:99" }] },
  ]);
  expect(line(unknown)).toMatchObject({ status: "New MTA status", status_source: "mta_alert_type", priority: null });
  const mismatched = statusFixture([
    { id: "bad-route", informedEntity: [{ routeId: "A", sortOrder: "MTASBWY:C:35" }] },
  ]);
  expect(line(mismatched)?.status).toBe("Service Alert");
});

test("agency and mode selectors are conjunctive; unmapped subway alerts remain visible", () => {
  const mode = statusFixture([{ id: "subway", effect: 3, informedEntity: [{ routeType: 1 }] }]);
  expect(line(mode)?.status).toBe("Delays");
  expect(line(mode, now, "SI")?.active_alert_count).toBe(0);
  const all = statusFixture([{ id: "all", effect: 3, informedEntity: [{ agencyId: "MTASBWY" }] }]);
  expect(subwayStatusRows(all, now).every((r) => r.status === "Delays")).toBe(true);
  const foreign = statusFixture([
    {
      id: "bus",
      effect: 1,
      informedEntity: [
        { agencyId: "OTHER", routeId: "A" },
        { routeId: "A", routeType: 3 },
      ],
    },
  ]);
  expect(line(foreign)?.active_alert_count).toBe(0);
  for (const selector of [{ stopId: "A01" }, { trip: { tripId: "unknown" } }, { routeId: "NEW" }]) {
    const unmapped = statusFixture([{ id: "unmapped", informedEntity: [selector] }]);
    expect(line(unmapped)).toMatchObject({
      status: "Unknown",
      status_source: "unmapped_alerts",
      unmapped_alert_count: 1,
    });
  }
  const express = statusFixture([{ id: "express", informedEntity: [{ routeId: "6X", sortOrder: "MTASBWY:6X:35" }] }]);
  expect(line(express, now, "6X")?.status).toBe("Suspended");
  expect(line(express, now, "6")?.status).toBe("No active alerts");
});

test("invalid feeds, duplicate IDs and differential updates fail; deleted entities are excluded", () => {
  expect(() => line(new TextEncoder().encode("<html>login</html>"))).toThrow(/Invalid GTFS/);
  expect(() =>
    line(encodeRealtime({ header: { gtfsRealtimeVersion: "2.0", incrementality: "DIFFERENTIAL" } })),
  ).toThrow(/Differential/);
  expect(() => line(statusFixture([{ id: "same" }, { id: "same" }]))).toThrow(/Duplicate/);
  const deleted = statusFixture([
    { id: "gone", deleted: true, informedEntity: [{ routeId: "A", sortOrder: "MTASBWY:A:35" }] },
  ]);
  expect(line(deleted)).toMatchObject({ status: "Unknown", data_status: "empty_feed", active_alert_count: 0 });
  expect(() => line(bytes, now, "A", 0)).toThrow();
});

test("bundled example is the documented independent fixture", () => {
  expect(Buffer.from(bytes).toString("base64")).toBe(SUBWAY_STATUS_SAMPLE);
});

const mock = fixtureServer();
const client = new VgiClient(
  subprocessConnect([process.execPath, "run", join(import.meta.dir, "../src/worker.ts")], {
    env: { MTA_SUBWAY_ALERTS_URL: `${mock.url}/subway-status.pb` },
  }),
);
afterAll(() => {
  client.close();
  mock.server.stop(true);
});
async function query(named: Record<string, unknown>) {
  const rows: Record<string, unknown>[] = [];
  for await (const page of client.tableFunctionRows({
    functionName: "subway_status",
    arguments: new Arguments([], new Map(Object.entries(named))),
    int64: "bigint",
  }))
    rows.push(...page);
  return rows;
}
test("worker uses official endpoint selection, one fetch and exact route filter", async () => {
  const before = mock.requests.length;
  expect(await query({ route_id: "A", as_of: BigInt(now) })).toMatchObject([
    { route_id: "A", status: "Delays", feed_timestamp: BigInt(now) },
  ]);
  expect(mock.requests.length - before).toBe(1);
  expect(mock.requests.at(-1)).toMatchObject({ path: "/subway-status.pb", key: null, token: null });
});
test("binding rejects NULL and invalid limits; samples need no network", async () => {
  for (const name of ["route_id", "source", "as_of", "max_age_seconds"])
    await expect(query({ [name]: null })).rejects.toThrow();
  for (const args of [{ as_of: -1n }, { max_age_seconds: 0n }, { max_age_seconds: 86401n }, { route_id: "missing" }])
    await expect(query(args)).rejects.toThrow();
  const before = mock.requests.length;
  expect(await query({ source: "sample:subway-status", route_id: "C", as_of: BigInt(now) })).toMatchObject([
    { status: "Part Suspended" },
  ]);
  expect(mock.requests.length).toBe(before);
  const current = await query({ source: "sample:subway-status", route_id: "C" });
  expect(Number(current[0]?.as_of)).toBeGreaterThan(now);
});
