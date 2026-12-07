import { strToU8, zipSync } from "fflate";
import bindings from "gtfs-realtime-bindings";

// Fictional network, never real agency schedules. All times are fixed so the
// same commuter questions work offline in SQL, hosted mode and LLM simulations.
export const COMMUTER_NOW = 1796648400; // 2026-12-07 08:00 America/New_York
export function commuterSamples(): Record<string, Uint8Array> {
  const now = COMMUTER_NOW;
  const trips = [
    ["T01", "WK", "R1", "Riverside", 0, "101", "08:03:00", "C1", 0],
    ["T02", "WK", "R1", "Riverside", 0, "102", "08:08:00", "C1", 0],
    ["T03", "WK", "R1", "Riverside", 0, "103", "08:02:00", "C1", 0],
    ["T04", "WK", "R1", "Riverside", 0, "104", "08:01:00", "C1", 0],
    ["T05", "WK", "R1", "Riverside", 0, "105", "08:06:00", "C1", 0],
    ["T06", "WK", "R1", "Riverside", 0, "106", "08:07:00", "C1", 0],
    ["T07", "WK", "R1", "Airport", 1, "107", "08:01:00", "C0", 0],
    ["T08", "WK", "R1", "Riverside", 0, "108", "07:59:00", "C1", 0],
    ["T09", "WK", "R2", "Riverside", 0, "109", "08:01:00", "C1", 0],
    ["T10", "WK", "R1", "Riverside", 0, "110", "08:03:00", "C1", 1],
    ["N01", "NIGHT", "R1", "Riverside", 0, "201", "25:10:00", "C1", 0],
    ["N02", "NIGHT", "R1", "Riverside", 0, "202", "26:10:00", "C1", 0],
  ];
  const files: Record<string, string> = {
    "agency.txt":
      "agency_id,agency_name,agency_url,agency_timezone\nF,Fictional Commuter Transit,https://example.org,America/New_York\n",
    "stops.txt":
      "stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code,wheelchair_boarding\n" +
      "CENTRAL,Central Station,40.75,-73.98,1,,,1\nC0,Central Station - platform 1,40.75,-73.98,0,CENTRAL,1,0\nC1,Central Station - platform 2,40.75,-73.98,0,CENTRAL,2,1\nRIVER,Riverside,40.8,-73.95,0,,,1\nAIR,Airport,40.7,-73.9,0,,,2\nOTHER,Central Square,40.6,-73.8,1,,,0\n",
    "routes.txt":
      "route_id,agency_id,route_short_name,route_long_name,route_type\nR1,F,Blue,Central-Riverside,2\nR2,F,Red,Crosstown,2\n",
    "trips.txt":
      "route_id,service_id,trip_id,trip_headsign,direction_id,trip_short_name\n" +
      trips
        .map(([id, service, route, headsign, direction, number]) =>
          [route, service, id, headsign, direction, number].join(","),
        )
        .join("\n") +
      "\n",
    "stop_times.txt":
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n" +
      trips
        .flatMap(([id, , , headsign, , , time, stop, pickup]) => {
          const seconds = String(time).split(":").map(Number);
          const minutes = (seconds[0] ?? 0) * 60 + (seconds[1] ?? 0) + 15;
          const end = `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}:00`;
          return [
            `${id},${time},${time},${stop},1,${pickup},0`,
            `${id},${end},${end},${headsign === "Airport" ? "AIR" : "RIVER"},2,0,0`,
          ];
        })
        .join("\n") +
      "\n",
    "calendar.txt":
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nWK,1,1,1,1,1,0,0,20261201,20261231\nREMOVED,1,1,1,1,1,0,0,20261201,20261231\nNIGHT,0,0,0,0,0,0,1,20261201,20261231\nWEEKEND,0,0,0,0,0,1,1,20261201,20261231\n",
    "calendar_dates.txt": "service_id,date,exception_type\nREMOVED,20261207,2\nSPECIAL,20261207,1\n",
  };
  const zip = zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, value]) => [name, [strToU8(value), { mtime: new Date(2020, 0, 1) }]]),
    ),
  );
  const update = (id: string, minutes: number | null, extras: Record<string, unknown> = {}) => {
    const row = trips.find((t) => t[0] === id);
    return {
      id,
      tripUpdate: {
        trip: { tripId: id, routeId: row?.[2], directionId: row?.[4], startDate: "20261207" },
        timestamp: now - 20,
        stopTimeUpdate: [
          {
            stopId: row?.[7],
            stopSequence: 1,
            ...(minutes === null ? {} : { departure: { time: now + minutes * 60 } }),
            ...extras,
          },
        ],
      },
    };
  };
  const alert = (
    id: string,
    header: string,
    selectors: Record<string, unknown>[],
    periods: Record<string, number>[] = [],
    effect = "SIGNIFICANT_DELAYS",
  ) => ({
    id,
    alert: {
      headerText: { translation: [{ text: header, language: "en" }] },
      effect,
      informedEntity: selectors,
      activePeriod: periods,
    },
  });
  const entities = [
    update("T01", 4),
    update("T02", 9),
    {
      id: "T03",
      tripUpdate: {
        trip: { tripId: "T03", routeId: "R1", directionId: 0, startDate: "20261207", scheduleRelationship: "CANCELED" },
        timestamp: now - 20,
      },
    },
    update("T04", 1, { scheduleRelationship: "SKIPPED" }),
    update("T05", null, { scheduleRelationship: "NO_DATA" }),
    update("T06", null, { departure: { delay: 120 } }),
    update("T07", 1),
    update("T08", -1),
    update("T09", 1),
    update("T10", 3),
    {
      id: "yesterday",
      tripUpdate: {
        trip: { tripId: "T01", routeId: "R1", directionId: 0, startDate: "20261206" },
        timestamp: now - 20,
        stopTimeUpdate: [{ stopId: "C1", stopSequence: 1, departure: { time: now + 120 } }],
      },
    },
    alert("blue_delay", "Blue line delays", [{ routeId: "R1" }], [{ start: now - 60, end: now + 600 }]),
    alert("station_notice", "Central Station boarding change", [{ stopId: "CENTRAL" }], [], "MODIFIED_SERVICE"),
    alert("system_notice", "Allow extra time network-wide", [{ agencyId: "F" }]),
    alert("red_only", "Red line delays", [{ routeId: "R2" }]),
    alert("red_at_central", "Red line at Central only", [{ routeId: "R2", stopId: "C1" }]),
    alert("future", "Blue line work tomorrow", [{ routeId: "R1" }], [{ start: now + 86400 }]),
    alert("expired", "Earlier Blue line disruption", [{ routeId: "R1" }], [{ end: now }]),
  ];
  const encode = (entity: unknown[], timestamp: number) => {
    const type = bindings.transit_realtime.FeedMessage;
    return type
      .encode(
        type.fromObject({ header: { gtfsRealtimeVersion: "2.0", incrementality: "FULL_DATASET", timestamp }, entity }),
      )
      .finish();
  };
  return {
    "sample:commuter-schedule": zip,
    "sample:commuter-realtime": encode(entities, now - 30),
    "sample:commuter-stale": encode(entities, now - 1800),
    "sample:commuter-empty": encode([], now - 30),
  };
}
