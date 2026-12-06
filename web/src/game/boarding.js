// Boarding: the second and a half between a man at a door and a man in a car.
//
// Taking a car used to be instant — one frame he is on the pavement, the next the chase camera is behind
// the wheel — and the street showed it: no door, no motion, no driver. This module owns the transition so
// that the two ways into a car look like what they are:
//
//   an empty car    he walks round to the driver's door if he is not at it, reaches for the handle and
//                   gets in. One second from the handle, two sounds.
//   an occupied one he opens the driver's door, and the man in the seat comes out of it — up out of the
//                   chair and out of the door, one horrible moment of understanding, then away at a run —
//                   while he gets in over him. Nearly two seconds, which is what a carjack is.
//
// The sequence is a clock, not an animation graph: phases with durations, events at the seams, and the
// driver's own body borrowed from the crowd's shelf for as long as the ejection needs it and handed back
// the moment it does not. game.js decides what the events mean (which car, which camera, which charge on
// the record); this file only knows what a man does at a door, and where that door and seat are on a car
// of any size — a saloon, a van or an eleven-tonne bus whose door is four metres ahead of its origin.

import { TAU, clamp, smoothstep, lerp, angleDelta } from '../core/math.js';

/** Seconds per phase from the handle. `reach` is the hand on the handle; `pull` the driver coming out;
 *  `enter` the sit into the seat. A walk round to the driver's door extends `reach` for that run only. */
export const PHASES = Object.freeze({
  empty: Object.freeze({ reach: 0.45, enter: 0.55 }),
  occupied: Object.freeze({ reach: 0.45, pull: 0.9, enter: 0.55 }),
});
/** Total seconds of each sequence from the handle, for a HUD that wants to hold a prompt through it. */
export const BOARD_SECONDS = Object.freeze({
  empty: PHASES.empty.reach + PHASES.empty.enter,
  occupied: PHASES.occupied.reach + PHASES.occupied.pull + PHASES.occupied.enter,
});
/**
 * Where the seams fall, in seconds from the hand on the handle: `hide` is the body committing to the
 * seat (the sit begins, the door stands open), `seated` is the body gone inside the car, which is the
 * only moment hiding it costs nothing. The arc between them is what "smooth" means here.
 */
export const SEAMS = Object.freeze({
  empty: Object.freeze({ reach: 0, pull: -1, hide: PHASES.empty.reach, seated: PHASES.empty.reach + PHASES.empty.enter * 0.72, done: BOARD_SECONDS.empty }),
  occupied: Object.freeze({ reach: 0, pull: PHASES.occupied.reach, hide: PHASES.occupied.reach + PHASES.occupied.pull, seated: PHASES.occupied.reach + PHASES.occupied.pull + PHASES.occupied.enter * 0.72, done: BOARD_SECONDS.occupied }),
});
/** m/s the ejected driver runs away at, and how long he is ours before the crowd takes him back. */
const DRIVER_RUN = 4.2, DRIVER_SECONDS = 3.2;
/** Seconds the ejected driver takes to come out of the seat to the pavement, then to understand it. */
const DRIVER_OUT = 0.55, DRIVER_STARTLE = 0.95;
/** m/s a man walks round a car to its driver's door, and the most time that walk adds to `reach`. */
export const APPROACH_WALK_SPEED = 3.2, APPROACH_MAX_SECONDS = 0.9;
/** Metres outboard of the body where a man stands at a door: clear of the mirror and his own shoulders. */
export const DOOR_CLEARANCE = 0.45;
/** Fallback half-size of a car whose model did not say (metres). */
const DEFAULT_HALF_WIDTH = 0.9, DEFAULT_HALF_LENGTH = 2.25;
/**
 * The KayKit chair clips, measured on the 1.78 m Rogue rig (Sit_Chair_Idle): the hips sit 0.39 m above
 * the clip's root and 0.32 m behind it, and the crown is 1.83 m above the root — a stylised head taller
 * than a standing man's eye height. Putting the root this far below the driver's eye and ahead of it
 * puts the eyes at the eye anchor and the crown under a saloon's roof while he sits in or stands up.
 */
export const SEAT_EYE_ABOVE_ROOT = 1.68, SEAT_ROOT_AHEAD = 0.36;

/**
 * Normalised door geometry of a vehicle: `halfWidth`/`halfLength`/`centreZ` from its collider (or
 * kit), and `eye` its `anchors.driverEye` ([x, y, z] in the body frame: +X left, +Y up, +Z nose).
 */
export function vehicleGeometry(g = null) {
  const eye = g && Array.isArray(g.eye) ? g.eye : null;
  return {
    halfWidth: g && g.halfWidth > 0 ? g.halfWidth : DEFAULT_HALF_WIDTH,
    halfLength: g && g.halfLength > 0 ? g.halfLength : DEFAULT_HALF_LENGTH,
    centreZ: g && Number.isFinite(g.centreZ) ? g.centreZ : 0,
    eyeX: eye && Number.isFinite(eye[0]) ? eye[0] : 0.42,
    eyeY: eye && Number.isFinite(eye[1]) ? eye[1] : 1.12,
    eyeZ: eye && Number.isFinite(eye[2]) ? eye[2] : 0.08,
  };
}

/**
 * Distance in metres from (px, pz) to the vehicle's oriented footprint (0 when standing over it).
 * Measuring reach from a long vehicle's origin instead of its side meant a bus could never be boarded
 * at its front door, which is more than four metres ahead of the box's centre.
 */
export function distanceToBody(px, pz, cx, cz, cyaw, geo = null) {
  const g = vehicleGeometry(geo);
  const dx = px - cx, dz = pz - cz;
  const c = Math.cos(cyaw), s = Math.sin(cyaw);
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c - g.centreZ;
  return Math.hypot(Math.max(0, Math.abs(lx) - g.halfWidth), Math.max(0, Math.abs(lz) - g.halfLength));
}

/**
 * World [x, z] where a man stands at a door: outboard of the body by `clearance`, level with the seat.
 * `side` +1 is the car's left (the driver's door on every car here), -1 its right.
 */
export function doorPointFor(cx, cz, cyaw, geo = null, side = 1, clearance = DOOR_CLEARANCE, out = [0, 0]) {
  const g = vehicleGeometry(geo);
  const across = (side >= 0 ? 1 : -1) * (g.halfWidth + clearance);
  const along = g.eyeZ;
  out[0] = cx + Math.cos(cyaw) * across + Math.sin(cyaw) * along;
  out[1] = cz - Math.sin(cyaw) * across + Math.cos(cyaw) * along;
  return out;
}

/**
 * World [x, y, z] of the seated body's root inside a car (`cy` is the car's ground height): down in the
 * footwell so the stylised head sits at `driverEye` under the roof rather than through it.
 */
export function seatPoseFor(cx, cy, cz, cyaw, geo = null, out = [0, 0, 0]) {
  const g = vehicleGeometry(geo);
  const across = g.eyeX, along = g.eyeZ + SEAT_ROOT_AHEAD;
  out[0] = cx + Math.cos(cyaw) * across + Math.sin(cyaw) * along;
  out[1] = cy + g.eyeY - SEAT_EYE_ABOVE_ROOT;
  out[2] = cz - Math.sin(cyaw) * across + Math.cos(cyaw) * along;
  return out;
}

/**
 * Where a man getting out of a car is set down: outside the driver's door first, outside the passenger
 * door when a wall or another car is against the driver's side (as Ocean Drive's dismount does), and
 * clear of the nose or tail if both flanks are boxed in. `isClear(x, z)` is the caller's world check;
 * without it the driver's door is returned. `out` receives `{ x, z, side, yaw }`.
 */
export function exitSpotFor(cx, cz, cyaw, geo = null, isClear = null, out = {}) {
  const g = vehicleGeometry(geo);
  const c = Math.cos(cyaw), s = Math.sin(cyaw);
  const lateral = g.halfWidth + DOOR_CLEARANCE;
  const candidates = [
    [lateral, g.eyeZ, 1],
    [-lateral, g.eyeZ, -1],
    [0, g.centreZ + g.halfLength + 0.85, 0],
    [0, g.centreZ - g.halfLength - 0.85, 0],
  ];
  let chosen = candidates[0];
  if (typeof isClear === 'function') {
    chosen = candidates.find(([lx, lz]) => isClear(cx + c * lx + s * lz, cz - s * lx + c * lz)) || candidates[0];
  }
  out.x = cx + c * chosen[0] + s * chosen[1];
  out.z = cz - s * chosen[0] + c * chosen[1];
  out.side = chosen[2];
  out.yaw = cyaw;
  return out;
}

/**
 * The walk from where the hand was raised (fx, fz) to a door (`side` +1 driver's/left, -1 passenger's),
 * around the body rather than through it. On that side it slides along the flank to the handle; from
 * the far side, the nose or the tail it rounds whichever end is nearer, staying outboard of the body.
 * @returns {{points: number[][], length: number, side: number}} waypoints after the start, ending at the door
 */
export function approachToDoor(fx, fz, cx, cz, cyaw, geo = null, side = 1) {
  const g = vehicleGeometry(geo);
  const c = Math.cos(cyaw), s = Math.sin(cyaw);
  const dx = fx - cx, dz = fz - cz;
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  const flank = g.halfWidth + DOOR_CLEARANCE;
  const doorX = (side >= 0 ? 1 : -1) * flank, doorZ = g.eyeZ;
  const frontZ = g.centreZ + g.halfLength + 0.55, rearZ = g.centreZ - g.halfLength - 0.55;
  const onDoorSide = doorX > 0 ? lx >= g.halfWidth + 0.1 : lx <= -(g.halfWidth + 0.1);
  const local = [];
  if (onDoorSide && lz < frontZ && lz > rearZ) {
    local.push([doorX, doorZ]);
  } else {
    const viaZ = Math.abs(lz - frontZ) <= Math.abs(lz - rearZ) ? frontZ : rearZ;
    if (!onDoorSide) {
      // On the far flank or inside the footprint: go outboard of the flank he is on first and *then*
      // round the bumper. Cutting straight to the far corner slices through the bodywork.
      const nearX = (lx >= 0 ? 1 : -1) * flank;
      if (lz > rearZ && lz < frontZ) local.push([nearX, viaZ]);
      local.push([doorX, viaZ]);
    } else {
      local.push([doorX, viaZ]);
    }
    if (Math.abs(viaZ - doorZ) > 0.15) local.push([doorX, doorZ]);
  }
  const points = local.map(([x, z]) => [cx + c * x + s * z, cz - s * x + c * z]);
  let length = 0, px = fx, pz = fz;
  for (const [x, z] of points) { length += Math.hypot(x - px, z - pz); px = x; pz = z; }
  return { points, length, side: doorX >= 0 ? 1 : -1 };
}

/**
 * Extra seconds before `hide` needed to walk `path.length` metres to the handle, beyond the `baseWindow`
 * the sequence already has (reach alone for an empty car, reach + pull while a driver is coming out).
 * `0` when he is already standing at the door.
 */
export function approachSeconds(path, baseWindow = PHASES.empty.reach) {
  if (!path || path.length < 0.3) return 0;
  return clamp(path.length / APPROACH_WALK_SPEED + 0.15 - baseWindow, 0, APPROACH_MAX_SECONDS);
}

/**
 * Samples a `approachToDoor` path `travelled` metres along it. `out` receives `{ x, z, yaw, remaining }`:
 * `yaw` faces along the current leg, or into the car (towards the seat) on the last half metre.
 */
export function sampleApproach(fx, fz, points, travelled, carYaw = 0, out = {}) {
  let px = fx, pz = fz, left = Math.max(0, travelled);
  for (let i = 0; i < points.length; i++) {
    const [qx, qz] = points[i];
    const seg = Math.hypot(qx - px, qz - pz);
    if (left <= seg || i === points.length - 1) {
      const u = seg > 1e-6 ? Math.min(1, left / seg) : 1;
      out.x = lerp(px, qx, u); out.z = lerp(pz, qz, u);
      out.yaw = seg > 1e-4 ? Math.atan2(qx - px, qz - pz) : carYaw;
      out.remaining = Math.max(0, seg - left);
      for (let j = i + 1; j < points.length; j++) {
        out.remaining += Math.hypot(points[j][0] - points[j - 1][0], points[j][1] - points[j - 1][1]);
      }
      return out;
    }
    left -= seg; px = qx; pz = qz;
  }
  out.x = px; out.z = pz; out.yaw = carYaw; out.remaining = 0;
  return out;
}

/**
 * @param {{crowd?: object}} deps  the street's people: `takePerson`/`handPersonBack` lend the driver a body
 */
export function createBoarding(deps = {}) {
  const crowd = deps.crowd || null;
  let t = 0;
  let plan = null;                 // the PHASES row of the sequence in flight
  let occupied = false;
  let phase = null;
  let reachSeconds = 0;            // plan.reach plus the walk round to the driver's door
  const seams = { reach: 0, pull: -1, hide: 0, seated: 0, done: 0 };
  let driver = null;               // the borrowed body in the seat, while he is being ejected
  let driverT = 0;
  let driverStage = -1;            // 0 coming out of the seat, 1 startled, 2 running
  const driverPos = [0, 0, 0];
  const seatFrom = [0, 0, 0];
  const door = [0, 0, 0];
  let hasSeat = false;
  let carYaw = 0;
  let awayYaw = 0;

  const board = {
    get active() { return plan !== null; },
    get phase() { return phase; },
    get occupied() { return occupied; },
    /** Seconds into the sequence: for a prompt that counts the door out. */
    get t() { return t; },
    /** This run's seam times (with any walk round to the driver's door included) and total seconds. */
    get seams() { return seams; },
    get duration() { return seams.done; },
    get reachSeconds() { return reachSeconds; },

    /**
     * Starts a sequence.
     * @param {boolean} wasOccupied  somebody was sitting in it
     * @param {{x: number, y: number, z: number}} at   where he is standing (the door if `opts` is omitted)
     * @param {number} away  yaw the ejected driver should run off at
     * @param {{approach?: number, seat?: number[], door?: number[], carYaw?: number}} [opts]
     *   `approach` extra seconds before the handle to walk round to the driver's door; `seat`/`door`
     *   [x, y, z] where an ejected driver starts (the seat) and lands (outside the driver's door).
     */
    begin(wasOccupied, at, away = 0, opts = null) {
      if (plan) return false;
      occupied = !!wasOccupied;
      plan = occupied ? PHASES.occupied : PHASES.empty;
      t = 0;
      phase = null;
      reachSeconds = plan.reach + clamp(opts && opts.approach || 0, 0, APPROACH_MAX_SECONDS);
      seams.reach = 0;
      seams.pull = occupied ? reachSeconds : -1;
      seams.hide = reachSeconds + (occupied ? plan.pull : 0);
      seams.seated = seams.hide + plan.enter * 0.72;
      seams.done = seams.hide + plan.enter;
      door[0] = at.x; door[1] = at.y; door[2] = at.z;
      if (opts && opts.door) { door[0] = opts.door[0]; door[1] = opts.door[1]; door[2] = opts.door[2]; }
      hasSeat = !!(opts && opts.seat);
      if (hasSeat) { seatFrom[0] = opts.seat[0]; seatFrom[1] = opts.seat[1]; seatFrom[2] = opts.seat[2]; }
      carYaw = opts && Number.isFinite(opts.carYaw) ? opts.carYaw : away;
      awayYaw = away;
      return true;
    },

    /** Gives the sequence up: the car drove off, the player was shot, a cut took him elsewhere. */
    cancel() {
      plan = null;
      phase = null;
      handDriverBack();
      return board;
    },

    /**
     * One step of the clock.
     * @param {number} dt seconds
     * @returns {string[]} the events whose seam this step crossed, in order: `reach` as the walk to the
     *   handle begins, `pull` as the driver is told to come out, `hide` as the player's body leaves the
     *   pavement for the seat, `done` when the sequence is over and the car is his to take.
     */
    step(dt) {
      const events = [];
      // The ejected driver keeps running after the door closes on him: his clock is his own, and it
      // runs whether or not a sequence is still in flight.
      stepDriver(dt);
      if (!plan) return events;
      if (phase === null) { phase = 'reach'; events.push('reach'); }   // to the handle now
      const was = t;
      t += dt;
      const at = (name, start) => {
        if (was < start && t >= start) { phase = name; events.push(name); }
      };
      if (occupied) at('pull', seams.pull);
      at('hide', seams.hide);
      at('seated', seams.seated);
      if (was < seams.done && t >= seams.done) events.push('done');
      if (events.includes('done') || t >= seams.done) { plan = null; phase = null; }
      return events;
    },

    /** The driver's body, while the ejection owns it: the HUD and the crowd both leave it alone. */
    get driver() { return driver; },
  };

  /**
   * The man in the seat. He is borrowed at the `pull` seam and handed back once he has run his ten
   * metres: a crowd person is a walker with a route, and a walker who has fled a carjack is exactly a
   * pedestrian again, which is the whole trick — the ejection costs no new kind of body.
   */
  function stepDriver(dt) {
    if (phase === 'pull' && !driver && driverStage < 0 && occupied && crowd && crowd.takePerson) {
      driver = crowd.takePerson({ id: 'jack' });
      driverT = 0;
      driverStage = 0;
      if (driver) {
        driverPos[0] = hasSeat ? seatFrom[0] : door[0];
        driverPos[1] = hasSeat ? seatFrom[1] : door[1];
        driverPos[2] = hasSeat ? seatFrom[2] : door[2];
        driver.place(driverPos[0], driverPos[1], driverPos[2], hasSeat ? carYaw : awayYaw);
        driver.visible(true);
        // `once` both starts it at 0 and holds its last frame (animate.js); never re-issued per frame,
        // because cast.js maps `once` to `restart`, which would freeze a clip on its first frame.
        driver.role('standup', { once: true });
      }
    }
    if (!driver) return;
    driverT += dt;
    if (driverStage === 0) {
      if (hasSeat) {
        const e = smoothstep(0, DRIVER_OUT, driverT);
        driverPos[0] = lerp(seatFrom[0], door[0], e);
        driverPos[1] = lerp(seatFrom[1], door[1], e);
        driverPos[2] = lerp(seatFrom[2], door[2], e);
      }
      const yaw = hasSeat ? carYaw + angleDelta(carYaw, awayYaw) * smoothstep(0.15, DRIVER_OUT, driverT) : awayYaw;
      driver.place(driverPos[0], driverPos[1], driverPos[2], yaw);
      driver.frame(dt, 0);
      if (driverT > DRIVER_OUT) { driverStage = 1; driver.role('startle', { once: true }); }
    } else if (driverStage === 1) {
      driver.frame(dt, 0);
      if (driverT > DRIVER_STARTLE) { driverStage = 2; driver.role('run'); }
    } else {
      const step = DRIVER_RUN * dt;
      driverPos[0] += Math.sin(awayYaw) * step;
      driverPos[2] += Math.cos(awayYaw) * step;
      driver.place(driverPos[0], door[1], driverPos[2], awayYaw);
      driver.frame(dt, step);
    }
    if (driverT >= DRIVER_SECONDS) handDriverBack();
  }

  function handDriverBack() {
    driverStage = -1;
    if (!driver) return;
    if (crowd && crowd.handPersonBack) crowd.handPersonBack({ person: driver });
    else if (driver.remove) driver.remove();
    driver = null;
  }

  return board;
}

/**
 * Where a body ends up when the door sequence has carried it in: the seat the machine actually has.
 *
 * Every car in this city is left-hand drive and every one of them is furnished that way — the steering
 * wheel, the column and the lit dials are built at the model's own driver's eye, which is at +X in the
 * body's frame. +X is the car's *left* on this map, because +Z is south and a yaw of zero faces south:
 * the same axis an aeroplane banks about and a motorcycle leans about, so a seat on one side of a car is a
 * seat on the same side of everything else. A model that says where its driver's eye is gets its body put
 * exactly there; a car with no eye anchor gets the same side at the usual distance.
 * @param {string} tag    'own' | 'traffic' | 'boat' | 'plane' | 'bike'
 * @param {number} cx @param {number} cz  the machine's origin, world metres
 * @param {number} cyaw   its heading, radians
 * @param {number[]|null} [eye]  the model's own `driverEye` anchor, [x, y, z] in the body's frame
 * @returns {number[]} [x, z] where the body stands while it sits
 */
export function seatFor(tag, cx, cz, cyaw, eye = null) {
  // Both are [x, z] pairs, not [x, y, z]: a heading on the ground has no height in it, and reading the
  // third element of a two-element vector gives `undefined` and then NaN, silently, all the way into the
  // body's position and from there into the place the game remembers as dry land.
  const left = [Math.cos(cyaw), -Math.sin(cyaw)];
  const fwd = [Math.sin(cyaw), Math.cos(cyaw)];
  if (tag === 'boat') return [cx - fwd[0] * 0.6, cz - fwd[1] * 0.6];
  // The left seat of a cockpit, two rows back from the panel: the pilot's, and the same side as the door
  // he climbed in through and will climb out of.
  if (tag === 'plane') return [cx + left[0] * 0.42 + fwd[0] * 1.4, cz + left[1] * 0.42 + fwd[1] * 1.4];
  // A saddle is on the centreline, a little behind the origin the physics puts between the contact patches.
  if (tag === 'bike') return [cx - fwd[0] * 0.1, cz - fwd[1] * 0.1];
  const across = eye ? eye[0] : 0.42, along = eye ? eye[2] : 0.08;
  return [cx + left[0] * across + fwd[0] * along, cz + left[1] * across + fwd[1] * along];
}

/**
 * The yaw straight out of the door side of a car: across the door, not along it. `side` is which side of
 * the car the man is standing on, +1 being its left — the same sign `foot.near.side` reports, measured
 * along the body's lateral axis rather than along its nose, because a door is on a side and not on an end.
 */
export function awayFromCar(carX, carZ, yaw, side) {
  let a = yaw + (side >= 0 ? Math.PI / 2 : -Math.PI / 2);
  if (a > Math.PI) a -= TAU;
  else if (a < -Math.PI) a += TAU;
  return a;
}
