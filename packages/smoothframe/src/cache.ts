import type { Flow } from "./types";
const budget = 32 * 1024 ** 2,
  diskBudget = 96 * 1024 ** 2;
type Metadata = { key: string; bytes: number; used: number };
type Entry = Metadata & { flow: Flow };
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
      const open = indexedDB.open("smoothframe", 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore("fields", { keyPath: "key" });
        open.result.createObjectStore("metadata", { keyPath: "key" });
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
  action: (fields: IDBObjectStore, metadata: IDBObjectStore) => IDBRequest<T>,
) {
  try {
    const db = await database();
    if (!db) return;
    return await new Promise<T | undefined>((resolve) => {
      const tx = db.transaction(["fields", "metadata"], mode);
      const operation = action(
        tx.objectStore("fields"),
        tx.objectStore("metadata"),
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
async function diskEntries() {
  return (
    (await request<Metadata[]>("readonly", (_, metadata) =>
      metadata.getAll(),
    )) ?? []
  );
}
async function pruneDisk(maxBytes: number) {
  const records = (await diskEntries()).sort((a, b) => a.used - b.used);
  let bytes = records.reduce((sum, record) => sum + record.bytes, 0);
  for (const record of records) {
    if (bytes <= maxBytes) break;
    await request("readwrite", (fields, metadata) => {
      metadata.delete(record.key);
      return fields.delete(record.key);
    });
    bytes -= record.bytes;
  }
}
export async function saved(key: string, persistent: boolean) {
  const version = epoch;
  let found = entries.get(key);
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
  return found?.flow;
}
export function cacheEpoch() {
  return epoch;
}
export async function save(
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
  if (!persistent) return;
  writing = writing.then(async () => {
    if (version !== epoch) return;
    await pruneDisk(diskBudget - entry.bytes);
    const put = () =>
      request("readwrite", (fields, metadata) => {
        metadata.put({ key, bytes: entry.bytes, used: entry.used });
        return fields.put(entry);
      });
    if (version !== epoch) return;
    if ((await put()) === undefined && version === epoch) {
      await pruneDisk(
        Math.max(
          0,
          (await diskEntries()).reduce((sum, record) => sum + record.bytes, 0) *
            0.75 -
            entry.bytes,
        ),
      );
      if (version === epoch) await put();
    }
  });
  await writing;
}
export const cache = {
  async clear() {
    epoch++;
    entries.clear();
    memoryBytes = hits = diskHits = misses = 0;
    await writing;
    await request("readwrite", (fields, metadata) => {
      metadata.clear();
      return fields.clear();
    });
  },
  async stats() {
    const records = await diskEntries();
    return {
      hits,
      diskHits,
      misses,
      memoryBytes,
      persistentBytes: records.reduce((sum, entry) => sum + entry.bytes, 0),
      entries: records.length,
    };
  },
  async prune(maxBytes = diskBudget) {
    if (!Number.isFinite(maxBytes) || maxBytes < 0)
      throw new RangeError("Invalid cache limit");
    await writing;
    await pruneDisk(maxBytes);
    for (const item of entries.values()) {
      if (memoryBytes <= maxBytes) break;
      entries.delete(item.key);
      memoryBytes -= item.bytes;
    }
  },
};
