import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { field, hostedModeEnabled, type SecretTypeDescriptor, schema, secretsOfType, utf8 } from "@query-farm/vgi";
import { isCommuterSample } from "./commuter_samples.ts";
import { type Agency, endpoint, type Feed } from "./feeds.ts";
import { sampleBytes } from "./samples.ts";

export type Secrets = Record<string, Record<string, unknown>>;
export const MAX_DOWNLOAD_BYTES = 128 * 1024 * 1024;
export const TIMEOUT_MS = 30_000;

const credentialField = (name: string, description: string) =>
  field(
    name,
    utf8(),
    true,
    new Map([
      ["redact", "true"],
      ["vgi_doc", description],
    ]),
  );
export const SECRET_TYPES: SecretTypeDescriptor[] = [
  {
    name: "mta_bus",
    description: "MTA Bus Time developer API key.",
    schema: schema(
      [credentialField("api_key", "Bus Time developer key, sent as the key query parameter.")],
      new Map([["vgi_doc_url", "https://bustime.mta.info/wiki/Developers/Index"]]),
    ),
  },
  {
    name: "njtransit",
    description: "Previously issued NJ Transit GTFS API tokens, separately scoped to rail and bus.",
    schema: schema(
      [
        credentialField("rail_token", "GTFS-RAIL token, sent as multipart form field token."),
        credentialField("bus_token", "GTFS-BUS token, sent as multipart form field token."),
      ],
      new Map([["vgi_doc_url", "https://developer.njtransit.com/registration"]]),
    ),
  },
];

export function credential(secrets: Secrets, type: string, key: string, env: string): string {
  for (const secret of secretsOfType(secrets, type)) {
    if (typeof secret[key] === "string" && secret[key]) return secret[key];
  }
  const value = process.env[env];
  if (value) return value;
  throw new Error(`Missing credentials: create a ${type} secret with ${key}, or set ${env}`);
}

export function retryDelay(value: string | null, attempt: number, now = Date.now()): number {
  if (value) {
    const seconds = Number(value);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
    if (Number.isFinite(delay)) return Math.max(0, delay);
  }
  return 250 * 2 ** attempt;
}

/** Error messages deliberately omit URLs and response bodies, which can contain credentials. */
export async function requestBytes(
  url: string,
  init: () => RequestInit = () => ({}),
  sleep = (ms: number) => Bun.sleep(ms),
): Promise<Uint8Array> {
  const parsed = new URL(url);
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("Feed URLs must use HTTP(S), without embedded credentials");
  for (let attempt = 0; attempt < 3; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, {
        ...init(),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          "User-Agent": "vgi-mta/0.1.0",
          Accept: "application/octet-stream, application/zip, application/x-protobuf",
        },
      });
    } catch {
      if (attempt === 2)
        throw new Error("Feed request failed (network, redirect, or 30-second timeout); check the configured endpoint");
      await sleep(retryDelay(null, attempt));
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        const delay = retryDelay(response.headers.get("Retry-After"), attempt);
        if (delay > 30_000)
          throw new Error(`Feed HTTP ${response.status}; Retry-After exceeds the retry budget, retry the query later`);
        await sleep(delay);
        continue;
      }
      throw new Error(
        `Feed HTTP ${response.status}${response.status === 401 || response.status === 403 ? "; verify the API key or refresh the NJ Transit token" : ""}`,
      );
    }
    const length = Number(response.headers.get("content-length"));
    if (length > MAX_DOWNLOAD_BYTES) {
      await response.body?.cancel();
      throw new Error("Feed exceeds the 128 MiB download limit");
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Feed returned no response body");
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.length;
        if (size > MAX_DOWNLOAD_BYTES) throw new Error("limit");
        chunks.push(chunk.value);
      }
    } catch {
      await reader.cancel().catch(() => {});
      throw new Error(
        size > MAX_DOWNLOAD_BYTES
          ? "Feed exceeds the 128 MiB download limit"
          : "Feed body transfer failed or timed out",
      );
    } finally {
      reader.releaseLock();
    }
    const result = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }
  throw new Error("Feed retry budget exhausted");
}

/** A source override is a public HTTP(S) URL or local file; no credentials are attached to it. */
export async function loadFeed(provider: Agency, feed: Feed, source: string, secrets: Secrets): Promise<Uint8Array> {
  validateSource(source);
  if (source) {
    const sample = sampleBytes(source);
    if (sample) return sample;
    if (/^https?:\/\//i.test(source)) return requestBytes(source);
    const path = source.startsWith("file:") ? fileURLToPath(source) : source;
    let file: Awaited<ReturnType<typeof open>> | undefined;
    try {
      file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
      const info = await file.stat();
      if (!info.isFile() || info.size > MAX_DOWNLOAD_BYTES) throw new Error("size");
      const bytes = new Uint8Array(info.size + 1);
      let size = 0;
      while (size < bytes.length) {
        const part = await file.read(bytes, size, bytes.length - size, null);
        if (!part.bytesRead) break;
        size += part.bytesRead;
      }
      if (size !== info.size) throw new Error("changed");
      return bytes.subarray(0, size);
    } catch {
      throw new Error("Cannot read local feed: expected a readable regular file up to 128 MiB that is not changing");
    } finally {
      await file?.close();
    }
  }
  const url = new URL(endpoint(provider, feed));
  if (feed.auth === "mta_bus") {
    url.searchParams.set("key", credential(secrets, "mta_bus", "api_key", "MTA_BUS_API_KEY"));
  }
  if (feed.auth === "njt_rail" || feed.auth === "njt_bus") {
    const mode = feed.auth === "njt_rail" ? "rail" : "bus";
    const token = credential(secrets, "njtransit", `${mode}_token`, `NJTRANSIT_${mode.toUpperCase()}_TOKEN`);
    return requestBytes(url.href, () => {
      const body = new FormData();
      body.set("token", token);
      return { method: "POST", body };
    });
  }
  return requestBytes(url.href);
}

/** Hosted callers choose official feed IDs; only operator environment overrides may replace endpoints. */
export function validateSource(source: string) {
  if (!source || source === "sample:schedule" || source === "sample:realtime" || isCommuterSample(source)) return;
  if (hostedModeEnabled() || process.env.TRANSIT_RESTRICT_SOURCES === "1")
    throw new Error("Hosted workers only accept official feed IDs or bundled sample sources");
  if (
    /^[a-z][a-z0-9+.-]*:/i.test(source) &&
    !/^https?:\/\//i.test(source) &&
    !source.startsWith("file:") &&
    !/^[a-z]:[\\/]/i.test(source)
  )
    throw new Error("Source must be an HTTP(S) URL or local file path");
}
