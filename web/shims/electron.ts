/* eslint-disable @typescript-eslint/no-explicit-any */
import { createWebClient, type WebClient } from "./webClient";

const processShim: {
  platform: "linux";
  env: { NETCATTY_WEB: "1" };
  isMainFrame: true;
  versions: Record<string, string>;
} = {
  platform: "linux",
  env: { NETCATTY_WEB: "1" },
  isMainFrame: true,
  versions: {},
};

export const process = processShim;

(globalThis as any).process ??= processShim;
(globalThis as any).__NETCATTY_WEB__ = true;

function createClientId(): string {
  const bytes = new Uint8Array(16);
  const cryptoObject = (globalThis as {
    crypto?: { getRandomValues?: (array: Uint8Array) => Uint8Array };
  }).crypto;
  if (
    cryptoObject &&
    typeof cryptoObject.getRandomValues === "function"
  ) {
    cryptoObject.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

const clientId = createClientId();
const wsUrl =
  (location.protocol === "https:" ? "wss:" : "ws:") +
  "//" +
  location.host +
  "/ws?clientId=" +
  encodeURIComponent(clientId);

const webClient: WebClient = ((globalThis as any).__NETCATTY_WEB_CLIENT__ ??=
  createWebClient(new WebSocket(wsUrl), {
    reconnect: true,
    createSocket: () => new WebSocket(wsUrl),
  }));

export const ipcRenderer = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    if (channel === "netcatty:settings:open") {
      location.hash = "#/settings";
      return Promise.resolve(true);
    }
    if (channel === "netcatty:settings:close") {
      location.hash = "";
      return Promise.resolve(true);
    }
    return webClient.invoke(channel, ...args);
  },
  send(channel: string, ...args: unknown[]): void {
    webClient.send(channel, ...args);
  },
  on(
    channel: string,
    listener: (event: any, ...args: any[]) => void,
  ): () => void {
    return webClient.on(channel, listener);
  },
  once(
    channel: string,
    listener: (event: any, ...args: any[]) => void,
  ): () => void {
    return webClient.once(channel, listener);
  },
  removeListener(
    channel: string,
    listener: (event: any, ...args: any[]) => void,
  ): void {
    webClient.removeListener(channel, listener);
  },
  off(
    channel: string,
    listener: (event: any, ...args: any[]) => void,
  ): void {
    webClient.removeListener(channel, listener);
  },
  postMessage(channel: string, message: unknown): void {
    webClient.send(channel, message);
  },
};

export const contextBridge = {
  exposeInMainWorld(key: string, api: unknown): void {
    (globalThis as any)[key] = api;
  },
};

export const webUtils = {
  getPathForFile(_file: unknown): string {
    return "";
  },
};
