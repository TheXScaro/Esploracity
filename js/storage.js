// Salvataggio locale (nel browser). Niente viene inviato a server esterni.

const PREFIX = 'esploratore:';

function get(key, fallback = null) {
  try {
    const v = localStorage.getItem(PREFIX + key);
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}

function set(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn('Salvataggio non riuscito', key, err);
    return false;
  }
}

function del(key) {
  localStorage.removeItem(PREFIX + key);
}

// Copia di riserva delle vie in IndexedDB (più spazio di localStorage)
function idb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('esploratore', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('cache');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise((resolve) => {
      const r = db.transaction('cache').objectStore('cache').get(key);
      r.onsuccess = () => resolve(r.result ?? null);
      r.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function idbSet(key, value) {
  try {
    const db = await idb();
    await new Promise((resolve) => {
      const tx = db.transaction('cache', 'readwrite');
      tx.objectStore('cache').put(value, key);
      tx.oncomplete = tx.onerror = () => resolve();
    });
  } catch {
    /* niente IndexedDB: pazienza */
  }
}

export const storage = {
  /** Vie del paese: prima localStorage, poi la copia in IndexedDB. */
  async loadStreets(id) {
    const local = get('streets:' + id);
    if (local) {
      idbGet('streets:' + id).then((v) => v || idbSet('streets:' + id, local));
      return local;
    }
    return idbGet('streets:' + id);
  },
  async saveStreets(id, streets) {
    const compact = streets.map((s) => [
      s.id,
      s.name,
      s.type,
      s.coords.map((c) => [+c.lat.toFixed(6), +c.lng.toFixed(6)]),
    ]);
    set('streets:' + id, compact);
    await idbSet('streets:' + id, compact);
  },

  getApiKey: () => get('apiKey', ''),
  setApiKey: (k) => set('apiKey', k),
  clearApiKey: () => del('apiKey'),

  /** Elenco dei paesi esplorati, per "riprendi". */
  listTowns: () => get('towns', []),
  rememberTown(town, percent) {
    const towns = get('towns', []).filter((t) => t.id !== town.id);
    towns.unshift({ id: town.id, name: town.name, label: town.label, percent, at: Date.now() });
    set('towns', towns.slice(0, 20));
  },
  forgetTown(id) {
    set('towns', get('towns', []).filter((t) => t.id !== id));
    del('town:' + id);
    del('streets:' + id);
    del('progress:' + id);
  },

  getTown: (id) => get('town:' + id),
  setTown: (town) => set('town:' + town.id, town),

  getStreets: (id) => get('streets:' + id),
  setStreets(id, streets) {
    // formato compatto per occupare meno spazio
    const compact = streets.map((s) => [
      s.id,
      s.name,
      s.type,
      s.coords.map((c) => [+c.lat.toFixed(6), +c.lng.toFixed(6)]),
    ]);
    return set('streets:' + id, compact);
  },
  decodeStreets(compact) {
    return compact.map(([id, name, type, coords]) => ({
      id,
      name,
      type,
      coords: coords.map(([lat, lng]) => ({ lat, lng })),
    }));
  },

  /** Luoghi salvati: unica lista per tutti i paesi, mai cancellata dagli azzeramenti. */
  getPlaces: () => get('places', []),
  setPlaces: (list) => set('places', list),

  getProgress: (id) => get('progress:' + id),
  setProgress: (id, p) => set('progress:' + id, p),
};
