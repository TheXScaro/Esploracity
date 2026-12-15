// Tiene traccia di quali tratti di strada sono già stati percorsi.
// Ogni via viene campionata ogni STEP metri; un campione diventa "visto"
// quando passi entro VISIT_RADIUS metri.

import { dist, sampleLine, pointInGeo, lerp } from './geo.js?v=11';

const STEP = 15;
const VISIT_RADIUS = 20;
const WAY_DONE = 0.8; // una via conta come completata all'80%

export class Tracker {
  constructor(streets, boundary) {
    this.ways = [];
    this.samples = []; // {lat, lng, w}
    for (const s of streets) {
      const pts = sampleLine(s.coords, STEP).filter((p) => pointInGeo(p, boundary));
      if (pts.length === 0) continue;
      const w = this.ways.length;
      const start = this.samples.length;
      for (const p of pts) this.samples.push({ lat: p.lat, lng: p.lng, w });
      this.ways.push({ id: s.id, name: s.name, type: s.type, coords: s.coords, start, end: this.samples.length });
    }
    this.visited = new Uint8Array(this.samples.length);
    this.visitedCount = 0;
    // tratti senza copertura Street View: esclusi dal conteggio e dai suggerimenti
    this.skip = new Uint8Array(this.samples.length);
    this.skipCount = 0;
    // tratti dentro le zone di esclusione: non contano e non vengono suggeriti
    this.excluded = new Uint8Array(this.samples.length);

    // Griglia per trovare velocemente i campioni vicini
    const lat0 = this.samples[0]?.lat ?? 45;
    this.cellLat = 40 / 111320;
    this.cellLng = 40 / (111320 * Math.cos((lat0 * Math.PI) / 180));
    this.grid = new Map();
    this.samples.forEach((s, i) => {
      const k = this.key(s.lat, s.lng);
      let arr = this.grid.get(k);
      if (!arr) this.grid.set(k, (arr = []));
      arr.push(i);
    });
  }

  key(lat, lng) {
    return `${Math.floor(lat / this.cellLat)},${Math.floor(lng / this.cellLng)}`;
  }

  near(p, radius) {
    const out = [];
    const cy = Math.floor(p.lat / this.cellLat);
    const cx = Math.floor(p.lng / this.cellLng);
    const r = Math.ceil(radius / 40);
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        const arr = this.grid.get(`${cy + dy},${cx + dx}`);
        if (!arr) continue;
        for (const i of arr) if (dist(p, this.samples[i]) <= radius) out.push(i);
      }
    }
    return out;
  }

  /** Segna come visti i campioni vicino a p. Restituisce quanti sono nuovi. */
  markNear(p, radius = VISIT_RADIUS) {
    let n = 0;
    for (const i of this.near(p, radius)) {
      if (!this.visited[i]) {
        this.visited[i] = 1;
        n++;
      }
    }
    this.visitedCount += n;
    return n;
  }

  /** Segna il percorso tra due posizioni consecutive (se vicine). */
  markPath(a, b) {
    const d = a ? dist(a, b) : 0;
    if (!a || d > 80) return this.markNear(b);
    let n = 0;
    const steps = Math.max(1, Math.ceil(d / 8));
    for (let k = 1; k <= steps; k++) n += this.markNear(lerp(a, b, k / steps));
    return n;
  }

  /** true se intorno a p c'è già strada percorsa. */
  isVisitedNear(p, radius = 12) {
    return this.near(p, radius).some((i) => this.visited[i]);
  }

  hasStreetNear(p, radius = 12) {
    return this.near(p, radius).length > 0;
  }

  /** Segna un tratto come "senza Street View". */
  markNoCoverage(p, radius = 35) {
    let n = 0;
    for (const i of this.near(p, radius)) {
      if (!this.skip[i] && !this.visited[i]) {
        this.skip[i] = 1;
        n++;
      }
    }
    this.skipCount += n;
    return n;
  }

  /** Imposta le zone di esclusione (liste di [lat, lng]). */
  setExclusions(zones) {
    this.excluded.fill(0);
    for (const z of zones || []) {
      if (!z.points || z.points.length < 3) continue;
      const geo = { type: 'Polygon', coordinates: [z.points.map(([lat, lng]) => [lng, lat])] };
      for (let i = 0; i < this.samples.length; i++) if (!this.excluded[i] && pointInGeo(this.samples[i], geo)) this.excluded[i] = 1;
    }
  }

  counts(from = 0, to = this.samples.length) {
    let total = 0, seen = 0;
    for (let i = from; i < to; i++) {
      if (this.skip[i] || this.excluded[i]) continue;
      total++;
      seen += this.visited[i];
    }
    return { total, seen };
  }

  percent() {
    const { total, seen } = this.counts();
    return total > 0 ? Math.min(100, (100 * seen) / total) : 0;
  }

  /** Quota percorsa della via w; null se è tutta esclusa. */
  wayRatio(w) {
    const way = this.ways[w];
    const { total, seen } = this.counts(way.start, way.end);
    return total ? seen / total : null;
  }

  stats() {
    let done = 0, total = 0;
    for (let w = 0; w < this.ways.length; w++) {
      const r = this.wayRatio(w);
      if (r == null) continue;
      total++;
      if (r >= WAY_DONE) done++;
    }
    return { percent: this.percent(), waysDone: done, waysTotal: total };
  }

  /** Campione non visto più vicino a p (preferendo vie con un nome). */
  nearestUnvisited(p, minDist = 35) {
    const min2 = (minDist / 111320) ** 2;
    let best = -1;
    let bestD = Infinity;
    const cosLat = Math.cos((p.lat * Math.PI) / 180);
    for (let i = 0; i < this.samples.length; i++) {
      if (this.visited[i] || this.skip[i] || this.excluded[i]) continue;
      const s = this.samples[i];
      const dy = s.lat - p.lat;
      const dx = (s.lng - p.lng) * cosLat;
      let d = dx * dx + dy * dy;
      if (d < min2) continue; // quelli a pochi passi li prendi comunque camminando
      if (!this.ways[s.w].name) d *= 2.25; // stradine senza nome: un po' meno prioritarie
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    if (best < 0) return null;
    const s = this.samples[best];
    return { pos: { lat: s.lat, lng: s.lng }, way: this.ways[s.w], dist: dist(p, s) };
  }

  /** Tratti percorsi, come liste di coordinate per disegnarli sulla mappa. */
  visitedRuns() {
    return this.runs(this.visited);
  }

  excludedRuns() {
    return this.runs(this.excluded);
  }

  runs(flags) {
    const runs = [];
    for (const way of this.ways) {
      let cur = null;
      for (let i = way.start; i < way.end; i++) {
        if (flags[i]) {
          if (!cur) {
            cur = [];
            // collega al campione precedente per non lasciare buchi
            if (i > way.start) cur.push(mid(this.samples[i - 1], this.samples[i]));
          }
          cur.push([this.samples[i].lat, this.samples[i].lng]);
        } else if (cur) {
          cur.push(mid(this.samples[i - 1], this.samples[i]));
          runs.push(cur);
          cur = null;
        }
      }
      if (cur) {
        if (cur.length === 1) cur.push(cur[0]);
        runs.push(cur);
      }
    }
    return runs;
  }

  exportState() {
    return { visited: packBits(this.visited), skip: packBits(this.skip), n: this.samples.length };
  }

  importState(st) {
    if (!st || st.n !== this.samples.length) return false;
    this.visitedCount = unpackBits(st.visited, this.visited);
    this.skipCount = unpackBits(st.skip, this.skip);
    return true;
  }

  reset() {
    this.visited.fill(0);
    this.skip.fill(0);
    this.visitedCount = this.skipCount = 0;
  }
}

function mid(a, b) {
  return [(a.lat + b.lat) / 2, (a.lng + b.lng) / 2];
}

function packBits(arr) {
  let s = '';
  for (let i = 0; i < arr.length; i += 8) {
    let b = 0;
    for (let k = 0; k < 8; k++) if (arr[i + k]) b |= 1 << k;
    s += String.fromCharCode(b);
  }
  return btoa(s);
}

function unpackBits(b64, arr) {
  if (!b64) return 0;
  const s = atob(b64);
  let n = 0;
  for (let i = 0; i < arr.length; i++) {
    arr[i] = ((s.charCodeAt(i >> 3) || 0) >> (i & 7)) & 1;
    n += arr[i];
  }
  return n;
}
