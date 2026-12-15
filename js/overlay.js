// Colora direttamente nell'immagine di Street View la strada già percorsa.
// Proietta i punti del tuo percorso (le posizioni delle foto dove sei passato)
// sul piano della strada, come se fosse una striscia dipinta a terra.

const CAM_HEIGHT = 2.5; // altezza della fotocamera Google, in metri
const HALF_WIDTH = 1.3; // mezza larghezza della striscia, in metri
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

    // Raccolgo i pezzetti di strada percorsa con la loro distanza
    const pieces = [];
    for (let i = 1; i < trail.length; i++) {
      const b = trail[i];
      if (b.j) continue; // salto (teletrasporto): niente striscia
      const A = toLocal(trail[i - 1]);
      const B = toLocal(b);
      if (Math.hypot(A.e, A.n) > MAX_DIST && Math.hypot(B.e, B.n) > MAX_DIST) continue;
      const len = Math.hypot(B.e - A.e, B.n - A.n);
      if (len < 0.5 || len > 60) continue;
      const ue = (B.e - A.e) / len, un = (B.n - A.n) / len;
      const steps = Math.max(1, Math.ceil(len / PIECE));
      for (let k = 0; k < steps; k++) {
        const t0 = k / steps, t1 = (k + 1) / steps;
        const e0 = A.e + (B.e - A.e) * t0, n0 = A.n + (B.n - A.n) * t0;
        const e1 = A.e + (B.e - A.e) * t1, n1 = A.n + (B.n - A.n) * t1;
        pieces.push({ e0, n0, e1, n1, pe: -un, pn: ue, d: Math.hypot((e0 + e1) / 2, (n0 + n1) / 2) });
      }
    }
    // dal più lontano al più vicino
    pieces.sort((a, b) => b.d - a.d);

    const quad = (pc, half) => {
      const pe = pc.pe * half, pn = pc.pn * half;
      const q = [
        project(pc.e0 + pe, pc.n0 + pn),
        project(pc.e1 + pe, pc.n1 + pn),
        project(pc.e1 - pe, pc.n1 - pn),
        project(pc.e0 - pe, pc.n0 - pn),
      ];
      return q.every(Boolean) ? q : null;
    };
    const path = (q) => {
      ctx.moveTo(q[0][0], q[0][1]);
      ctx.lineTo(q[1][0], q[1][1]);
      ctx.lineTo(q[2][0], q[2][1]);
      ctx.lineTo(q[3][0], q[3][1]);
      ctx.closePath();
    };
    // tre strati: alone morbido, fascia, linea centrale luminosa.
    // Ogni strato è disegnato in fasce di distanza per sfumare in lontananza.
    const layers = [
      { half: HALF_WIDTH * 1.35, color: '46, 196, 182', alpha: 0.13 },
      { half: HALF_WIDTH * 0.85, color: '46, 196, 182', alpha: 0.3 },
      { half: 0.1, color: '200, 255, 246', alpha: 0.65 },
    ];
    const BANDS = 6;
    for (const L of layers) {
      for (let band = BANDS - 1; band >= 0; band--) {
        const dMin = (MAX_DIST * band) / BANDS, dMax = (MAX_DIST * (band + 1)) / BANDS;
        const fade = 1 - (band / BANDS) * 0.85;
        ctx.beginPath();
        let any = false;
        for (const pc of pieces) {
          if (pc.d < dMin || pc.d >= dMax) continue;
          const q = quad(pc, L.half);
          if (!q) continue;
          path(q);
          any = true;
        }
        if (!any) continue;
        ctx.fillStyle = `rgba(${L.color}, ${(L.alpha * fade).toFixed(3)})`;
        ctx.fill('nonzero');
      }
    }
  }
}
