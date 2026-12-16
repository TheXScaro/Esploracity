import { dist, bearing, offset, angleDiff, pointInGeo, formatDist, compassName } from './geo.js?v=14';
import { searchTowns, searchPlaces, fetchStreets } from './osm.js?v=14';
import { Tracker } from './tracker.js?v=14';
import { storage } from './storage.js?v=14';
import { Controls } from './controls.js?v=14';
import { MiniMap } from './minimap.js?v=14';
import { GroundOverlay } from './overlay.js?v=14';

/* global google */

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const MAX_TRAIL = 20000;

const state = {
  town: null,
  tracker: null,
  progress: null,
  panorama: null,
  sv: null,
  lastPos: null,
  prevPano: null,
  moving: false,
  next: null,
  trailGrid: new Map(),
};

// ---------------------------------------------------------------- Google Maps

let googlePromise = null;
function loadGoogle(key) {
  if (googlePromise) return googlePromise;
  googlePromise = new Promise((resolve, reject) => {
    window.gm_authFailure = () => {
      showKeyProblem();
      reject(new Error('Chiave API non valida'));
    };
    window.__gmReady = async () => {
      try {
        await google.maps.importLibrary('streetView');
        resolve();
      } catch (e) {
        reject(e);
      }
    };
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(key)}&v=weekly&language=it&region=IT&loading=async&callback=__gmReady`;
    s.async = true;
    s.onerror = () => reject(new Error('Impossibile caricare Google Maps (controlla la connessione)'));
    document.head.appendChild(s);
  });
  return googlePromise;
}

function showKeyProblem() {
  storage.setApiKey(storage.getApiKey()); // la lasciamo, ma la segnaliamo
  $('#setup').classList.remove('hidden');
  $('#key-status').innerHTML =
    '<span class="bad">Google ha rifiutato la chiave.</span> Deve essere una chiave Google Maps (di solito inizia con <b>AIza</b>) con "Maps JavaScript API" attiva. Vedi la guida qui sotto, poi incolla la nuova chiave.';
  $('#key-help').open = true;
  setLoading(null);
}

function createPanorama() {
  if (state.panorama) return;
  state.sv = new google.maps.StreetViewService();
  const p = new google.maps.StreetViewPanorama($('#pano'), {
    addressControl: false,
    fullscreenControl: false,
    motionTracking: false,
    motionTrackingControl: false,
    keyboardShortcuts: false,
    linksControl: true,
    panControl: false,
    zoomControl: false,
    enableCloseButton: false,
    showRoadLabels: true,
    clickToGo: true,
    visible: true,
  });
  // Google mette position: relative sul contenitore: forzo le dimensioni anche da qui
  Object.assign($('#pano').style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
  p.addListener('position_changed', onMove);
  p.addListener('pano_changed', onPano);
  p.addListener('pov_changed', onPov);
  p.addListener('links_changed', () => {
    recordJunction();
    alignAtJunction();
    updateCompass();
  });
  p.addListener('zoom_changed', () => state.overlay.request());
  p.addListener('status_changed', () => {
    const s = p.getStatus();
    if (s && s !== 'OK') toast(`Street View non disponibile qui (${s})`);
  });
  state.panorama = p;
  state.overlay = new GroundOverlay($('#app'));
  state.overlay.bind(() => ({
    pos: curPos(),
    pov: p.getPov(),
    zoom: p.getZoom(),
    trail: state.progress?.trail,
  }));
  state.overlay.setEnabled(localStorage.getItem('esploratore:ground') !== '0');
}

/** Trova il panorama Street View più vicino a pos, allargando il raggio. */
async function findPano(pos, radii = [30, 80, 200]) {
  for (const radius of radii) {
    try {
      const { data } = await state.sv.getPanorama({
        location: pos,
        radius,
        source: google.maps.StreetViewSource.OUTDOOR,
        preference: google.maps.StreetViewPreference.NEAREST,
      });
      if (data?.location?.pano) {
        return { pano: data.location.pano, pos: { lat: data.location.latLng.lat(), lng: data.location.latLng.lng() } };
      }
    } catch {
      /* nessun risultato con questo raggio */
    }
  }
  return null;
}

async function goTo(pos, { heading, radii, quiet } = {}) {
  const found = await findPano(pos, radii);
  if (!found) {
    if (!quiet) toast('Nessuna immagine Street View qui vicino');
    return null;
  }
  state.panorama.setPano(found.pano);
  const near = dist(found.pos, pos) <= 5;
  const h = heading ?? (near ? state.panorama.getPov().heading : bearing(found.pos, pos));
  state.panorama.setPov({ heading: h, pitch: 0 });
  // se non c'è una direzione precisa, guarda lungo la strada così W funziona subito
  state.alignOnLinks = heading == null;
  return found;
}

// ---------------------------------------------------------------- Movimento

function curPos() {
  const ll = state.panorama?.getPosition();
  return ll ? { lat: ll.lat(), lng: ll.lng() } : null;
}

function move(dir) {
  const p = state.panorama;
  if (!p || state.moving) return;
  const links = p.getLinks() || [];
  if (!links.length) return;
  const pov = p.getPov();
  const want = dir > 0 ? pov.heading : pov.heading + 180;
  let best = null;
  let bestD = 999;
  for (const l of links) {
    const d = Math.abs(angleDiff(want, l.heading));
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }
  if (!best) return;
  if (bestD > 80) {
    // nessuna strada davanti: mi giro verso quella più vicina, al prossimo tasto avanzo
    if (dir > 0) {
      p.setPov({ ...pov, heading: best.heading });
      toast('Girato verso la strada: premi ancora per avanzare');
    }
    return;
  }
  state.lastMoveDir = dir;
  state.lastMoveAt = Date.now();
  state.moving = true;
  clearTimeout(state.moveTimer);
  state.moveTimer = setTimeout(() => (state.moving = false), 1500);
  p.setPano(best.pano);
  if (dir > 0) p.setPov({ heading: best.heading, pitch: pov.pitch, zoom: pov.zoom });
}

// ---------------------------------------------------------------- Salta il già visto

/** Se l'opzione è attiva e stai avanzando su strada già vista, continua da solo. */
function autoSkipStep() {
  const p = state.panorama;
  const pos = curPos();
  if (!p || !pos) return;
  const active = state.autoSkip && state.wasAgain && state.lastMoveDir === 1 && Date.now() - state.lastMoveAt < 3000;
  if (!active || (state.skipSteps || 0) > 400) {
    if (state.skipSteps > 0 && !state.wasAgain) toast(`⏩ Saltati ${state.skipSteps} passi già visti: qui è tutto nuovo`);
    state.skipSteps = 0;
    return;
  }
  const links = p.getLinks() || [];
  const back = (p.getPov().heading + 180) % 360;
  const exits = links.filter((l) => Math.abs(angleDiff(back, l.heading)) > 45);
  // fermati a un incrocio che ha strade nuove, o in fondo a un vicolo cieco
  const newExit = exits.some((l) => !linkSeen(pos, l, 16));
  if (exits.length === 0 || (exits.length >= 2 && newExit)) {
    toast(exits.length ? `⏩ Saltati ${state.skipSteps} passi: incrocio con strade nuove` : '⏩ Fine della strada');
    state.skipSteps = 0;
    return;
  }
  state.skipSteps = (state.skipSteps || 0) + 1;
  state.moving = false;
  move(1);
}

function setAutoSkip(on) {
  state.autoSkip = on;
  localStorage.setItem('esploratore:autoskip', on ? '1' : '0');
  $('#btn-skip').classList.toggle('off', !on);
  $('#btn-skip').classList.toggle('on', on);
}

const actions = {
  forward: () => move(1),
  back: () => move(-1),
  turn(deg) {
    const p = state.panorama;
    if (!p) return;
    const pov = p.getPov();
    p.setPov({ ...pov, heading: (pov.heading + deg + 360) % 360 });
  },
  look(dh, dp) {
    const p = state.panorama;
    if (!p) return;
    const pov = p.getPov();
    p.setPov({
      heading: (pov.heading + dh + 360) % 360,
      pitch: Math.max(-85, Math.min(85, pov.pitch + dp)),
      zoom: pov.zoom,
    });
  },
  zoom(d) {
    const p = state.panorama;
    if (!p) return;
    const z = p.getZoom() || 1;
    if (d === 0) p.setZoom(z >= 2.9 ? 1 : z + 1); // joypad: 1 → 2 → 3 → 1
    else p.setZoom(Math.max(0, Math.min(4, z + d * 0.5)));
  },
  bookmark: addBookmark,
  savePlace: openSaveDialog,
  nearest: goNearest,
  junction: goLastJunction,
  toggleMap() {
    const big = $('#minimap-wrap').classList.toggle('big');
    state.minimap.invalidate();
    // dopo il ridimensionamento resto centrato su di me, con lo stesso zoom
    setTimeout(() => state.minimap.recenter(), 340);
  },
  toggleHelp: () => $('#help').classList.toggle('hidden'),
  togglePanel: () => $('#panel').classList.toggle('hidden'),
  toggleGround() {
    if (!state.overlay) return;
    const on = !state.overlay.enabled;
    state.overlay.setEnabled(on);
    localStorage.setItem('esploratore:ground', on ? '1' : '0');
    $('#btn-ground').classList.toggle('off', !on);
    toast(on ? 'Strada percorsa colorata: attiva' : 'Strada percorsa colorata: spenta');
  },
  escape() {
    $('#help').classList.add('hidden');
    $('#panel').classList.add('hidden');
    $('#minimap-wrap').classList.remove('big');
    state.minimap?.invalidate();
  },
};

// ---------------------------------------------------------------- Eventi panorama

function onPano() {
  state.moving = false;
  const id = state.panorama.getPano();
  if (!id || !state.progress) return;
  const visits = state.progress.panoVisits;
  const before = visits[id] || 0;
  visits[id] = before + 1;
  state.prevPano = id;
  scheduleSave();
}

function onMove() {
  const pos = curPos();
  if (!pos || !state.tracker) return;
  const t = state.tracker;
  const pov = state.panorama.getPov();

  // Già passato di qui? (guardo il percorso fatto, esclusi gli ultimi passi)
  const again = trailHit(pos, 7, 1);
  const badge = $('#again');
  $('#seen-frame').classList.toggle('hidden', !again);
  if (again) {
    badge.classList.remove('hidden');
    if (!state.wasAgain) toast('Sei già passato di qui');
  } else {
    badge.classList.add('hidden');
  }
  state.wasAgain = again;
  clearTimeout(state.skipTimer);
  state.skipTimer = setTimeout(autoSkipStep, 260);

  const jump = state.lastPos && dist(state.lastPos, pos) > 80;
  const fresh = t.markPath(jump ? null : state.lastPos, pos);
  addTrail(pos, jump || !state.lastPos);
  state.lastPos = pos;
  state.progress.last = { lat: pos.lat, lng: pos.lng, pano: state.panorama.getPano(), heading: pov.heading };

  state.minimap.setPosition(pos, pov.heading);
  if (fresh) scheduleVisitedRedraw();

  const loc = state.panorama.getLocation();
  $('#street').textContent = loc?.description || loc?.shortDescription || '';
  const inside = pointInGeo(pos, state.town.boundary);
  $('#outside').classList.toggle('hidden', inside);
  $('#outside-tint').classList.toggle('hidden', inside);
  if (!inside && state.wasInside !== false) toast(`Sei uscito dal confine di ${state.town.name}`);
  state.wasInside = inside;

  updateStats();
  updateNext();
  state.overlay?.request();
  updateQuickLinks();
  scheduleSave();
}

/** Aggiorna i link rapidi a Google Maps e Google Earth sulla posizione attuale. */
function updateQuickLinks() {
  const pos = curPos();
  if (!pos || !state.panorama) return;
  const lat = pos.lat.toFixed(6), lng = pos.lng.toFixed(6);
  const h = Math.round(state.panorama.getPov().heading);
  $('#lnk-maps').href = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  $('#lnk-earth').href = `https://earth.google.com/web/@${lat},${lng},250a,400d,35y,${h}h,60t,0r`;
}

function onPov() {
  const pov = state.panorama.getPov();
  state.minimap?.setHeading(pov.heading);
  if (state.progress?.last) state.progress.last.heading = pov.heading;
  updateCompass();
  drawNextArrow();
  state.overlay?.request();
  updateQuickLinks();
}

// ---------------------------------------------------------------- Percorso fatto

function trailKey(p) {
  return `${Math.floor(p.lat / 0.00012)},${Math.floor(p.lng / 0.00017)}`;
}

function indexTrail() {
  state.trailGrid = new Map();
  state.progress.trail.forEach((p, i) => gridAdd(p, i));
}

function gridAdd(p, i) {
  const k = trailKey(p);
  let a = state.trailGrid.get(k);
  if (!a) state.trailGrid.set(k, (a = []));
  a.push(i);
}

/** true se c'è un punto del percorso entro r metri, ignorando gli ultimi `skipLast` punti. */
function trailHit(p, r, skipLast = 0) {
  const trail = state.progress.trail;
  const limit = trail.length - skipLast;
  const cy = Math.floor(p.lat / 0.00012);
  const cx = Math.floor(p.lng / 0.00017);
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const a = state.trailGrid.get(`${cy + dy},${cx + dx}`);
      if (!a) continue;
      for (const i of a) if (i < limit && dist(p, trail[i]) <= r) return true;
    }
  }
  return false;
}

function addTrail(pos, isJump) {
  const trail = state.progress.trail;
  const last = trail[trail.length - 1];
  if (last && !isJump && dist(last, pos) < 3) return;
  const pt = { lat: +pos.lat.toFixed(6), lng: +pos.lng.toFixed(6) };
  if (isJump) pt.j = 1;
  trail.push(pt);
  if (trail.length > MAX_TRAIL) {
    trail.splice(0, trail.length - MAX_TRAIL);
    indexTrail();
  } else {
    gridAdd(pt, trail.length - 1);
  }
  drawTrail();
}

function drawTrail() {
  const segs = [];
  let cur = [];
  for (const p of state.progress.trail) {
    if (p.j && cur.length) {
      segs.push(cur);
      cur = [];
    }
    cur.push([p.lat, p.lng]);
  }
  if (cur.length) segs.push(cur);
  state.minimap.trailLayer.setLatLngs(segs);
}

// ---------------------------------------------------------------- HUD

let visitedTimer = null;
function scheduleVisitedRedraw() {
  if (visitedTimer) return;
  visitedTimer = setTimeout(() => {
    visitedTimer = null;
    state.minimap.updateVisited(state.tracker);
  }, 400);
}

let statsTimer = 0;
function updateStats(force) {
  const now = Date.now();
  if (!force && now - statsTimer < 1000) return;
  statsTimer = now;
  const st = state.tracker.stats();
  $('#pct').textContent = `${st.percent.toFixed(1)}%`;
  $('#bar').style.width = `${st.percent}%`;
  $('#ways').textContent = `${st.waysDone} / ${st.waysTotal} vie completate`;
}

function updateNext() {
  const pos = curPos();
  if (!pos) return;
  state.next = state.tracker.nearestUnvisited(pos);
  const box = $('#next');
  if (!state.next) {
    box.innerHTML = '🎉 Hai percorso tutte le vie del paese!';
    state.minimap.setTarget(pos, null);
    return;
  }
  const name = state.next.way.name || 'strada senza nome';
  box.innerHTML = `<span id="next-arrow">➤</span><div><small>Via da esplorare più vicina (N / △ Y)</small><b>${esc(name)}</b> · ${formatDist(state.next.dist)}</div>`;
  state.minimap.setTarget(pos, state.next.pos);
  drawNextArrow();
}

function drawNextArrow() {
  const a = $('#next-arrow');
  const pos = curPos();
  if (!a || !pos || !state.next) return;
  const rel = bearing(pos, state.next.pos) - state.panorama.getPov().heading;
  a.style.transform = `rotate(${rel - 90}deg)`;
  a.title = `Direzione: ${compassName(bearing(pos, state.next.pos))}`;
}

/** true se la direzione l porta dove sei già passato. */
function linkSeen(pos, l, ahead_m = 11) {
  const ahead = pos && offset(pos, l.heading, ahead_m);
  return (ahead && trailHit(ahead, 7)) || (state.progress.panoVisits[l.pano] || 0) > 0;
}

/** Clic/tocco sulla mappa: salto lì e, se la mappa era a schermo intero, la chiudo. */
async function jumpFromMap(pos) {
  toast('Cerco Street View in quel punto…');
  const found = await goTo(pos, { radii: [40, 100, 250] });
  if (found && $('#minimap-wrap').classList.contains('big')) {
    $('#minimap-wrap').classList.remove('big');
    state.minimap.follow = true;
    state.minimap.invalidate();
  }
  if (found) toast('Eccoti qui: continua a esplorare');
}

// ---------------------------------------------------------------- Incroci

const MAX_JUNCTIONS = 200;

/** Se il panorama attuale è un incrocio (3+ direzioni), lo ricordo. */
function recordJunction() {
  const p = state.panorama;
  const links = p?.getLinks() || [];
  const pos = curPos();
  if (!pos || !state.progress || links.length < 3) return;
  const list = state.progress.junctions;
  const last = list[list.length - 1];
  if (last && (last.pano === p.getPano() || dist(last, pos) < 12)) return;
  list.push({ pano: p.getPano(), lat: +pos.lat.toFixed(6), lng: +pos.lng.toFixed(6) });
  if (list.length > MAX_JUNCTIONS) list.splice(0, list.length - MAX_JUNCTIONS);
}

/** Torna all'ultimo incrocio attraversato; premendo ancora, a quello prima. */
function goLastJunction() {
  const p = state.panorama;
  const pos = curPos();
  if (!p || !pos) return;
  const list = state.progress.junctions;
  // tolgo l'incrocio dove mi trovo adesso, così si va a quello precedente
  while (list.length && dist(list[list.length - 1], pos) < 15) list.pop();
  const j = list[list.length - 1];
  if (!j) {
    toast('Nessun incrocio precedente registrato');
    return;
  }
  state.alignUnseen = Date.now() + 2500;
  state.alignUnseenAt = { lat: j.lat, lng: j.lng };
  state.alignOnLinks = false;
  p.setPano(j.pano);
  toast(`Torno all'ultimo incrocio (${formatDist(dist(pos, j))} indietro)`);
  scheduleSave();
}

/** Dopo il salto all'incrocio guardo verso una strada non ancora percorsa (se c'è). */
function alignAtJunction() {
  // resta attivo per un attimo: Google a volte sostituisce il panorama con uno più recente
  if (!state.alignUnseen || Date.now() > state.alignUnseen) return;
  const p = state.panorama;
  const links = p.getLinks() || [];
  if (!links.length) return;
  // uso la posizione dell'incrocio: quella di Street View può non essere ancora aggiornata
  const at = state.alignUnseenAt || curPos();
  const fresh = links.filter((l) => !linkSeen(at, l, 16));
  const pick = fresh[0] || links[0];
  p.setPov({ ...p.getPov(), heading: pick.heading });
}

function updateCompass() {
  const p = state.panorama;
  const el = $('#compass');
  if (!p || !state.progress) return;
  const pos = curPos();
  const pov = p.getPov();
  const links = p.getLinks() || [];
  if (state.alignOnLinks && links.length) {
    state.alignOnLinks = false;
    // la strada più vicina alla direzione in cui stavamo guardando
    let best = links[0];
    for (const l of links) if (Math.abs(angleDiff(pov.heading, l.heading)) < Math.abs(angleDiff(pov.heading, best.heading))) best = l;
    p.setPov({ ...pov, heading: best.heading });
    return; // pov_changed ridisegna la bussola
  }
  el.innerHTML =
    `<div class="north" style="transform: rotate(${-pov.heading}deg)"><span>N</span></div>` +
    links
      .map((l) => {
        const ahead = pos && offset(pos, l.heading, 11);
        const seen = linkSeen(pos, l);
        const rel = angleDiff(pov.heading, l.heading);
        return `<button class="dir ${seen ? 'seen' : 'new'}" data-pano="${esc(l.pano)}" data-h="${l.heading}"
          style="transform: rotate(${rel}deg) translateY(-34px)" title="${seen ? 'Già visto' : 'Da esplorare'}">▲</button>`;
      })
      .join('') +
    '<div class="you"></div>';
  el.querySelectorAll('.dir').forEach((b) =>
    b.addEventListener('click', () => {
      p.setPano(b.dataset.pano);
      p.setPov({ ...p.getPov(), heading: Number(b.dataset.h) });
    }),
  );
}

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

function setLoading(msg) {
  const l = $('#loading');
  l.classList.toggle('hidden', !msg);
  if (msg) l.querySelector('span').textContent = msg;
}

// ---------------------------------------------------------------- Prossima via, segnaposto

async function goNearest() {
  const pos = curPos();
  if (!pos || !state.tracker) return;
  for (let tries = 0; tries < 6; tries++) {
    const next = state.tracker.nearestUnvisited(pos);
    if (!next) return toast('Hai già visto tutto!');
    const found = await findPano(next.pos, [25, 45]);
    if (found && dist(found.pos, next.pos) < 45) {
      const name = next.way.name || 'strada senza nome';
      toast(`Vado a: ${name}`);
      state.panorama.setPano(found.pano);
      state.panorama.setPov({ heading: bearing(found.pos, next.pos) || state.panorama.getPov().heading, pitch: 0 });
      return;
    }
    // qui Street View non c'è: lo segno e provo il prossimo tratto
    state.tracker.markNoCoverage(next.pos);
  }
  updateNext();
  updateStats(true);
  toast('Alcuni tratti vicini non hanno Street View: riprova con N');
}

function addBookmark() {
  const p = state.panorama;
  const pos = curPos();
  if (!p || !pos) return;
  const pov = p.getPov();
  const b = {
    id: Date.now().toString(36),
    lat: pos.lat,
    lng: pos.lng,
    pano: p.getPano(),
    heading: pov.heading,
    pitch: pov.pitch,
    zoom: p.getZoom(),
    street: $('#street').textContent,
    note: '',
    t: Date.now(),
  };
  state.progress.bookmarks.push(b);
  renderBookmarks();
  scheduleSave(true);
  toast('★ Segnaposto salvato: "forse è qui" (L per l\'elenco)');
}

function openBookmark(b) {
  state.panorama.setPano(b.pano);
  state.panorama.setPov({ heading: b.heading, pitch: b.pitch || 0 });
  if (b.zoom != null) state.panorama.setZoom(b.zoom);
}

function renderBookmarks() {
  const list = state.progress.bookmarks;
  state.minimap.setBookmarks(list, openBookmark);
  const el = $('#bookmarks');
  if (!list.length) {
    el.innerHTML = '<p class="muted">Nessun segnaposto. Premi <kbd>B</kbd> o <kbd>□ X</kbd> quando qualcosa ti sembra familiare.</p>';
    return;
  }
  el.innerHTML = list
    .map(
      (b, i) => `<div class="bm" data-i="${i}">
        <div class="bm-head"><b>★ ${i + 1}</b> <span>${esc(b.street || '')}</span></div>
        <input class="bm-note" placeholder="Nota (es. casa gialla col cancello)" value="${esc(b.note)}">
        <div class="bm-actions">
          <button class="go">Vai</button>
          <a class="gmaps" target="_blank" rel="noopener" href="https://www.google.com/maps/@?api=1&map_action=pano&pano=${encodeURIComponent(b.pano)}&heading=${Math.round(b.heading)}">Apri in Google Maps</a>
          <button class="del">Elimina</button>
        </div>
      </div>`,
    )
    .join('');
  el.querySelectorAll('.bm').forEach((row) => {
    const b = list[Number(row.dataset.i)];
    row.querySelector('.go').onclick = () => openBookmark(b);
    row.querySelector('.del').onclick = () => {
      list.splice(list.indexOf(b), 1);
      renderBookmarks();
      scheduleSave(true);
    };
    row.querySelector('.bm-note').oninput = (e) => {
      b.note = e.target.value;
      scheduleSave();
    };
  });
}

// ---------------------------------------------------------------- Zone di esclusione

function startZoneDraw() {
  if (!state.minimap || !state.town) return;
  const wrap = $('#minimap-wrap');
  if (!wrap.classList.contains('big')) actions.toggleMap();
  wrap.classList.add('drawing');
  $('#panel').classList.add('hidden');
  state.minimap.startDrawing((n) => {
    $('#zone-count').textContent = n;
    $('#zone-save').disabled = n < 3;
  });
}

function endZoneDraw(saveIt) {
  const pts = state.minimap.stopDrawing();
  $('#minimap-wrap').classList.remove('drawing');
  if (!saveIt) return toast('Zona annullata');
  if (pts.length < 3) return toast('Servono almeno 3 punti');
  const zones = state.progress.zones;
  zones.push({ id: Date.now().toString(36), name: `Zona ${zones.length + 1}`, points: pts.map(([a, b]) => [+a.toFixed(6), +b.toFixed(6)]) });
  applyZones();
  const excl = state.tracker.excluded.reduce((a, b) => a + b, 0);
  toast(`Zona esclusa salvata: ${excl * 15 >= 1000 ? (excl * 15 / 1000).toFixed(1) + ' km' : excl * 15 + ' m'} di strade escluse in tutto`);
}

function applyZones() {
  state.tracker.setExclusions(state.progress.zones);
  state.minimap.setZones(state.progress.zones);
  state.minimap.updateVisited(state.tracker);
  renderZones();
  updateStats(true);
  updateNext();
  scheduleSave(true);
}

function renderZones() {
  const el = $('#zones-list');
  const zones = state.progress?.zones || [];
  if (!zones.length) {
    el.innerHTML = '<p class="muted">Nessuna zona. Usa ⛔ sulla mappa per disegnarne una: le strade dentro non contano nella percentuale.</p>';
    return;
  }
  el.innerHTML = zones
    .map(
      (z, i) => `<div class="bm zone" data-i="${i}"><div class="bm-head"><b>⛔ ${esc(z.name)}</b> <span>${z.points.length} punti</span></div>
      <div class="bm-actions"><button class="show">Mostra</button><button class="ren">Rinomina</button><button class="del">Elimina</button></div></div>`,
    )
    .join('');
  el.querySelectorAll('.zone').forEach((row) => {
    const z = zones[Number(row.dataset.i)];
    row.querySelector('.show').onclick = () => {
      $('#panel').classList.add('hidden');
      if (!$('#minimap-wrap').classList.contains('big')) actions.toggleMap();
      setTimeout(() => {
        state.minimap.follow = false;
        state.minimap.map.fitBounds(z.points, { padding: [60, 60] });
      }, 400);
    };
    row.querySelector('.ren').onclick = () => {
      const n = prompt('Nome della zona', z.name);
      if (n == null) return;
      z.name = n.trim() || z.name;
      renderZones();
      scheduleSave(true);
    };
    row.querySelector('.del').onclick = () => {
      if (!confirm(`Eliminare "${z.name}"? Le sue strade torneranno a contare nella percentuale.`)) return;
      zones.splice(zones.indexOf(z), 1);
      applyZones();
    };
  });
}

// ---------------------------------------------------------------- Luoghi salvati

function openSaveDialog() {
  const pos = curPos();
  if (!state.panorama || !pos) return;
  const dlg = $('#save-dialog');
  $('#save-name').value = ($('#street').textContent || '').split(',')[0] || '';
  $('#save-note').value = '';
  dlg.classList.remove('hidden');
  controls.enabled = false;
  setTimeout(() => $('#save-name').select(), 30);
}

function closeSaveDialog() {
  $('#save-dialog').classList.add('hidden');
  controls.enabled = true;
}

function saveCurrentPlace() {
  const p = state.panorama;
  const pos = curPos();
  if (!p || !pos) return;
  const pov = p.getPov();
  const place = {
    id: Date.now().toString(36),
    name: $('#save-name').value.trim() || 'Luogo senza nome',
    note: $('#save-note').value.trim(),
    townId: state.town.id,
    townName: state.town.name,
    lat: pos.lat,
    lng: pos.lng,
    pano: p.getPano(),
    heading: pov.heading,
    pitch: pov.pitch,
    zoom: p.getZoom(),
    address: $('#street').textContent,
    t: Date.now(),
  };
  const list = storage.getPlaces();
  list.unshift(place);
  storage.setPlaces(list);
  closeSaveDialog();
  renderSaved();
  toast(`❤ Salvato: ${place.name}`);
}

async function openSaved(pl) {
  if (!state.town || pl.townId !== state.town.id) {
    const town = storage.getTown(pl.townId);
    if (!town) return toast('Dati del paese non trovati: riapri il paese dalla ricerca');
    await openTown(town);
  }
  state.alignOnLinks = false;
  state.panorama.setPano(pl.pano);
  state.panorama.setPov({ heading: pl.heading, pitch: pl.pitch || 0 });
  if (pl.zoom != null) state.panorama.setZoom(pl.zoom);
  $('#panel').classList.add('hidden');
  $('#setup').classList.add('hidden');
}

function savedHtml(list, withTown) {
  return list
    .map(
      (pl) => `<div class="bm saved" data-id="${esc(pl.id)}">
        <div class="bm-head"><b>❤ ${esc(pl.name)}</b> <span>${withTown ? esc(pl.townName) + ' · ' : ''}${new Date(pl.t).toLocaleDateString('it-IT')}</span></div>
        ${pl.note ? `<div class="saved-note">${esc(pl.note)}</div>` : ''}
        <div class="bm-actions">
          <button class="go">Vai</button>
          <a target="_blank" rel="noopener" href="https://www.google.com/maps/search/?api=1&query=${pl.lat.toFixed(6)},${pl.lng.toFixed(6)}">Maps</a>
          <a target="_blank" rel="noopener" href="https://earth.google.com/web/@${pl.lat.toFixed(6)},${pl.lng.toFixed(6)},250a,400d,35y,${Math.round(pl.heading)}h,60t,0r">Earth</a>
          <button class="ren">Rinomina</button>
          <button class="del">Elimina</button>
        </div>
      </div>`,
    )
    .join('');
}

function bindSaved(el) {
  el.querySelectorAll('.saved').forEach((row) => {
    const id = row.dataset.id;
    const find = () => storage.getPlaces().find((x) => x.id === id);
    row.querySelector('.go').onclick = () => {
      const pl = find();
      if (pl) openSaved(pl);
    };
    row.querySelector('.ren').onclick = () => {
      const list = storage.getPlaces();
      const pl = list.find((x) => x.id === id);
      const name = prompt('Nuovo nome', pl.name);
      if (name == null) return;
      pl.name = name.trim() || pl.name;
      const note = prompt('Nota (facoltativa)', pl.note || '');
      if (note != null) pl.note = note.trim();
      storage.setPlaces(list);
      renderSaved();
    };
    row.querySelector('.del').onclick = () => {
      const pl = find();
      if (!pl || !confirm(`Eliminare il luogo salvato "${pl.name}"?`)) return;
      storage.setPlaces(storage.getPlaces().filter((x) => x.id !== id));
      renderSaved();
    };
  });
}

function renderSaved() {
  const all = storage.getPlaces();
  const el = $('#saved-list');
  if (el) {
    el.innerHTML = all.length
      ? savedHtml(all, true)
      : '<p class="muted">Nessun luogo salvato. Premi <kbd>P</kbd> o ❤ quando trovi un posto che vuoi ricordare.</p>';
    bindSaved(el);
  }
  const setupEl = $('#saved-setup');
  if (setupEl) {
    setupEl.innerHTML = all.length ? '<h3>❤ Luoghi salvati</h3>' + savedHtml(all, true) : '';
    bindSaved(setupEl);
  }
  if (state.minimap && state.town) {
    state.minimap.setSaved(all.filter((x) => x.townId === state.town.id), openSaved);
  }
}

// ---------------------------------------------------------------- Salvataggio

let saveTimer = null;
function scheduleSave(now) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, now ? 0 : 2000);
}

function save() {
  if (!state.town || !state.tracker) return;
  const p = state.progress;
  p.tracker = state.tracker.exportState();
  p.updated = Date.now();
  if (!storage.setProgress(state.town.id, p)) {
    // spazio pieno: accorcio il percorso e riprovo
    p.trail = p.trail.slice(-5000);
    indexTrail();
    storage.setProgress(state.town.id, p);
  }
  storage.rememberTown(state.town, state.tracker.percent());
  $('#saved').textContent = `Salvato ${new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
}

window.addEventListener('beforeunload', save);
document.addEventListener('visibilitychange', () => document.hidden && save());

function exportProgress() {
  save();
  const data = { app: 'esploratore-street-view', version: 1, town: state.town, progress: state.progress, places: storage.getPlaces() };
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `esplorazione-${state.town.name.replace(/\W+/g, '_')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function importProgress(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'esploratore-street-view') throw new Error('File non riconosciuto');
    storage.setTown(data.town);
    storage.setProgress(data.town.id, data.progress);
    if (Array.isArray(data.places)) {
      // unisco i luoghi salvati senza duplicati
      const list = storage.getPlaces();
      const ids = new Set(list.map((x) => x.id));
      for (const pl of data.places) if (!ids.has(pl.id)) list.push(pl);
      storage.setPlaces(list);
    }
    await openTown(data.town);
    toast('Esplorazione importata');
  } catch (e) {
    alert('Importazione non riuscita: ' + e.message);
  }
}

// ---------------------------------------------------------------- Apertura paese

async function openTown(town) {
  const key = storage.getApiKey();
  if (!key) {
    $('#key-status').innerHTML = '<span class="bad">Prima inserisci la chiave Google Maps.</span>';
    $('#api-key').focus();
    return;
  }
  try {
    setLoading(`Scarico le vie di ${town.name}…`);
    storage.setTown(town);
    let streets;
    const cached = await storage.loadStreets(town.id);
    if (cached) {
      streets = storage.decodeStreets(cached);
    } else {
      streets = await fetchStreets(town, (msg) => setLoading(msg || `Scarico le vie di ${town.name}…`));
      await storage.saveStreets(town.id, streets);
    }
    const tracker = new Tracker(streets, town.boundary);
    if (!tracker.samples.length) throw new Error('Nessuna via trovata dentro il confine');

    state.town = town;
    state.tracker = tracker;
    state.lastPos = null;
    state.progress = Object.assign(
      { trail: [], panoVisits: {}, bookmarks: [], junctions: [], zones: [], last: null },
      storage.getProgress(town.id) || {},
    );
    if (!tracker.importState(state.progress.tracker) && state.progress.trail.length) {
      // l'elenco delle vie è cambiato (es. scaricato di nuovo): ricostruisco le vie
      // percorse dal tuo percorso salvato, così l'esplorazione non si perde
      let prev = null;
      for (const pt of state.progress.trail) {
        tracker.markPath(pt.j ? null : prev, pt);
        prev = pt;
      }
    }
    indexTrail();

    $('#setup').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#town-name').textContent = town.name;

    if (!state.minimap) {
      state.minimap = new MiniMap($('#minimap'), { onClick: jumpFromMap });
    }
    state.minimap.invalidate();
    tracker.setExclusions(state.progress.zones);
    state.minimap.setTown(town, tracker);
    state.minimap.setSnapPoints(tracker, town);
    state.minimap.setZones(state.progress.zones);
    renderZones();
    drawTrail();
    renderBookmarks();
    renderSaved();
    updateStats(true);

    setLoading('Carico Street View…');
    await loadGoogle(key);
    createPanorama();

    const last = state.progress.last;
    let ok = false;
    if (last?.pano) {
      state.panorama.setPano(last.pano);
      state.panorama.setPov({ heading: last.heading || 0, pitch: 0 });
      ok = true;
    } else {
      ok = !!(await goTo(town.center, { radii: [50, 150, 400, 1000], quiet: true }));
      if (!ok) {
        const first = tracker.samples[Math.floor(tracker.samples.length / 2)];
        ok = !!(await goTo(first, { radii: [100, 500, 2000], quiet: true }));
      }
    }
    setLoading(null);
    if (!ok) toast('Non trovo immagini Street View: clicca sulla mappa in un punto di una via');
    if (!localStorage.getItem('esploratore:helpSeen')) {
      $('#help').classList.remove('hidden');
      localStorage.setItem('esploratore:helpSeen', '1');
    }
  } catch (e) {
    setLoading(null);
    console.error(e);
    $('#setup').classList.remove('hidden');
    $('#town-results').innerHTML = `<p class="bad">${esc(e.message)}</p>`;
  }
}

// ---------------------------------------------------------------- Schermata iniziale

function renderRecent() {
  const towns = storage.listTowns();
  const el = $('#recent');
  if (!towns.length) {
    el.innerHTML = '';
    return;
  }
  el.innerHTML =
    '<h3>Riprendi</h3>' +
    towns
      .map(
        (t) => `<div class="recent-row"><button class="town-btn" data-id="${esc(t.id)}"><b>${esc(t.name)}</b>
        <small>${esc(t.label)}</small><span class="pct">${(t.percent || 0).toFixed(1)}%</span></button>
        <button class="forget" data-id="${esc(t.id)}" title="Elimina i dati di questo paese">✕</button></div>`,
      )
      .join('');
  el.querySelectorAll('.town-btn').forEach((b) =>
    b.addEventListener('click', () => {
      const town = storage.getTown(b.dataset.id);
      if (town) openTown(town);
    }),
  );
  el.querySelectorAll('.forget').forEach((b) =>
    b.addEventListener('click', () => {
      if (confirm('Eliminare i progressi salvati di questo paese?')) {
        storage.forgetTown(b.dataset.id);
        renderRecent();
      }
    }),
  );
}

async function doTownSearch(e) {
  e?.preventDefault();
  const q = $('#town-q').value.trim();
  if (!q) return;
  const out = $('#town-results');
  out.innerHTML = '<p class="muted">Cerco…</p>';
  try {
    const res = await searchTowns(q);
    if (!res.length) {
      out.innerHTML = '<p class="bad">Nessun comune trovato. Prova ad aggiungere la provincia, es. "Ispra, Varese".</p>';
      return;
    }
    out.innerHTML = res
      .map(
        (t, i) => `<button class="town-btn" data-i="${i}"><b>${esc(t.name)}</b><small>${esc(t.label)}</small><span class="pct">${esc(t.kind)}</span></button>`,
      )
      .join('');
    out.querySelectorAll('.town-btn').forEach((b) => b.addEventListener('click', () => openTown(res[Number(b.dataset.i)])));
  } catch (err) {
    out.innerHTML = `<p class="bad">${esc(err.message)}</p>`;
  }
}

function initSetup() {
  const key = storage.getApiKey();
  $('#api-key').value = key;
  $('#key-status').innerHTML = key
    ? '<span class="good">Chiave salvata in questo browser.</span>'
    : 'La chiave resta solo in questo browser, non viene caricata su GitHub.';
  if (!key) $('#key-help').open = true;

  $('#key-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#api-key').value.trim();
    if (!v) return;
    const changed = v !== storage.getApiKey();
    storage.setApiKey(v);
    if (googlePromise && changed) {
      location.reload(); // Google Maps si può caricare una sola volta per pagina
      return;
    }
    $('#key-status').innerHTML = v.startsWith('AIza')
      ? '<span class="good">Chiave salvata.</span>'
      : '<span class="warn">Chiave salvata, ma non sembra una chiave Google Maps (di solito inizia con "AIza"). Se Street View non parte, segui la guida qui sotto.</span>';
  });

  $('#town-form').addEventListener('submit', doTownSearch);
  renderRecent();
  renderSaved();
}

function initHud() {
  $('#btn-menu').onclick = () => {
    save();
    renderRecent();
    renderSaved();
    $('#setup').classList.remove('hidden');
  };
  $('#setup-close').onclick = () => state.town && $('#setup').classList.add('hidden');
  $('#btn-map').onclick = actions.toggleMap;
  $('#btn-ground').onclick = actions.toggleGround;
  $('#btn-ground').classList.toggle('off', localStorage.getItem('esploratore:ground') === '0');
  // pulsanti touch (telefono / tablet)
  const hold = (el, fn) => {
    let timer = null;
    const stop = () => clearInterval(timer);
    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      fn();
      timer = setInterval(fn, 450);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => el.addEventListener(ev, stop));
  };
  hold($('#t-fwd'), actions.forward);
  hold($('#t-back'), actions.back);
  $('#t-left').onclick = () => actions.turn(-45);
  $('#t-right').onclick = () => actions.turn(45);
  $('#btn-list').onclick = actions.togglePanel;
  $('#btn-help').onclick = actions.toggleHelp;
  $('#help').onclick = (e) => e.target.id === 'help' && actions.toggleHelp();
  $('#help-close').onclick = actions.toggleHelp;
  $('#panel-close').onclick = actions.togglePanel;
  $('#btn-recenter').onclick = () => state.minimap.recenter();
  $('#btn-all').onclick = () => state.minimap.showAll(state.town);
  $('#btn-full').onclick = actions.toggleMap;
  $('#btn-zone').onclick = startZoneDraw;
  $('#zone-undo').onclick = () => state.minimap.undoDrawPoint();
  $('#zone-save').onclick = () => endZoneDraw(true);
  $('#zone-cancel').onclick = () => endZoneDraw(false);
  $('#btn-zone-panel').onclick = startZoneDraw;
  $('#btn-bookmark').onclick = addBookmark;
  $('#btn-next').onclick = goNearest;
  $('#btn-junction').onclick = goLastJunction;
  setAutoSkip(localStorage.getItem('esploratore:autoskip') === '1');
  $('#btn-skip').onclick = () => {
    setAutoSkip(!state.autoSkip);
    toast(state.autoSkip ? '⏩ Salta il già visto: attivo (avanza e corre fino al primo tratto nuovo)' : '⏩ Salta il già visto: spento');
  };
  $('#btn-save').onclick = openSaveDialog;
  $('#save-ok').onclick = saveCurrentPlace;
  $('#save-cancel').onclick = closeSaveDialog;
  ['#save-name', '#save-note'].forEach((sel) =>
    $(sel).addEventListener('keydown', (e) => {
      if (e.key === 'Enter') saveCurrentPlace();
      if (e.key === 'Escape') closeSaveDialog();
    }),
  );
  $('#t-junction').onclick = goLastJunction;
  $('#next').onclick = goNearest;
  $('#btn-export').onclick = exportProgress;
  $('#btn-import').onclick = () => $('#import-file').click();
  $('#import-file').onchange = (e) => e.target.files[0] && importProgress(e.target.files[0]);
  const wipe = (all) => {
    state.tracker.reset();
    state.progress.trail = [];
    state.progress.panoVisits = {};
    state.progress.junctions = [];
    if (all) {
      state.progress.bookmarks = [];
      renderBookmarks();
    }
    state.lastPos = null;
    state.wasAgain = false;
    $('#again').classList.add('hidden');
    indexTrail();
    drawTrail();
    state.minimap.updateVisited(state.tracker);
    updateStats(true);
    updateNext();
    updateCompass();
    state.overlay?.request();
    scheduleSave(true);
    toast(all ? 'Esplorazione cancellata: si riparte da zero' : 'Vie percorse azzerate');
  };
  $('#btn-reset').onclick = () => {
    if (confirm('Azzerare le vie percorse e il percorso di questo paese? I segnaposto restano.')) wipe(false);
  };
  // doppia conferma: cancella tutto, segnaposto compresi
  $('#btn-wipe').onclick = () => {
    const name = state.town.name;
    if (!confirm(`Cancellare TUTTA l'esplorazione di ${name}? Vie percorse, percorso e segnaposto. I luoghi salvati ❤ restano.`)) return;
    if (!confirm(`Ultima conferma: l'esplorazione di ${name} verrà cancellata e non si potrà recuperare. Procedo?`)) return;
    wipe(true);
  };

  const placeSearch = async (q) => {
    const out = $('#place-results');
    out.innerHTML = '<p class="muted">Cerco…</p>';
    try {
      const res = (await searchPlaces(q, state.town.bbox)).filter((r) => pointInGeo(r.pos, state.town.boundary));
      const go = (r) => goTo(r.pos, { radii: [30, 80, 200] });
      state.minimap.setPlaces(res, go);
      out.innerHTML = res.length
        ? res.map((r, i) => `<button class="place" data-i="${i}"><b>${esc(r.name)}</b><small>${esc(r.kind)}</small></button>`).join('')
        : '<p class="muted">Niente trovato nel paese.</p>';
      out.querySelectorAll('.place').forEach((b) => (b.onclick = () => go(res[Number(b.dataset.i)])));
    } catch (e) {
      out.innerHTML = `<p class="bad">${esc(e.message)}</p>`;
    }
  };
  $('#place-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const q = $('#place-q').value.trim();
    if (q) placeSearch(q);
  });
  document.querySelectorAll('.chip').forEach((c) =>
    c.addEventListener('click', () => {
      $('#place-q').value = c.textContent;
      placeSearch(c.textContent);
    }),
  );
}

// ---------------------------------------------------------------- Avvio

window.addEventListener('error', (e) => toast(`Errore: ${e.message}`));
window.addEventListener('unhandledrejection', (e) => toast(`Errore: ${e.reason?.message || e.reason}`));

window.__esploratore = state; // per diagnosi dalla console
const controls = new Controls(actions);
controls.onGamepadChange = (id, on) => {
  const el = $('#pad');
  el.classList.toggle('hidden', !on);
  el.title = id;
  toast(on ? '🎮 Joypad collegato' : 'Joypad scollegato');
};

initSetup();
initHud();
