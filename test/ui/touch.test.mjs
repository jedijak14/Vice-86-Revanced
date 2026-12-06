// Touch controls: the steering strip, the floating on-foot stick, and the mode-aware right thumb.
//
// A phone has no keyboard: on foot the old overlay only knew how to drive a parked car. These tests run
// touch.js against a small stub document that counts every DOM write, checking both what reaches the
// game's input module and that an unchanged frame touches no DOM at all.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createTouchControls, stickVector, steerFromPad, STICK_FOLLOW } from '../../web/src/ui/touch.js';

/** Minimal DOM good enough for ui/dom.js + touch.js, with a write counter for steady-state checks. */
function stubDocument() {
  const stats = { writes: 0 };
  function makeNode(tag) {
    const classes = new Set();
    const listeners = new Map();
    const styleProps = new Map();
    const node = {
      tagName: tag, children: [], parentNode: null, ownerDocument: doc, attrs: {}, disabled: false, type: '',
      _text: '',
      classList: {
        add(...names) { for (const n of names) if (!classes.has(n)) { classes.add(n); stats.writes++; } },
        remove(...names) { for (const n of names) if (classes.delete(n)) stats.writes++; },
        toggle(name, force) {
          const on = force === undefined ? !classes.has(name) : !!force;
          if (on !== classes.has(name)) { if (on) classes.add(name); else classes.delete(name); stats.writes++; }
          return on;
        },
        contains(name) { return classes.has(name); },
      },
      style: {
        set gridArea(v) { stats.writes++; styleProps.set('grid-area', v); },
        get gridArea() { return styleProps.get('grid-area') || ''; },
        setProperty(k, v) { if (styleProps.get(k) !== v) { styleProps.set(k, v); stats.writes++; } },
        getProperty(k) { return styleProps.get(k) || ''; },
      },
      get className() { return [...classes].join(' '); },
      set className(v) { classes.clear(); for (const n of String(v).split(/\s+/).filter(Boolean)) classes.add(n); stats.writes++; },
      get textContent() { return node._text; },
      set textContent(v) { if (node._text !== v) { node._text = v; stats.writes++; } },
      get firstChild() { return node.children[0] || null; },
      setAttribute(k, v) { if (node.attrs[k] !== v) { node.attrs[k] = v; stats.writes++; } },
      getAttribute(k) { return node.attrs[k]; },
      appendChild(child) {
        if (!child || typeof child !== 'object' || Array.isArray(child)) throw new TypeError('appendChild expects a Node, as in a browser');
        node.children.push(child); child.parentNode = node; return child;
      },
      insertBefore(child, ref) {
        const i = node.children.indexOf(ref);
        node.children.splice(i < 0 ? node.children.length : i, 0, child);
        child.parentNode = node; return child;
      },
      replaceChild(next, old) {
        const i = node.children.indexOf(old);
        if (i >= 0) node.children[i] = next;
        next.parentNode = node; return old;
      },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      setPointerCapture() {},
      getBoundingClientRect() {
        if (classes.has('touch__steer')) return { left: 20, top: 300, width: 200, height: 60 };
        if (classes.has('touch__stick')) return { left: 0, top: 0, width: 100, height: 100 }; // -> R = 42 px
        return { left: 0, top: 0, width: 0, height: 0 };
      },
      fire(type, init = {}) {
        const event = { pointerId: 1, clientX: 0, clientY: 0, preventDefault() {}, ...init };
        for (const fn of listeners.get(type) || []) fn(event);
      },
    };
    return node;
  }
  const doc = {
    stats,
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
    createTextNode: (text) => ({ nodeType: 3, textContent: text }),
  };
  return doc;
}

function findByClass(root, name) {
  if (root.classList && root.classList.contains(name)) return root;
  for (const child of root.children || []) {
    const hit = child && typeof child === 'object' && findByClass(child, name);
    if (hit) return hit;
  }
  return null;
}

function rig() {
  const doc = stubDocument();
  const parent = doc.createElement('div');
  const inputs = [], presses = [];
  let pauses = 0;
  const touch = createTouchControls({
    doc, parent,
    actions: {
      touchInput: (s) => inputs.push({ ...s }),
      press: (name) => presses.push(name),
      pause: () => { pauses++; },
    },
  });
  touch.setActive(true);
  return { doc, touch, inputs, presses, pauses: () => pauses };
}

const down = (node, x = 0, y = 0, id = 1) => node.fire('pointerdown', { pointerId: id, clientX: x, clientY: y });
const move = (node, x, y, id = 1) => node.fire('pointermove', { pointerId: id, clientX: x, clientY: y });
const up = (node, id = 1) => node.fire('pointerup', { pointerId: id });
const tap = (node) => node.fire('click');

test('stickVector: dead zone, signs, and no faster on the diagonal', () => {
  const v = stickVector(1, -2, 50);
  assert.deepEqual({ ...v }, { throttle: 0, brake: 0, steer: 0 }, 'a resting thumb inside the dead zone stands still');
  const ahead = stickVector(0, -50, 50);
  assert.ok(ahead.throttle > 0.99 && ahead.brake === 0 && ahead.steer === 0, 'up is forward (throttle)');
  const back = stickVector(0, 50, 50);
  assert.ok(back.brake > 0.99 && back.throttle === 0, 'down is back (brake)');
  const left = stickVector(-50, 0, 50);
  assert.ok(left.steer > 0.99, 'left on the screen is +steer (left), matching A and the steering strip');
  const right = stickVector(50, 0, 50);
  assert.ok(right.steer < -0.99, 'right on the screen is -steer (right), matching D');
  const diag = stickVector(200, -200, 50);
  assert.ok(Math.hypot(diag.throttle - diag.brake, diag.steer) <= 1.001, 'clamped to the unit circle');
  assert.deepEqual({ ...stickVector(10, 10, 0) }, { throttle: 0, brake: 0, steer: 0 }, 'zero radius is safe');
});

test('driving keeps the steering strip and pedals, and leaving the car releases them', () => {
  const { touch, inputs } = rig();
  const strip = findByClass(touch.el, 'touch__steer');
  const throttle = findByClass(touch.el, 'touch__button--main');
  down(strip, 20, 300);              // hard left on the strip (left = 20, width = 200)
  down(throttle, 0, 0, 2);
  assert.equal(touch.state.steer, steerFromPad(20, 20, 200));
  assert.ok(touch.state.steer > 0.9 && touch.state.throttle === 1, 'steering and throttle hold together on two fingers');

  touch.setContext({ mode: 'foot', armed: false });
  assert.equal(touch.state.steer, 0, 'getting out drops the steering strip');
  assert.equal(touch.state.throttle, 0, 'and drops the throttle');
  assert.equal(touch.el.classList.contains('is-foot'), true, 'the overlay is now in on-foot dress');
  up(throttle, 2);
  assert.equal(touch.state.handbrake, 0, 'lifting the old pedal finger later does not fire a gun');
  assert.ok(inputs.length >= 2, 'every change was reported');
});

test('on foot: a floating stick spawns under the left thumb, follows past 1.35R, and releases clean', () => {
  const { touch } = rig();
  touch.setContext({ mode: 'foot', armed: true });
  const zone = findByClass(touch.el, 'touch__movezone');
  const base = findByClass(touch.el, 'touch__stick');
  const R = 42;                       // 100 px box * 0.42

  down(zone, 150, 300, 7);
  assert.equal(base.style.getProperty('--stick-left'), '150px', 'the base appears where the thumb landed');
  assert.equal(touch.state.throttle, 0, 'touching down does not step until the thumb moves');

  move(zone, 150, 300 - R, 7);
  assert.ok(touch.state.throttle > 0.99 && touch.state.brake === 0, 'full throw up walks forward');
  move(zone, 150 + R * 0.6, 300, 7);
  assert.ok(touch.state.steer < -0.5 && touch.state.throttle < 0.05, 'pulling across to the right strafes right');

  // Far past 1.35R: the base chases the thumb so there is no dead travel to reverse.
  move(zone, 150 + R * 3, 300, 7);
  const newLeft = parseFloat(base.style.getProperty('--stick-left'));
  assert.ok(Math.abs((150 + R * 3 - newLeft) - R * STICK_FOLLOW) <= 1.5, 'the base followed to 1.35 radii behind the thumb');

  up(zone, 7);
  assert.equal(touch.state.throttle, 0);
  assert.equal(touch.state.brake, 0);
  assert.equal(touch.state.steer, 0);
  assert.equal(zone.classList.contains('is-held'), false);
});

test('on foot: Draw becomes Fire, and Run, Crouch, Stow, Reload, Enter and Shop all reach the game', () => {
  const { touch, presses } = rig();
  const main = findByClass(touch.el, 'touch__button--main');
  const runBtn = findByClass(touch.el, 'touch__button--brake');
  const crouch = findByClass(touch.el, 'touch__button--hand');
  const holster = findByClass(touch.el, 'touch__button--boost');
  const reload = findByClass(touch.el, 'touch__button--aux');
  const enter = findByClass(touch.el, 'touch__pill--enter');
  const use = findByClass(touch.el, 'touch__pill--use');

  touch.setContext({ mode: 'foot', armed: false, enter: '', use: '' });
  assert.equal(reload.classList.contains('is-on'), false, 'no Reload button with an empty hand');
  assert.equal(enter.classList.contains('is-on'), false, 'no Enter pill away from a door');
  down(main, 0, 0, 3);
  up(main, 3);
  assert.deepEqual(presses.splice(0), ['weapon'], 'holstered, the big thumb button draws');

  // Keep Run held on finger 4 while the other thumb draws: Run must NOT be dropped by the relayout.
  down(runBtn, 0, 0, 4);
  assert.equal(touch.state.boost, 1, 'Run is held');
  touch.setContext({ mode: 'foot', armed: true, reload: true, enter: 'Take', use: 'Shop' });
  assert.equal(touch.state.boost, 1, 'drawing did not drop a held Run');

  down(main, 0, 0, 3);
  assert.equal(touch.state.handbrake, 1, 'armed, the big thumb button fires while held');
  assert.equal(touch.state.boost, 1, 'and Run is still held beside it');
  up(main, 3);
  assert.equal(touch.state.handbrake, 0, 'lifting Fire stops firing');

  down(crouch, 0, 0, 5);
  assert.equal(touch.state.lookBack, 1, 'Crouch holds lookBack, which foot.js reads as crouch');
  up(crouch, 5);
  up(runBtn, 4);
  assert.equal(touch.state.boost, 0);

  down(holster, 0, 0, 6); up(holster, 6);
  down(reload, 0, 0, 6); up(reload, 6);
  tap(enter);
  tap(use);
  assert.deepEqual(presses.splice(0), ['weapon', 'recover', 'foot', 'shop'], 'Stow, Reload, Take and Shop');
  assert.equal(enter.classList.contains('is-ready'), true, 'an offered door lights the Enter pill');

  // Mid-door both hands are busy: contextual prompts step back rather than double-booking him.
  touch.setContext({ mode: 'foot', armed: true, busy: true, enter: 'Getting in', use: 'Shop' });
  assert.equal(enter.classList.contains('is-on'), false, 'no Enter pill while already getting in');
  assert.equal(use.classList.contains('is-on'), false, 'and no Shop pill mid-door');
});

test('plane, boat and motorcycle reuse the same cluster with their own levers', () => {
  const { touch, presses } = rig();
  const main = findByClass(touch.el, 'touch__button--main');
  const powerUp = findByClass(touch.el, 'touch__button--boost');
  const powerDown = findByClass(touch.el, 'touch__button--hand');
  const gear = findByClass(touch.el, 'touch__button--aux');
  touch.setContext({ mode: 'plane', enter: 'Climb out' });
  down(powerUp, 0, 0, 1);
  assert.equal(touch.state.boost, 1, 'Power + is boost, which cockpit() steps up on its edge');
  up(powerUp, 1);
  down(powerDown, 0, 0, 1);
  assert.equal(touch.state.handbrake, 1, 'Power - is handbrake');
  up(powerDown, 1);
  down(gear, 0, 0, 1);
  assert.equal(touch.state.horn, 1, 'Gear is the horn key, where the undercarriage lives');
  up(gear, 1);
  down(main, 0, 0, 1);
  assert.equal(touch.state.throttle, 1, 'Nose up is throttle');
  up(main, 1);

  touch.setContext({ mode: 'bike', fallen: true, enter: 'Get off' });
  const right = findByClass(touch.el, 'touch__pill--recover');
  assert.equal(right.classList.contains('is-on'), true, 'a fallen motorcycle offers to be picked up');
  tap(right);
  assert.deepEqual(presses, ['recover']);
});

test('an unchanged frame writes no DOM, and hiding or blurring releases every held control', () => {
  const { doc, touch } = rig();
  const ctx = { mode: 'foot', armed: true, reload: false, enter: 'Enter', use: '', busy: false };
  touch.setContext(ctx);
  const before = doc.stats.writes;
  for (let i = 0; i < 120; i++) touch.setContext({ ...ctx });
  assert.equal(doc.stats.writes, before, 'two seconds of identical frames touched the DOM zero times');

  const main = findByClass(touch.el, 'touch__button--main');
  const zone = findByClass(touch.el, 'touch__movezone');
  down(zone, 100, 250, 1);
  move(zone, 100, 210, 1);
  down(main, 0, 0, 2);
  assert.ok(touch.state.throttle > 0 && touch.state.handbrake === 1);
  touch.setActive(false);
  assert.equal(touch.state.throttle, 0);
  assert.equal(touch.state.handbrake, 0);
  assert.equal(touch.el.classList.contains('is-on'), false);
});
