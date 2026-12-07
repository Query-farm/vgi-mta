import { type CatalogDescriptor, constraintRecord, type VgiFunction } from "@query-farm/vgi";
import { AGENT_TASKS } from "./agent_tasks.ts";
import { COMMUTER_GUIDE } from "./commuter_guide.ts";
import { COMMUTER_TASKS } from "./commuter_tasks.ts";
import { outputSchema } from "./data.ts";
import type { Agency } from "./feeds.ts";
import { dataFunction, FEED_COLUMNS, feedFunction } from "./functions.ts";
import { SECRET_TYPES } from "./http.ts";
import { CATEGORIES, docs, REPOSITORY_URL, SOURCES, TITLES } from "./meta.ts";
import { REALTIME_COLUMNS } from "./realtime.ts";
import { STATIC_COLUMNS } from "./static.ts";
import { subwayStatus } from "./subway_status.ts";

export function buildCatalog(provider: Agency): CatalogDescriptor {
  const feeds = feedFunction(provider);
  const functions: VgiFunction[] = [
    feeds,
    ...Object.keys(STATIC_COLUMNS).map((t) => dataFunction(provider, t, false)),
    ...Object.keys(REALTIME_COLUMNS).map((t) => dataFunction(provider, t, true)),
    ...(provider === "mta" ? [subwayStatus] : []),
  ];
  const examples = functions.flatMap((f) => {
    f.meta.tags = { ...f.meta.tags, "vgi.example_queries": JSON.stringify(f.meta.examples ?? []) };
    return f.meta.examples ?? [];
  });
  const description =
    "Query New York MTA schedules, arrivals, vehicles and alerts. Start with mta.main.feeds, the local feed directory. " +
    "All other objects are table functions: choose a compatible feed ID, or call mta.main.subway_status() for per-line active-alert summaries. " +
    "Subway, LIRR and static bus schedules are public. Only Bus Time realtime feeds require a mta_bus secret with api_key, or MTA_BUS_API_KEY. " +
    "Offline examples use bundled synthetic sources and need no credentials. Schedule IDs are dataset-scoped text; service-day times can exceed 24:00:00. " +
    "Realtime timestamps are Unix seconds. Missing values stay NULL. Each query fetches an independent snapshot; see function documentation for filters, freshness and limits.\n\n" +
    COMMUTER_GUIDE;
  const catalogDocs = docs(TITLES[provider], "", description, [provider, "GTFS", "transit", "schedule", "realtime"]);
  delete catalogDocs["vgi.category"];
  catalogDocs["vgi.doc_md"] =
    `# ${TITLES[provider]}\n\n${description}\n\nData and credentials: [official developer resources](${SOURCES[provider]}). Formats: [GTFS](https://gtfs.org/documentation/schedule/reference/) and [GTFS-Realtime](https://gtfs.org/documentation/realtime/reference/).`;
  const schemaDocs = docs(
    "MTA transit functions",
    "",
    "The main schema contains one reference table, feeds, and table functions for agency details, stops, routes, trips, stop_times, calendar, calendar_dates, trip_updates, arrivals, vehicles, alerts and subway_status. Discover function arguments with describe_function rather than describe_table. Join schedule tables within agency and dataset_id using route_id, trip_id or service_id. Begin with feeds to select compatible official sources; use source := 'sample:schedule' or 'sample:realtime' for offline exploration. subway_status has its own sample:subway-status source and does not require a feed argument.",
    ["mta", "sql", "transit"],
  );
  delete schemaDocs["vgi.category"];
  schemaDocs["vgi.doc_llm"] += "\n\n" + COMMUTER_GUIDE;
  schemaDocs["vgi.doc_md"] =
    "## MTA transit functions\n\n" +
    "`main.feeds` is the reference table for official feed IDs, capabilities and authentication requirements. All other objects are table functions.\n\n" +
    "Schedule functions expose agencies, stops, routes, trips, stop times and calendars. Join within agency and dataset_id using route_id, trip_id or service_id. Realtime functions expose trip updates, arrivals, vehicles and alerts.\n\n" +
    "Use `source := 'sample:schedule'` or `source := 'sample:realtime'` for offline exploration. `subway_status()` summarizes active alerts by line; its dedicated sample is `sample:subway-status` and it takes no feed argument.";
  return {
    name: provider,
    comment: `${TITLES[provider]} schedule and realtime transit data for SQL analysis.`,
    sourceUrl: REPOSITORY_URL || SOURCES[provider],
    secretTypes:
      provider === "mta"
        ? SECRET_TYPES.filter((s) => s.name === "mta_bus")
        : provider === "njtransit"
          ? SECRET_TYPES.filter((s) => s.name === "njtransit")
          : [],
    tags: {
      ...catalogDocs,
      "vgi.subtitle":
        "Explore regional train and bus schedules, arrival predictions, vehicle locations, and service alerts.",
      "vgi.source_url": REPOSITORY_URL || SOURCES[provider],
      "vgi.license": "0BSD",
      "vgi.author": "Transit worker contributors",
      "vgi.copyright": "Copyright 2026 Transit worker contributors",
      "vgi.icon_url": "https://query.farm/media-kit/products/vgi/vgi-logo.png",
      ...(REPOSITORY_URL
        ? { "vgi.support_contact": `${REPOSITORY_URL}/issues`, "vgi.support_policy_url": `${REPOSITORY_URL}#support` }
        : {}),
      "vgi.agent_test_tasks": JSON.stringify([...AGENT_TASKS, ...COMMUTER_TASKS]),
    },
    schemas: [
      {
        path: ["main"],
        comment: "Typed official GTFS schedules and GTFS-Realtime snapshots, selected by feed ID.",
        functions,
        tables: [
          {
            name: "feeds",
            comment: "Official feed directory with capabilities and authentication requirements.",
            columns: outputSchema(FEED_COLUMNS, false),
            function: feeds,
            exposeScan: false,
            constraints: [
              constraintRecord({
                schemaPath: ["main"],
                table: "feeds",
                id: "feed_id_not_null",
                kind: "NOT_NULL",
                columns: [["feed_id"]],
                enforcement: "ENFORCED",
                validation: "ALL_ROWS",
              }),
              constraintRecord({
                schemaPath: ["main"],
                table: "feeds",
                id: "feed_pk",
                kind: "PRIMARY_KEY",
                columns: [["feed_id"]],
                enforcement: "ENFORCED",
                validation: "ALL_ROWS",
              }),
            ],
            tags: {
              ...feeds.meta.tags,
              "vgi.title": "Official transit feeds",
              "vgi.category": "discovery",
              domain: "transportation",
              "vgi.example_queries": JSON.stringify([
                {
                  description: "List the official feeds",
                  sql: `SELECT feed_id, kind FROM ${provider}.main.feeds ORDER BY feed_id`,
                },
              ]),
            },
          },
        ],
        tags: {
          ...schemaDocs,
          domain: "transportation",
          "vgi.categories": JSON.stringify(CATEGORIES),
          "vgi.example_queries": JSON.stringify(examples),
        },
      },
    ],
  };
}
