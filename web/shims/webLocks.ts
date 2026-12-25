import { createRandomUuid } from "./randomUuid";

type LockMode = "exclusive" | "shared";

type LockOptions = {
  mode?: LockMode;
  ifAvailable?: boolean;
  signal?: AbortSignal;
};

type LockInfo = {
  name: string;
  mode: LockMode;
};

type LockCallback<T> = (lock: LockInfo | null) => T | Promise<T>;

type PolyfillLockManagerOptions = {
  indexedDB?: IDBFactory | null;
  leaseMs?: number;
  heartbeatMs?: number;
  retryMs?: number;
};

type LockBackend = {
  tryAcquire(name: string, mode: LockMode, owner: string): Promise<boolean>;
  refresh(name: string, owner: string): Promise<boolean>;
  release(name: string, owner: string): Promise<void>;
};

type HolderRecord = {
  owner: string;
  mode: LockMode;
  expiresAt: number;
};

type LockRecord = {
  name: string;
  holders: HolderRecord[];
};

const DB_NAME = "netcatty-web-locks";
const STORE_NAME = "locks";
const DB_VERSION = 1;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createMemoryLockBackend(): LockBackend {
  const holdersByName = new Map<string, Array<{ owner: string; mode: LockMode }>>();

  return {
    async tryAcquire(name, mode, owner) {
      const holders = holdersByName.get(name) ?? [];
      const canAcquire = mode === "exclusive"
        ? holders.length === 0
        : holders.every((holder) => holder.mode === "shared");
      if (!canAcquire) return false;
      holders.push({ owner, mode });
      holdersByName.set(name, holders);
      return true;
    },

    async refresh(name, owner) {
      return (holdersByName.get(name) ?? []).some((holder) => holder.owner === owner);
    },

    async release(name, owner) {
      const holders = holdersByName.get(name);
      if (!holders) return;
      const remaining = holders.filter((holder) => holder.owner !== owner);
      if (remaining.length === 0) {
        holdersByName.delete(name);
      } else {
        holdersByName.set(name, remaining);
      }
    },
  };
}

function createIndexedDbLockBackend(indexedDb: IDBFactory, leaseMs: number): LockBackend {
  let databasePromise: Promise<IDBDatabase> | null = null;

  const openDatabase = (): Promise<IDBDatabase> => {
    if (!databasePromise) {
      databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDb.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) {
            database.createObjectStore(STORE_NAME, { keyPath: "name" });
          }
        };
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => {
            database.close();
            databasePromise = null;
          };
          resolve(database);
        };
        request.onerror = () => {
          reject(request.error ?? new Error("Could not open the Web Locks database"));
        };
        request.onblocked = () => {
          reject(new Error("The Web Locks database is blocked by another tab"));
        };
      });
      databasePromise.catch(() => {
        databasePromise = null;
      });
    }
    return databasePromise;
  };

  const tryAcquire = async (name: string, mode: LockMode, owner: string): Promise<boolean> => {
    const database = await openDatabase();
    return new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(name) as IDBRequest<LockRecord | undefined>;
      let acquired = false;

      request.onsuccess = () => {
        const now = Date.now();
        const current = request.result;
        const holders = (current?.holders ?? []).filter(
          (holder) => holder.expiresAt > now && holder.owner !== owner,
        );
        const canAcquire = mode === "exclusive"
          ? holders.length === 0
          : holders.every((holder) => holder.mode === "shared");
        if (!canAcquire) return;
        const nextHolders: HolderRecord[] = [
          ...holders,
          { owner, mode, expiresAt: now + leaseMs },
        ];
        store.put({ name, holders: nextHolders });
        acquired = true;
      };

      transaction.oncomplete = () => resolve(acquired);
      transaction.onerror = () => reject(transaction.error ?? new Error("Web Locks transaction failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("Web Locks transaction aborted"));
    });
  };

  const refresh = async (name: string, owner: string): Promise<boolean> => {
    const database = await openDatabase();
    return new Promise<boolean>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(name) as IDBRequest<LockRecord | undefined>;
      let refreshed = false;

      request.onsuccess = () => {
        const current = request.result;
        if (!current || !current.holders.some((holder) => holder.owner === owner)) return;
        const now = Date.now();
        const holders = current.holders
          .filter((holder) => holder.owner === owner || holder.expiresAt > now)
          .map((holder) => holder.owner === owner ? { ...holder, expiresAt: now + leaseMs } : holder);
        store.put({ name, holders });
        refreshed = true;
      };

      transaction.oncomplete = () => resolve(refreshed);
      transaction.onerror = () => reject(transaction.error ?? new Error("Web Locks transaction failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("Web Locks transaction aborted"));
    });
  };

  const release = async (name: string, owner: string): Promise<void> => {
    const database = await openDatabase();
    return new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(name) as IDBRequest<LockRecord | undefined>;

      request.onsuccess = () => {
        const current = request.result;
        if (!current) return;
        const holders = current.holders.filter((holder) => holder.owner !== owner);
        if (holders.length === current.holders.length) return;
        if (holders.length === 0) {
          store.delete(name);
        } else {
          store.put({ name, holders });
        }
      };

      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Web Locks transaction failed"));
      transaction.onabort = () => reject(transaction.error ?? new Error("Web Locks transaction aborted"));
    });
  };

  return { tryAcquire, refresh, release };
}

/**
 * Minimal Web Locks implementation for insecure HTTP LAN access, where
 * `navigator.locks` is not exposed. Cross-window coordination uses short-lived
 * IndexedDB leases; a single window falls back to an in-memory queue.
 */
export class PolyfillLockManager {
  private readonly memoryBackend: LockBackend;
  private readonly databaseBackend: LockBackend | null;
  private useMemoryBackend: boolean;
  private readonly heartbeatMs: number;
  private readonly retryMs: number;

  constructor(options: PolyfillLockManagerOptions = {}) {
    const providedIndexedDb = options.indexedDB;
    const indexedDb = providedIndexedDb !== undefined
      ? providedIndexedDb
      : typeof globalThis.indexedDB === "undefined"
        ? null
        : globalThis.indexedDB;
    this.heartbeatMs = options.heartbeatMs ?? 10_000;
    this.retryMs = options.retryMs ?? 25;
    this.memoryBackend = createMemoryLockBackend();
    this.databaseBackend = indexedDb
      ? createIndexedDbLockBackend(indexedDb, options.leaseMs ?? 90_000)
      : null;
    this.useMemoryBackend = !this.databaseBackend;
  }

  request<T>(name: string, callback: LockCallback<T>): Promise<T>;
  request<T>(name: string, options: LockOptions, callback: LockCallback<T>): Promise<T>;
  async request<T>(
    name: string,
    optionsOrCallback: LockOptions | LockCallback<T>,
    maybeCallback?: LockCallback<T>,
  ): Promise<T> {
    const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
    const callback = typeof optionsOrCallback === "function"
      ? optionsOrCallback
      : maybeCallback;
    if (typeof callback !== "function") {
      throw new TypeError("A lock callback is required");
    }

    const mode: LockMode = options.mode === "shared" ? "shared" : "exclusive";
    const ifAvailable = options.ifAvailable === true;
    const signal = options.signal;
    const throwIfAborted = () => {
      if (signal?.aborted) {
        throw new DOMException("The lock request was aborted", "AbortError");
      }
    };
    throwIfAborted();

    const owner = createRandomUuid();
    let acquiredBackend: LockBackend | null = null;
    const backend = () => this.useMemoryBackend
      ? this.memoryBackend
      : (this.databaseBackend ?? this.memoryBackend);

    for (;;) {
      throwIfAborted();
      const currentBackend = backend();
      let acquired: boolean;
      try {
        acquired = await currentBackend.tryAcquire(name, mode, owner);
      } catch (error) {
        if (currentBackend !== this.memoryBackend) {
          this.useMemoryBackend = true;
          continue;
        }
        throw error;
      }
      if (acquired) {
        acquiredBackend = currentBackend;
        break;
      }
      if (ifAvailable) {
        return await callback(null);
      }
      await delay(this.retryMs);
    }

    const heldBackend = acquiredBackend;
    const heartbeat = () => {
      void heldBackend.refresh(name, owner).catch(() => {});
    };
    const interval = setInterval(heartbeat, this.heartbeatMs);
    let visibilityListener: (() => void) | null = null;
    if (typeof document !== "undefined") {
      visibilityListener = () => {
        if (document.visibilityState === "visible") heartbeat();
      };
      document.addEventListener("visibilitychange", visibilityListener);
    }

    try {
      return await callback({ name, mode });
    } finally {
      clearInterval(interval);
      if (visibilityListener) {
        document.removeEventListener("visibilitychange", visibilityListener);
      }
      try {
        await heldBackend.release(name, owner);
      } catch {
        // The lease expires on its own if the in-page cleanup path fails.
      }
    }
  }
}

export function installWebLocksPolyfill(navigatorObject?: { locks?: unknown }): boolean {
  const target = navigatorObject ?? (typeof navigator === "undefined" ? undefined : navigator);
  if (!target) return false;

  let existing: unknown;
  try {
    existing = target.locks;
  } catch {
    existing = undefined;
  }
  if (existing && typeof (existing as { request?: unknown }).request === "function") {
    return false;
  }

  const manager = new PolyfillLockManager();
  try {
    Object.defineProperty(target, "locks", {
      value: manager,
      configurable: true,
      writable: true,
    });
    return target.locks === manager;
  } catch {
    // Fall through to the prototype for host objects that reject own fields.
  }

  try {
    const prototype = Object.getPrototypeOf(target) as object | null;
    if (!prototype) return false;
    Object.defineProperty(prototype, "locks", {
      value: manager,
      configurable: true,
      writable: true,
    });
    return target.locks === manager;
  } catch {
    return false;
  }
}

installWebLocksPolyfill();
