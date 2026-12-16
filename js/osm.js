// Dati da OpenStreetMap: ricerca del comune (Nominatim) e vie (Overpass)

const NOMINATIM = 'https://nominatim.openstreetmap.org';
const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Legge la risposta di Overpass: se non è JSON (es. pagina d'errore XML) spiega il motivo. */
async function readOverpass(res) {
  const text = await res.text();
  if (!res.ok || !text.trimStart().startsWith('{')) {
    const remark = text.match(/<remark>\s*([\s\S]*?)\s*<\/remark>/i)?.[1] || text.match(/<strong[^>]*>\s*([\s\S]*?)<\/strong>/i)?.[1];
    const why = res.status === 504 ? 'tempo scaduto' : res.status === 429 ? 'troppe richieste' : `errore ${res.status}`;
    throw new Error(`${why}${remark ? ': ' + remark.replace(/\s+/g, ' ').slice(0, 100) : ''}`);
  }
  return JSON.parse(text);
}

const HIGHWAYS = [
  'motorway_link', 'trunk', 'trunk_link', 'primary', 'primary_link', 'secondary', 'secondary_link',
  'tertiary', 'tertiary_link', 'unclassified', 'residential', 'living_street', 'pedestrian',
  'service', 'road', 'track',
];
const SKIP_SERVICE = new Set(['driveway', 'parking_aisle', 'drive-through', 'emergency_access']);
const SKIP_ACCESS = new Set(['private', 'no']);

/** Cerca un comune/paese per nome. Restituisce solo risultati con un confine. */
export async function searchTowns(query) {
  const url = new URL(`${NOMINATIM}/search`);
  url.search = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    polygon_geojson: '1',
    addressdetails: '1',
    limit: '10',
    'accept-language': 'it',
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ricerca non riuscita (${res.status})`);
  const data = await res.json();
  const withShape = data.filter(
    (r) => r.geojson && (r.geojson.type === 'Polygon' || r.geojson.type === 'MultiPolygon'),
  );
  // Prima i confini amministrativi (comuni), poi il resto
  withShape.sort((a, b) => score(b) - score(a));
  return withShape.map((r) => ({
    id: `${r.osm_type}${r.osm_id}`,
    osmType: r.osm_type,
    osmId: r.osm_id,
    name: r.name || r.display_name.split(',')[0],
    label: r.display_name,
    kind: r.addresstype || r.type,
    center: { lat: parseFloat(r.lat), lng: parseFloat(r.lon) },
    bbox: r.boundingbox.map(Number), // [south, north, west, east]
    boundary: r.geojson,
  }));
}

function score(r) {
  let s = 0;
  if (r.category === 'boundary' && r.type === 'administrative') s += 10;
  if (['village', 'town', 'city', 'municipality', 'hamlet', 'suburb'].includes(r.addresstype)) s += 5;
  return s + (r.importance || 0);
}

/** Cerca luoghi (chiesa, lago, bar, via...) dentro il riquadro del paese. */
export async function searchPlaces(query, bbox) {
  const [s, n, w, e] = bbox;
  const url = new URL(`${NOMINATIM}/search`);
  url.search = new URLSearchParams({
    q: query,
    format: 'jsonv2',
    viewbox: `${w},${n},${e},${s}`,
    bounded: '1',
    limit: '20',
    'accept-language': 'it',
  });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ricerca non riuscita (${res.status})`);
  const data = await res.json();
  return data.map((r) => ({
    name: r.name || r.display_name.split(',')[0],
    label: r.display_name,
    kind: r.type,
    pos: { lat: parseFloat(r.lat), lng: parseFloat(r.lon) },
  }));
}

/** Scarica le vie dentro il confine del comune. */
export async function fetchStreets(town, onStatus) {
  // Query per riquadro (veloce): le vie fuori dal confine vengono scartate dopo,
  // punto per punto. La query per "area" del comune era troppo pesante per i server.
  const [south, north, west, east] = town.bbox;
  const pad = 0.002;
  const bbox = `${(south - pad).toFixed(5)},${(west - pad).toFixed(5)},${(north + pad).toFixed(5)},${(east + pad).toFixed(5)}`;
  const hw = `[highway~"^(${HIGHWAYS.join('|')})$"]`;
  const body = `[out:json][timeout:60];way(${bbox})${hw};out tags geom;`;

  let lastErr;
  // due giri su tutti i server, con una pausa tra un giro e l'altro
  for (let round = 0; round < 2; round++) {
    for (const endpoint of OVERPASS) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 90000);
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: 'data=' + encodeURIComponent(body),
          signal: ctrl.signal,
        }).finally(() => clearTimeout(timer));
        const data = await readOverpass(res);
        onStatus?.(null);
        return data.elements
          .filter((el) => el.type === 'way' && el.geometry && el.geometry.length > 1)
          .filter((el) => !(el.tags.highway === 'service' && SKIP_SERVICE.has(el.tags.service)))
          .filter((el) => !SKIP_ACCESS.has(el.tags.access))
          .map((el) => ({
            id: el.id,
            name: el.tags.name || el.tags.ref || '',
            type: el.tags.highway,
            coords: el.geometry.map((g) => ({ lat: g.lat, lng: g.lon })),
          }));
      } catch (err) {
        lastErr = err;
        onStatus?.(`Server ${new URL(endpoint).hostname} non disponibile, provo un altro…`);
      }
    }
    if (round === 0) await sleep(4000);
  }
  throw new Error(`Impossibile scaricare le vie: tutti i server OpenStreetMap sono occupati (${lastErr?.message || 'errore sconosciuto'}). Riprova tra qualche minuto.`);
}
