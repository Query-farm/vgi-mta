// Public commuter scenarios; expected answers and SQL stay in private test files.
export const COMMUTER_TASKS = [
  {
    name: "commuter_platforms",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. I'm at Central Station. Which platforms belong to this station and what does the schedule say about wheelchair boarding? Return stop_id, stop_name, platform_code, wheelchair_boarding ordered by stop_id. Do not treat an unknown accessibility flag as proof of accessibility. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_next_departures",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. It's 8:00 a.m. America/New_York on December 7, 2026 (Unix 1796648400). What are the next two Blue line trains I can board at Central Station toward Riverside today? Use live departure predictions, only a feed at most five minutes old, and exclude non-boarding stops, cancellations, skipped stops, missing predictions, past departures, other directions and other service dates. Return trip_id, destination, departure_unix, wait_minutes, ordered by departure_unix then trip_id. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_cancellation",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. Was Blue line train 103 toward Riverside cancelled for the December 7, 2026 service day? Return trip_id, train_number, trip_relationship for that train; don't infer cancellation from missing arrival predictions. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_unknown_predictions",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. For trips T05 and T06 at Central Station on December 7, 2026, do we actually have a live departure time, or only a delay or no data? Return trip_id, prediction_available (boolean), departure_delay, stop_relationship ordered by trip_id. Do not manufacture a departure timestamp from a delay. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_service_date",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. Which service IDs actually operate on Monday, December 7, 2026 after applying the date-specific additions and removals to the weekly calendar? Return service_id in alphabetical order. Include services added only for that date. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_overnight",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. It's 00:55 on Monday, December 7, 2026 in the agency's America/New_York timezone. Which Blue line departure from Central Station toward Riverside is scheduled within the next hour as part of Sunday's December 6 service day? Include service-day times after 24:00. Return trip_id, service_date (YYYYMMDD text), departure_local (YYYY-MM-DD HH:MM:SS text), wait_minutes ordered by departure_local then trip_id. This question asks for the schedule, not a realtime prediction. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_active_alerts",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. At Unix time 1796648400, which current alerts apply to me boarding the Blue line at Central Station? Include station-wide and agency-wide notices, but exclude other routes and expired or future notices. A selector with both route and stop must match both. Return entity_id, header_text, effect ordered by entity_id. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_stale_predictions",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. Use sample:commuter-stale instead of the normal realtime source. At Unix 1796648400, can I trust T01's Central Station departure for service date 20261207 as live? Treat a feed older than 300 seconds as stale. Return trip_id, feed_age_seconds, prediction_status ('fresh' or 'stale'), departure_unix; report NULL for departure_unix when stale. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_missing_live_data",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. Use sample:commuter-empty instead of the normal realtime source. Are live predictions available at Central Station? Return one row with prediction_count and availability ('available' or 'unavailable'). An empty realtime feed must not be interpreted as proof that no trains run or that service is good. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
  {
    name: "commuter_train_stops",
    prompt:
      "Use the fictional bundled commuter schedule and realtime sources (sample:commuter-schedule and sample:commuter-realtime). For these fixtures use feed subway for schedules, subway_1234567 for predictions/trip updates, and subway_alerts for alerts. These are synthetic data, not actual agency service. What stops are scheduled for Blue line train 101 toward Riverside, starting at Central Station? Return stop_sequence, stop_name, scheduled_departure as the agency's service-day time string, in travel order. Keep scheduled times distinct from live predictions. Finish by supplying the final SELECT query in answer_sql so its returned rows can be checked.",
  },
];
