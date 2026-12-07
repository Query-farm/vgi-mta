import { batchFromColumns, defineTableFunction, int64, utf8 } from "@query-farm/vgi";
import { big, columnsFromRows, ID_COLUMNS, int, outputSchema, type Row, SQL_TYPES, str } from "./data.ts";
import { getFeed } from "./feeds.ts";
import { loadFeed, validateSource } from "./http.ts";
import { decodeMercury } from "./mercury.ts";
import { docs } from "./meta.ts";
import { type AlertPeriod, type AlertSelector, decodeRealtime, translated } from "./realtime.ts";
import { SUBWAY_STATUS_SAMPLE } from "./subway_status_sample.ts";

// Official subway routes.txt IDs, checked 2026-12-07. Express variants remain
// distinct: an alert suspending 6X must never imply that the entire 6 is suspended.
export const SUBWAY_ROUTES: Record<string, string> = {
  "1": "Broadway - 7 Avenue Local",
  "2": "7 Avenue Express",
  "3": "7 Avenue Express",
  "4": "Lexington Avenue Express",
  "5": "Lexington Avenue Express",
  "6": "Lexington Avenue Local",
  "6X": "Pelham Bay Park Express",
  "7": "Flushing Local",
  "7X": "Flushing Express",
  A: "8 Avenue Express",
  B: "6 Avenue Express",
  C: "8 Avenue Local",
  D: "6 Avenue Express",
  E: "8 Avenue Local",
  F: "Queens Blvd Express/6 Av Local",
  FX: "Brooklyn F Express",
  G: "Brooklyn-Queens Crosstown",
  J: "Nassau St Local",
  L: "14 St-Canarsie Local",
  M: "Queens Blvd Local/6 Av Local",
  N: "Broadway Local",
  Q: "Broadway Express",
  R: "Broadway Local",
  W: "Broadway Local",
  Z: "Nassau St Express",
  GS: "42 St Shuttle",
  FS: "Franklin Avenue Shuttle",
  H: "Rockaway Park Shuttle",
  SI: "Staten Island Railway",
};

// Index is the published MercuryEntitySelector.Priority; higher sorts first.
const PRIORITIES = [
  "",
  "No Scheduled Service",
  "Information Outage",
  "Station Notice",
  "Special Notice",
  "Weekday Schedule",
  "Weekend Schedule",
  "Saturday Schedule",
  "Sunday Schedule",
  "Extra Service",
  "Boarding Change",
  "Special Schedule",
  "Expect Delays",
  "Reduced Service",
  "Planned - Express to Local",
  "Planned - Extra Transfer",
  "Planned - Stops Skipped",
  "Planned - Detour",
  "Planned - Reroute",
  "Planned - Substitute Buses",
  "Planned - Part Suspended",
  "Planned - Suspended",
  "Service Change",
  "Planned Work",
  "Some Delays",
  "Express to Local",
  "Delays",
  "Cancellations",
  "Delays and Cancellations",
  "Stops Skipped",
  "Severe Delays",
  "Detour",
  "Reroute",
  "Substitute Buses",
  "Part Suspended",
  "Suspended",
];
const EFFECTS: Record<string, [string, number]> = {
  NO_SERVICE: ["No service alert", 35],
  REDUCED_SERVICE: ["Reduced Service", 13],
  SIGNIFICANT_DELAYS: ["Delays", 26],
  DETOUR: ["Detour", 31],
  ADDITIONAL_SERVICE: ["Extra Service", 9],
  MODIFIED_SERVICE: ["Service Change", 22],
  STOP_MOVED: ["Stop Moved", 10],
  NO_EFFECT: ["Service Notice", 4],
  ACCESSIBILITY_ISSUE: ["Accessibility Issue", 3],
};
const isSubwayAgency = (agency: string | undefined) => agency === undefined || agency === "MTASBWY";

function unix(value: string): number {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error("Invalid subway alert timestamp");
  return Number(value);
}

export function activeAt(periods: AlertPeriod[], at: number): boolean {
  if (!periods.length) return true;
  // Validate every range, even when an earlier one is active.
  return periods
    .map((p) => {
      const start = p.start === undefined ? -Infinity : unix(p.start);
      const end = p.end === undefined ? Infinity : unix(p.end);
      if ((p.start === undefined && p.end === undefined) || start >= end)
        throw new Error("Invalid subway alert active period");
      return start <= at && at < end;
    })
    .some(Boolean);
}

function classification(
  selector: AlertSelector,
  sortOrder: string | undefined,
  alertType: string | undefined,
  effect: string | undefined,
) {
  const match = sortOrder?.match(/^MTASBWY:([^:]+):(\d+)$/);
  const priority = match && match[1] === selector.routeId ? Number(match[2]) : undefined;
  if (priority !== undefined && PRIORITIES[priority])
    return { status: PRIORITIES[priority] as string, source: "mta_priority", priority, rank: priority };
  // Unrecognized MTA priorities are visible and rank before known values. Never
  // silently down-rank a newly introduced disruption code or guess from prose.
  if (sortOrder || alertType)
    return { status: alertType || "Service Alert", source: "mta_alert_type", priority: null, rank: 36 };
  const fallback = effect ? EFFECTS[effect] : undefined;
  return { status: fallback?.[0] ?? "Service Alert", source: "gtfs_effect", priority: null, rank: fallback?.[1] ?? 36 };
}

interface LineAlert {
  entity_id: string;
  status: string;
  source: string;
  priority: number | null;
  rank: number;
  alert_type: string | null;
  effect: string | null;
  header_text: string | null;
  description_text: string | null;
  url: string | null;
  active_periods: AlertPeriod[];
  selectors: (AlertSelector & { sort_order: string | null })[];
}

export function subwayStatusRows(bytes: Uint8Array, at: number, maxAge = 600): Row[] {
  if (!Number.isSafeInteger(at) || at < 0 || !Number.isSafeInteger(maxAge) || maxAge < 1 || maxAge > 86400)
    throw new Error("Invalid subway status evaluation time or maximum age");
  const feed = decodeRealtime(bytes);
  const extensions = decodeMercury(bytes);
  const timestamp = feed.header.timestamp === undefined ? null : unix(feed.header.timestamp);
  const age = timestamp === null ? null : at - timestamp;
  const entities = (feed.entity ?? []).filter((e) => !e.isDeleted && e.alert);
  const dataStatus =
    age === null
      ? "missing_timestamp"
      : age < -60
        ? "future_timestamp"
        : age > maxAge
          ? "stale"
          : !entities.length
            ? "empty_feed"
            : "fresh";
  const lines = new Map(Object.keys(SUBWAY_ROUTES).map((id) => [id, new Map<string, LineAlert>()]));
  let unmapped = 0;
  for (const entity of entities) {
    const alert = entity.alert;
    if (!alert || !activeAt(alert.activePeriod ?? [], at)) continue;
    const metadata = extensions.get(entity.id);
    const selectors = alert.informedEntity ?? [];
    let unmappable = !selectors.length;
    for (const [index, selector] of selectors.entries()) {
      if (!isSubwayAgency(selector.agencyId)) continue;
      const route = selector.routeId ?? selector.trip?.routeId;
      // Agency-wide / subway-mode alerts apply to all lines. Stop-only and
      // trip-only selectors cannot be assigned without schedule reconciliation.
      const global =
        !route &&
        !selector.stopId &&
        !selector.trip &&
        selector.directionId === undefined &&
        (selector.agencyId === "MTASBWY" || selector.routeType === 1 || selector.routeType === 2);
      if (selector.routeType !== undefined && selector.routeType !== 1 && selector.routeType !== 2) continue;
      if (route && selector.trip?.routeId && route !== selector.trip.routeId) {
        unmappable = true;
        continue;
      }
      const candidates = global ? [...lines.keys()] : route && lines.has(route) ? [route] : [];
      const targets = candidates.filter(
        (id) => selector.routeType === undefined || selector.routeType === (id === "SI" ? 2 : 1),
      );
      if (candidates.length && !targets.length) continue;
      if (!targets.length) {
        unmappable = true;
        continue;
      }
      const sortOrder = metadata?.informedEntity?.[index]?.mercury?.sortOrder;
      const alertType = metadata?.mercury?.alertType;
      const selected = classification(selector, sortOrder, alertType, alert.effect);
      for (const id of targets) {
        const bucket = lines.get(id);
        const previous = bucket?.get(entity.id);
        const detail = { ...selector, sort_order: sortOrder ?? null };
        if (previous) {
          previous.selectors.push(detail);
          if (selected.rank > previous.rank) Object.assign(previous, selected);
        } else
          bucket?.set(entity.id, {
            entity_id: entity.id,
            ...selected,
            alert_type: alertType ?? null,
            effect: alert.effect ?? null,
            header_text: translated(alert.headerText),
            description_text: translated(alert.descriptionText),
            url: translated(alert.url),
            active_periods: alert.activePeriod ?? [],
            selectors: [detail],
          });
      }
    }
    if (unmappable) unmapped++;
  }
  let outputBytes = 0;
  return [...lines].map(([id, bucket]): Row => {
    const alerts = [...bucket.values()].sort((a, b) => b.rank - a.rank || a.entity_id.localeCompare(b.entity_id));
    const first = alerts[0];
    const available = dataStatus === "fresh";
    const detailJson = JSON.stringify(alerts.map(({ rank: _rank, ...detail }) => detail));
    outputBytes += Buffer.byteLength(detailJson);
    if (outputBytes > 16 * 1024 * 1024) throw new Error("Subway status details exceed the 16 MiB output limit");
    return {
      agency: "mta",
      feed_id: "subway_alerts",
      dataset_id: "subway",
      route_id: id,
      route_name: SUBWAY_ROUTES[id] ?? id,
      status: !available ? "Unknown" : (first?.status ?? (unmapped ? "Unknown" : "No active alerts")),
      status_source: !available
        ? "unavailable"
        : (first?.source ?? (unmapped ? "unmapped_alerts" : "no_active_alerts")),
      priority: available ? (first?.priority ?? null) : null,
      header_text: first?.header_text ?? null,
      active_alert_count: alerts.length,
      alerts_json: detailJson,
      feed_timestamp: timestamp,
      as_of: at,
      feed_age_seconds: age,
      data_status: dataStatus,
      unmapped_alert_count: unmapped,
    };
  });
}

export const SUBWAY_STATUS_COLUMNS = [
  ...ID_COLUMNS,
  str(
    "route_id",
    "GTFS subway line ID. 6X, 7X and FX are distinct express variants; GS, FS and H are shuttles; SI is Staten Island Railway.",
  ),
  str("route_name", "Descriptive name from the bundled official subway route directory."),
  str(
    "status",
    "Highest-priority active alert status. No active alerts is not a guarantee of good service. Unknown means unavailable or incomplete evidence.",
  ),
  str("status_source", "mta_priority, mta_alert_type, gtfs_effect, no_active_alerts, unmapped_alerts, or unavailable."),
  int(
    "priority",
    "Published MTA priority of the selected alert, 1–35, higher first; NULL for fallback, missing, or unavailable status.",
  ),
  str("header_text", "Title of the highest-priority active alert; check data_status before treating it as current."),
  int("active_alert_count", "Distinct alerts applicable to this line at as_of; several affected stops count once."),
  str(
    "alerts_json",
    "JSON array of active alerts ordered by priority and entity ID, retaining status, text, URL, active periods, selectors and original MTA sort_order.",
  ),
  big("feed_timestamp", "Feed creation time in Unix seconds UTC; NULL when absent."),
  big("as_of", "Time used to evaluate active periods and freshness, in Unix seconds UTC."),
  big("feed_age_seconds", "as_of minus feed_timestamp; NULL without a timestamp. Negative indicates clock skew."),
  str("data_status", "fresh, stale, missing_timestamp, future_timestamp (over 60 seconds ahead), or empty_feed."),
  int(
    "unmapped_alert_count",
    "Active alerts with at least one subway selector that cannot be mapped to the bundled line directory; repeated on every row.",
  ),
];

const sampleSql =
  "SELECT route_id, status, active_alert_count FROM mta.main.subway_status(source := 'sample:subway-status', as_of := 1796580000) WHERE route_id IN ('A', 'C', 'G') ORDER BY route_id";
const documentation =
  "Call mta.main.subway_status() for one row per subway GTFS line, including express variants, three shuttles and Staten Island Railway. " +
  "It fetches the public subway_alerts endpoint once without credentials. route_id optionally selects an exact line ID. " +
  "Only alerts active at as_of are counted (inclusive start, exclusive end); future work is excluded. as_of defaults to the query time, not the feed time. " +
  "This evaluates the fetched snapshot, not an archive or a timetable: No active alerts does not establish that trains are operating. " +
  "Highest MTA Mercury priority wins; ties use entity ID. MTA alert_type and then standard GTFS effect are fallbacks. Text is never classified heuristically. " +
  "Read alerts_json for partial-route, station, direction and trip scope. A status describes an alert affecting a line, not every train on that line. " +
  "Missing timestamps, timestamps over 60 seconds in the future, empty feeds, or feeds older than max_age_seconds (default 600) produce Unknown. " +
  "Unmapped active selectors prevent No active alerts for lines without matched alerts. Upstream download and protobuf errors fail the query. " +
  "Use source := 'sample:subway-status', as_of := 1796580000 for an offline demonstration. Other source overrides follow the ordinary hosted restrictions; NULL arguments are rejected.";

export const subwayStatus = defineTableFunction<
  {
    route_id: string;
    source: string;
    as_of: bigint;
    max_age_seconds: bigint;
  },
  { done: boolean }
>({
  name: "subway_status",
  description: "Summarize active MTA subway alerts per line using published priorities and explicit feed freshness",
  args: { route_id: utf8(), source: utf8(), as_of: int64(), max_age_seconds: int64() },
  argDefaults: { route_id: "", source: "", as_of: 0, max_age_seconds: 600 },
  argDocs: {
    route_id:
      "Exact GTFS line ID; empty selects all 29 bundled routes, including separate express variants. SI is Staten Island Railway.",
    source:
      "Empty fetches official subway alerts. sample:subway-status is a bundled synthetic feed. Other files/URLs require trusted local mode and receive no credentials.",
    as_of:
      "Unix seconds UTC for active periods and freshness; zero uses query time. Explicit values evaluate this snapshot, not historical data.",
    max_age_seconds: "Maximum feed age allowed for a current status, from 1 to 86400 seconds; default 600.",
  },
  argConstraints: {
    route_id: { choices: ["", ...Object.keys(SUBWAY_ROUTES)] },
    as_of: { ge: 0, le: Number.MAX_SAFE_INTEGER },
    max_age_seconds: { ge: 1, le: 86400 },
  },
  onBind: (params) => {
    const supplied = params.bindCall.arguments;
    if (supplied.positional.some((v) => v === null) || [...supplied.named.values()].some((v) => v === null))
      throw new Error("Subway status arguments cannot be NULL");
    if (params.args.source !== "sample:subway-status") validateSource(params.args.source);
    return { outputSchema: outputSchema(SUBWAY_STATUS_COLUMNS) };
  },
  initialState: () => ({ done: false }),
  process: async (params, state, out) => {
    if (state.done) {
      out.finish();
      return;
    }
    const bytes =
      params.args.source === "sample:subway-status"
        ? Buffer.from(SUBWAY_STATUS_SAMPLE, "base64")
        : await loadFeed("mta", getFeed("mta", "subway_alerts", "alerts"), params.args.source, params.secrets);
    const at = Number(params.args.as_of) || Math.floor(Date.now() / 1000);
    const rows = subwayStatusRows(bytes, at, Number(params.args.max_age_seconds)).filter(
      (r) => !params.args.route_id || r.route_id === params.args.route_id,
    );
    // The fixed route directory bounds output to 29 rows in one batch. Only the
    // done flag travels between replicas; no feed, URL or credentials enter state.
    out.emit(batchFromColumns(columnsFromRows(rows, SUBWAY_STATUS_COLUMNS), params.outputSchema));
    state.done = true;
  },
  tags: {
    ...docs(
      "Subway status by line",
      "realtime",
      documentation +
        " Output columns: " +
        SUBWAY_STATUS_COLUMNS.map((c) => `\`${c.name}\` (\`${SQL_TYPES[c.kind]}\`): ${c.description}`).join(" "),
      ["mta", "subway", "status", "alerts", "delays", "freshness"],
    ),
    "vgi.result_columns_schema": JSON.stringify(
      SUBWAY_STATUS_COLUMNS.map((c) => ({
        name: c.name,
        type: SQL_TYPES[c.kind],
        description: c.description,
        nullable: true,
      })),
    ),
    "vgi.executable_examples": JSON.stringify([
      {
        description: "Compare synthetic line statuses at a fixed time",
        sql: sampleSql,
        expected_result: [
          ["A", "Delays", 2],
          ["C", "Part Suspended", 1],
          ["G", "No active alerts", 0],
        ],
      },
    ]),
  },
  examples: [
    { description: "Compare synthetic line statuses at a fixed time", sql: sampleSql },
    {
      description: "Inspect current subway status and freshness",
      sql: "SELECT route_id, status, active_alert_count, data_status, feed_timestamp FROM mta.main.subway_status() ORDER BY route_id",
    },
  ],
});
