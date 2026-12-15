// Colora direttamente nell'immagine di Street View la strada già percorsa.
// Proietta i punti del tuo percorso (le posizioni delle foto dove sei passato)
// sul piano della strada, come se fosse una striscia dipinta a terra.

const CAM_HEIGHT = 2.5; // altezza della fotocamera Google, in metri
const HALF_WIDTH = 1.6; // mezza larghezza della striscia, in metri
const MAX_DIST = 120;
const PIECE = 2; // lunghezza dei pezzetti in cui si divide ogni tratto
const M_LAT = 111320;

export class GroundOverlay {
  constructor(container) {
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'ground';
    const pano = container.querySelector('#pano');
    container.insertBefore(this.canvas, pano ? pano.nextSibling : null);
    this.ctx = this.canvas.getContext('2d');
    this.enabled = true;
    this.pending = false;
    this.resize();
    window.addEventListener('resize', () => {
      this.resize();
      this.request();
    });
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    this.w = window.innerWidth;
    this.h = window.innerHeight;
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** getState() deve restituire { pos, pov:{heading,pitch}, zoom, trail } */
  bind(getState) {
    this.getState = getState;
  }

  setEnabled(on) {
    this.enabled = on;
    this.canvas.style.display = on ? '' : 'none';
    this.request();
  }

  request() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => {
      this.pending = false;
      this.draw();
    });
  }

  draw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.enabled || !this.getState) return;
    const st = this.getState();
    if (!st || !st.pos || !st.trail?.length) return;

    const { pos, pov, trail } = st;
    const cosLat = Math.cos((pos.lat * Math.PI) / 180);
    const toLocal = (p) => ({ e: (p.lng - pos.lng) * M_LAT * cosLat, n: (p.lat - pos.lat) * M_LAT });

    const fov = (180 / Math.pow(2, st.zoom ?? 1)) * (Math.PI / 180);
    const f = this.w / 2 / Math.tan(fov / 2);
    const H = (pov.heading * Math.PI) / 180;
    const P = (pov.pitch * Math.PI) / 180;
    const sinH = Math.sin(H), cosH = Math.cos(H);
    const sinP = Math.sin(P), cosP = Math.cos(P);

    const project = (e, n) => {
      const x = e * cosH - n * sinH;
      const fw = e * sinH + n * cosH;
      const u = -CAM_HEIGHT;
      const fw2 = fw * cosP + u * sinP;
      const up2 = u * cosP - fw * sinP;
      if (fw2 < 0.6) return null;
      return [this.w / 2 + (f * x) / fw2, this.h / 2 - (f * up2) / fw2];
    };

    ctx.fillStyle = 'rgba(46, 196, 182, 0.33)';
    ctx.beginPath();
    for (let i = 1; i < trail.length; i++) {
      const b = trail[i];
      if (b.j) continue; // salto (teletrasporto): niente striscia
      const a = trail[i - 1];
      const A = toLocal(a);
      const B = toLocal(b);
      const dA = Math.hypot(A.e, A.n);
      const dB = Math.hypot(B.e, B.n);
      if (dA > MAX_DIST && dB > MAX_DIST) continue;
      const len = Math.hypot(B.e - A.e, B.n - A.n);
      if (len < 0.5 || len > 60) continue;
      // perpendicolare
      const pe = (-(B.n - A.n) / len) * HALF_WIDTH;
      const pn = ((B.e - A.e) / len) * HALF_WIDTH;
      const steps = Math.max(1, Math.ceil(len / PIECE));
      for (let k = 0; k < steps; k++) {
        const t0 = k / steps;
        const t1 = (k + 1) / steps;
        const e0 = A.e + (B.e - A.e) * t0, n0 = A.n + (B.n - A.n) * t0;
        const e1 = A.e + (B.e - A.e) * t1, n1 = A.n + (B.n - A.n) * t1;
        const p1 = project(e0 + pe, n0 + pn);
        const p2 = project(e1 + pe, n1 + pn);
        const p3 = project(e1 - pe, n1 - pn);
        const p4 = project(e0 - pe, n0 - pn);
        if (!p1 || !p2 || !p3 || !p4) continue;
        ctx.moveTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        ctx.lineTo(p3[0], p3[1]);
        ctx.lineTo(p4[0], p4[1]);
        ctx.closePath();
      }
    }
    // "nonzero" evita che i pezzi sovrapposti diventino più scuri a scacchi
    ctx.fill('nonzero');
  }
}
