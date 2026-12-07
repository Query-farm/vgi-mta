import { field, type VgiDataType, type VgiField } from "@query-farm/vgi";
import type { Agency } from "./feeds.ts";

export const VERSION = "0.2.0";
export const TITLES: Record<Agency, string> = {
  mta: "New York MTA",
  metro_north: "Metro-North Railroad",
  njtransit: "NJ Transit",
};
export const SOURCES: Record<Agency, string> = {
  mta: "https://www.mta.info/developers",
  metro_north: "https://www.mta.info/developers",
  njtransit: "https://developer.njtransit.com/registration",
};
export const CATEGORIES = [
  {
    name: "discovery",
    title: "Feed discovery",
    description: "Available official feeds and their authentication requirements.",
  },
  {
    name: "schedule",
    title: "GTFS schedules",
    description: "Stations, routes, trips, stop times, and service calendars.",
  },
  {
    name: "realtime",
    title: "GTFS realtime",
    description: "Trip updates, stop predictions, vehicle positions, and service alerts.",
  },
];
export function column(name: string, type: VgiDataType, comment: string, nullable = true): VgiField {
  return field(name, type, nullable, new Map([["comment", comment]]));
}
export function docs(title: string, category: string, description: string, keywords: string[]): Record<string, string> {
  return {
    "vgi.title": title,
    "vgi.category": category,
    "vgi.doc_llm": description,
    "vgi.doc_md": `## ${title}\n\n${description}`,
    "vgi.keywords": JSON.stringify(keywords),
  };
}
export const SEMANTICS =
  "Missing upstream values remain SQL NULL; omitted protobuf defaults are not fabricated. " +
  "Schedule IDs are text and are scoped to their dataset. Use agency and dataset_id when combining feeds. " +
  "GTFS schedule times are service-day strings that can exceed 24:00:00; consult agency_timezone, calendar, and calendar_dates. " +
  "Realtime timestamps are Unix seconds UTC, convertible using to_timestamp(). Predictions can be absent, skipped, or delay-only. " +
  "Each scan downloads one immutable snapshot and emits batches of up to 2048 rows; queries are independent snapshots. " +
  "Only FULL_DATASET feeds are supported. Raw realtime functions expose standard GTFS fields; subway_status additionally decodes MTA Mercury alert types and per-line priorities. " +
  "Empty source selects the official feed; sample:schedule/sample:realtime selects bundled synthetic data. HTTP and Orchard hosted mode reject arbitrary source overrides. Trusted local mode accepts files and URLs without transmitting credentials. " +
  "NULL arguments are rejected. Raw feed readers return zero rows for empty feeds; subway_status returns Unknown per line. Missing calendar files return zero rows because GTFS permits date-only service calendars.";

export const REPOSITORY_URL = process.env.VGI_SOURCE_URL ?? "https://github.com/Query-farm/vgi-mta";
