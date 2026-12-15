// Comandi: tastiera, joypad (DualSense / Xbox, mappatura standard del browser).
// Il mouse è gestito direttamente da Street View (trascina per guardarti intorno,
// clic sulla strada o sulle frecce per muoverti).

const DEAD = 0.18;
const TURN_SPEED = 100; // gradi al secondo
const LOOK_SPEED = 140;
const PITCH_SPEED = 80;
const STEP_REPEAT = 420; // ms tra un passo e l'altro tenendo premuto

// Pulsanti nella mappatura "standard" (uguale per DualSense e Xbox)
const BTN = {
  A: 0, // Xbox A  / PS Croce
  B: 1, // Xbox B  / PS Cerchio
  X: 2, // Xbox X  / PS Quadrato
  Y: 3, // Xbox Y  / PS Triangolo
  LB: 4,
  RB: 5,
  LT: 6,
  RT: 7,
  BACK: 8, // View / Share
  START: 9, // Menu / Options
  L3: 10,
  R3: 11,
  UP: 12,
  DOWN: 13,
  LEFT: 14,
  RIGHT: 15,
};

export class Controls {
  /**
   * actions: { forward(), back(), turn(deg), look(dHeading, dPitch), zoom(d),
   *            bookmark(), nearest(), toggleMap(), toggleHelp(), togglePanel(), escape() }
   */
  constructor(actions) {
    this.a = actions;
    this.keys = new Set();
    this.lastStep = 0;
    this.prevButtons = [];
    this.enabled = true;
    this.onGamepadChange = null;

    window.addEventListener('keydown', (e) => this.keydown(e));
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    window.addEventListener('gamepadconnected', (e) => this.onGamepadChange?.(e.gamepad.id, true));
    window.addEventListener('gamepaddisconnected', (e) => this.onGamepadChange?.(e.gamepad.id, false));

    let last = performance.now();
    const loop = (t) => {
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      if (this.enabled) this.tick(dt, t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  typing(e) {
    const el = e.target;
    return el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
  }

  keydown(e) {
    if (this.typing(e)) {
      if (e.code === 'Escape') e.target.blur();
      return;
    }
    if (!this.enabled) return;
    const first = !this.keys.has(e.code);
    this.keys.add(e.code);
    const handled = [
      'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
      'KeyR', 'KeyF', 'KeyQ', 'KeyE', 'Space',
    ];
    if (handled.includes(e.code)) e.preventDefault();
    if (!first) return;
    switch (e.code) {
      case 'KeyW':
      case 'ArrowUp':
        this.step(1, true);
        break;
      case 'KeyS':
      case 'ArrowDown':
        this.step(-1, true);
        break;
      case 'KeyB':
      case 'Space':
        this.a.bookmark();
        break;
      case 'KeyI':
      case 'Backspace':
        e.preventDefault();
        this.a.junction();
        break;
      case 'KeyP':
        this.a.savePlace();
        break;
      case 'KeyN':
        this.a.nearest();
        break;
      case 'KeyM':
        this.a.toggleMap();
        break;
      case 'KeyG':
        this.a.toggleGround();
        break;
      case 'KeyL':
        this.a.togglePanel();
        break;
      case 'KeyH':
      case 'F1':
        e.preventDefault();
        this.a.toggleHelp();
        break;
      case 'Equal':
      case 'NumpadAdd':
        this.a.zoom(1);
        break;
      case 'Minus':
      case 'NumpadSubtract':
        this.a.zoom(-1);
        break;
      case 'Escape':
        this.a.escape();
        break;
    }
  }

  step(dir, force = false) {
    const now = performance.now();
    if (!force && now - this.lastStep < STEP_REPEAT) return;
    this.lastStep = now;
    if (dir > 0) this.a.forward();
    else this.a.back();
  }

  tick(dt, now) {
    const k = this.keys;
    // Tastiera: movimento continuo tenendo premuto
    if (k.has('KeyW') || k.has('ArrowUp')) this.step(1);
    if (k.has('KeyS') || k.has('ArrowDown')) this.step(-1);
    let turn = 0;
    if (k.has('KeyA') || k.has('ArrowLeft')) turn -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) turn += 1;
    let pitch = 0;
    if (k.has('KeyR') || k.has('KeyQ')) pitch += 1;
    if (k.has('KeyF') || k.has('KeyE')) pitch -= 1;
    if (turn || pitch) this.a.look(turn * TURN_SPEED * dt, pitch * PITCH_SPEED * dt);

    // Joypad
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp) continue;
      this.pad(gp, dt);
      break; // usa il primo joypad collegato
    }
  }

  pad(gp, dt) {
    const ax = (i) => {
      const v = gp.axes[i] || 0;
      return Math.abs(v) < DEAD ? 0 : (v - Math.sign(v) * DEAD) / (1 - DEAD);
    };
    const pressed = (i) => !!gp.buttons[i]?.pressed;
    const down = (i) => pressed(i) && !this.prevButtons[i];

    // Stick sinistro: su/giù avanti/indietro, sinistra/destra gira
    const ly = ax(1);
    const lx = ax(0);
    if (ly < -0.5) this.step(1);
    else if (ly > 0.5) this.step(-1);

    // Stick destro: guarda intorno
    const rx = ax(2);
    const ry = ax(3);
    const dh = lx * TURN_SPEED * dt + rx * LOOK_SPEED * dt;
    const dp = -ry * PITCH_SPEED * dt;
    if (dh || dp) this.a.look(dh, dp);

    // Grilletti: gira (comodo per guidare)
    const lt = gp.buttons[BTN.LT]?.value || 0;
    const rt = gp.buttons[BTN.RT]?.value || 0;
    if (lt > 0.1 || rt > 0.1) this.a.look((rt - lt) * TURN_SPEED * dt, 0);

    if (down(BTN.A) || down(BTN.UP)) this.step(1, true);
    else if (pressed(BTN.A) || pressed(BTN.UP)) this.step(1);
    if (down(BTN.B) || down(BTN.DOWN)) this.step(-1, true);
    else if (pressed(BTN.B) || pressed(BTN.DOWN)) this.step(-1);
    if (down(BTN.LEFT)) this.a.turn(-90);
    if (down(BTN.RIGHT)) this.a.turn(90);
    if (down(BTN.X)) this.a.bookmark();
    if (down(BTN.Y)) this.a.nearest();
    if (down(BTN.LB)) this.a.junction();
    if (down(BTN.RB)) this.a.zoom(0); // zoom a ciclo
    if (down(BTN.START)) this.a.toggleMap();
    if (down(BTN.BACK)) this.a.savePlace();
    if (down(BTN.R3)) this.a.togglePanel();
    if (down(BTN.L3)) this.a.turn(180);

    this.prevButtons = gp.buttons.map((b) => b.pressed);
  }
}
