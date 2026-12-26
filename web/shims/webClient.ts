/* eslint-disable @typescript-eslint/no-explicit-any */
import { encodeValue, decodeValue } from "../../electron/web/protocol.cjs";

export interface WebSocketLike {
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (event: any) => void): void;
}

export interface WebClient {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, listener: (event: any, ...args: any[]) => void): () => void;
  once(channel: string, listener: (event: any, ...args: any[]) => void): () => void;
  removeListener(channel: string, listener: (event: any, ...args: any[]) => void): void;
  postMessage(channel: string, message: unknown): void;
  close(): void;
}

export interface WebClientOptions {
  reconnect?: boolean;
  createSocket?: () => WebSocketLike;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  reconnectGraceMs?: number;
}

type ChannelListener = (event: any, ...args: any[]) => void;

interface ListenerEntry {
  listener: ChannelListener;
  wrapper: ChannelListener;
}

interface VirtualPort {
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  postMessage(data: unknown): void;
  close(): void;
}

const CLOSED_MESSAGE = "Netcatty web connection closed";
const WEBSOCKET_OPEN = 1;

function createRemoteError(error: unknown): Error {
  const info =
    error !== null && typeof error === "object"
      ? (error as { name?: unknown; message?: unknown; stack?: unknown })
      : { message: error };
  const message =
    typeof info.message === "string"
      ? info.message
      : info.message === undefined
        ? "Unknown error"
        : String(info.message);
  const err = new Error(message);
  if (typeof info.name === "string") err.name = info.name;
  if (typeof info.stack === "string") err.stack = info.stack;
  return err;
}

export function createWebClient(
  initialSocket: WebSocketLike,
  options: WebClientOptions = {},
): WebClient {
  const createSocket = options.createSocket;
  const reconnectEnabled =
    options.reconnect === true && typeof createSocket === "function";
  const reconnectDelayMs = Math.max(0, options.reconnectDelayMs ?? 500);
  const maxReconnectDelayMs = Math.max(
    reconnectDelayMs,
    options.maxReconnectDelayMs ?? 10_000,
  );
  const reconnectGraceMs = Math.max(
    0,
    options.reconnectGraceMs ?? 5 * 60 * 1000,
  );
  let socket: WebSocketLike = initialSocket;
  let nextId = 0;
  let open =
    (initialSocket as { readyState?: unknown }).readyState === WEBSOCKET_OPEN;
  let closed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  const queue: string[] = [];
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const listeners = new Map<string, Set<ListenerEntry>>();
  const ports = new Map<string, VirtualPort>();

  function sendFrame(frame: unknown): void {
    if (closed) return;
    const data = JSON.stringify(frame);
    if (open) {
      try {
        socket.send(data);
      } catch (error) {
        console.error("[WebClient] send failed:", error);
        queue.push(data);
        handleConnectionLost();
      }
    } else {
      queue.push(data);
    }
  }

  function flushQueue(): void {
    open = true;
    while (queue.length > 0 && !closed) {
      const data = queue[0];
      try {
        socket.send(data);
      } catch (error) {
        console.error("[WebClient] send failed:", error);
        open = false;
        handleConnectionLost();
        return;
      }
      queue.shift();
    }
  }

  function rejectPending(): void {
    for (const entry of pending.values()) {
      entry.reject(new Error(CLOSED_MESSAGE));
    }
    pending.clear();
    queue.length = 0;
  }

  function clearTimers(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (graceTimer !== null) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
  }

  function failConnection(): void {
    if (closed) return;
    closed = true;
    open = false;
    clearTimers();
    ports.clear();
    rejectPending();
    try {
      socket.close();
    } catch {
      // ignore
    }
  }

  function scheduleReconnect(): void {
    if (!reconnectEnabled || !createSocket || closed || reconnectTimer !== null) {
      return;
    }
    const delay = Math.min(
      maxReconnectDelayMs,
      reconnectDelayMs * 2 ** reconnectAttempt,
    );
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (closed || open || !reconnectEnabled || !createSocket) return;
      let nextSocket: WebSocketLike;
      try {
        nextSocket = createSocket();
      } catch (error) {
        console.error("[WebClient] reconnect failed:", error);
        scheduleReconnect();
        return;
      }
      socket = nextSocket;
      attachSocket(nextSocket);
      if (
        (nextSocket as { readyState?: unknown }).readyState === WEBSOCKET_OPEN
      ) {
        handleSocketOpen(nextSocket);
      }
    }, delay);
  }

  function handleConnectionLost(): void {
    if (closed) return;
    open = false;
    if (!reconnectEnabled) {
      closed = true;
      clearTimers();
      ports.clear();
      rejectPending();
      return;
    }
    if (graceTimer === null) {
      if (reconnectGraceMs === 0) {
        failConnection();
        return;
      }
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (!closed && !open) {
          failConnection();
        }
      }, reconnectGraceMs);
    }
    scheduleReconnect();
  }

  function removeEntry(channel: string, entry: ListenerEntry): void {
    const set = listeners.get(channel);
    if (!set) return;
    set.delete(entry);
    if (set.size === 0) listeners.delete(channel);
  }

  function addListener(
    channel: string,
    listener: ChannelListener,
    once: boolean,
  ): () => void {
    const entry: ListenerEntry = { listener, wrapper: listener };
    if (once) {
      entry.wrapper = (event: any, ...args: any[]) => {
        removeEntry(channel, entry);
        listener(event, ...args);
      };
    }
    let set = listeners.get(channel);
    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }
    set.add(entry);
    return () => {
      removeEntry(channel, entry);
    };
  }

  function dispatch(channel: string, event: any, args: any[]): void {
    const set = listeners.get(channel);
    if (!set) return;
    for (const entry of Array.from(set)) {
      try {
        entry.wrapper(event, ...args);
      } catch (error) {
        console.error("[WebClient] listener failed:", error);
      }
    }
  }

  function handleFrame(frame: any): void {
    switch (frame.type) {
      case "rpc-reply": {
        const entry = pending.get(frame.id);
        if (!entry) return;
        pending.delete(frame.id);
        if (frame.ok) {
          entry.resolve(decodeValue(frame.result));
        } else {
          entry.reject(createRemoteError(frame.error));
        }
        break;
      }
      case "event": {
        const decoded = decodeValue(frame.args);
        const args = Array.isArray(decoded)
          ? decoded
          : decoded === undefined
            ? []
            : [decoded];
        dispatch(
          frame.channel,
          { sender: { id: "web" } },
          args,
        );
        break;
      }
      case "port-open": {
        const portId = String(frame.portId);
        const message = decodeValue(frame.message);
        const virtualPort: VirtualPort = {
          onmessage: null,
          onclose: null,
          postMessage(data: unknown) {
            sendFrame({
              type: "port-message",
              portId,
              data: encodeValue(data),
            });
          },
          close() {
            if (ports.get(portId) === virtualPort) {
              ports.delete(portId);
              virtualPort.onclose?.({ type: "close" });
            }
            sendFrame({ type: "port-close", portId });
          },
        };
        ports.set(portId, virtualPort);
        dispatch(
          frame.channel,
          { ports: [virtualPort], sender: { id: "web" } },
          [message],
        );
        break;
      }
      case "port-message": {
        const port = ports.get(String(frame.portId));
        if (port && port.onmessage) {
          port.onmessage({ data: decodeValue(frame.data) });
        }
        break;
      }
      case "port-close": {
        const portId = String(frame.portId);
        const port = ports.get(portId);
        if (port) {
          ports.delete(portId);
          port.onclose?.({ type: "close" });
        }
        break;
      }
      default:
        break;
    }
  }

  function handleSocketOpen(target: WebSocketLike): void {
    if (target !== socket || closed) return;
    reconnectAttempt = 0;
    clearTimers();
    flushQueue();
  }

  function handleMessage(event: any): void {
    const raw = event?.data;
    let frame: any;
    try {
      frame = typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    if (!frame || typeof frame !== "object") return;
    try {
      handleFrame(frame);
    } catch (error) {
      console.error("[WebClient] failed to handle frame:", error);
    }
  }

  function attachSocket(target: WebSocketLike): void {
    const isCurrent = () => target === socket && !closed;
    target.addEventListener("open", () => {
      if (isCurrent()) handleSocketOpen(target);
    });
    target.addEventListener("message", (event: any) => {
      if (isCurrent()) handleMessage(event);
    });
    target.addEventListener("close", () => {
      if (isCurrent()) handleConnectionLost();
    });
  }

  attachSocket(initialSocket);

  return {
    invoke(channel: string, ...args: unknown[]): Promise<unknown> {
      if (closed) return Promise.reject(new Error(CLOSED_MESSAGE));
      const id = ++nextId;
      return new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        sendFrame({
          type: "rpc",
          id,
          channel,
          args: encodeValue(args),
        });
      });
    },
    send(channel: string, ...args: unknown[]): void {
      sendFrame({ type: "send", channel, args: encodeValue(args) });
    },
    on(channel: string, listener: ChannelListener): () => void {
      return addListener(channel, listener, false);
    },
    once(channel: string, listener: ChannelListener): () => void {
      return addListener(channel, listener, true);
    },
    removeListener(channel: string, listener: ChannelListener): void {
      const set = listeners.get(channel);
      if (!set) return;
      for (const entry of Array.from(set)) {
        if (entry.listener === listener) removeEntry(channel, entry);
      }
    },
    postMessage(channel: string, message: unknown): void {
      sendFrame({ type: "send", channel, args: encodeValue([message]) });
    },
    close(): void {
      failConnection();
    },
  };
}
