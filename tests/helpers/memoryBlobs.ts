/** In-memory stand-in for server/mock-blobs.ts's getStore, with real etags (unlike the dev
 * mock's constant 'mock-etag'), so compare-and-swap and onlyIfNew behave like Netlify Blobs.
 * Use with:
 *   vi.mock('../server/mock-blobs', async () => (await import('./helpers/memoryBlobs')).blobsModule);
 */
type Entry = { value: unknown; etag: string };

const stores = new Map<string, Map<string, Entry>>();
let etagCounter = 0;
/** Store name -> how many more conditional writes should lose the race (as if someone else had
 * written in between). */
const forcedConflicts = new Map<string, number>();

function storeFor(name: string): Map<string, Entry> {
  let store = stores.get(name);
  if (!store) {
    store = new Map();
    stores.set(name, store);
  }
  return store;
}

interface WriteOptions {
  onlyIfNew?: boolean;
  onlyIfMatch?: string;
}

export function getStore(nameOrOptions: string | { name: string }) {
  const name = typeof nameOrOptions === 'string' ? nameOrOptions : nameOrOptions.name;
  const store = storeFor(name);
  const write = (key: string, value: unknown, options?: WriteOptions) => {
    const existing = store.get(key);
    const conflicts = forcedConflicts.get(name) ?? 0;
    if ((options?.onlyIfNew || options?.onlyIfMatch) && conflicts > 0) {
      forcedConflicts.set(name, conflicts - 1);
      return { modified: false };
    }
    if (options?.onlyIfNew && existing) return { modified: false };
    if (options?.onlyIfMatch && existing?.etag !== options.onlyIfMatch) return { modified: false };
    store.set(key, { value: structuredClone(value), etag: `e${++etagCounter}` });
    return { modified: true };
  };
  return {
    get: async (key: string, _options?: unknown) => {
      const entry = store.get(key);
      return entry ? structuredClone(entry.value) : null;
    },
    getWithMetadata: async (key: string, _options?: unknown) => {
      const entry = store.get(key);
      return entry ? { data: structuredClone(entry.value), etag: entry.etag } : null;
    },
    set: async (key: string, value: unknown, options?: WriteOptions) => write(key, value, options),
    setJSON: async (key: string, value: unknown, options?: WriteOptions) => write(key, value, options),
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async (options?: { prefix?: string }) => ({
      blobs: [...store.keys()].filter((key) => !options?.prefix || key.startsWith(options.prefix)).map((key) => ({ key })),
    }),
  };
}

/** Empties every store between tests. */
export function resetBlobs(): void {
  stores.clear();
  forcedConflicts.clear();
}

/** Makes the next `count` conditional writes (onlyIfMatch / onlyIfNew) to a store fail. */
export function forceConflicts(storeName: string, count: number): void {
  forcedConflicts.set(storeName, count);
}

/** Direct read of a stored value, for assertions. */
export function peek(storeName: string, key: string): any {
  const entry = stores.get(storeName)?.get(key);
  return entry ? structuredClone(entry.value) : undefined;
}

/** Direct write, for test setup. */
export function seed(storeName: string, key: string, value: unknown): void {
  storeFor(storeName).set(key, { value: structuredClone(value), etag: `e${++etagCounter}` });
}

export const blobsModule = { getStore };
