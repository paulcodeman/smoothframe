import type { Flow } from "./types";
const budget = 32 * 1024 ** 2,
  diskBudget = 96 * 1024 ** 2;
type Metadata = { key: string; bytes: number; used: number };
type Entry = Metadata & { flow: Flow };
type Totals = { bytes: number; count: number };
const entries = new Map<string, Entry>();
let memoryBytes = 0,
  hits = 0,
  diskHits = 0,
  misses = 0,
  epoch = 0;
let connection: Promise<IDBDatabase | undefined> | undefined;
function database() {
  return (connection ??= new Promise((resolve) => {
    try {
      const open = indexedDB.open("smoothframe", 2);
      open.onupgradeneeded = ({ oldVersion }) => {
        const db = open.result;
        if (!oldVersion) {
          db.createObjectStore("fields", { keyPath: "key" });
          db.createObjectStore("metadata", { keyPath: "key" });
        }
        const metadata = open.transaction!.objectStore("metadata");
        metadata.createIndex("used", "used");
        const totals = db.createObjectStore("totals");
        const state = { bytes: 0, count: 0 };
        const scan = metadata.openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor) {
            totals.put(state, "disk");
            return;
          }
          state.bytes += (cursor.value as Metadata).bytes;
          state.count++;
          cursor.continue();
        };
      };
      open.onsuccess = () => {
        open.result.onversionchange = () => {
          open.result.close();
          connection = undefined;
        };
        resolve(open.result);
      };
      open.onerror = open.onblocked = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  }));
}
async function request<T>(
  mode: IDBTransactionMode,
  action: (
    fields: IDBObjectStore,
    metadata: IDBObjectStore,
    totals: IDBObjectStore,
  ) => IDBRequest<T>,
) {
  try {
    const db = await database();
    if (!db) return;
    return await new Promise<T | undefined>((resolve) => {
      const tx = db.transaction(["fields", "metadata", "totals"], mode);
      const operation = action(
        tx.objectStore("fields"),
        tx.objectStore("metadata"),
        tx.objectStore("totals"),
      );
      tx.oncomplete = () => resolve(operation.result);
      tx.onerror = tx.onabort = () => resolve(undefined);
    });
  } catch {
    return undefined;
  }
}
function remember(entry: Entry, limit = budget) {
  const prior = entries.get(entry.key);
  if (prior) memoryBytes -= prior.bytes;
  entries.delete(entry.key);
  entries.set(entry.key, entry);
  memoryBytes += entry.bytes;
  while (memoryBytes > limit) {
    const oldest = entries.values().next().value!;
    entries.delete(oldest.key);
    memoryBytes -= oldest.bytes;
  }
}
let writing = Promise.resolve();
async function diskStats() {
  return (
    (await request<Totals>("readonly", (_, __, totals) =>
      totals.get("disk"),
    )) ?? { bytes: 0, count: 0 }
  );
}
function writeDisk(maxBytes: number, entry?: Entry) {
  return request<Totals>("readwrite", (fields, metadata, totals) => {
    const readTotals = totals.get("disk") as IDBRequest<Totals>;
    readTotals.onsuccess = () => {
      const state = readTotals.result ?? { bytes: 0, count: 0 };
      const put = () => {
        if (entry) {
          fields.put(entry);
          metadata.put({
            key: entry.key,
            used: entry.used,
            bytes: entry.bytes,
          });
          state.bytes += entry.bytes;
          state.count++;
        }
        totals.put(state, "disk");
      };
      const prune = () => {
        const limit = maxBytes - (entry?.bytes ?? 0);
        if (state.bytes <= limit) {
          put();
          return;
        }
        const scan = metadata.index("used").openCursor();
        scan.onsuccess = () => {
          const cursor = scan.result;
          if (!cursor || state.bytes <= limit) {
            put();
            return;
          }
          const record = cursor.value as Metadata;
          fields.delete(record.key);
          cursor.delete();
          state.bytes -= record.bytes;
          state.count--;
          cursor.continue();
        };
      };
      if (!entry) {
        prune();
        return;
      }
      const previous = metadata.get(entry.key);
      previous.onsuccess = () => {
        if (previous.result) {
          state.bytes -= (previous.result as Metadata).bytes;
          state.count--;
          metadata.delete(entry.key);
        }
        prune();
      };
    };
    return readTotals;
  });
}
export async function saved(key: string, persistent: boolean) {
  const version = epoch;
  let found = entries.get(key);
  const source: "memory" | "indexeddb" = found ? "memory" : "indexeddb";
  if (!found && persistent) {
    found = await request<Entry | undefined>("readonly", (store) =>
      store.get(key),
    );
    if (found && version === epoch) {
      diskHits++;
      const touched = { key, bytes: found.bytes, used: Date.now() };
      writing = writing.then(async () => {
        if (version === epoch)
          await request("readwrite", (fields, metadata) => {
            const lookup = fields.getKey(key);
            lookup.onsuccess = () => {
              if (lookup.result !== undefined) metadata.put(touched);
            };
            return lookup;
          });
      });
    }
  }
  if (version !== epoch) return;
  if (found) {
    hits++;
    remember(found);
  } else misses++;
  return found && { flow: found.flow, source };
}
export function cacheEpoch() {
  return epoch;
}
export function save(
  key: string,
  flow: Flow,
  persistent: boolean,
  version: number,
) {
  if (version !== epoch) return;
  const entry = {
    key,
    flow,
    bytes: flow.forward.vectors.byteLength + flow.backward.vectors.byteLength,
    used: Date.now(),
  };
  remember(entry);
  if (!persistent || entry.bytes > diskBudget) return;
  writing = writing.then(async () => {
    if (version !== epoch) return;
    if (
      (await writeDisk(diskBudget, entry)) === undefined &&
      version === epoch
    ) {
      const { bytes } = await diskStats();
      if (version === epoch)
        await writeDisk(Math.max(entry.bytes, bytes * 0.75), entry);
    }
  });
}
export const cache = {
  async clear() {
    epoch++;
    entries.clear();
    memoryBytes = hits = diskHits = misses = 0;
    writing = writing.then(async () => {
      await request("readwrite", (fields, metadata, totals) => {
        metadata.clear();
        totals.put({ bytes: 0, count: 0 }, "disk");
        return fields.clear();
      });
    });
    await writing;
  },
  async stats() {
    const { bytes, count } = await diskStats();
    return {
      hits,
      diskHits,
      misses,
      memoryBytes,
      persistentBytes: bytes,
      entries: count,
    };
  },
  async prune(maxBytes = diskBudget) {
    if (!Number.isFinite(maxBytes) || maxBytes < 0)
      throw new RangeError("Invalid cache limit");
    writing = writing.then(async () => {
      await writeDisk(maxBytes);
    });
    await writing;
    for (const item of entries.values()) {
      if (memoryBytes <= maxBytes) break;
      entries.delete(item.key);
      memoryBytes -= item.bytes;
    }
  },
};
