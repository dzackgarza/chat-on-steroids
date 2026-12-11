export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export interface CdpEvent {
  method: string;
  params: JsonObject;
  sessionId: string | null;
}

export type CdpReply =
  | { ok: true; result: JsonObject }
  | { ok: false; kind: "protocol_error"; code: number; message: string }
  | { ok: false; kind: "connection_closed"; message: string }
  | { ok: false; kind: "page_gone"; message: string }
  | { ok: false; kind: "no_answer"; message: string };

export type CdpOpen =
  | { ok: true; connection: CdpConnection }
  | { ok: false; kind: "browser_not_reachable"; message: string };

export type EvaluateResult =
  | { ok: true; value: Json }
  | { ok: false; kind: "page_exception"; message: string }
  | { ok: false; kind: "protocol_error"; code: number; message: string }
  | { ok: false; kind: "connection_closed"; message: string }
  | { ok: false; kind: "page_gone"; message: string }
  | { ok: false; kind: "no_answer"; message: string };

export const NO_ANSWER_MS = 120_000;

interface Pending {
  settle: (reply: CdpReply) => void;
  sessionId: string | null;
  timer: NodeJS.Timeout;
}

export function devtoolsPort(): number {
  return Number(process.env["CHROME_DEVTOOLS_PORT"] ?? "9222");
}

function asObject(value: Json | undefined): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly listeners = new Set<(event: CdpEvent) => void>();
  private closed: string | null = null;

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (message) => this.receive(String(message.data)));
    socket.addEventListener("close", () => this.finish("the browser closed the connection"));
    socket.addEventListener("error", () => this.finish("the connection to the browser failed"));
  }

  static async open(port = devtoolsPort(), timeoutMs = 5_000): Promise<CdpOpen> {
    let endpoint: string;
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok)
        return { ok: false, kind: "browser_not_reachable", message: `HTTP ${response.status} from the debugging port` };
      const version = (await response.json()) as { webSocketDebuggerUrl?: string };
      if (typeof version.webSocketDebuggerUrl !== "string")
        return { ok: false, kind: "browser_not_reachable", message: "the debugging port gave no browser endpoint" };
      endpoint = version.webSocketDebuggerUrl;
    } catch (error) {
      return { ok: false, kind: "browser_not_reachable", message: error instanceof Error ? error.message : String(error) };
    }
    const socket = new WebSocket(endpoint);
    const opened = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      socket.addEventListener("open", () => { clearTimeout(timer); resolve(true); }, { once: true });
      socket.addEventListener("error", () => { clearTimeout(timer); resolve(false); }, { once: true });
    });
    if (!opened) {
      socket.close();
      return { ok: false, kind: "browser_not_reachable", message: "the browser endpoint did not accept a connection" };
    }
    return { ok: true, connection: new CdpConnection(socket) };
  }

  private receive(raw: string): void {
    const message = JSON.parse(raw) as {
      id?: number; result?: JsonObject; error?: { code: number; message: string };
      method?: string; params?: JsonObject; sessionId?: string;
    };
    if (typeof message.id === "number") {
      const entry = this.pending.get(message.id);
      if (!entry) return;
      this.pending.delete(message.id);
      clearTimeout(entry.timer);
      entry.settle(message.error
        ? { ok: false, kind: "protocol_error", code: message.error.code, message: message.error.message }
        : { ok: true, result: message.result ?? {} });
      return;
    }
    if (typeof message.method !== "string") return;
    if (message.method === "Target.detachedFromTarget" && typeof message.params?.["sessionId"] === "string")
      this.dropSession(message.params["sessionId"], "the page detached from the app");
    const event: CdpEvent = {
      method: message.method, params: message.params ?? {}, sessionId: message.sessionId ?? null,
    };
    for (const listener of [...this.listeners]) listener(event);
  }

  private finish(reason: string): void {
    if (this.closed !== null) return;
    this.closed = reason;
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.settle({ ok: false, kind: "connection_closed", message: reason });
    }
    this.pending.clear();
    for (const listener of [...this.listeners])
      listener({ method: "Connection.closed", params: { reason }, sessionId: null });
  }

  send(method: string, params: JsonObject = {}, sessionId?: string): Promise<CdpReply> {
    if (this.closed !== null)
      return Promise.resolve({ ok: false, kind: "connection_closed", message: this.closed });
    const id = this.nextId++;
    return new Promise<CdpReply>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, kind: "no_answer", message: `${method} had no answer in ${NO_ANSWER_MS / 1000} seconds` });
      }, NO_ANSWER_MS);
      timer.unref?.();
      this.pending.set(id, { settle: resolve, sessionId: sessionId ?? null, timer });
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  dropSession(sessionId: string, reason: string): void {
    for (const [id, entry] of [...this.pending]) {
      if (entry.sessionId !== sessionId) continue;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.settle({ ok: false, kind: "page_gone", message: reason });
    }
  }

  subscribe(listener: (event: CdpEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.finish("closed by the app");
    this.socket.close();
  }
}

export type PageOpen =
  | { ok: true; page: CdpPage }
  | { ok: false; kind: "browser_not_reachable" | "target_not_created"; message: string };

export class CdpPage {
  private readonly contexts = new Map<number, { isolated: boolean; name: string }>();
  private readonly stop: () => void;

  private constructor(
    readonly connection: CdpConnection,
    readonly targetId: string,
    readonly sessionId: string,
  ) {
    this.stop = connection.subscribe((event) => {
      if ((event.method === "Target.targetDestroyed" || event.method === "Target.targetCrashed") &&
          event.params["targetId"] === targetId)
        connection.dropSession(sessionId, event.method);
      if (event.sessionId !== sessionId) return;
      if (event.method === "Inspector.detached" || event.method === "Inspector.targetCrashed")
        connection.dropSession(sessionId, event.method);
      if (event.method === "Runtime.executionContextCreated") {
        const context = asObject(event.params["context"]);
        const aux = asObject(context["auxData"]);
        if (typeof context["id"] === "number")
          this.contexts.set(context["id"], {
            isolated: aux["type"] === "isolated", name: String(context["name"] ?? ""),
          });
      } else if (event.method === "Runtime.executionContextDestroyed") {
        if (typeof event.params["executionContextId"] === "number")
          this.contexts.delete(event.params["executionContextId"]);
      } else if (event.method === "Runtime.executionContextsCleared") {
        this.contexts.clear();
      }
    });
  }

  static async open(connection: CdpConnection): Promise<PageOpen> {
    const created = await connection.send("Target.createTarget", { url: "about:blank", newWindow: true });
    if (!created.ok)
      return { ok: false, kind: created.kind === "connection_closed" ? "browser_not_reachable" : "target_not_created", message: created.message };
    return CdpPage.attach(connection, String(created.result["targetId"] ?? ""));
  }

  static async attach(connection: CdpConnection, targetId: string): Promise<PageOpen> {
    const attached = await connection.send("Target.attachToTarget", { targetId, flatten: true });
    if (!attached.ok)
      return { ok: false, kind: "target_not_created", message: attached.message };
    const page = new CdpPage(connection, targetId, String(attached.result["sessionId"] ?? ""));
    for (const domain of ["Page.enable", "Runtime.enable"]) {
      const enabled = await page.send(domain);
      if (!enabled.ok) return { ok: false, kind: "target_not_created", message: `${domain}: ${enabled.message}` };
    }
    const network = await page.send("Network.enable", { maxPostDataSize: 1_048_576 });
    if (!network.ok) return { ok: false, kind: "target_not_created", message: `Network.enable: ${network.message}` };
    return { ok: true, page };
  }

  send(method: string, params: JsonObject = {}): Promise<CdpReply> {
    return this.connection.send(method, params, this.sessionId);
  }

  subscribe(listener: (event: CdpEvent) => void): () => void {
    return this.connection.subscribe((event) => {
      if (event.sessionId === this.sessionId || event.method === "Connection.closed") {
        listener(event);
        return;
      }
      const gone =
        (event.method === "Target.detachedFromTarget" && event.params["sessionId"] === this.sessionId) ||
        ((event.method === "Target.targetDestroyed" || event.method === "Target.targetCrashed") &&
          event.params["targetId"] === this.targetId);
      if (gone) listener({ method: "Inspector.detached", params: { reason: event.method }, sessionId: this.sessionId });
    });
  }

  private async evaluateIn(contextId: number | null, expression: string): Promise<EvaluateResult> {
    const reply = await this.send("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true,
      ...(contextId === null ? {} : { contextId }),
    });
    if (!reply.ok) return reply;
    const exception = reply.result["exceptionDetails"];
    if (exception !== undefined && exception !== null) {
      const details = asObject(exception);
      const thrown = asObject(details["exception"]);
      return { ok: false, kind: "page_exception", message: String(thrown["description"] ?? details["text"] ?? "exception") };
    }
    return { ok: true, value: asObject(reply.result["result"])["value"] ?? null };
  }

  evaluate(expression: string): Promise<EvaluateResult> {
    return this.evaluateIn(null, expression);
  }

  async selectorWorld(): Promise<number | null> {
    for (const [id, context] of [...this.contexts]) {
      if (!context.isolated) continue;
      const probe = await this.evaluateIn(id, "typeof CLF_DOM === 'object' && CLF_DOM !== null");
      if (probe.ok && probe.value === true) return id;
    }
    return null;
  }

  evaluateWithSelectors(contextId: number, expression: string): Promise<EvaluateResult> {
    return this.evaluateIn(contextId, expression);
  }

  close(): Promise<CdpReply> {
    this.stop();
    return closeTarget(this.connection, this.targetId);
  }
}

export async function closeTarget(connection: CdpConnection, targetId: string): Promise<CdpReply> {
  let stop = (): void => {};
  const destroyed = new Promise<CdpReply>((resolve) => {
    const timer = setTimeout(() => resolve({
      ok: false, kind: "no_answer", message: `The page ${targetId} was not destroyed in ${NO_ANSWER_MS / 1000} seconds`,
    }), NO_ANSWER_MS);
    timer.unref?.();
    const unsubscribe = connection.subscribe((event) => {
      if (event.method === "Target.targetDestroyed" && event.params["targetId"] === targetId) resolve({ ok: true, result: {} });
      if (event.method === "Connection.closed") resolve({ ok: false, kind: "connection_closed", message: String(event.params["reason"]) });
    });
    stop = () => { clearTimeout(timer); unsubscribe(); };
  });
  const discovering = await connection.send("Target.setDiscoverTargets", { discover: true });
  const closed = discovering.ok ? await connection.send("Target.closeTarget", { targetId }) : discovering;
  if (!closed.ok) {
    stop();
    return closed.kind === "protocol_error" && closed.message.includes("No target with given id found") ? { ok: true, result: {} } : closed;
  }
  const reply = await destroyed;
  stop();
  return reply;
}
