import { DurableObject } from "cloudflare:workers";

interface Env {
  CHAT_ROOM: DurableObjectNamespace;
  ALLOWED_ORIGIN?: string;
}

const DEFAULT_ALLOWED_ORIGIN = "https://golangreactwebsocket.pages.dev";
const MAX_MESSAGE_CHARS = 500; // longer messages are refused
const MAX_MESSAGES_PER_10S = 20; // per connection, simple flood guard
const MAX_CONNECTIONS = 200; // per room
const HISTORY_SIZE = 100;

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
};

function allowedOrigin(env: Env): string {
  return (env.ALLOWED_ORIGIN ?? DEFAULT_ALLOWED_ORIGIN).trim();
}

function text(body: string, status: number, origin?: string): Response {
  const headers: Record<string, string> = { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" };
  // CORS: only the frontend may read plain HTTP answers from the browser.
  if (origin) {
    headers["Access-Control-Allow-Origin"] = origin;
    headers["Vary"] = "Origin";
  }
  return new Response(body, { status, headers });
}

function reverseString(value: string): string {
  return Array.from(value).reverse().join("");
}

type Meta = { windowStart: number; count: number };

export class ChatRoom extends DurableObject<Env> {
  private history: string[] | null = null;
  private historyUpdate: Promise<void> = Promise.resolve();

  async fetch(request: Request): Promise<Response> {
    if (this.ctx.getWebSockets().length >= MAX_CONNECTIONS) {
      return text("Room is full", 503);
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ windowStart: Date.now(), count: 0 } satisfies Meta);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private async getHistory(): Promise<string[]> {
    if (this.history === null) {
      this.history = (await this.ctx.storage.get<string[]>("history")) ?? [];
    }
    return this.history;
  }

  /** true when this connection sent too many messages in the last 10 seconds */
  private flooding(socket: WebSocket): boolean {
    const now = Date.now();
    const meta = (socket.deserializeAttachment() as Meta | null) ?? { windowStart: now, count: 0 };
    if (now - meta.windowStart > 10_000) {
      meta.windowStart = now;
      meta.count = 0;
    }
    meta.count++;
    socket.serializeAttachment(meta);
    return meta.count > MAX_MESSAGES_PER_10S;
  }

  async webSocketMessage(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    // only text messages are accepted
    if (typeof message !== "string") {
      socket.close(1003, "Text messages only");
      return;
    }
    if (this.flooding(socket)) {
      socket.close(1008, "Too many messages, slow down");
      return;
    }

    if (message === "history") {
      const history = await this.getHistory();
      socket.send(`__history__${JSON.stringify(history)}`);
      return;
    }

    const textMessage = message.trim();
    if (!textMessage) return;
    if (textMessage.length > MAX_MESSAGE_CHARS) {
      socket.send(`Message too long (max ${MAX_MESSAGE_CHARS} characters).`);
      return;
    }

    this.historyUpdate = this.historyUpdate.then(async () => {
      const history = await this.getHistory();
      history.push(textMessage);
      while (history.length > HISTORY_SIZE) history.shift();
      await this.ctx.storage.put("history", history);

      const reversed = reverseString(textMessage);
      for (const currentSocket of this.ctx.getWebSockets()) {
        if (currentSocket.readyState === WebSocket.OPEN) currentSocket.send(reversed);
      }
    });
    await this.historyUpdate;
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string): Promise<void> {
    try {
      socket.close(code, reason);
    } catch {
      // already closed
    }
  }

  async webSocketError(_socket: WebSocket, error: unknown): Promise<void> {
    console.error("WebSocket error", error);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin");
    const allowed = allowedOrigin(env);
    const fromFrontend = origin === allowed;

    // CORS preflight: answer only for the frontend
    if (request.method === "OPTIONS") {
      if (!fromFrontend) return text("Forbidden", 403);
      return new Response(null, {
        status: 204,
        headers: {
          ...SECURITY_HEADERS,
          "Access-Control-Allow-Origin": allowed,
          "Access-Control-Allow-Methods": "GET",
          "Access-Control-Max-Age": "86400",
          Vary: "Origin",
        },
      });
    }

    if (request.method !== "GET") return text("Method not allowed", 405);

    // only one path
    if (url.pathname !== "/ws") return text("Not found", 404);

    // plain GET: a tiny health answer, readable from the browser only by the frontend
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return text("WebSocket server ready", 200, fromFrontend ? allowed : undefined);
    }

    // WebSocket: only the frontend's own pages may connect
    if (!fromFrontend) return text("Forbidden", 403);

    const room = env.CHAT_ROOM.idFromName("global");
    return env.CHAT_ROOM.get(room).fetch(request);
  },
};
