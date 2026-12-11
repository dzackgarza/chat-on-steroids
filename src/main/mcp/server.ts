import assert from "node:assert/strict";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  connectorSessionFromHeader,
  recordInboundFailure,
  requestIdFromHeader,
  withInboundIdentity,
} from "./inbound.js";
import http from "node:http";
import { createMcpHandler } from "@modelcontextprotocol/server";
import {
  localhostHostValidation,
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import { getConfig } from "../config.js";
import { logError, logInfo, logWarn } from "../logger.js";
import { buildServer, resetToolClock, type ToolContext } from "./tools.js";
import { SURFACE_IDS, surfaceDefinition, type SurfaceId } from "./surfaces.js";
import { restoreConversationKeys } from "../session/conversation-key.js";
import { restoreWorkstreams } from "../workstreams.js";
import { noteChatGptListing, trackCoreSchema } from "../connector-schema.js";

const MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface McpEndpoint {
  port: number;
  url: string;
  urls: Record<SurfaceId, string>;
  stop: (options?: { forceAfterMs?: number }) => Promise<void>;
}

const PRM_PREFIX = "/.well-known/oauth-protected-resource";

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function jsonError(
  res: http.ServerResponse,
  status: number,
  error: string,
): void {
  const body = JSON.stringify({ error });
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function listsTools(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some(
    (message) =>
      message !== null &&
      typeof message === "object" &&
      (message as { method?: unknown }).method === "tools/list",
  );
}

async function listTools(
  mcp: ReturnType<typeof createMcpHandler>,
  url: string,
): Promise<unknown> {
  const response = await mcp.fetch(
    new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    }),
  );
  assert.equal(response.status, 200, "tools/list answers 200");
  const text = await response.text();
  const payload = text.startsWith("{")
    ? text
    : text
        .split("\n")
        .find((line) => line.startsWith("data: "))
        ?.slice("data: ".length);
  assert(payload, `tools/list answered a JSON-RPC message: ${text.slice(0, 200)}`);
  const message = JSON.parse(payload) as { result?: unknown };
  assert(message.result !== undefined, `tools/list answered a result: ${payload.slice(0, 200)}`);
  return message.result;
}

function readBoundedJsonBody(
  req: http.IncomingMessage,
): Promise<{ body?: unknown; error?: "payload_too_large" | "invalid_json" }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let done = false;

    const finish = (value: {
      body?: unknown;
      error?: "payload_too_large" | "invalid_json";
    }): void => {
      if (done) return;
      done = true;
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      resolve(value);
    };
    const onData = (chunk: Buffer | string): void => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += bytes.length;
      if (total > MAX_BODY_BYTES) {
        finish({ error: "payload_too_large" });
        req.resume();
        return;
      }
      chunks.push(bytes);
    };
    const onEnd = (): void => {
      try {
        const text = Buffer.concat(chunks, total).toString("utf8");
        finish({ body: text.length === 0 ? undefined : JSON.parse(text) });
      } catch {
        finish({ error: "invalid_json" });
      }
    };
    const onError = (): void => finish({ error: "invalid_json" });

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
  });
}

function protectedResourceMetadata(
  resource: string,
  resourceName: string,
): string {
  return JSON.stringify({
    resource,
    resource_name: resourceName,
    authorization_servers: [],
    scopes_supported: [],
  });
}

let requestSeenAt: number | null = null;
const surfaceRequestAt = new Map<SurfaceId, number>();

export function lastRequestAt(surface?: SurfaceId): number | null {
  if (surface === undefined) return requestSeenAt;
  return surfaceRequestAt.get(surface) ?? null;
}

const SELF_TEST_HEADER = "x-local-self-test";
const TUNNEL_PROBE_HEADER = "x-local-tunnel-probe";
let selfTestToken = randomBytes(16).toString("hex");
let tunnelProbeToken = randomBytes(16).toString("hex");

export function selfTestHeaders(): Record<string, string> {
  return { [SELF_TEST_HEADER]: selfTestToken };
}

export function tunnelProbeHeaders(): Record<string, string> {
  return { [TUNNEL_PROBE_HEADER]: tunnelProbeToken };
}

interface SurfaceExposure {
  caps: ToolContext["caps"] | null;
  sessionTools: boolean;
  agentTools: boolean;
  find: boolean | null;
}

const surfaceExposure = new Map<SurfaceId, SurfaceExposure>();

function exposureFor(surface: SurfaceId): SurfaceExposure {
  let state = surfaceExposure.get(surface);
  if (!state) {
    state = { caps: null, sessionTools: false, agentTools: false, find: null };
    surfaceExposure.set(surface, state);
  }
  return state;
}

export function forgetExposedSurface(): void {
  surfaceExposure.clear();
}

export async function startMcpServer(
  getContext: () => ToolContext,
): Promise<McpEndpoint> {
  await restoreConversationKeys();
  await restoreWorkstreams();
  requestSeenAt = null;
  surfaceRequestAt.clear();
  resetToolClock();
  selfTestToken = randomBytes(16).toString("hex");
  tunnelProbeToken = randomBytes(16).toString("hex");
  const surfacePaths = SURFACE_IDS.map((id) => ({
    id,
    basePath: `/mcp/${id}/${process.env.COS_TOKEN || randomBytes(32).toString("base64url")}`,
  }));

  forgetExposedSurface();
  const stableContext = (surface: SurfaceId): ToolContext => {
    const live = getContext();
    const exposed = exposureFor(surface);
    if (exposed.find === null)
      exposed.find = !live.caps.command && live.caps.search;
    if (exposed.caps === null) {
      exposed.caps = { ...live.caps };
    } else {
      for (const key of Object.keys(live.caps) as Array<
        keyof ToolContext["caps"]
      >) {
        if (live.caps[key]) exposed.caps[key] = true;
      }
    }
    const config = getConfig();
    const sessionTools = live.sessionTools ?? config.sessions.record;
    const agentTools = live.agentTools ?? config.multiAgent.enabled;
    exposed.sessionTools = exposed.sessionTools || sessionTools;
    exposed.agentTools = exposed.agentTools || agentTools;
    return {
      ...live,
      sessionTools,
      agentTools,
      exposedCaps: { ...exposed.caps },
      exposedSessionTools: exposed.sessionTools,
      exposedAgentTools: exposed.agentTools,
      exposedFind: exposed.find,
    };
  };

  const routes = surfacePaths.map((surface) => {
    const mcp = createMcpHandler(
      () => buildServer(stableContext(surface.id), surface.id, () => stableContext(surface.id)),
      { onerror: (error) => recordInboundFailure("MCP_HANDLER_ERROR", undefined, error) },
    );
    return {
    ...surface,
    prmPath: `${PRM_PREFIX}${surface.basePath}`,
    url: "",
    mcp,
    handler: toNodeHandler(
      mcp,
      {
        onerror: (error) =>
          recordInboundFailure("MCP_ADAPTER_ERROR", undefined, error),
      },
    ),
    };
  });
  const checkHost = localhostHostValidation();
  const checkOrigin = localhostOriginValidation();
  const identityDiagnostics = new Set<string>();

  const server = http.createServer((req, res) => {
    const url = req.url ?? "";
    const pathOnly = url.split("?")[0] ?? "";
    const selfTest = req.headers[SELF_TEST_HEADER] === selfTestToken;
    const tunnelProbe = req.headers[TUNNEL_PROBE_HEADER] === tunnelProbeToken;

    const route =
      routes.find((candidate) => safeEqual(pathOnly, candidate.basePath)) ??
      null;
    const prmRoute =
      routes.find((candidate) => safeEqual(pathOnly, candidate.prmPath)) ??
      null;

    const startedAt = Date.now();
    const requestId = requestIdFromHeader(req.headers["x-request-id"]);
    const history = {
      label: `call=${randomUUID()}${requestId ? ` request=${requestId}` : ""}`,
      tool: null as string | null,
      failed: false,
    };
    res.on("finish", () => {
      const shape = route
        ? `mcp/${route.id}`
        : prmRoute
          ? `oauth-metadata/${prmRoute.id}`
          : "unrecognized";
      const method = req.method ?? "?";
      const who = selfTest
        ? " (self-test)"
        : tunnelProbe
          ? " (tunnel probe)"
          : "";
      const line = `${method} ${shape} → ${res.statusCode} in ${Date.now() - startedAt}ms${who} ${history.label}${history.tool ? ` tool=${history.tool}` : ""}`;
      const optional =
        res.statusCode === 405 &&
        route !== null &&
        (method === "GET" || method === "DELETE");
      const expectedTunnelProbe =
        tunnelProbe &&
        res.statusCode === 415 &&
        route !== null &&
        method === "POST";
      if (optional)
        logInfo(`request ${line} (stream/session not offered — normal)`);
      else if (expectedTunnelProbe)
        logInfo(`request ${line} (probe compatibility check — normal)`);
      else if (res.statusCode >= 400 || history.failed) logWarn(`request ${line}`);
      else logInfo(`request ${line}`);
    });

    if (prmRoute) {
      if (!checkHost(req, res)) return;
      if (!checkOrigin(req, res)) return;
      const body = protectedResourceMetadata(
        prmRoute.url,
        surfaceDefinition(prmRoute.id).connectorName,
      );
      res.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
        "content-length": Buffer.byteLength(body),
      });
      res.end(body);
      return;
    }

    if (!route) {
      jsonError(res, 404, "not_found");
      return;
    }
    if (!checkHost(req, res)) return;
    if (!checkOrigin(req, res)) return;

    if (!selfTest && !tunnelProbe) {
      requestSeenAt = Date.now();
      surfaceRequestAt.set(route.id, requestSeenAt);
    }

    const declaredHeader = req.headers["content-length"];
    const declared = Number(declaredHeader ?? 0);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      jsonError(res, 413, "payload_too_large");
      return;
    }

    const identity = {
      requestId,
      history,
      sessionKey: connectorSessionFromHeader(req.headers["x-openai-session"]),
    };
    if (req.method === "POST" && !selfTest && !tunnelProbe) {
      const requestState =
        req.headers["x-request-id"] === undefined
          ? "missing"
          : identity.requestId === null
            ? "rejected"
            : "accepted";
      const sessionState =
        req.headers["x-openai-session"] === undefined
          ? "missing"
          : identity.sessionKey === null
            ? "rejected"
            : "accepted";
      const diagnostic = `MCP ${route.id} ingress x-request-id=${requestState}; x-openai-session=${sessionState}`;
      if (!identityDiagnostics.has(diagnostic)) {
        identityDiagnostics.add(diagnostic);
        if (requestState === "rejected" || sessionState === "rejected")
          logWarn(diagnostic);
        else logInfo(diagnostic);
      }
    }
    const chatGptCore =
      req.method === "POST" &&
      route.id === "core" &&
      !selfTest &&
      !tunnelProbe;
    if (req.method === "POST" && (declaredHeader === undefined || chatGptCore)) {
      void readBoundedJsonBody(req).then((parsed) => {
        if (parsed.error === "payload_too_large") {
          jsonError(res, 413, "payload_too_large");
          return;
        }
        if (parsed.error === "invalid_json") {
          jsonError(res, 400, "invalid_json");
          return;
        }
        if (chatGptCore && listsTools(parsed.body))
          res.on("finish", () => void noteChatGptListing());
        const call = parsed.body as { method?: string; params?: { name?: string } } | null;
        const tool = call?.params?.name;
        if (call?.method === "tools/call" && typeof tool === "string") {
          history.tool = surfaceDefinition(route.id).tools.includes(tool) ? tool : "unrecognized";
          logInfo(`MCP received surface=${route.id} tool=${history.tool} ${history.label}`);
        }
        withInboundIdentity(
          identity,
          () => void route.handler(req, res, parsed.body),
        );
      });
      return;
    }
    withInboundIdentity(identity, () => void route.handler(req, res));
  });

  server.headersTimeout = 30_000;
  server.requestTimeout = 300_000;
  server.maxRequestsPerSocket = 0;

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    const listenPort = process.env.COS_PORT
      ? parseInt(process.env.COS_PORT, 10)
      : 0;
    server.listen(listenPort, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Could not determine the local server port");
  }
  const core = routes.find((surface) => surface.id === "core");
  assert(core, "the Core surface is served");
  await trackCoreSchema(() => listTools(core.mcp, `http://127.0.0.1:${address.port}${core.basePath}`));

  server.on("error", (err) => logError(`Local server error: ${err.message}`));
  logInfo(`server started on 127.0.0.1:${address.port}`);

  for (const surface of routes)
    surface.url = `http://127.0.0.1:${address.port}${surface.basePath}`;
  const urls = Object.fromEntries(
    routes.map((surface) => [surface.id, surface.url]),
  ) as Record<SurfaceId, string>;

  return {
    port: address.port,
    url: urls.core,
    urls,
    stop: (options = {}) =>
      new Promise<void>((resolve) => {
        let settled = false;
        const forceAfterMs = options.forceAfterMs;
        const force =
          forceAfterMs === undefined
            ? null
            : setTimeout(
                () => {
                  if (settled) return;
                  server.closeAllConnections();
                  logWarn(
                    `server drain timed out after ${forceAfterMs}ms during final shutdown; forcing remaining connections closed`,
                  );
                },
                Math.max(0, forceAfterMs),
              );
        force?.unref?.();
        server.closeIdleConnections?.();
        server.close(() => {
          settled = true;
          if (force) clearTimeout(force);
          logInfo("server stopped");
          resolve();
        });
      }),
  };
}
