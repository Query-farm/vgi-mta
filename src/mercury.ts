import protobuf from "protobufjs";

// Wire-compatible projection of MTA's Mercury 1.0 alert extensions. The ordinary
// GTFS fields are decoded separately by gtfs-realtime-bindings. Keeping this
// schema inline makes standalone binaries independent of runtime .proto files.
// Source linked by https://www.mta.info/developers:
// https://raw.githubusercontent.com/OneBusAway/onebusaway-gtfs-realtime-api/master/src/main/proto/com/google/transit/realtime/gtfs-realtime-service-status.proto
const metadataType = protobuf
  .parse(`
  syntax = "proto2";
  message Feed { optional Header header = 1; repeated Entity entity = 2; }
  message Header { optional MercuryHeader mercury = 1001; }
  message MercuryHeader { required string version = 1; }
  message Entity { required string id = 1; optional Alert alert = 5; }
  message Alert { repeated Selector informedEntity = 5; optional MercuryAlert mercury = 1001; }
  message MercuryAlert { optional string alertType = 3; }
  message Selector { optional MercurySelector mercury = 1001; }
  message MercurySelector { required string sortOrder = 1; }
`)
  .root.lookupType("Feed");

export interface MercuryAlert {
  mercury?: { alertType?: string };
  informedEntity?: { mercury?: { sortOrder?: string } }[];
}

export function decodeMercury(bytes: Uint8Array): Map<string, MercuryAlert> {
  let feed: { header?: { mercury?: { version: string } }; entity?: { id: string; alert?: MercuryAlert }[] };
  try {
    feed = metadataType.toObject(metadataType.decode(bytes), { defaults: false });
  } catch {
    throw new Error("Invalid MTA service-alert extension protobuf");
  }
  const version = feed.header?.mercury?.version;
  if (version !== undefined && version !== "1.0") throw new Error("Unsupported MTA Mercury alert extension version");
  const alerts = new Map<string, MercuryAlert>();
  for (const entity of feed.entity ?? []) {
    if (!entity.alert) continue;
    if (alerts.has(entity.id)) throw new Error("Duplicate alert entity ID in subway feed");
    alerts.set(entity.id, entity.alert);
  }
  return alerts;
}
