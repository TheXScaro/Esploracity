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
    this.map.on('click', (e) => onClick?.({ lat: e.latlng.lat, lng: e.latlng.lng }));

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

  updateVisited(tracker) {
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
