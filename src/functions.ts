import { batchFromColumns, defineTableFunction, utf8 } from "@query-farm/vgi";
import { type Column, columnsFromRows, ID_COLUMNS, outputSchema, type Row, SQL_TYPES, str } from "./data.ts";
import { type Agency, FEEDS, getFeed, type Product } from "./feeds.ts";
import { loadFeed, validateSource } from "./http.ts";
import { docs } from "./meta.ts";
import { REALTIME_COLUMNS, realtimeBatches } from "./realtime.ts";
import { snapshotStore } from "./snapshots.ts";
import { STATIC_COLUMNS, staticBatches } from "./static.ts";

const resultDocs = (columns: Column[]) =>
  JSON.stringify(columns.map((c) => ({ name: c.name, type: SQL_TYPES[c.kind], description: c.description })));
const columnDocs = (columns: Column[]) =>
  columns.map((c) => `\`${c.name}\` (\`${SQL_TYPES[c.kind]}\`): ${c.description}`).join(" ");
export const FEED_COLUMNS = [
  str("feed_id", "Feed ID accepted by data functions."),
  str("dataset_id", "Schedule dataset associated with the feed."),
  str("name", "Human-readable feed description."),
  str("kind", "static for GTFS ZIP, realtime for GTFS-Realtime protobuf."),
  str("products", "Comma-separated schedule, trip_updates, vehicles, or alerts capabilities."),
  str("auth", "none, mta_bus, njt_rail, or njt_bus authentication."),
  str("url", "Official upstream URL; no credentials or operator overrides are exposed."),
];

export function feedFunction(provider: Agency) {
  const columns = FEED_COLUMNS;
  const sql = `SELECT feed_id, kind FROM ${provider}.main.feeds ORDER BY feed_id`;
  return defineTableFunction<Record<string, never>, { done: boolean }>({
    name: "feeds",
    description: "List official transit feed IDs, schedule datasets, capabilities, URLs, and required credentials",
    onBind: () => ({ outputSchema: outputSchema(columns, false) }),
    initialState: () => ({ done: false }),
    process: (params, state, out) => {
      if (state.done) {
        out.finish();
        return;
      }
      const rows = FEEDS.map(
        (f): Row => ({
          feed_id: f.id,
          dataset_id: f.dataset,
          name: f.name,
          kind: f.kind,
          products: f.products.join(","),
          auth: f.auth,
          url: f.url,
        }),
      );
      out.emit(batchFromColumns(columnsFromRows(rows, columns), params.outputSchema));
      state.done = true;
    },
    tags: {
      ...docs(
        "Official transit feeds",
        "discovery",
        `Read ${provider}.main.feeds without parentheses. This local directory requires no network or credentials. ` +
          "Use feed_id (for example subway or subway_1234567) as the required argument to a compatible table function. " +
          "kind is static or realtime. products is a comma-separated capability list; use products LIKE '%trip_updates%' to find prediction feeds. " +
          "auth=none means public; auth=mta_bus requires a mta_bus secret with api_key or MTA_BUS_API_KEY. Static bus schedules require no key. " +
          "dataset_id groups feeds whose IDs can be joined. url is the official endpoint and excludes operator overrides and credentials. " +
          columnDocs(columns),
        ["transit", "feeds", "gtfs", "discovery", provider],
      ),
      "vgi.result_columns_schema": resultDocs(columns),
      "vgi.executable_examples": JSON.stringify([
        {
          description: "List feed IDs and their type",
          sql,
          expected_result: [...FEEDS].sort((a, b) => a.id.localeCompare(b.id)).map((f) => [f.id, f.kind]),
        },
      ]),
    },
    examples: [
      { description: "List feed IDs and their type", sql },
      {
        description: "Count feeds by authentication requirement",
        sql: `SELECT auth, count(*) AS feeds FROM ${provider}.main.feeds GROUP BY auth ORDER BY auth`,
      },
    ],
  });
}

interface Args {
  feed: string;
  source: string;
  route_id?: string;
  stop_id?: string;
  trip_id?: string;
}
interface Cursor {
  snapshot: string;
  next: number;
  count: number;
}
const FILTERS: Record<string, string[]> = {
  trips: ["route_id"],
  stop_times: ["trip_id", "stop_id"],
  trip_updates: ["route_id", "trip_id"],
  arrivals: ["route_id", "trip_id", "stop_id"],
  vehicles: ["route_id", "trip_id"],
};
const PROJECTIONS: Record<string, string> = {
  agency: "agency_id, agency_name, agency_timezone",
  stops: "stop_id, stop_name, stop_lat, stop_lon",
  routes: "route_id, route_short_name, route_long_name",
  trips: "trip_id, route_id, service_id, trip_headsign",
  stop_times: "trip_id, stop_id, stop_sequence, arrival_time",
  calendar: "service_id, start_date, end_date",
  calendar_dates: "service_id, date, exception_type",
  trip_updates: "trip_id, route_id, trip_relationship, delay",
  arrivals: "trip_id, stop_id, arrival_time, arrival_delay",
  vehicles: "vehicle_id, route_id, latitude, longitude",
  alerts: "entity_id, header_text, effect",
};
const TABLE_GUIDANCE: Record<string, string> = {
  agency:
    "Agency timezone defines schedule service days. Join agency_id to routes where supplied; agency (the worker name) is a different field.",
  stops:
    "Stops include stations and platforms. parent_station links a platform to a station; join stop_id to stop_times within the same dataset.",
  routes:
    "Join route_id to trips within agency and dataset_id. route_type uses GTFS codes (1=subway, 2=rail, 3=bus). Express variants such as 6X have distinct IDs.",
  trips:
    "trip_short_name is the passenger train number; trip_headsign is the destination. Join route_id to routes, trip_id to stop_times, and service_id to calendar/calendar_dates, always within agency and dataset_id. direction_id is 0 or 1, not a universal compass direction.",
  stop_times:
    "Scheduled arrival_time and departure_time are service-day HH:MM:SS strings that may exceed 24:00:00. Order a trip by stop_sequence. For overnight times, add the parsed hours, minutes and seconds as intervals to the service date; include calendar exceptions for that service day. Filter trip_id or stop_id before scanning large feeds to reduce snapshot storage; SQL LIMIT does not reduce the download. Join trip_id to trips or stop_id to stops within agency and dataset_id.",
  calendar:
    "Each service_id has weekday flags (1=operates, 0=does not), with inclusive start_date/end_date in YYYYMMDD. Join service_id to trips and apply calendar_dates exceptions. An absent optional calendar.txt returns zero rows, including in sample:schedule, whose service is defined only by calendar_dates. Zero weekly calendars does not mean no service.",
  calendar_dates:
    "date is YYYYMMDD; exception_type 1 adds service, 2 removes it. Join service_id to trips within agency and dataset_id. These exceptions supplement calendar and may define all service when calendar.txt is absent.",
  trip_updates:
    "One row per trip update, including cancellations with no stop predictions. Match trip_id to the same schedule dataset and service date. delay is nullable signed seconds; zero is distinct from unknown.",
  arrivals:
    "One row per predicted stop update. arrival_time/departure_time are nullable `BIGINT` Unix seconds; convert with to_timestamp(). Delay-only updates do not imply timestamps. Keep skipped and NO_DATA stops visible; arrival_delay zero is a reported on-time prediction, not a default. Resolve station platforms via stops.parent_station, filter start_date for the service day, compare feed_timestamp with the evaluation time, and use stop_times.pickup_type for boarding eligibility.",
  vehicles:
    "One row per vehicle report. Coordinates, timestamp and occupancy can be absent. A missing position remains NULL. Match trip_id or route_id only within the corresponding dataset.",
  alerts:
    "One row per alert, including future notices. header_text and description_text prefer English; JSON columns preserve every translation, active period and informed selector. Use subway_status() for active per-line summaries and freshness checks; alerts() itself does not filter by time or interpret Mercury extensions. In active_periods_json, start is inclusive and end exclusive; missing bounds are open and an empty array means active while published. In informed_entities_json, fields within a selector are ANDed and selectors are ORed. Match agencyId, routeId and stopId to the requested agency, route and station/platform scope. Inspect arrays with json_each and read keys with json_extract_string(value, '$.routeId'); cast start/end strings to `BIGINT`. JSON extraction functions avoid ambiguous arrow expressions. DuckDB list lambdas use `lambda x: ...` syntax.",
};

export function dataFunction(provider: Agency, table: string, realtime: boolean) {
  const fields = (realtime ? REALTIME_COLUMNS : STATIC_COLUMNS)[table];
  if (!fields) throw new Error("Unknown transit table");
  const columns = [...ID_COLUMNS, ...fields];
  const product: Product = !realtime ? "schedule" : table === "arrivals" ? "trip_updates" : (table as Product);
  const validFeeds = FEEDS.filter((f) => f.products.includes(product)).map((f) => f.id);
  const filters = FILTERS[table] ?? [];
  const name = table === "agency" ? "agencies" : table;
  const description = `Read ${table.replaceAll("_", " ")} from a ${realtime ? "GTFS-Realtime snapshot" : "GTFS schedule archive"}`;
  const sql =
    table === "calendar"
      ? `SELECT count(*) AS service_calendars FROM ${provider}.main.calendar('${validFeeds[0]}')`
      : `SELECT ${PROJECTIONS[table]} FROM ${provider}.main.${name}('${validFeeds[0]}') ORDER BY 1 LIMIT 20`;
  const sample = realtime ? "sample:realtime" : "sample:schedule";
  const sampleCounts: Record<string, number> = {
    agency: 1,
    stops: 2,
    routes: 1,
    trips: 2,
    stop_times: 3,
    calendar: 0,
    calendar_dates: 2,
    trip_updates: 2,
    arrivals: 3,
    vehicles: 2,
    alerts: 1,
  };
  const sampleSql = `SELECT count(*) AS rows FROM ${provider}.main.${name}('${validFeeds[0]}', source := '${sample}')`;
  const functionDocs =
    `${description}. This is a table function; discover it with describe_function. ` +
    `Call ${provider}.main.${name}(feed, source := ''${filters.map((f) => `, ${f} := ''`).join("")}). ` +
    `Choose feed from main.feeds with product ${product}; '${validFeeds[0]}' is one valid ID. ` +
    `An empty source fetches the official endpoint; source := '${sample}' explicitly selects the basic synthetic fixture. ` +
    "Commuter scenarios use source := 'sample:commuter-schedule' for schedules and source := 'sample:commuter-realtime' for realtime, with sample:commuter-stale or sample:commuter-empty when requested. These are different fixtures from sample:schedule/sample:realtime; keep the question's exact source. No sample needs credentials. " +
    (realtime
      ? "Only Bus Time realtime feeds need a mta_bus secret (api_key) or MTA_BUS_API_KEY; subway and LIRR feeds are public. "
      : "Static MTA schedule feeds are public and require no credentials. ") +
    "Hosted queries accept official feeds or samples; trusted local source overrides can read files or HTTP(S) without forwarding credentials. NULL arguments are rejected. " +
    `${TABLE_GUIDANCE[table]} ` +
    "Missing values stay NULL. agency and dataset_id scope joins; feed_id identifies the chosen source. Each call reads an independent snapshot. " +
    (realtime
      ? "feed_timestamp shows feed age; raw readers retain stale data and support standard fields in FULL_DATASET feeds only. "
      : "IDs remain text, including leading zeros. ") +
    "Output columns: " +
    columnDocs(columns);
  return defineTableFunction<Args, Cursor>({
    name,
    description,
    args: { feed: utf8(), source: utf8(), ...Object.fromEntries(filters.map((f) => [f, utf8()])) },
    argDefaults: { source: "", ...Object.fromEntries(filters.map((f) => [f, ""])) },
    argDocs: {
      feed: "Required feed ID from the feeds table; must support this function's product.",
      source:
        "Empty uses the official endpoint. Use the exact requested sample: sample:schedule/sample:realtime are basic fixtures; sample:commuter-schedule, sample:commuter-realtime, sample:commuter-stale and sample:commuter-empty are separate commuter fixtures. Trusted local mode also accepts files and HTTP(S); overrides receive no credentials.",
      ...Object.fromEntries(filters.map((f) => [f, `Exact ${f} filter before Arrow output; empty selects all rows.`])),
    },
    argConstraints: validFeeds.length > 1 ? { feed: { choices: validFeeds } } : {},
    onBind: (params) => {
      // Arguments.get substitutes defaults for explicit NULL in this SDK release.
      // Inspect the supplied arguments first so NULL never silently selects a live endpoint.
      const supplied = params.bindCall.arguments;
      if (supplied.positional.some((v) => v === null) || [...supplied.named.values()].some((v) => v === null)) {
        throw new Error("Transit function arguments cannot be NULL");
      }
      if (
        typeof params.args.feed !== "string" ||
        typeof params.args.source !== "string" ||
        filters.some((f) => typeof params.args[f as keyof Args] !== "string")
      )
        throw new Error("Transit function arguments cannot be NULL");
      validateSource(params.args.source);
      const feed = getFeed(provider, params.args.feed, product);
      const secrets =
        params.args.source || feed.auth === "none" ? [] : feed.auth === "mta_bus" ? ["mta_bus"] : ["njtransit"];
      return {
        outputSchema: outputSchema(columns),
        ...(!params.resolvedSecretsProvided && secrets.length ? { lookupSecretTypes: secrets } : {}),
      };
    },
    initialState: () => ({ snapshot: crypto.randomUUID(), next: 0, count: -1 }),
    process: async (params, state, out) => {
      const store = snapshotStore(params.storage);
      const owner = Buffer.from(params.initResponse.execution_id).toString("hex");
      try {
        if (state.count === -1) {
          const feed = getFeed(provider, params.args.feed, product);
          const bytes = await loadFeed(provider, feed, params.args.source, params.secrets);
          await store.create(state.snapshot, owner);
          const selected = Object.fromEntries(filters.map((f) => [f, params.args[f as keyof Args] ?? ""]));
          const batches = realtime ? realtimeBatches(bytes, table, selected) : staticBatches(bytes, table, selected);
          state.count = 0;
          for await (const rows of batches) {
            const identified = rows.map(
              (r): Row => ({ agency: provider, feed_id: feed.id, dataset_id: feed.dataset, ...r }),
            );
            await store.append(state.snapshot, owner, state.count++, identified);
          }
        }
        if (state.next >= state.count) {
          await store.remove(state.snapshot, owner);
          out.finish();
          return;
        }
        const rows = await store.read(state.snapshot, owner, state.next);
        out.emit(batchFromColumns(columnsFromRows(rows, columns), params.outputSchema));
        state.next++;
      } catch (error) {
        await store.remove(state.snapshot, owner);
        throw error;
      }
    },
    tags: {
      ...docs(`${name.replaceAll("_", " ")} feed reader`, realtime ? "realtime" : "schedule", functionDocs, [
        provider,
        "transit",
        "gtfs",
        table,
        realtime ? "realtime" : "schedule",
      ]),
      "vgi.result_columns_schema": resultDocs(columns),
      "vgi.executable_examples": JSON.stringify([
        {
          description:
            table === "calendar"
              ? "Count optional calendars; zero demonstrates calendar_dates-only service"
              : "Count the bundled synthetic sample",
          sql: sampleSql,
          expected_result: [[sampleCounts[table]]],
        },
      ]),
    },
    examples: [
      {
        description:
          table === "calendar"
            ? "Count optional calendars; zero demonstrates date-only service"
            : "Count the bundled synthetic sample",
        sql: sampleSql,
      },
      {
        description:
          table === "calendar"
            ? "Count weekly calendars; zero is expected when service is defined only by calendar_dates"
            : `Inspect ${name} from an official feed`,
        sql,
      },
      {
        description:
          table === "calendar"
            ? "Count optional weekly service records; an empty calendar uses calendar_dates instead"
            : `Count ${name} rows`,
        sql: `SELECT count(*) AS rows FROM ${provider}.main.${name}('${validFeeds[0]}')`,
      },
    ],
  });
}
