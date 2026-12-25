import assert from "node:assert/strict";
import { test } from "node:test";
import { installWebLocksPolyfill, PolyfillLockManager } from "./webLocks";

function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const check = () => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error("Timed out waiting for lock state"));
        return;
      }
      setTimeout(check, 5);
    };
    check();
  });
}

function createManager(): PolyfillLockManager {
  return new PolyfillLockManager({ indexedDB: null, retryMs: 5, heartbeatMs: 1_000 });
}

test("installs locks only when the Web Locks API is missing", () => {
  const target: { locks?: unknown } = {};
  assert.equal(installWebLocksPolyfill(target), true);
  assert.equal(
    typeof (target.locks as { request?: unknown }).request,
    "function",
  );
  const installed = target.locks;
  assert.equal(installWebLocksPolyfill(target), false);
  assert.equal(target.locks, installed);
});

test("exclusive requests run one at a time", async () => {
  const locks = createManager();
  const events: string[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const first = locks.request("vault", async () => {
    events.push("first:start");
    await firstGate;
    events.push("first:end");
    return "first";
  });
  await waitFor(() => events.includes("first:start"));

  const second = locks.request("vault", async () => {
    events.push("second:start");
    return "second";
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(events, ["first:start"]);

  releaseFirst();
  assert.equal(await first, "first");
  assert.equal(await second, "second");
  assert.deepEqual(events, ["first:start", "first:end", "second:start"]);
});

test("ifAvailable reports busy without waiting", async () => {
  const locks = createManager();
  let release!: () => void;
  let started = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });

  const holder = locks.request("sync", async () => {
    started = true;
    await gate;
  });
  await waitFor(() => started);

  const exclusive = await locks.request(
    "sync",
    { mode: "exclusive", ifAvailable: true },
    (lock) => lock,
  );
  assert.equal(exclusive, null);
  const shared = await locks.request(
    "sync",
    { mode: "shared", ifAvailable: true },
    (lock) => lock,
  );
  assert.equal(shared, null);

  release();
  await holder;
});

test("shared requests run together and block exclusive requests", async () => {
  const locks = createManager();
  const events: string[] = [];
  let releaseA!: () => void;
  let releaseB!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  const gateB = new Promise<void>((resolve) => {
    releaseB = resolve;
  });

  const first = locks.request("backup", { mode: "shared" }, async () => {
    events.push("a:start");
    await gateA;
    return "a";
  });
  const second = locks.request("backup", { mode: "shared" }, async () => {
    events.push("b:start");
    await gateB;
    return "b";
  });
  await waitFor(() => events.includes("a:start") && events.includes("b:start"));

  const busy = await locks.request(
    "backup",
    { mode: "exclusive", ifAvailable: true },
    (lock) => lock,
  );
  assert.equal(busy, null);

  releaseA();
  releaseB();
  assert.equal(await first, "a");
  assert.equal(await second, "b");
  const exclusive = await locks.request(
    "backup",
    { mode: "exclusive" },
    () => "exclusive",
  );
  assert.equal(exclusive, "exclusive");
});

test("callback errors release the lock and aborted requests reject", async () => {
  const locks = createManager();
  await assert.rejects(
    locks.request("vault", async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.equal(await locks.request("vault", () => "next"), "next");

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    locks.request("vault", { signal: controller.signal }, () => "never"),
    (error) => error instanceof DOMException && error.name === "AbortError",
  );
});
