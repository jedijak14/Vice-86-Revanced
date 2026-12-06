// On-screen controls for touch devices: driving, walking, flying, boating and riding.
//
// Interface to the game (documented here because the game's input module consumes it):
//
//   actions.touchInput(state)
//       state = { steer, throttle, brake, handbrake, boost, lookBack, horn }
//       steer     -1..1, positive = left (the car's +X, and a walker's strafe left), analogue
//       throttle  0..1   car throttle / walk forward / plane nose up
//       brake     0..1   car brake & reverse / walk back / plane nose down
//       handbrake 0 or 1 car & boat brake / on-foot fire / plane throttle lever down
//       boost     0 or 1 nitrous / on-foot run / plane throttle lever up
//       lookBack  0 or 1 look back in a vehicle / on-foot crouch
//       horn      0 or 1 horn / plane undercarriage lever
//     Called only when a value changes. The same object is passed every time and stays valid
//     between calls: values are held until the next call. Every field returns to 0 when the fingers
//     lift, when the control layout changes mode, when the HUD is hidden and when the page hides.
//
//   actions.press(name)         one-shot: 'camera', 'race', 'foot', 'weapon', 'recover', 'shop', 'radio'
//   actions.pause()             the pause button
//
// Layout:
//   In a vehicle: a wide steering strip under the left thumb and pedals under the right, with the
//   door / horn / radio / undercarriage in a pill row above the pedals and race, camera and pause
//   along the top edge beside the clock.
//   On foot: a floating thumbstick anywhere in the lower-left zone (Ocean Drive's walker rule — the
//   base appears under the thumb and follows it past 1.35 radii so reversing is immediate), Fire /
//   Run / Crouch / Draw / Reload under the right thumb, and Enter / Take / Shop / Bail above them.
//   Dragging any free part of the picture still turns the head or orbits the car (main.js -> canvas).
//   Every control captures its own pointer, so stick + look + fire all work at the same time.

import { el, textWriter, classWriter } from './dom.js';
import { icon } from './icons.js';

/** Share of the strip's half-width around the centre that gives no steering. */
export const STEER_DEAD_ZONE = 0.1;
/** Share of the half-width at which steering reaches full lock; the outer part is a full-lock margin. */
export const STEER_FULL_AT = 0.78;

/** Share of the thumbstick's radius inside which a resting thumb does not move the man. */
export const STICK_DEAD_ZONE = 0.14;
/** How far past full throw the thumb may go before the stick's base follows it. */
export const STICK_FOLLOW = 1.35;

/**
 * Steering value for a touch at clientX on a strip starting at `left` and `width` wide.
 * Positive is left. Linear between the dead zone and full lock; the game applies its own speed-
 * dependent smoothing, so no curve is added here.
 */
export function steerFromPad(clientX, left, width) {
  if (!(width > 0)) return 0;
  const offset = Math.min(1, Math.max(-1, ((clientX - left) / width) * 2 - 1));
  const magnitude = Math.min(1, Math.max(0, (Math.abs(offset) - STEER_DEAD_ZONE) / (STEER_FULL_AT - STEER_DEAD_ZONE)));
  // Quantised to 1/32 so a resting thumb's tremor does not produce a stream of new values.
  const stepped = Math.round(magnitude * 32) / 32;
  return offset < 0 ? stepped : -stepped || 0;
}

/**
 * Walking axes for a thumb at (dx, dy) pixels from the stick's centre, `radius` pixels to full throw.
 * Screen +Y is down (back), screen +X is right (negative steer, because +steer is left in both the car
 * and the walker's frame). Returns `{ throttle, brake, steer }` into `out`.
 */
export function stickVector(dx, dy, radius, out = {}) {
  if (!(radius > 0)) { out.throttle = 0; out.brake = 0; out.steer = 0; return out; }
  const nx = Math.max(-1, Math.min(1, dx / radius));
  const ny = Math.max(-1, Math.min(1, dy / radius));
  const length = Math.hypot(nx, ny);
  if (length <= STICK_DEAD_ZONE) { out.throttle = 0; out.brake = 0; out.steer = 0; return out; }
  // Radial dead zone and a circular clamp: diagonal walking is no faster than straight ahead.
  const scale = Math.min(1, (length - STICK_DEAD_ZONE) / (1 - STICK_DEAD_ZONE)) / length;
  const quant = (v) => Math.round(v * 32) / 32;
  let sx = quant(-nx * scale), sy = quant(-ny * scale);
  const stepped = Math.hypot(sx, sy);
  if (stepped > 1) { sx /= stepped; sy /= stepped; }   // rounding each axis must not push a diagonal past 1
  out.throttle = Math.max(0, sy);
  out.brake = Math.max(0, -sy);
  out.steer = sx || 0;
  return out;
}

/**
 * True when touch is the main way of pointing at this device (phones, tablets). Laptops with a
 * touch screen report a fine primary pointer and get the controls only after an actual touch.
 */
export function isTouchPrimary(win) {
  if (!win) return false;
  try {
    if (typeof win.matchMedia === 'function') return win.matchMedia('(pointer: coarse)').matches;
  } catch {
    // matchMedia can throw on malformed implementations; fall through to the capability test.
  }
  const nav = win.navigator;
  return Boolean(nav && nav.maxTouchPoints > 0 && /Android|iPhone|iPad|Mobile/i.test(nav.userAgent || ''));
}

/**
 * What the right-hand cluster does in each situation: `hold` names a field of `state`, `tap` names a
 * one-shot press. Kept as data so the labels, the icons and the wiring cannot drift apart.
 */
const VEHICLE_LAYOUTS = {
  car: {
    aux: { hold: 'horn', icon: 'voice', label: 'Horn' },
    boost: { hold: 'boost', icon: 'boost', label: 'Nitrous' },
    hand: { hold: 'handbrake', icon: 'handbrake', label: 'Handbrake' },
    brake: { hold: 'brake', icon: 'brake', label: 'Brake' },
    main: { hold: 'throttle', icon: 'throttle', label: 'Throttle' },
  },
  boat: {
    aux: { hold: 'horn', icon: 'voice', label: 'Horn' },
    boost: { hold: 'lookBack', icon: 'back', label: 'Look back' },
    hand: { hold: 'handbrake', icon: 'handbrake', label: 'Brake' },
    brake: { hold: 'brake', icon: 'brake', label: 'Astern' },
    main: { hold: 'throttle', icon: 'throttle', label: 'Ahead' },
  },
  bike: {
    aux: null,
    boost: { hold: 'lookBack', icon: 'back', label: 'Look back' },
    hand: { hold: 'handbrake', icon: 'handbrake', label: 'Rear brake' },
    brake: { hold: 'brake', icon: 'brake', label: 'Brake' },
    main: { hold: 'throttle', icon: 'throttle', label: 'Throttle' },
  },
  plane: {
    aux: { hold: 'horn', icon: 'chevronDown', label: 'Gear' },
    boost: { hold: 'boost', icon: 'chevronUp', label: 'Power +' },
    hand: { hold: 'handbrake', icon: 'chevronDown', label: 'Power -' },
    brake: { hold: 'brake', icon: 'chevronDown', label: 'Nose down' },
    main: { hold: 'throttle', icon: 'chevronUp', label: 'Nose up' },
  },
};

function footLayout(armed, reloadNeeded) {
  return {
    aux: armed ? { tap: 'recover', icon: 'reload', label: 'Reload', alert: reloadNeeded } : null,
    boost: { tap: 'weapon', icon: 'target', label: armed ? 'Stow' : 'Draw' },
    hand: { hold: 'lookBack', icon: 'person', label: 'Crouch' },
    brake: { hold: 'boost', icon: 'boost', label: 'Run' },
    main: armed ? { hold: 'handbrake', icon: 'target', label: 'Fire' } : { tap: 'weapon', icon: 'target', label: 'Draw' },
  };
}

const SLOTS = ['aux', 'boost', 'hand', 'brake', 'main'];

/**
 * options: { doc, parent, actions }
 * Returns { el, state, active, setActive(on), setContext(ctx), setRaceOffer(offer), reset() }.
 */
export function createTouchControls({ doc, parent, actions }) {
  const state = { steer: 0, throttle: 0, brake: 0, handbrake: 0, boost: 0, lookBack: 0, horn: 0 };
  let mode = 'car';

  const emit = () => { if (actions.touchInput) actions.touchInput(state); };
  const set = (key, value) => {
    if (!key || state[key] === value) return;
    state[key] = value;
    emit();
  };
  const press = (name) => { if (name && actions.press) actions.press(name); };

  // ---- steering strip (vehicles)
  const knob = el(doc, 'span', 'touch__knob');
  const steer = el(doc, 'div', 'touch__steer',
    icon(doc, 'chevronLeft', 'touch__arrow'), el(doc, 'span', 'touch__rail', knob), icon(doc, 'chevronRight', 'touch__arrow'));
  let steerPointer = null;
  let steerLeft = 0, steerWidth = 0;

  const steerTo = (clientX) => {
    const value = steerFromPad(clientX, steerLeft, steerWidth);
    if (value === state.steer) return;
    knob.style.setProperty('--steer', String(-value));   // the knob moves right for negative (right) steer
    set('steer', value);
  };
  const steerRelease = (event) => {
    if (event && event.pointerId !== steerPointer) return;
    steerPointer = null;
    steer.classList.remove('is-held');
    knob.style.setProperty('--steer', '0');
    set('steer', 0);
  };
  steer.addEventListener('pointerdown', (event) => {
    if (steerPointer !== null) return;
    steerPointer = event.pointerId;
    // One layout read per gesture: the strip does not move while a finger is on it.
    const box = steer.getBoundingClientRect();
    steerLeft = box.left; steerWidth = box.width;
    if (steer.setPointerCapture) steer.setPointerCapture(event.pointerId);
    steer.classList.add('is-held');
    steerTo(event.clientX);
    event.preventDefault();
  });
  steer.addEventListener('pointermove', (event) => { if (event.pointerId === steerPointer) steerTo(event.clientX); });
  steer.addEventListener('pointerup', steerRelease);
  steer.addEventListener('pointercancel', steerRelease);
  steer.addEventListener('lostpointercapture', steerRelease);

  // ---- floating thumbstick (on foot)
  const stickKnob = el(doc, 'span', 'touch__stick-knob');
  const stickBase = el(doc, 'div', 'touch__stick', el(doc, 'span', 'touch__stick-ring'), stickKnob);
  const moveZone = el(doc, 'div', 'touch__movezone', stickBase);
  let stickPointer = null;
  let stickX = 0, stickY = 0, stickR = 52;
  const stickAxes = { throttle: 0, brake: 0, steer: 0 };

  const stickTo = (x, y) => {
    let dx = x - stickX, dy = y - stickY;
    const limit = stickR * STICK_FOLLOW;
    const dist = Math.hypot(dx, dy);
    if (dist > limit) {
      // Past 1.35 radii the base slides after the thumb, so pulling back reverses without dead travel.
      stickX = x - (dx / dist) * limit;
      stickY = y - (dy / dist) * limit;
      stickBase.style.setProperty('--stick-left', `${Math.round(stickX)}px`);
      stickBase.style.setProperty('--stick-top', `${Math.round(stickY)}px`);
      dx = x - stickX; dy = y - stickY;
    }
    const kx = Math.max(-stickR, Math.min(stickR, dx));
    const ky = Math.max(-stickR, Math.min(stickR, dy));
    stickKnob.style.setProperty('--stick-x', `${Math.round(kx)}px`);
    stickKnob.style.setProperty('--stick-y', `${Math.round(ky)}px`);
    stickVector(dx, dy, stickR, stickAxes);
    // One emit for all three axes, so a single frame never sees half a diagonal.
    if (state.throttle !== stickAxes.throttle || state.brake !== stickAxes.brake || state.steer !== stickAxes.steer) {
      state.throttle = stickAxes.throttle;
      state.brake = stickAxes.brake;
      state.steer = stickAxes.steer;
      emit();
    }
  };
  const stickRelease = (event) => {
    if (event && event.pointerId !== stickPointer) return;
    stickPointer = null;
    moveZone.classList.remove('is-held');
    stickKnob.style.setProperty('--stick-x', '0px');
    stickKnob.style.setProperty('--stick-y', '0px');
    if (state.throttle || state.brake || state.steer) {
      state.throttle = 0; state.brake = 0; state.steer = 0;
      emit();
    }
  };
  moveZone.addEventListener('pointerdown', (event) => {
    if (stickPointer !== null || mode !== 'foot') return;
    stickPointer = event.pointerId;
    const box = stickBase.getBoundingClientRect();
    if (box.width > 0) stickR = box.width * 0.42;
    stickX = event.clientX; stickY = event.clientY;
    stickBase.style.setProperty('--stick-left', `${Math.round(stickX)}px`);
    stickBase.style.setProperty('--stick-top', `${Math.round(stickY)}px`);
    if (moveZone.setPointerCapture) moveZone.setPointerCapture(event.pointerId);
    moveZone.classList.add('is-held');
    stickTo(event.clientX, event.clientY);
    event.preventDefault();
  });
  moveZone.addEventListener('pointermove', (event) => { if (event.pointerId === stickPointer) stickTo(event.clientX, event.clientY); });
  moveZone.addEventListener('pointerup', stickRelease);
  moveZone.addEventListener('pointercancel', stickRelease);
  moveZone.addEventListener('lostpointercapture', stickRelease);

  // ---- buttons
  const releases = [() => steerRelease(null), () => stickRelease(null)];

  /** A right-thumb button whose binding is swapped in place when the player leaves or enters a vehicle. */
  function modeButton(slot, gridArea) {
    const labelNode = el(doc, 'span', 'touch__label', '');
    const button = el(doc, 'div', `touch__button touch__button--${slot}`, labelNode);
    button.style.gridArea = gridArea;
    const writeLabel = textWriter(labelNode);
    const writeShown = classWriter(button, 'is-on', false);
    const writeAlert = classWriter(button, 'is-alert', false);
    let spec = null, iconName = '';
    let pointer = null;
    const release = (event, heldOverride) => {
      if (event && event.pointerId !== pointer) return;
      const heldKey = heldOverride !== undefined ? heldOverride : (spec && spec.hold);
      pointer = null;
      button.classList.remove('is-held');
      if (heldKey) set(heldKey, 0);
    };
    button.addEventListener('pointerdown', (event) => {
      if (pointer !== null || !spec) return;
      pointer = event.pointerId;
      if (button.setPointerCapture) button.setPointerCapture(event.pointerId);
      button.classList.add('is-held');
      if (spec.hold) set(spec.hold, 1);
      else if (spec.tap) press(spec.tap);
      event.preventDefault();
    });
    button.addEventListener('pointerup', release);
    button.addEventListener('pointercancel', release);
    button.addEventListener('lostpointercapture', release);
    releases.push(() => release(null));
    return {
      el: button,
      get key() { return spec ? `${spec.hold || ''}:${spec.tap || ''}` : ''; },
      apply(next) {
        const oldHold = spec && spec.hold;
        if (!next || next.hold !== oldHold) release(null, oldHold || '');
        spec = next;
        writeShown(Boolean(next));
        if (!next) return;
        writeLabel(next.label);
        writeAlert(Boolean(next.alert));
        button.setAttribute('role', 'button');
        button.setAttribute('aria-label', next.label);
        if (next.icon !== iconName) {
          iconName = next.icon;
          const svgNode = icon(doc, iconName);
          if (button.firstChild && button.firstChild !== labelNode) button.replaceChild(svgNode, button.firstChild);
          else button.insertBefore(svgNode, labelNode);
        }
      },
    };
  }

  function tapButton(className, iconName, label, onTap) {
    const labelNode = el(doc, 'span', 'touch__pill-label', '');
    const button = el(doc, 'button', `touch__tap ${className}`, icon(doc, iconName), labelNode);
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.addEventListener('click', (event) => { event.preventDefault(); onTap(); });
    return { el: button, writeText: textWriter(labelNode), writeOn: classWriter(button, 'is-on', false), writeReady: classWriter(button, 'is-ready', false) };
  }

  const buttons = {
    aux: modeButton('aux', '1 / 1'),
    boost: modeButton('boost', '2 / 1'),
    hand: modeButton('hand', '1 / 2'),
    brake: modeButton('brake', '2 / 2'),
    main: modeButton('main', '1 / 3 / 3 / 4'),
  };

  const raceTap = tapButton('touch__tap--race', 'flag', 'Street race', () => press('race'));
  const camTap = tapButton('touch__tap--camera', 'camera', 'Change camera', () => press('camera'));
  const radioTap = tapButton('touch__tap--radio', 'radio', 'Radio', () => press('radio'));
  const pauseTap = tapButton('touch__tap--pause', 'pause', 'Pause', () => { if (actions.pause) actions.pause(); });

  const usePill = tapButton('touch__pill touch__pill--use', 'jobs', 'Shop', () => press('shop'));
  const rightPill = tapButton('touch__pill touch__pill--recover', 'bike', 'Pick the motorcycle up', () => press('recover'));
  const enterPill = tapButton('touch__pill touch__pill--enter', 'door', 'Enter or exit', () => press('foot'));

  const pills = el(doc, 'div', 'touch__actions', usePill.el, rightPill.el, enterPill.el);
  const pedals = el(doc, 'div', 'touch__pedals', ...SLOTS.map((s) => buttons[s].el));
  const root = el(doc, 'div', 'touch',
    el(doc, 'div', 'touch__taps', raceTap.el, camTap.el, radioTap.el, pauseTap.el),
    moveZone,
    steer,
    pills,
    pedals);
  // Stops the long-press menu and text selection that would otherwise interrupt a held pedal.
  root.addEventListener('contextmenu', (event) => event.preventDefault());
  parent.appendChild(root);

  const writeFoot = classWriter(root, 'is-foot', false);
  const writeSteer = classWriter(steer, 'is-on', true);
  let raceOffer = null;
  let raceShown = true;
  let layoutKey = '';

  function applyLayout(nextMode, armed, reloadNeeded) {
    const layout = nextMode === 'foot' ? footLayout(armed, reloadNeeded) : VEHICLE_LAYOUTS[nextMode] || VEHICLE_LAYOUTS.car;
    // Leaving a vehicle (or stepping into one) drops the pedals/stick at once. Swapping only Draw ->
    // Fire on the outer button releases *that* button alone (inside apply), so a thumb holding Run keeps
    // running while the other thumb draws.
    if (nextMode !== mode) {
      controls.reset();
      mode = nextMode;
      writeFoot(mode === 'foot');
      writeSteer(mode !== 'foot');
      raceTap.writeOn(mode === 'car');
      raceShown = mode === 'car';
      controls.setRaceOffer(raceOffer);
    }
    for (const s of SLOTS) buttons[s].apply(layout[s]);
  }

  const controls = {
    el: root,
    state,
    active: false,

    /** Releases every control and tells the game once if anything was held. */
    reset() {
      for (const release of releases) release();
    },

    /**
     * Whether a street race can be taken from where the car is standing: the button greys out, and says
     * what it is for, when there is nothing to take. (game.js feeds it from races.offer().)
     */
    setRaceOffer(offer) {
      raceOffer = offer || null;
      const on = !!raceOffer && mode === 'car';
      raceTap.el.disabled = !on;
      raceTap.writeReady(on);
      raceTap.el.setAttribute('aria-label', raceOffer
        ? `Street race: ${raceOffer.tier ? raceOffer.tier.name : 'on offer here'}` : 'No street race from here');
    },

    /**
     * What the street is offering right now (game.js, once per driving frame). Diffs everything before
     * touching the DOM: an unchanged frame costs one short string comparison and nothing else.
     */
    setContext(ctx = {}) {
      const nextMode = ctx.mode || 'car';
      const armed = !!ctx.armed, reloadNeeded = !!ctx.reload;
      const key = `${nextMode}|${armed ? 1 : 0}|${reloadNeeded ? 1 : 0}`;
      if (key !== layoutKey) {
        layoutKey = key;
        applyLayout(nextMode, armed, reloadNeeded);
      }
      const enter = ctx.busy ? '' : (ctx.enter || '');
      const use = ctx.busy ? '' : (ctx.use || '');
      const showRadio = nextMode === 'car' || nextMode === 'boat';
      const showRace = nextMode === 'car';
      if (showRace !== raceShown) {
        raceShown = showRace;
        raceTap.writeOn(showRace);
        controls.setRaceOffer(raceOffer);
      }
      radioTap.writeOn(showRadio);
      enterPill.writeOn(Boolean(enter));
      enterPill.writeText(enter);
      enterPill.writeReady(nextMode === 'foot' && Boolean(enter));
      enterPill.el.setAttribute('aria-label', enter || 'Enter or exit');
      usePill.writeOn(Boolean(use));
      usePill.writeText(use);
      usePill.el.setAttribute('aria-label', use || 'Shop');
      rightPill.writeOn(!ctx.busy && !!ctx.fallen);
    },

    setActive(on) {
      if (on === controls.active) return;
      controls.active = on;
      root.classList.toggle('is-on', on);
      if (!on) controls.reset();
    },
  };

  // Initial layout before the first game frame reports its context.
  raceTap.writeOn(true);
  controls.setRaceOffer(null);
  applyLayout('car', false, false);
  layoutKey = 'car|0|0';
  return controls;
}
