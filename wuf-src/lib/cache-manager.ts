/**
 * Clean-Room CacheManager (M01)
 *
 * Implements a dual-layer cache architecture:
 * - L1: Memory LRU cache (fastest lookup, default capacity: 500 items).
 * - L2: IndexedDB persistent cache (retains translations across sessions).
 * - Key computation: SHA-256 of a JSON tuple.
 * - Supports TTL expiration (default 7 days) and graceful fallback if IndexedDB is unavailable.
 */

export interface CacheEntry {
  key: string;
  sourceText: string;
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  engine: string;
  model: string;
  createdAt: number;
  lastAccessedAt: number;
  ttlMs: number;
}

export interface CacheLookupParams {
  text: string;
  sourceLang?: string;
  targetLang: string;
  engine: string;
  model?: string;
}

export interface CacheStoreParams extends CacheLookupParams {
  translatedText: string;
  ttlMs?: number;
}

export interface CacheStats {
  hits: number;
  misses: number;
  memorySize: number;
}

export const DEFAULT_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
export const DEFAULT_L1_CAPACITY = 500;
const DB_NAME = 'wuf_cache_db';
const DB_VERSION = 1;
const STORE_NAME = 'translations';

function memoryKey(params: CacheLookupParams): string {
  const sourceLang = (params.sourceLang || 'auto').trim().toLowerCase();
  const targetLang = (params.targetLang || 'zh-TW').trim().toLowerCase();
  const engine = (params.engine || '').trim().toLowerCase();
  const model = (params.model || '').trim();
  const text = params.text || '';

  return JSON.stringify([sourceLang, targetLang, engine, model, text]);
}

export function computeCacheKey(params: CacheLookupParams): Promise<string> {
  return persistentKey(memoryKey(params));
}

async function persistentKey(rawKey: string): Promise<string> {
  // Without Web Crypto retain the unambiguous tuple, including its case.
  if (!globalThis.crypto?.subtle?.digest) return 'fallback_' + rawKey;
  const hash = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawKey));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

function expired(entry: CacheEntry, now: number): boolean {
  return entry.ttlMs > 0 && now - entry.createdAt > entry.ttlMs;
}

export class CacheManager {
  private l1Map = new Map<string, CacheEntry>();
  private readonly capacity: number;
  private hits = 0;
  private misses = 0;
  private dbPromise: Promise<IDBDatabase | null> | null = null;

  constructor(capacity: number = DEFAULT_L1_CAPACITY) {
    this.capacity = capacity;
  }

  private getDb(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof globalThis.indexedDB === 'undefined') {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }

    this.dbPromise = new Promise(resolve => {
      try {
        const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });

    return this.dbPromise;
  }

  private touchL1(key: string, entry: CacheEntry): void {
    this.l1Map.delete(key);
    this.l1Map.set(key, entry);
    if (this.l1Map.size > this.capacity) {
      const oldestKey = this.l1Map.keys().next().value;
      if (oldestKey !== undefined) {
        this.l1Map.delete(oldestKey);
      }
    }
  }

  private epoch = 0;
  private pending = new Map<string, CacheEntry>();

  private async read(key: string, epoch: number): Promise<CacheEntry | undefined> {
    const db = await this.getDb();
    if (!db) return;
    const id = await persistentKey(key);
    if (epoch !== this.epoch) return;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = tx.onabort = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  private async purgeExpired(key: string): Promise<void> {
    try {
      const db = await this.getDb();
      if (!db) return;
      const id = await persistentKey(key);
      // Recheck under the write lock so an intervening fresh put survives.
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const req = tx.objectStore(STORE_NAME).openCursor(id);
      req.onsuccess = () => {
        const cursor = req.result;
        if (cursor && expired(cursor.value, Date.now())) cursor.delete();
      };
    } catch {
      // Storage is optional.
    }
  }

  public async get(params: CacheLookupParams): Promise<string | null> {
    const key = memoryKey(params);
    const epoch = this.epoch;
    let entry = this.l1Map.get(key);
    if (!entry) {
      const stored = await this.read(key, epoch);
      if (epoch !== this.epoch) return null;
      entry = this.l1Map.get(key) ?? this.pending.get(key) ?? stored;
    }
    const now = Date.now();
    if (!entry || expired(entry, now)) {
      this.l1Map.delete(key);
      this.misses++;
      if (entry) await this.purgeExpired(key);
      return null;
    }
    entry.lastAccessedAt = now;
    this.touchL1(key, entry);
    this.hits++;
    return entry.translatedText;
  }

  public async set(params: CacheStoreParams): Promise<void> {
    if (!params.translatedText?.trim()) return;
    const key = memoryKey(params);
    const now = Date.now();
    const entry: CacheEntry = {
      key,
      sourceText: params.text,
      translatedText: params.translatedText,
      sourceLang: (params.sourceLang || 'auto').trim().toLowerCase(),
      targetLang: (params.targetLang || 'zh-TW').trim().toLowerCase(),
      engine: (params.engine || '').trim().toLowerCase(),
      model: (params.model || '').trim(),
      createdAt: now,
      lastAccessedAt: now,
      ttlMs: params.ttlMs ?? DEFAULT_CACHE_TTL_MS,
    };

    this.touchL1(key, entry);
    if (!globalThis.indexedDB) return;
    this.pending.set(key, entry);
    try {
      const db = await this.getDb();
      if (!db) return;
      const id = await persistentKey(key);
      if (this.pending.get(key) !== entry) return;
      db.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME).put({ ...entry, key: id });
    } catch {
      // Persistent storage is best effort.
    } finally {
      if (this.pending.get(key) === entry) this.pending.delete(key);
    }
  }

  public async getBatch(items: CacheLookupParams[]): Promise<Array<string | null>> {
    return Promise.all(items.map(item => this.get(item)));
  }

  public async setBatch(items: CacheStoreParams[]): Promise<void> {
    await Promise.all(items.map(item => this.set(item)));
  }

  public async clear(): Promise<void> {
    this.epoch++;
    this.pending.clear();
    this.l1Map.clear();
    this.hits = 0;
    this.misses = 0;

    const db = await this.getDb();
    if (!db) return;

    return new Promise(resolve => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.oncomplete = tx.onabort = () => resolve();
        tx.objectStore(STORE_NAME).clear();
      } catch {
        resolve();
      }
    });
  }

  public getStats(): CacheStats {
    return {
      hits: this.hits,
      misses: this.misses,
      memorySize: this.l1Map.size,
    };
  }
}

// Global default singleton for extension background/shared use
export const globalCacheManager = new CacheManager();
