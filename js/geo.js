// Funzioni geografiche di base (distanze, direzioni, campionamento linee, punto nel poligono)

const R = 6371000;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

/** Distanza in metri tra due punti {lat,lng} (haversine). */
export function dist(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** Direzione (0-360°, 0 = nord) da a verso b. */
export function bearing(a, b) {
  const y = Math.sin(toRad(b.lng - a.lng)) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(toRad(b.lng - a.lng));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Punto a `meters` metri da p nella direzione `deg`. */
export function offset(p, deg, meters) {
  const d = meters / R;
  const b = toRad(deg);
  const lat1 = toRad(p.lat);
  const lng1 = toRad(p.lng);
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lng2 =
    lng1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: toDeg(lat2), lng: toDeg(lng2) };
}

export function lerp(a, b, t) {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}

/** Differenza angolare con segno, in [-180, 180]. */
export function angleDiff(a, b) {
  return ((b - a + 540) % 360) - 180;
}

/** Campiona una polilinea ogni `step` metri (estremi inclusi). */
export function sampleLine(coords, step) {
  if (coords.length === 0) return [];
  const out = [coords[0]];
  let carry = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1];
    const b = coords[i];
    const d = dist(a, b);
    let pos = step - carry;
    while (pos < d) {
      out.push(lerp(a, b, pos / d));
      pos += step;
    }
    carry = d - (pos - step);
  }
  const last = coords[coords.length - 1];
  if (dist(out[out.length - 1], last) > step * 0.3) out.push(last);
  return out;
}

function inRing(pt, ring) {
  // ring: [[lng,lat], ...]
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (yi > pt.lat !== yj > pt.lat && pt.lng < ((xj - xi) * (pt.lat - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function inPolygonRings(pt, rings) {
  if (!inRing(pt, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (inRing(pt, rings[k])) return false;
  return true;
}

/** true se il punto è dentro un GeoJSON Polygon/MultiPolygon. */
export function pointInGeo(pt, geo) {
  if (!geo) return true;
  if (geo.type === 'Polygon') return inPolygonRings(pt, geo.coordinates);
  if (geo.type === 'MultiPolygon') return geo.coordinates.some((p) => inPolygonRings(pt, p));
  return true;
}

/** Converte una direzione in testo (N, NE, ...). */
export function compassName(deg) {
  const names = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
  return names[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

export function formatDist(m) {
  if (m < 1000) return `${Math.round(m)} m`;
  return `${(m / 1000).toFixed(1)} km`;
}
