import bindings from "gtfs-realtime-bindings";
import protobuf from "protobufjs/minimal";

const { Writer } = protobuf;
const gtfs = bindings.transit_realtime;
export const STATUS_TIME = 1796580000;
type Selector = bindings.transit_realtime.IEntitySelector & { sortOrder?: string };
export type FixtureAlert = Omit<bindings.transit_realtime.IAlert, "informedEntity"> & {
  id: string;
  informedEntity?: Selector[];
  alertType?: string;
  deleted?: boolean;
};
// Encode standard messages with the independent generated GTFS bindings, then
// append the documented Mercury wire fields rather than using our decoder schema.
export function statusFixture(alerts: FixtureAlert[], timestamp: number | null = STATUS_TIME): Uint8Array {
  const header = gtfs.FeedHeader.encode(
    gtfs.FeedHeader.fromObject({ gtfsRealtimeVersion: "2.0", ...(timestamp === null ? {} : { timestamp }) }),
  ).finish();
  const feed = Writer.create().uint32(10).bytes(header);
  for (const alert of alerts) {
    const { id, informedEntity, alertType, deleted, ...base } = alert;
    const body = gtfs.Alert.encode(gtfs.Alert.fromObject(base));
    for (const { sortOrder, ...selector } of informedEntity ?? []) {
      const item = gtfs.EntitySelector.encode(gtfs.EntitySelector.fromObject(selector));
      if (sortOrder) item.uint32(8010).bytes(Writer.create().uint32(10).string(sortOrder).finish());
      body.uint32(42).bytes(item.finish());
    }
    if (alertType)
      body
        .uint32(8010)
        .bytes(
          Writer.create()
            .uint32(8)
            .uint64(STATUS_TIME)
            .uint32(16)
            .uint64(STATUS_TIME)
            .uint32(26)
            .string(alertType)
            .finish(),
        );
    const entity = Writer.create().uint32(10).string(id);
    if (deleted) entity.uint32(16).bool(true);
    entity.uint32(42).bytes(body.finish());
    feed.uint32(18).bytes(entity.finish());
  }
  return feed.finish();
}

export const STATUS_ALERTS: FixtureAlert[] = [
  {
    id: "a-delay",
    alertType: "Delays",
    informedEntity: [{ agencyId: "MTASBWY", routeId: "A", sortOrder: "MTASBWY:A:26" }],
    headerText: { translation: [{ language: "en", text: "A trains are delayed" }] },
  },
  {
    id: "a-work",
    alertType: "Planned - Stops Skipped",
    informedEntity: [
      { routeId: "A", stopId: "A01", sortOrder: "MTASBWY:A:16" },
      { routeId: "A", stopId: "A02", sortOrder: "MTASBWY:A:16" },
    ],
  },
  {
    id: "c-part",
    alertType: "Part Suspended",
    informedEntity: [{ routeId: "C", directionId: 0, sortOrder: "MTASBWY:C:34" }],
    activePeriod: [{ start: STATUS_TIME, end: STATUS_TIME + 100 }],
  },
  {
    id: "g-future",
    informedEntity: [{ routeId: "G", sortOrder: "MTASBWY:G:35" }],
    activePeriod: [{ start: STATUS_TIME + 1 }],
  },
  {
    id: "g-expired",
    informedEntity: [{ routeId: "G", sortOrder: "MTASBWY:G:35" }],
    activePeriod: [{ end: STATUS_TIME }],
  },
];
