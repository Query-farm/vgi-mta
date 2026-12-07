import { float64, int32, int64, schema, utf8 } from "@query-farm/vgi";
import { column } from "./meta.ts";

export type Cell = string | number | boolean | null;
export type Row = Record<string, Cell>;
export type Column = { name: string; kind: "string" | "integer" | "bigint" | "double"; description: string };
export const str = (name: string, description: string): Column => ({ name, kind: "string", description });
export const int = (name: string, description: string): Column => ({ name, kind: "integer", description });
export const big = (name: string, description: string): Column => ({ name, kind: "bigint", description });
export const dbl = (name: string, description: string): Column => ({ name, kind: "double", description });
export const ID_COLUMNS = [
  str("agency", "Worker agency: mta, metro_north, or njtransit."),
  str("feed_id", "Feed identifier; IDs are only unique within a feed."),
  str("dataset_id", "Schedule dataset for this feed; Bus Time spans the six bus datasets."),
];
export const SQL_TYPES = { string: "VARCHAR", integer: "INTEGER", bigint: "BIGINT", double: "DOUBLE" };
const types = { string: utf8, integer: () => int32, bigint: int64, double: float64 };
export const outputSchema = (columns: Column[], nullable = true) =>
  schema(columns.map((c) => column(c.name, types[c.kind](), c.description, nullable)));
export function columnsFromRows(rows: Row[], columns: Column[]): Record<string, (Cell | bigint)[]> {
  return Object.fromEntries(
    columns.map((c) => [
      c.name,
      rows.map((r) => {
        const value = r[c.name] ?? null;
        if (value === null) return null;
        if (c.kind === "bigint") {
          const integer = BigInt(String(value));
          if (integer < -(1n << 63n) || integer >= 1n << 63n) throw new Error(`GTFS value exceeds BIGINT in ${c.name}`);
          return integer;
        }
        if (
          c.kind === "integer" &&
          (typeof value !== "number" || !Number.isInteger(value) || value < -2147483648 || value > 2147483647)
        )
          throw new Error(`GTFS value exceeds INTEGER in ${c.name}`);
        if (c.kind === "double" && (typeof value !== "number" || !Number.isFinite(value)))
          throw new Error(`Invalid GTFS floating-point value in ${c.name}`);
        return value;
      }),
    ]),
  );
}
export const BATCH_SIZE = 2048;
