export type Agency = "mta" | "metro_north" | "njtransit";
export type FeedKind = "static" | "realtime";
export type Product = "schedule" | "trip_updates" | "vehicles" | "alerts";
export type Auth = "none" | "mta_bus" | "njt_rail" | "njt_bus";

export interface Feed {
  id: string;
  dataset: string;
  name: string;
  kind: FeedKind;
  url: string;
  auth: Auth;
  products: Product[];
}

export const AGENCY: Agency = "mta";

const mtaRt = "https://api-endpoint.mta.info/Dataservice/mtagtfsfeeds/";
const schedules = "https://rrgtfsfeeds.s3.amazonaws.com/";
const schedule = (id: string, name: string, file: string): Feed => ({
  id,
  dataset: id,
  name,
  kind: "static",
  url: schedules + file,
  auth: "none",
  products: ["schedule"],
});
const realtime = (
  id: string,
  dataset: string,
  name: string,
  path: string,
  products: Product[] = ["trip_updates", "vehicles"],
): Feed => ({
  id,
  dataset,
  name,
  kind: "realtime",
  url: mtaRt + path,
  auth: "none",
  products,
});

export const FEEDS: Feed[] = [
  schedule("subway", "NYC subway regular schedule", "gtfs_subway.zip"),
  {
    ...schedule("subway_supplemented", "NYC subway supplemented schedule", "gtfs_supplemented.zip"),
    dataset: "subway",
  },
  ...(
    [
      ["bronx", "bx"],
      ["brooklyn", "b"],
      ["manhattan", "m"],
      ["queens", "q"],
      ["staten_island", "si"],
      ["company", "busco"],
    ] as const
  ).map(([borough, suffix]) => schedule(`bus_${borough}`, `MTA bus ${borough}`, `gtfs_${suffix}.zip`)),
  schedule("lirr", "Long Island Rail Road", "gtfslirr.zip"),
  ...(
    [
      ["1234567", ""],
      ["ace", "-ace"],
      ["bdfm", "-bdfm"],
      ["g", "-g"],
      ["jz", "-jz"],
      ["l", "-l"],
      ["nqrw", "-nqrw"],
      ["sir", "-si"],
    ] as const
  ).map(([lines, suffix]) =>
    realtime(`subway_${lines}`, "subway", `Subway ${lines.toUpperCase()}`, `nyct%2Fgtfs${suffix}`),
  ),
  realtime("lirr_realtime", "lirr", "LIRR train updates", "lirr%2Fgtfs-lirr"),
  realtime("subway_alerts", "subway", "Subway service alerts", "camsys%2Fsubway-alerts", ["alerts"]),
  realtime("lirr_alerts", "lirr", "LIRR service alerts", "camsys%2Flirr-alerts", ["alerts"]),
  ...(
    [
      ["trip_updates", "tripUpdates"],
      ["vehicles", "vehiclePositions"],
      ["alerts", "alerts"],
    ] as const
  ).map(
    ([product, endpoint]): Feed => ({
      id: `bus_${product}`,
      dataset: "bus",
      name: `MTA Bus Time ${product}`,
      kind: "realtime",
      url: `https://gtfsrt.prod.obanyc.com/${endpoint}`,
      auth: "mta_bus",
      products: [product],
    }),
  ),
];

export function getFeed(provider: Agency, id: string, product?: Product): Feed {
  if (provider !== AGENCY) throw new Error(`This worker serves ${AGENCY}, not ${provider}`);
  const feed = FEEDS.find((f) => f.id === id);
  if (!feed) throw new Error(`Unknown ${provider} feed; use ${provider}.main.feeds to list valid feed IDs`);
  if (product && !feed.products.includes(product))
    throw new Error(`Feed ${id} does not supply ${product}; use feeds to choose a compatible feed`);
  return feed;
}

/** Explicit operator configuration, also used by the offline HTTP fixture suite. */
export function endpoint(provider: Agency, feed: Feed): string {
  return process.env[`${provider}_${feed.id}_URL`.toUpperCase()] || feed.url;
}
