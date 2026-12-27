import { Socket } from "engine.io-client";

// Mirror the WebSocket events used by the existing audio and reconnect logic.
// Engine.IO starts with HTTP polling, then upgrades when the proxy supports it.
export function relaySocket(origin, ticket) {
  const socket = new Socket(origin, {
    path: "/api/interview/voice-stream",
    transports: ["polling", "websocket"],
    withCredentials: true,
  });
  const connection = {
    readyState: WebSocket.CONNECTING,
    send(data) {
      if (connection.readyState === WebSocket.OPEN) socket.send(data);
    },
    close() {
      connection.readyState = WebSocket.CLOSING;
      socket.close();
    },
  };
  socket.on("open", () => socket.send(ticket));
  socket.on("message", data => {
    if (connection.readyState === WebSocket.CONNECTING && data === "ready") {
      connection.readyState = WebSocket.OPEN;
      connection.onopen?.();
    } else if (connection.readyState === WebSocket.OPEN) {
      connection.onmessage?.({ data: typeof data === "string" ? data : new Blob([data]) });
    }
  });
  socket.on("error", () => connection.onerror?.(new Error("Voice relay unavailable")));
  socket.on("close", () => {
    connection.readyState = WebSocket.CLOSED;
    connection.onclose?.();
  });
  return connection;
}
