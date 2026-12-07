import { Readable } from "node:stream";
import { parse } from "csv-parse";
import { Unzip, UnzipInflate, unzipSync } from "fflate";
import { BATCH_SIZE, type Column, dbl, int, type Row, str } from "./data.ts";

export const STATIC_COLUMNS: Record<string, Column[]> = {
  agency: [
    str("agency_id", "GTFS agency identifier."),
    str("agency_name", "Agency display name."),
    str("agency_url", "Agency website."),
    str("agency_timezone", "IANA timezone for interpreting schedule service days."),
  ],
  stops: [
    str("stop_id", "Stop identifier, preserved as text including leading zeros."),
    str("stop_name", "Stop or station name."),
    dbl("stop_lat", "Latitude in WGS84 degrees."),
    dbl("stop_lon", "Longitude in WGS84 degrees."),
    int("location_type", "GTFS location type; 0 is stop/platform, 1 is station. Missing remains NULL."),
    str("parent_station", "Parent station ID for a platform."),
    str("platform_code", "Platform code when supplied."),
    int(
      "wheelchair_boarding",
      "GTFS boarding accessibility: 0 unspecified/inherit parent, 1 accessible, 2 inaccessible; NULL if omitted.",
    ),
  ],
  routes: [
    str("route_id", "Route ID within this dataset."),
    str("agency_id", "Agency owning the route."),
    str("route_short_name", "Short route label."),
    str("route_long_name", "Full route name."),
    int("route_type", "GTFS transport mode code."),
    str("route_color", "Six-digit RGB route color without a hash."),
    str("route_text_color", "Six-digit RGB text color."),
  ],
  trips: [
    str("route_id", "Route ID for joining routes in the same dataset."),
    str("service_id", "Service calendar ID."),
    str("trip_id", "Trip ID, preserved as text."),
    str("trip_headsign", "Destination shown to passengers."),
    str("trip_short_name", "Train number or short trip label."),
    int("direction_id", "Direction 0 or 1; NULL when absent."),
    str("block_id", "Block ID when supplied."),
    str("shape_id", "Shape ID when supplied."),
  ],
  stop_times: [
    str("trip_id", "Trip ID for joining trips within this dataset."),
    str("arrival_time", "Scheduled HH:MM:SS in the agency service day; hours may exceed 23."),
    str("departure_time", "Scheduled HH:MM:SS; never coerced to SQL TIME."),
    str("stop_id", "Stop ID within this dataset."),
    int("stop_sequence", "Order of the stop within the trip."),
    str("stop_headsign", "Stop-specific destination label."),
    int("pickup_type", "Pickup: 0 regular, 1 prohibited, 2 phone agency, 3 arrange with driver; NULL if omitted."),
    int("drop_off_type", "GTFS drop-off policy."),
    int("timepoint", "0 is approximate, 1 is exact; NULL when omitted."),
  ],
  calendar: [
    str("service_id", "Service ID used by trips."),
    ...["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"].map((d) =>
      int(d, `1 if this service normally operates on ${d}.`),
    ),
    str("start_date", "First service date, YYYYMMDD inclusive."),
    str("end_date", "Last service date, YYYYMMDD inclusive."),
  ],
  calendar_dates: [
    str("service_id", "Service ID used by trips."),
    str("date", "Exception service date in YYYYMMDD format."),
    int("exception_type", "1 adds service, 2 removes service for this date."),
  ],
};

const OPTIONAL = new Set(["calendar", "calendar_dates"]);
const REQUIRED: Record<string, string[]> = {
  agency: ["agency_name", "agency_url", "agency_timezone"],
  stops: ["stop_id", "stop_name"],
  routes: ["route_id", "route_type"],
  trips: ["route_id", "service_id", "trip_id"],
  stop_times: ["trip_id", "stop_id", "stop_sequence"],
  calendar: ["service_id", "start_date", "end_date"],
  calendar_dates: ["service_id", "date", "exception_type"],
};

export function extractMember(zip: Uint8Array, table: string): Uint8Array | undefined {
  if (zip[0] !== 0x50 || zip[1] !== 0x4b)
    throw new Error(
      "Expected a GTFS ZIP archive; the server may have returned a login page or an expired-token response",
    );
  const filename = `${table}.txt`;
  const member = extractFile(zip, filename);
  if (!member && !OPTIONAL.has(table)) throw new Error(`GTFS archive is missing ${filename}`);
  return member;
}

export function staticCell(value: string | undefined, column: Column): string | number | null {
  if (value === undefined || value.trim() === "") return null;
  if (column.kind === "string") return value;
  const number = Number(value);
  if (
    !Number.isFinite(number) ||
    (column.kind === "integer" && (!Number.isInteger(number) || number < -2147483648 || number > 2147483647))
  )
    throw new Error(`Invalid numeric GTFS value in ${column.name}`);
  return number;
}

/** Only one ZIP member is inflated. CSV records are parsed incrementally into bounded batches. */
export async function* staticBatches(
  zip: Uint8Array,
  table: string,
  filters: Record<string, string> = {},
): AsyncGenerator<Row[]> {
  const columns = STATIC_COLUMNS[table];
  if (!columns) throw new Error("Unknown GTFS table");
  const bytes = extractMember(zip, table);
  if (!bytes) return;
  let headerSeen = false;
  const parser = Readable.from([bytes]).pipe(
    parse({
      bom: true,
      skip_empty_lines: true,
      max_record_size: 1024 * 1024,
      columns: (header: string[]) => {
        headerSeen = true;
        if (new Set(header).size !== header.length || (REQUIRED[table] ?? []).some((name) => !header.includes(name)))
          throw new Error(`Invalid ${table}.txt column header`);
        return header;
      },
    }),
  );
  let batch: Row[] = [];
  try {
    for await (const record of parser as AsyncIterable<Record<string, string>>) {
      if (Object.entries(filters).some(([key, value]) => value && record[key] !== value)) continue;
      batch.push(Object.fromEntries(columns.map((c) => [c.name, staticCell(record[c.name], c)])));
      if (batch.length >= BATCH_SIZE) {
        yield batch;
        batch = [];
      }
    }
    if (!headerSeen) throw new Error("missing header");
  } catch {
    throw new Error(`Invalid GTFS CSV data in ${table}.txt (header, record, or numeric field)`);
  }
  if (batch.length) yield batch;
}

export const MAX_MEMBER_BYTES = 512 * 1024 * 1024;

export function archiveFiles(zip: Uint8Array): Row[] {
  const rows: Row[] = [];
  const seen = new Set<string>();
  try {
    unzipSync(zip, {
      filter: (f) => {
        if (seen.has(f.name)) throw new Error("Duplicate ZIP member");
        seen.add(f.name);
        if (seen.size > 4096) throw new Error("Too many ZIP members");
        rows.push({ filename: f.name, compressed_bytes: f.size, uncompressed_bytes: f.originalSize });
        return false;
      },
    });
  } catch {
    throw new Error("Invalid GTFS ZIP archive (directory, duplicate names, or entry count)");
  }
  return rows;
}

export function extractFile(zip: Uint8Array, filename: string): Uint8Array | undefined {
  const entry = archiveFiles(zip).find((f) => f.filename === filename);
  if (!entry) return undefined;
  if (Number(entry.uncompressed_bytes) > MAX_MEMBER_BYTES) throw new Error("Selected GTFS file exceeds 512 MiB");
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  const unzip = new Unzip((file) => {
    if (file.name !== filename) return;
    file.ondata = (error, chunk, final) => {
      if (error) throw error;
      size += chunk.length;
      if (size > MAX_MEMBER_BYTES) {
        file.terminate();
        throw new Error("GTFS inflation limit");
      }
      chunks.push(chunk);
      complete = final;
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    for (let i = 0; i < zip.length; i += 65536) unzip.push(zip.subarray(i, i + 65536), i + 65536 >= zip.length);
    if (!complete || size !== Number(entry.uncompressed_bytes)) throw new Error("Size mismatch");
  } catch {
    throw new Error("Invalid compressed GTFS member or inflation limit exceeded");
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}
