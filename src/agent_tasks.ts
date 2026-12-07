// Public questions contain the requested result shape, never grading SQL or answers.
export const AGENT_TASKS = [
  {
    name: "feeds",
    prompt:
      "List every official MTA feed_id and kind from the feed directory, ordered by feed_id. Do not limit the number of rows. This directory requires no network access.",
  },
  {
    name: "agencies",
    prompt:
      "Using the bundled synthetic schedule (source sample:schedule, feed subway), return agency_id, agency_name and agency_timezone, ordered by agency_id.",
  },
  {
    name: "stops",
    prompt:
      "Using the bundled synthetic schedule (source sample:schedule, feed subway), return stop_id, stop_name, stop_lat and stop_lon, ordered by stop_id.",
  },
  {
    name: "routes",
    prompt:
      "Using the bundled synthetic schedule (source sample:schedule, feed subway), return route_id, route_short_name and route_long_name, ordered by route_id.",
  },
  {
    name: "trips",
    prompt:
      "Using the bundled synthetic schedule (source sample:schedule, feed subway), return trip_id, route_id, service_id and trip_headsign, ordered by trip_id.",
  },
  {
    name: "stop_times",
    prompt:
      "Using the bundled synthetic schedule (source sample:schedule, feed subway), return trip_id, stop_id, stop_sequence and arrival_time, ordered by trip_id and stop_sequence. Preserve service-day times beyond midnight as text.",
  },
  {
    name: "calendar",
    prompt:
      "How many weekly service-calendar rows are in the bundled synthetic schedule (source sample:schedule, feed subway)? Return one row with a count named service_calendars, including a zero count when the optional file is absent.",
  },
  {
    name: "calendar_dates",
    prompt:
      "Using the bundled synthetic schedule (source sample:schedule, feed subway), return service_id, date and exception_type, ordered by service_id and date.",
  },
  {
    name: "trip_updates",
    prompt:
      "Using the bundled synthetic realtime snapshot (source sample:realtime, feed subway_1234567), return trip_id, route_id, trip_relationship and delay, ordered by trip_id. Include cancelled trips.",
  },
  {
    name: "arrivals",
    prompt:
      "Using the bundled synthetic realtime snapshot (source sample:realtime, feed subway_1234567), return trip_id, stop_id, arrival_time and arrival_delay, ordered by trip_id and stop_id. Preserve unknown predictions as NULL and reported zero delays as zero.",
  },
  {
    name: "vehicles",
    prompt:
      "Using the bundled synthetic realtime snapshot (source sample:realtime, feed subway_1234567), return vehicle_id, route_id, latitude and longitude, ordered by vehicle_id. Include vehicles without a reported position.",
  },
  {
    name: "alerts",
    prompt:
      "Using the bundled synthetic realtime snapshot (source sample:realtime, feed subway_alerts), return entity_id, header_text and effect, ordered by entity_id.",
  },
  {
    name: "subway_status",
    prompt:
      "Using the bundled sample:subway-status snapshot at Unix time 1796580000, return route_id, status and active_alert_count for A, C and G, ordered by route_id.",
  },
  {
    name: "subway_status_freshness",
    prompt:
      "Evaluate line A in the bundled sample:subway-status snapshot at Unix time 1796580601 with the default freshness threshold. Return route_id, status, data_status, priority and active_alert_count. Keep the supporting alert count even if the feed is stale.",
  },
  {
    name: "subway_status_active_period",
    prompt:
      "Evaluate lines C and G in the bundled sample:subway-status snapshot at Unix time 1796580100. Return route_id, status and active_alert_count, ordered by route_id. Apply each alert's active-period boundaries rather than showing expired or future alerts.",
  },
];
