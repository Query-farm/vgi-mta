import { type CatalogDescriptor, constraintRecord, type VgiFunction } from "@query-farm/vgi";
import { outputSchema } from "./data.ts";
import type { Agency } from "./feeds.ts";
import { dataFunction, FEED_COLUMNS, feedFunction } from "./functions.ts";
import { SECRET_TYPES } from "./http.ts";
import { CATEGORIES, docs, REPOSITORY_URL, SEMANTICS, SOURCES, TITLES } from "./meta.ts";
import { REALTIME_COLUMNS } from "./realtime.ts";
import { STATIC_COLUMNS } from "./static.ts";

export function buildCatalog(provider: Agency): CatalogDescriptor {
  const feeds = feedFunction(provider);
  const functions: VgiFunction[] = [
    feeds,
    ...Object.keys(STATIC_COLUMNS).map((t) => dataFunction(provider, t, false)),
    ...Object.keys(REALTIME_COLUMNS).map((t) => dataFunction(provider, t, true)),
  ];
  const examples = functions.flatMap((f) => {
    f.meta.tags = { ...f.meta.tags, "vgi.example_queries": JSON.stringify(f.meta.examples ?? []) };
    return f.meta.examples ?? [];
  });
  const description = `${TITLES[provider]} schedules and live transit feed snapshots exposed as typed SQL tables. Discover feed IDs, inspect stops and routes, join service calendars to trips, and examine predictions, vehicles, cancellations and alerts. ${SEMANTICS}`;
  const tasks = functions.map((f) => ({
    name: f.meta.name,
    prompt: `Using the ${provider} worker, discover ${f.meta.name === "feeds" ? "the available feed IDs and their kinds" : `${f.meta.name} rows from a compatible official feed`}. Return at most 20 rows ordered by the first column.`,
  }));
  const catalogDocs = docs(TITLES[provider], "", description, [provider, "GTFS", "transit", "schedule", "realtime"]);
  delete catalogDocs["vgi.category"];
  catalogDocs["vgi.doc_md"] =
    `# ${TITLES[provider]}\n\nSchedules and live transit snapshots for analysis in DuckDB. Query the feeds table to choose a feed, then use the schedule and realtime table functions.\n\n${SEMANTICS}\n\nData and credentials: [official developer resources](${SOURCES[provider]}). Formats: [GTFS](https://gtfs.org/documentation/schedule/reference/) and [GTFS-Realtime](https://gtfs.org/documentation/realtime/reference/).`;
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
      "vgi.agent_test_tasks": JSON.stringify(tasks),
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
          ...catalogDocs,
          domain: "transportation",
          "vgi.categories": JSON.stringify(CATEGORIES),
          "vgi.example_queries": JSON.stringify(examples),
        },
      },
    ],
  };
}
