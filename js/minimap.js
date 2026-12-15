// Minimappa con Leaflet + OpenStreetMap: confine, vie da fare (grigio),
// vie percorse (verde), il tuo percorso, posizione, segnaposto, prossima meta.

/* global L */

export class MiniMap {
  constructor(el, { onClick }) {
    this.map = L.map(el, {
      zoomControl: true,
      attributionControl: true,
      preferCanvas: true,
    });
    this.renderer = L.canvas({ padding: 0.5 });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      opacity: 0.55,
      attribution: '&copy; OpenStreetMap',
    }).addTo(this.map);

    this.follow = true;
    this.map.on('dragstart', () => (this.follow = false));
    this.drawing = null; // { points: [], onChange }
    this.map.on('click', (e) => {
      if (this.drawing) return this.addDrawPoint(e.latlng);
      onClick?.({ lat: e.latlng.lat, lng: e.latlng.lng });
    });
    this.zoneLayer = L.layerGroup().addTo(this.map);
    this.drawLayer = L.layerGroup().addTo(this.map);
    this.excludedLayer = null;

    this.boundaryLayer = null;
    this.streetLayer = null;
    this.visitedLayer = null;
    this.trailLayer = L.polyline([], { color: '#ff9f1c', weight: 2, opacity: 0.8, renderer: this.renderer, interactive: false }).addTo(this.map);
    this.targetLine = null;
    this.targetMarker = null;
    this.bookmarkLayer = L.layerGroup().addTo(this.map);
    this.placeLayer = L.layerGroup().addTo(this.map);
    this.savedLayer = L.layerGroup().addTo(this.map);

    this.me = L.marker([0, 0], {
      icon: L.divIcon({
        className: 'me-icon',
        html: '<div class="me-cone"></div><div class="me-dot"></div>',
        iconSize: [40, 40],
        iconAnchor: [20, 20],
      }),
      interactive: false,
      zIndexOffset: 1000,
    });
  }

  setTown(town, tracker) {
    if (this.boundaryLayer) this.boundaryLayer.remove();
    if (this.streetLayer) this.streetLayer.remove();
    // confine con l'esterno oscurato
    const world = [[-90, -360], [-90, 360], [90, 360], [90, -360]];
    const rings = [];
    const polys = town.boundary.type === 'Polygon' ? [town.boundary.coordinates] : town.boundary.coordinates;
    for (const p of polys) rings.push(p[0].map(([lng, lat]) => [lat, lng]));
    this.boundaryLayer = L.layerGroup([
      L.polygon([world, ...rings], { stroke: false, fillColor: '#000', fillOpacity: 0.35, interactive: false, renderer: this.renderer }),
      L.polyline(rings.map((r) => [...r, r[0]]), { color: '#3a86ff', weight: 3, interactive: false, renderer: this.renderer }),
    ]).addTo(this.map);

    this.streetLayer = L.polyline(
      tracker.ways.map((w) => w.coords.map((c) => [c.lat, c.lng])),
      { color: '#8d99ae', weight: 3, opacity: 0.9, interactive: false, renderer: this.renderer },
    ).addTo(this.map);
    this.updateVisited(tracker);
    const [s, n, w, e] = town.bbox;
    this.map.fitBounds([[s, w], [n, e]]);
  }

  /** Punti "magnetici": nodi delle vie (incroci compresi) e del confine. */
  setSnapPoints(tracker, town) {
    const pts = [];
    for (const w of tracker.ways) for (const c of w.coords) pts.push([c.lat, c.lng]);
    const polys = town.boundary.type === 'Polygon' ? [town.boundary.coordinates] : town.boundary.coordinates;
    for (const p of polys) for (const [lng, lat] of p[0]) pts.push([lat, lng]);
    this.snapPts = pts;
    this.snapSegs = tracker.ways.map((w) => w.coords.map((c) => [c.lat, c.lng]));
  }

  snap(latlng) {
    const m = this.map;
    const P = m.latLngToContainerPoint(latlng);
    let best = null, bd = 22; // pixel: aggancio forte a nodi e incroci
    for (const q of this.snapPts || []) {
      const Q = m.latLngToContainerPoint(q);
      const d = Math.hypot(Q.x - P.x, Q.y - P.y);
      if (d < bd) { bd = d; best = q; }
    }
    if (best) return L.latLng(best[0], best[1]);
    // altrimenti al punto più vicino lungo una via
    let bestPt = null; bd = 14;
    for (const seg of this.snapSegs || []) {
      for (let i = 1; i < seg.length; i++) {
        const A = m.latLngToContainerPoint(seg[i - 1]), B = m.latLngToContainerPoint(seg[i]);
        const dx = B.x - A.x, dy = B.y - A.y, L2 = dx * dx + dy * dy;
        const t = L2 ? Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / L2)) : 0;
        const X = A.x + t * dx, Y = A.y + t * dy;
        const d = Math.hypot(X - P.x, Y - P.y);
        if (d < bd) { bd = d; bestPt = L.point(X, Y); }
      }
    }
    return bestPt ? m.containerPointToLatLng(bestPt) : latlng;
  }

  startDrawing(onChange) {
    this.drawing = { points: [], onChange };
    this.renderDrawing();
  }

  addDrawPoint(latlng) {
    const p = this.snap(latlng);
    this.drawing.points.push([p.lat, p.lng]);
    this.renderDrawing();
  }

  undoDrawPoint() {
    if (!this.drawing) return;
    this.drawing.points.pop();
    this.renderDrawing();
  }

  stopDrawing() {
    const pts = this.drawing ? this.drawing.points : [];
    this.drawing = null;
    this.drawLayer.clearLayers();
    return pts;
  }

  renderDrawing() {
    this.drawLayer.clearLayers();
    if (!this.drawing) return;
    const pts = this.drawing.points;
    if (pts.length >= 2) {
      L.polygon(pts, { color: '#ff4d4d', weight: 2, dashArray: '6 4', fillColor: '#ff4d4d', fillOpacity: 0.15, interactive: false }).addTo(this.drawLayer);
    }
    pts.forEach((p, i) =>
      L.circleMarker(p, { radius: i === 0 ? 8 : 6, color: '#fff', weight: 2, fillColor: '#ff4d4d', fillOpacity: 1, interactive: false }).addTo(this.drawLayer),
    );
    this.drawing.onChange?.(pts.length);
  }

  setZones(zones) {
    this.zoneLayer.clearLayers();
    for (const z of zones) {
      L.polygon(z.points, {
        color: '#ff4d4d', weight: 2, fillColor: '#ff4d4d', fillOpacity: 0.18, interactive: false, renderer: this.renderer,
      }).addTo(this.zoneLayer);
    }
  }

  updateVisited(tracker) {
    if (this.excludedLayer) this.excludedLayer.remove();
    this.excludedLayer = L.polyline(tracker.excludedRuns(), {
      color: '#7a2e2e', weight: 3, opacity: 0.95, interactive: false, renderer: this.renderer,
    }).addTo(this.map);
    if (this.visitedLayer) this.visitedLayer.remove();
    this.visitedLayer = L.polyline(tracker.visitedRuns(), {
      color: '#2ec4b6',
      weight: 5,
      opacity: 0.95,
      interactive: false,
      renderer: this.renderer,
    }).addTo(this.map);
    this.trailLayer.bringToFront();
  }

  setTrail(points) {
    this.trailLayer.setLatLngs(points.map((p) => [p.lat, p.lng]));
  }

  addTrailPoint(p) {
    this.trailLayer.addLatLng([p.lat, p.lng]);
  }

  setPosition(p, heading) {
    if (!this.map.hasLayer(this.me)) this.me.addTo(this.map);
    this.me.setLatLng([p.lat, p.lng]);
    this.setHeading(heading);
    if (this.follow) {
      const z = Math.max(this.map.getZoom(), 17);
      this.map.setView([p.lat, p.lng], z, { animate: false });
    }
  }

  setHeading(heading) {
    const el = this.me.getElement();
    if (el) el.querySelector('.me-cone').style.transform = `rotate(${heading}deg)`;
  }

  recenter() {
    this.follow = true;
    const ll = this.me.getLatLng();
    if (ll.lat || ll.lng) this.map.setView(ll, this.map.getZoom() || 17, { animate: false });
  }

  showAll(town) {
    this.follow = false;
    const [s, n, w, e] = town.bbox;
    this.map.fitBounds([[s, w], [n, e]]);
  }

  setTarget(from, target) {
    if (this.targetLine) this.targetLine.remove();
    if (this.targetMarker) this.targetMarker.remove();
    this.targetLine = this.targetMarker = null;
    if (!target) return;
    this.targetLine = L.polyline([[from.lat, from.lng], [target.lat, target.lng]], {
      color: '#ffbe0b', weight: 2, dashArray: '6 6', interactive: false, renderer: this.renderer,
    }).addTo(this.map);
    this.targetMarker = L.circleMarker([target.lat, target.lng], {
      radius: 6, color: '#ffbe0b', fillColor: '#ffbe0b', fillOpacity: 1, interactive: false, renderer: this.renderer,
    }).addTo(this.map);
  }

  setBookmarks(list, onClick) {
    this.bookmarkLayer.clearLayers();
    list.forEach((b, i) => {
      L.marker([b.lat, b.lng], {
        icon: L.divIcon({ className: 'bm-icon', html: '★', iconSize: [22, 22], iconAnchor: [11, 11] }),
        title: b.note || `Segnaposto ${i + 1}`,
      })
        .on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onClick(b);
        })
        .addTo(this.bookmarkLayer);
    });
  }

  setSaved(list, onClick) {
    this.savedLayer.clearLayers();
    for (const p of list) {
      L.marker([p.lat, p.lng], {
        icon: L.divIcon({ className: 'saved-icon', html: '❤', iconSize: [22, 22], iconAnchor: [11, 11] }),
        title: p.name,
        zIndexOffset: 500,
      })
        .on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onClick(p);
        })
        .addTo(this.savedLayer);
    }
  }

  setPlaces(list, onClick) {
    this.placeLayer.clearLayers();
    for (const p of list) {
      L.circleMarker([p.pos.lat, p.pos.lng], { radius: 7, color: '#ff006e', fillColor: '#ff006e', fillOpacity: 0.7 })
        .bindTooltip(p.name)
        .on('click', (e) => {
          L.DomEvent.stopPropagation(e);
          onClick(p);
        })
        .addTo(this.placeLayer);
    }
  }

  invalidate() {
    setTimeout(() => this.map.invalidateSize(), 50);
    setTimeout(() => this.map.invalidateSize(), 320); // dopo l'animazione
  }
}
