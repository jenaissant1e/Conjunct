/** A map that forgets what was used longest ago once it holds too many entries, or too much. */
export class Lru<K, V> {
  private m = new Map<K, { v: V; size: number }>()
  private total = 0
  constructor(readonly name: string, readonly max: number, private o: { bytes?: number; sizeOf?: (v: V) => number; gone?: (v: V, k: K) => void } = {}) { all.add(this) }
  get size() { return this.m.size }
  get bytes() { return this.total }
  get maxBytes() { return this.o.bytes }
  has(k: K) { return this.m.has(k) }
  get(k: K): V | undefined { const e = this.m.get(k); if (!e) return undefined; this.m.delete(k); this.m.set(k, e); return e.v }
  set(k: K, v: V) {
    this.delete(k); const size = this.o.sizeOf?.(v) ?? 0; this.m.set(k, { v, size }); this.total += size
    for (const old of this.m.keys()) { if (this.m.size <= this.max && (this.o.bytes === undefined || this.total <= this.o.bytes)) break; this.delete(old) }
  }
  delete(k: K) { const e = this.m.get(k); if (!e) return; this.m.delete(k); this.total -= e.size; this.o.gone?.(e.v, k) }
  clear() { for (const k of [...this.m.keys()]) this.delete(k) }
  keys() { return this.m.keys() }
  entries(): [K, V][] { return [...this.m].map(([k, e]) => [k, e.v]) }
}
/** For the diagnostics overlay. */
export const all = new Set<{ name: string; size: number; max: number; bytes: number; maxBytes: number | undefined }>()
