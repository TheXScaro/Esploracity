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

export const storage = {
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
