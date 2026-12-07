import { strToU8, zipSync } from "fflate";
import bindings from "gtfs-realtime-bindings";
import { STATUS_ALERTS, statusFixture } from "./subway_fixture.ts";

export function scheduleFixture(count = 5005): Uint8Array {
  return zipSync(
    Object.fromEntries(
      Object.entries({
        "agency.txt":
          "agency_id,agency_name,agency_url,agency_timezone\nA,Fixture Transit,https://example.org,America/New_York\n",
        "stops.txt":
          '\uFEFFstop_id,stop_name,stop_lat,stop_lon,parent_station\r\n001,"Grand Central, Main",40.75,-73.98,\r\n002,"Newark\nPenn",,,001\r\n',
        "routes.txt":
          "route_id,agency_id,route_short_name,route_long_name,route_type,route_color\nR1,A,1,Fixture Line,2,0000FF\n",
        "trips.txt":
          "route_id,service_id,trip_id,trip_headsign,direction_id\nR1,WK,0007,New York,0\nR1,WK,0008,Newark,1\n",
        "stop_times.txt":
          "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
          Array.from({ length: count }, (_, i) => `0007,25:10:00,25:11:00,001,${i + 1}\n`).join(""),
        // calendar.txt is deliberately absent: NJ Transit can use calendar_dates alone.
        "calendar_dates.txt": "service_id,date,exception_type\nWK,20261206,1\nWK,20261207,2\n",
        "shapes.txt": "ignored", // Readers must not inflate unrelated ZIP entries.
      }).map(([name, content]) => [name, strToU8(content)]),
    ),
  );
}

export function encodeRealtime(value: Record<string, unknown>): Uint8Array {
  const Type = bindings.transit_realtime.FeedMessage;
  return Type.encode(Type.fromObject(value)).finish();
}
export function realtimeFixture(count = 3): Uint8Array {
  return encodeRealtime({
    header: { gtfsRealtimeVersion: "2.0", timestamp: "1796580000" },
    entity: [
      {
        id: "trip",
        tripUpdate: {
          trip: { tripId: "0007", routeId: "R1", startDate: "20261206", directionId: 0 },
          timestamp: "1796580000",
          stopTimeUpdate: Array.from({ length: count }, (_, i) =>
            i === 0
              ? { stopId: "001", stopSequence: 1, arrival: { time: "1796580060", delay: 0 }, departure: { delay: -30 } }
              : i === 1
                ? { stopId: "002", stopSequence: 2, scheduleRelationship: "SKIPPED" }
                : { stopId: "003", stopSequence: i + 1, arrival: { delay: 90 }, scheduleRelationship: "NO_DATA" },
          ),
        },
      },
      { id: "cancel", tripUpdate: { trip: { tripId: "0008", routeId: "R1", scheduleRelationship: "CANCELED" } } },
      {
        id: "vehicle",
        vehicle: {
          trip: { tripId: "0007", routeId: "R1" },
          vehicle: { id: "V1", label: "Train 7" },
          position: { latitude: 40.75, longitude: -73.98, speed: 0 },
          timestamp: "1796580000",
        },
      },
      { id: "unknown_position", vehicle: { vehicle: { id: "V2" } } },
      {
        id: "alert",
        alert: {
          cause: "MAINTENANCE",
          effect: "SIGNIFICANT_DELAYS",
          headerText: {
            translation: [
              { text: "Retrasos", language: "es" },
              { text: "Track work", language: "en" },
            ],
          },
          descriptionText: { translation: [{ text: "Allow extra time", language: "en" }] },
          activePeriod: [{ start: "1796580000" }, { start: "1796666400", end: "1796670000" }],
          informedEntity: [{ routeId: "R1" }, { stopId: "001" }],
        },
      },
    ],
  });
}

export function fixtureServer() {
  const schedule = scheduleFixture();
  const rt = realtimeFixture();
  const attempts = new Map<string, number>();
  const requests: { path: string; method: string; token: string | null; key: string | null }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      let token: string | null = null;
      if (req.method === "POST") token = String((await req.formData()).get("token") ?? "");
      requests.push({ path, method: req.method, token, key: url.searchParams.get("key") });
      if (path === "/bad") return new Response("secret-token-do-not-echo", { status: 403 });
      if (path === "/html") return new Response("<html>login</html>");
      if (path === "/redirect") return Response.redirect(`${url.origin}/data.zip`);
      if (path.startsWith("/retry")) {
        const n = attempts.get(path) ?? 0;
        attempts.set(path, n + 1);
        if (n === 0) return new Response("rate limited", { status: 429, headers: { "Retry-After": "0" } });
      }
      if (path.startsWith("/nj/")) {
        if (req.method !== "POST" || token !== "fixture-token") return new Response("invalid token", { status: 401 });
        return new Response(path.endsWith("getGTFS") ? schedule : rt);
      }
      if (path.startsWith("/mta-bus/") && url.searchParams.get("key") !== "fixture-key")
        return new Response("invalid key", { status: 401 });
      if (path.endsWith(".zip")) return new Response(schedule);
      if (path === "/empty.pb") return new Response(encodeRealtime({ header: { gtfsRealtimeVersion: "2.0" } }));
      if (path === "/large.pb") return new Response(realtimeFixture(5005));
      if (path === "/subway-status.pb") return new Response(statusFixture(STATUS_ALERTS));
      if (path.endsWith(".pb") || path.startsWith("/mta-bus/")) return new Response(rt);
      return new Response("not found", { status: 404 });
    },
  });
  return { server, url: `http://127.0.0.1:${server.port}`, requests };
}
