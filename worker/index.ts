interface Env {
  CHAT_ROOM: DurableObjectNamespace;
  ALLOWED_ORIGIN?: string;
}
import { DurableObject } from "cloudflare:workers";
const DEFAULT_ALLOWED_ORIGIN = "https://golangreactwebsocket.pages.dev";

function reverseString(value: string): string {
  return Array.from(value).reverse().join("");
}

export class ChatRoom extends DurableObject<Env> {
  private history: string[] | null = null;
  private historyUpdate: Promise<void> = Promise.resolve();

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") {
      return new Response("WebSocket server ready", { status: 200 });
    }

    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  private async getHistory(): Promise<string[]> {
    if (this.history === null) {
      this.history =
        (await this.ctx.storage.get<string[]>("history")) ?? [];
    }
    return this.history;
  }

  async webSocketMessage(
    socket: WebSocket,
    message: string | ArrayBuffer
  ): Promise<void> {
    const text =
      typeof message === "string"
        ? message
        : new TextDecoder().decode(message);

    if (text === "history") {
      const history = await this.getHistory();
      socket.send(`__history__${JSON.stringify(history)}`);
      return;
    }

    this.historyUpdate = this.historyUpdate.then(async () => {
      const history = await this.getHistory();
      history.push(text);
      if (history.length > 100) {
        history.shift();
      }
      await this.ctx.storage.put("history", history);

      const reversed = reverseString(text);
      for (const currentSocket of this.ctx.getWebSockets()) {
        if (currentSocket.readyState === WebSocket.OPEN) {
          currentSocket.send(reversed);
        }
      }
    });
    await this.historyUpdate;
  }

  async webSocketClose(): Promise<void> {}

  async webSocketError(socket: WebSocket, error: unknown): Promise<void> {
    console.error("WebSocket error", error);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (
      request.headers.get("Upgrade") === "websocket" &&
      request.headers.get("Origin") !==
        (env.ALLOWED_ORIGIN ?? DEFAULT_ALLOWED_ORIGIN)
    ) {
      return new Response("Forbidden", { status: 403 });
    }

    const room = env.CHAT_ROOM.idFromName("global");
    return env.CHAT_ROOM.get(room).fetch(request);
  },
};
