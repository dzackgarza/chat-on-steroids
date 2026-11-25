/**
 * Chrome DevTools Protocol client for the automation browser.
 *
 * Scheduled work reads its evidence here: the requests and responses of a ChatGPT page, and
 * reads of ChatGPT's server from a page of its origin. The protocol reference is
 * https://chromedevtools.github.io/devtools-protocol/ ; sessions use the flat mode of
 * `Target.attachToTarget`.
 *
 * Each expected failure is a tagged result. A thrown error from this module means a state
 * that the caller did not name.
 */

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
  | { ok: false; kind: "connection_closed"; message: string };

export type CdpOpen =
  | { ok: true; connection: CdpConnection }
  | { ok: false; kind: "browser_not_reachable"; message: string };

export type EvaluateResult =
  | { ok: true; value: Json }
  | { ok: false; kind: "page_exception"; message: string }
  | { ok: false; kind: "protocol_error"; code: number; message: string }
  | { ok: false; kind: "connection_closed"; message: string };

export function devtoolsPort(): number {
  return Number(process.env["CHROME_DEVTOOLS_PORT"] ?? "9222");
}

function asObject(value: Json | undefined): JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export class CdpConnection {
  private nextId = 1;
  private readonly pending = new Map<number, (reply: CdpReply) => void>();
  private readonly listeners = new Set<(event: CdpEvent) => void>();
  private closed: string | null = null;

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (message) => this.receive(String(message.data)));
    socket.addEventListener("close", () => this.finish("the browser closed the connection"));
    socket.addEventListener("error", () => this.finish("the connection to the browser failed"));
  }

  /** Connects to the browser endpoint. A browser that does not answer is a named state. */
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
      // fetch reports "no browser on this port" and "no answer in time" only as a rejection.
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
      const settle = this.pending.get(message.id);
      if (!settle) return;
      this.pending.delete(message.id);
      settle(message.error
        ? { ok: false, kind: "protocol_error", code: message.error.code, message: message.error.message }
        : { ok: true, result: message.result ?? {} });
      return;
    }
    if (typeof message.method !== "string") return;
    const event: CdpEvent = {
      method: message.method, params: message.params ?? {}, sessionId: message.sessionId ?? null,
    };
    for (const listener of [...this.listeners]) listener(event);
  }

  private finish(reason: string): void {
    if (this.closed !== null) return;
    this.closed = reason;
    for (const settle of this.pending.values())
      settle({ ok: false, kind: "connection_closed", message: reason });
    this.pending.clear();
    for (const listener of [...this.listeners])
      listener({ method: "Connection.closed", params: { reason }, sessionId: null });
  }

  send(method: string, params: JsonObject = {}, sessionId?: string): Promise<CdpReply> {
    if (this.closed !== null)
      return Promise.resolve({ ok: false, kind: "connection_closed", message: this.closed });
    const id = this.nextId++;
    return new Promise<CdpReply>((resolve) => {
      this.pending.set(id, resolve);
      this.socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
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

/** One page of the automation browser, attached before its first navigation. */
export class CdpPage {
  /** Execution contexts of this page by id: the main world and each isolated world. */
  private readonly contexts = new Map<number, { isolated: boolean; name: string }>();
  private readonly stop: () => void;

  private constructor(
    readonly connection: CdpConnection,
    readonly targetId: string,
    readonly sessionId: string,
  ) {
    this.stop = connection.subscribe((event) => {
      if (event.sessionId !== sessionId) return;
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

  /**
   * Opens a blank page in its own window, attaches, and turns on the event domains. The
   * caller then navigates, so the first document request is seen. A page in its own window
   * is the active tab of that window; ChatGPT's send control does nothing in a background tab.
   */
  static async open(connection: CdpConnection): Promise<PageOpen> {
    const created = await connection.send("Target.createTarget", { url: "about:blank", newWindow: true });
    if (!created.ok)
      return { ok: false, kind: created.kind === "connection_closed" ? "browser_not_reachable" : "target_not_created", message: created.message };
    const targetId = String(created.result["targetId"] ?? "");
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

  /**
   * Events of this page. When the page closes or crashes, the browser says so on its own
   * session; the listener gets that as `Inspector.detached`.
   */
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

  /** Evaluates in the page's own world. */
  evaluate(expression: string): Promise<EvaluateResult> {
    return this.evaluateIn(null, expression);
  }

  /**
   * The isolated world in which the extension's selector library is loaded, or null while the
   * content scripts have not run in the current document.
   */
  async selectorWorld(): Promise<number | null> {
    for (const [id, context] of [...this.contexts]) {
      if (!context.isolated) continue;
      const probe = await this.evaluateIn(id, "typeof CLF_DOM === 'object' && CLF_DOM !== null");
      if (probe.ok && probe.value === true) return id;
    }
    return null;
  }

  /** Evaluates in the selector library's world. `extension/chatgpt-dom.js` owns each selector. */
  evaluateWithSelectors(contextId: number, expression: string): Promise<EvaluateResult> {
    return this.evaluateIn(contextId, expression);
  }

  async close(): Promise<void> {
    this.stop();
    await this.connection.send("Target.closeTarget", { targetId: this.targetId });
  }
}
