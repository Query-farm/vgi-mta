import bindings from "gtfs-realtime-bindings";
import { BATCH_SIZE, big, type Column, dbl, int, type Row, str } from "./data.ts";

const BASE = [
  str("entity_id", "GTFS-Realtime entity identifier."),
  big("feed_timestamp", "Feed creation time as Unix seconds UTC; NULL when absent."),
];
const TRIP = [
  str("trip_id", "Trip ID; match against the same schedule dataset and service date."),
  str("route_id", "Route ID; NULL when not provided."),
  str("start_date", "Service date YYYYMMDD; not necessarily today's civil date."),
  str("start_time", "Trip start HH:MM:SS, potentially beyond 24 hours."),
  int("direction_id", "Trip direction 0 or 1 when supplied."),
  str("trip_relationship", "GTFS-Realtime trip schedule relationship; NULL when omitted (GTFS default is SCHEDULED)."),
];
export const REALTIME_COLUMNS: Record<string, Column[]> = {
  trip_updates: [
    ...BASE,
    ...TRIP,
    str("vehicle_id", "Vehicle identifier when provided."),
    big("timestamp", "Time this trip update was measured, Unix seconds UTC."),
    int("delay", "Trip-level delay in seconds, negative for early; NULL when unavailable."),
    int("stop_update_count", "Number of stop updates; cancelled trips can have zero."),
  ],
  arrivals: [
    ...BASE,
    ...TRIP,
    str("vehicle_id", "Vehicle identifier when provided."),
    str("stop_id", "Stop/platform ID; a NULL ID may still have a stop_sequence."),
    int("stop_sequence", "Stop order in this trip; NULL when not supplied."),
    big("arrival_time", "Predicted arrival, Unix seconds UTC; NULL for delay-only updates."),
    big("departure_time", "Predicted departure, Unix seconds UTC; NULL when unavailable."),
    int("arrival_delay", "Arrival delay in seconds; zero is distinct from unknown."),
    int("departure_delay", "Departure delay in seconds; may be negative."),
    int("arrival_uncertainty", "Arrival prediction uncertainty in seconds."),
    int("departure_uncertainty", "Departure prediction uncertainty in seconds."),
    str("stop_relationship", "SCHEDULED, SKIPPED, NO_DATA, or other supplied GTFS relationship; NULL if omitted."),
  ],
  vehicles: [
    ...BASE,
    ...TRIP,
    str("vehicle_id", "Vehicle identifier."),
    str("vehicle_label", "Passenger-facing vehicle label."),
    dbl("latitude", "Vehicle latitude in WGS84 degrees; NULL without a position."),
    dbl("longitude", "Vehicle longitude in WGS84 degrees; NULL without a position."),
    dbl("bearing", "Heading in degrees clockwise from north."),
    dbl("speed", "Speed in meters per second."),
    big("timestamp", "Position measurement time in Unix seconds UTC."),
    str("stop_id", "Current or next stop ID."),
    int("current_stop_sequence", "Current or next stop sequence."),
    str("current_status", "Vehicle stop status; NULL if omitted."),
    str("occupancy_status", "GTFS occupancy enum; NULL if omitted."),
  ],
  alerts: [
    ...BASE,
    str("cause", "GTFS alert cause enum; NULL if omitted."),
    str("effect", "GTFS alert effect enum; NULL if omitted."),
    str("header_text", "English alert title if present, otherwise the first translation."),
    str("description_text", "English description if present, otherwise the first translation."),
    str("url", "English information URL if present, otherwise the first translation."),
    str("active_periods_json", "JSON array of active time ranges in Unix seconds; empty means no supplied range."),
    str("informed_entities_json", "JSON array of affected agency/route/trip/stop selectors; preserves every selector."),
    str("translations_json", "JSON object retaining all header, description, and URL translations."),
  ],
};

interface Trip {
  tripId?: string;
  routeId?: string;
  startDate?: string;
  startTime?: string;
  directionId?: number;
  scheduleRelationship?: string;
}
interface Vehicle {
  id?: string;
  label?: string;
}
interface Event {
  time?: string;
  delay?: number;
  uncertainty?: number;
}
interface Stop {
  stopId?: string;
  stopSequence?: number;
  arrival?: Event;
  departure?: Event;
  scheduleRelationship?: string;
}
interface Translation {
  translation?: { text: string; language?: string }[];
}
export interface AlertSelector {
  agencyId?: string;
  routeId?: string;
  routeType?: number;
  stopId?: string;
  directionId?: number;
  trip?: Trip;
}
export interface AlertPeriod {
  start?: string;
  end?: string;
}
interface Entity {
  id: string;
  isDeleted?: boolean;
  tripUpdate?: { trip: Trip; vehicle?: Vehicle; timestamp?: string; delay?: number; stopTimeUpdate?: Stop[] };
  vehicle?: {
    trip?: Trip;
    vehicle?: Vehicle;
    position?: { latitude: number; longitude: number; bearing?: number; speed?: number };
    timestamp?: string;
    stopId?: string;
    currentStopSequence?: number;
    currentStatus?: string;
    occupancyStatus?: string;
  };
  alert?: {
    cause?: string;
    effect?: string;
    headerText?: Translation;
    descriptionText?: Translation;
    url?: Translation;
    activePeriod?: AlertPeriod[];
    informedEntity?: AlertSelector[];
  };
}
export interface FeedMessage {
  header: { gtfsRealtimeVersion: string; incrementality?: string; timestamp?: string };
  entity?: Entity[];
}

export function translated(text: Translation | undefined): string | null {
  const translations = text?.translation ?? [];
  return (translations.find((t) => /^en(?:-|$)/i.test(t.language ?? "")) ?? translations[0])?.text ?? null;
}
function tripRow(t: Trip | undefined): Row {
  return {
    trip_id: t?.tripId ?? null,
    route_id: t?.routeId ?? null,
    start_date: t?.startDate ?? null,
    start_time: t?.startTime ?? null,
    direction_id: t?.directionId ?? null,
    trip_relationship: t?.scheduleRelationship ?? null,
  };
}

export function decodeRealtime(bytes: Uint8Array): FeedMessage {
  let feed: FeedMessage;
  try {
    const message = bindings.transit_realtime.FeedMessage.decode(bytes);
    // defaults=false is essential: protobuf prototype defaults must not turn unknown values into zero.
    feed = bindings.transit_realtime.FeedMessage.toObject(message, {
      longs: String,
      enums: String,
      defaults: false,
    }) as FeedMessage;
    if (!feed.header?.gtfsRealtimeVersion) throw new Error("missing header");
  } catch {
    throw new Error("Invalid GTFS-Realtime protobuf; the server may have returned an expired-token or login response");
  }
  if (feed.header.incrementality === "DIFFERENTIAL")
    throw new Error(
      "Differential GTFS-Realtime feeds require a stateful merger; only FULL_DATASET snapshots are supported",
    );
  if (feed.header.incrementality !== undefined && feed.header.incrementality !== "FULL_DATASET")
    throw new Error("Unsupported GTFS-Realtime incrementality; expected FULL_DATASET");
  return feed;
}

export function* realtimeRows(feed: FeedMessage, table: string): Generator<Row> {
  for (const entity of feed.entity ?? []) {
    if (entity.isDeleted) continue;
    const base = { entity_id: entity.id, feed_timestamp: feed.header.timestamp ?? null };
    const update = entity.tripUpdate;
    if (table === "trip_updates" && update)
      yield {
        ...base,
        ...tripRow(update.trip),
        vehicle_id: update.vehicle?.id ?? null,
        timestamp: update.timestamp ?? null,
        delay: update.delay ?? null,
        stop_update_count: update.stopTimeUpdate?.length ?? 0,
      };
    if (table === "arrivals" && update) {
      for (const stop of update.stopTimeUpdate ?? [])
        yield {
          ...base,
          ...tripRow(update.trip),
          vehicle_id: update.vehicle?.id ?? null,
          stop_id: stop.stopId ?? null,
          stop_sequence: stop.stopSequence ?? null,
          arrival_time: stop.arrival?.time ?? null,
          departure_time: stop.departure?.time ?? null,
          arrival_delay: stop.arrival?.delay ?? null,
          departure_delay: stop.departure?.delay ?? null,
          arrival_uncertainty: stop.arrival?.uncertainty ?? null,
          departure_uncertainty: stop.departure?.uncertainty ?? null,
          stop_relationship: stop.scheduleRelationship ?? null,
        };
    }
    const v = entity.vehicle;
    if (table === "vehicles" && v)
      yield {
        ...base,
        ...tripRow(v.trip),
        vehicle_id: v.vehicle?.id ?? null,
        vehicle_label: v.vehicle?.label ?? null,
        latitude: v.position?.latitude ?? null,
        longitude: v.position?.longitude ?? null,
        bearing: v.position?.bearing ?? null,
        speed: v.position?.speed ?? null,
        timestamp: v.timestamp ?? null,
        stop_id: v.stopId ?? null,
        current_stop_sequence: v.currentStopSequence ?? null,
        current_status: v.currentStatus ?? null,
        occupancy_status: v.occupancyStatus ?? null,
      };
    const a = entity.alert;
    if (table === "alerts" && a)
      yield {
        ...base,
        cause: a.cause ?? null,
        effect: a.effect ?? null,
        header_text: translated(a.headerText),
        description_text: translated(a.descriptionText),
        url: translated(a.url),
        active_periods_json: JSON.stringify(a.activePeriod ?? []),
        informed_entities_json: JSON.stringify(a.informedEntity ?? []),
        translations_json: JSON.stringify({
          header: a.headerText?.translation ?? [],
          description: a.descriptionText?.translation ?? [],
          url: a.url?.translation ?? [],
        }),
      };
  }
}

export async function* realtimeBatches(
  bytes: Uint8Array,
  table: string,
  filters: Record<string, string>,
): AsyncGenerator<Row[]> {
  let batch: Row[] = [];
  for (const row of realtimeRows(decodeRealtime(bytes), table)) {
    if (Object.entries(filters).some(([key, value]) => value && row[key] !== value)) continue;
    batch.push(row);
    if (batch.length >= BATCH_SIZE) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length) yield batch;
}
