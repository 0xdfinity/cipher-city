// Minimal event bus.
export class Events {
  constructor() { this.m = new Map(); }
  on(n, f) { if (!this.m.has(n)) this.m.set(n, []); this.m.get(n).push(f); }
  emit(n, ...a) { const l = this.m.get(n); if (l) for (const f of l) f(...a); }
}
