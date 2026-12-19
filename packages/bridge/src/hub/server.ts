import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { MAX_FRAME_BYTES } from "@helm/shared";
import { type WebSocket, WebSocketServer } from "ws";
import { log } from "../log.ts";

export interface ServerHandlers {
  /** plain HTTP requests (the /health endpoint) */
  request(req: IncomingMessage, res: ServerResponse): void;
  /** decide on an upgrade: return the accept callback, or reject the socket and return null */
  upgrade(req: IncomingMessage, socket: Duplex): ((ws: WebSocket) => void) | null;
}

export interface Listening {
  close(): Promise<void>;
}

/** Answer a refused upgrade with a plain HTTP status and drop the socket. */
export function refuse(socket: Duplex, status: 400 | 403, why: string): null {
  log.warn(`rejected connection: ${why}`);
  socket.write(`HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : "Bad Request"}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
  return null;
}

/**
 * Listen for HTTP + WebSocket upgrades on host:port. Rejects (with the listen error, e.g. EADDRINUSE)
 * without leaving a half-open server behind.
 */
export function listen(host: string, port: number, handlers: ServerHandlers): Promise<Listening> {
  const server: Server = createServer((req, res) => handlers.request(req, res));
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME_BYTES });
  server.on("upgrade", (req, socket, head) => {
    const accept = handlers.upgrade(req, socket);
    if (accept) wss.handleUpgrade(req, socket, head, accept);
  });
  const close = async () => {
    for (const c of wss.clients) c.terminate();
    wss.close();
    await new Promise<void>((r) => {
      server.close(() => r());
      server.closeAllConnections();
    });
  };
  return new Promise((resolve, reject) => {
    const onError = (e: Error) => {
      wss.close();
      server.close();
      reject(e);
    };
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      server.on("error", (e) => log.error("server error", { error: String(e) }));
      resolve({ close });
    });
  });
}
