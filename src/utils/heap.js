// Binary min-heap of [key, value] pairs, smallest key on top. Used by the A* over the street graph (Guide) and the
// Dijkstra over the same graph (Poach): one copy, since both searches are the same kind of work on the same graph.
export class MinHeap {
  constructor() { this.a = []; }
  get size() { return this.a.length; }
  push(key, value) {
    const a = this.a; a.push([key, value]);
    for (let i = a.length - 1; i > 0;) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  /** The smallest [key, value], or undefined when empty. */
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) {
      a[0] = last;
      for (let i = 0; ;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}
