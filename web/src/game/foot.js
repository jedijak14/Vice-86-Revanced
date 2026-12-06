// On foot: the player outside a car, and the rules for being one of the pedestrians.
//
// The release drives only. That is a real limitation of the street: you cannot go into a shop, cannot leave a
// car where it stands, cannot be a person on the pavement you have been frightening for an hour. This module
// is the walking half of that. It is not a physics character controller — the world's colliders are a mesh
// soup built for a car to drive over, and a body that can be shoved by traffic is not what a walker wants —
// it is the same trick the crowd runs: the walker's own intent, resolved against the world with rays, one per
// direction, once a step. A kerb is a step up; a wall is a wall; a car is something you walk round and, at
// the right height, climb into.
//
// The body itself is the cast's: a person from world/people/cast.js, the same rigged figure the crowd walks
// about, so the player is modelled by the same vendored assets as everybody else and animated by the same
// clips. That is also why `createFoot` is handed the crowd rather than a renderer: the street's shelf of
// bodies can lend the player one and take it back, which costs no upload either way.

import { clamp, lerp, angleDelta, TAU } from '../core/math.js';
import { distanceToBody } from './boarding.js';

/** m/s. A man walks at 1.4 and sprints near 7; 4.4 was a jog, and against a 1.65 walk it barely read as
 *  running at all. The walk is brisk, the run is a sprint (~23 km/h), and an empty tank jogs rather than
 *  dropping to a walk. */
export const WALK_SPEED = 1.55, RUN_SPEED = 6.5, JOG_SPEED = 3.4, CROUCH_SPEED = 0.95;
/** Metres one full cycle of a locomotion clip covers for the player. Running_A is 0.7917 s authored over
 *  2.35 m (~3 m/s): left at 2.35 m a 6.5 m/s sprint played it at 2.2x, legs spinning under a body they did
 *  not carry. These keep playback at ~1.15x for the jog and ~1.54x for the sprint (~3.9 footfalls/s). */
export const RUN_STRIDE = 3.35, JOG_STRIDE = 2.35, WALK_STRIDE = 1.34, SNEAK_STRIDE = 1.4;
/** Metres: how far a foot is put down before it is refused, how tall a kerb may be, and the longest slice
 *  of one frame's move a single pair of rays answers for (substepped, as Ocean Drive's walker does). */
const REACH = 0.42, STEP_UP = 0.24, MOVE_SLICE = 0.2;
/** Metres a floor may be below the feet before it counts as a step rather than a fall. */
const GROUND_SNAP = 0.35;
/** Metres above the floor: the hip a wall is measured at, the chest that steps over it, the eye. */
const HIP = 0.92, CHEST = 1.32, EYE = 1.68;
/** Metres: how close to a car the player has to be to get in, and how far the door puts him out. */
/** Arm's reach to a stopped car's body (1.35 m off the flank is ~2.3 m from a saloon's centre), m/s. */
export const BOARD_DISTANCE = 1.35, BOARD_SPEED_LIMIT = 1.5;
/** Stamina: the drain and refill rates, as a fraction of the tank per second (~18 s of sprint, ~7 s to
 *  refill). Emptying it costs the sprint until a fifth of the wind is back — about 1.4 s, not a vigil. */
const RUN_DRAIN = 1 / 18, RUN_FILL = 1 / 7, RUN_RECOVER = 0.2;
/** The camera hangs this far behind, this far over the right shoulder, and this far above the feet. */
const CAM_BACK = 3.2, CAM_SIDE = 0.38, CAM_UP = 1.45, CAM_PITCH = -0.10;
/** Vertical field of view on foot, radians: ~55° at rest, opening ~8° into a full sprint like the chase
 *  car's lens opens with speed, so the pavement in the corner of the eye says how fast the legs are going. */
const FOV_TP_REST = 0.96, FOV_TP_RUN = 1.10, FOV_FP_REST = 1.08, FOV_FP_RUN = 1.22;
/** First-person head bob, metres at walking pace (stride-synced, lowest at each footfall). */
const HEAD_BOB = 0.022;
/** Roles `step` owns. Any other `play` is a caller's pose (reaching for a door, sitting down) and holds
 *  until the caller clears it or the hand asks the legs to move. */
const LOCO_ROLES = new Set(['idle', 'walk', 'back', 'run', 'sneak', 'swim', 'tread']);
const DOWN = Object.freeze([0, -1, 0]);
const NO_STRIDE = Object.freeze({});
/** Terminal velocity of a man who steps off a first-floor balcony, m/s, and the fall that hurts. */
const FALL_SPEED = 22, HARD_LAND = 7.5;
/** Metres a down-cast is sent looking for a floor: enough for a fall to be seen coming, short of the sea bed. */
const FALL_DEPTH = 26;
/** m/s: a swimmer is slower than a walker and much slower than a runner, and that is the point of water. */
export const SWIM_SPEED = 1.7, SWIM_RUN = 2.7;
/** Metres of water that make a swimmer of a man: shallower than this he wades, deeper than this he swims. */
export const SWIM_DEPTH = 0.62;
/** Metres of the body under the surface: afloat with the chin out, and diving when the key goes down. */
const SWIM_DRAFT = 0.42, DIVE_DRAFT = 1.15;

/**
 * The walker's intent, read off the same controls the car is driven with: the pedals are his legs, the
 * wheel is his strafe, the nitrous is his run and the look-back is his crouch. Nothing is remapped and no
 * sign is turned over, because a pedestrian who had to learn new keys would be a mode rather than the same
 * street with a man in it — and because every device this game reads already agrees about which way is
 * left: the keys bind A to `left`, the stick's axis is negated on the way in, and the touch strip says so
 * in its own header. A left on the wheel is a left on the pavement is a left in the driver's seat.
 * @param {{throttle?: number, brake?: number, steer?: number, boost?: number, lookBack?: number}} controls
 * @param {object} [out]  the intent to fill, so the frame does not allocate one sixty times a second
 * @returns {{forward: number, strafe: number, run: number, crouch: number}} `out`
 */
export function walkIntent(controls, out = {}) {
  out.forward = (controls.throttle || 0) - (controls.brake || 0);
  out.strafe = controls.steer || 0;
  out.run = controls.boost || 0;
  out.crouch = controls.lookBack || 0;
  return out;
}

/**
 * @param {{
 *   physics?: object,                 the world; only `raycast(origin, dir, maxDist, exclude)` is used
 *   crowd?: object,                   the street's people: `takePerson`/`handPersonBack` for the player's body
 *   land?: number,                    the street's ground height
 *   height?: number,                  the player's height in metres (the cast's figure is scaled to it)
 *   seed?: number,
 *   onLand?: (y: number, hard: boolean) => void,   footfall, for audio and the shake
 * }} deps
 */
export function createFoot(deps = {}) {
  const physics = deps.physics || null;
  const crowd = deps.crowd || null;
  const land = Number.isFinite(deps.land) ? deps.land : 0;
  /**
   * The lowest the street's own ground can be: the sea. A cast that finds no floor anywhere below the feet
   * is not a floor — past the end of the island the world has nothing under a man and he drops — but the
   * street's level is never below this, so an unstreamed tile is a soft landing and not a hole.
   */
  const underfloor = Number.isFinite(deps.floor) ? deps.floor : -Infinity;
  /** The water's surface at a point, or null where the world has none: the game owns the coast map. */
  const waterAt = typeof deps.water === 'function' ? deps.water : null;
  const height = deps.height || 1.78;
  const onLand = deps.onLand || null;
  const cast = [0, 0, 0], dir = [0, 0, 0], out = [0, 0, 0];
  /** Reused `clear` answer: substepping a sprint asks it several times a frame and allocates nothing. */
  const wayOut = { room: 0, step: false };

  const foot = {
    /** The body's feet, world metres. Read `foot.pos` in place; it is reused. */
    pos: [0, land, 0],
    vel: [0, 0, 0],
    yaw: 0,
    /** Where the eye is looking, radians. The camera and every bullet follow this, not the legs. */
    look: { yaw: 0, pitch: CAM_PITCH },
    /** 1 run, 0 walk, -1 crouch: a mode that survives a frame of no input, not a held key. */
    gait: 0,
    stamina: 1,
    /** True while the run is locked out by an empty tank (see `step`). */
    out: false,
    /** m/s of ground covered last step — what drives the walk cycle (metres, never seconds: animate.js). */
    moving: 0,
    /** 0..1 of the walk-to-sprint lens opening, eased on ground speed actually made good. */
    fovV: 0,
    /** Stride phase (radians) and eased bob amplitude, for the first-person head and a breath in third. */
    phase: 0, bobAmp: 0, bob: 0,
    grounded: true,
    fall: 0,
    /** The cast's body, or null while the models are not loaded. */
    person: null,
    characterIndex: 0,
    wardrobe: 0,
    seed: deps.seed || 0,
    role: null,
    /** A car he could get into (see `step`): distance in metres and which side he is standing on. */
    near: null,
    state: 'idle',            // idle | walk | run | crouch | land
    /** What the down-cast hit: a physics surface kind (see physics/index.js KIND), or -1 for nothing. */
    surface: -1,
    /** Whether the body came off the street's shelf (and so must be given back). */
    borrowed: false,
    turn: 0,
    /** The surface height at the body's last step, or null on dry land; and whether he is in it. */
    water: null,
    swimming: false,
    /** The head under the surface: what empties the lung in game/vitals.js. Diving is a held crouch. */
    submerged: false,

    /** Sets the walker down somewhere: leaving a car, arriving in a room, a new game. */
    place(x, y, z, yaw = 0) {
      foot.pos[0] = x; foot.pos[1] = y; foot.pos[2] = z;
      foot.yaw = yaw; foot.look.yaw = yaw; foot.look.pitch = CAM_PITCH;
      foot.vel[0] = foot.vel[1] = foot.vel[2] = 0;
      foot.moving = 0; foot.grounded = true; foot.fall = 0; foot.near = null;
      // Being set down ends whatever pose the old place was holding (a car door's sit-down above all):
      // the body's owner calls role('idle') after this, and the next step takes its cue from the legs.
      foot.role = null;
      foot.fovV = 0; foot.phase = 0; foot.bobAmp = 0; foot.bob = 0;
      if (foot.person) foot.person.place(x, y, z, yaw);
      return foot;
    },

    /**
     * Gives the walker a body. The street's shelf is asked first, because a mesh the renderer already owns is
     * free and a second download of the same GLB is not. No body, no complaint: the pavements have people
     * before the cast finishes loading, and a player walks on invisible legs until it does.
     */
    attach(cast0, renderer, factory = null) {
      if (foot.person || !renderer) return foot.person;
      let person = null;
      if (crowd && crowd.takePerson) person = crowd.takePerson({ character: foot.characterIndex, wardrobe: foot.wardrobe, id: foot.seed });
      if (!person && factory) person = factory(renderer, cast0, foot.characterIndex, { height, wardrobe: foot.wardrobe });
      if (!person) return null;
      foot.person = person;
      foot.borrowed = !!(crowd && crowd.handPersonBack);
      person.place(foot.pos[0], foot.pos[1], foot.pos[2], foot.yaw);
      person.visible(true);
      if (foot.role) person.role(foot.role.name, foot.role.options || {});
      return person;
    },

    /** Puts the body back where it came from — into a car, out of a room, at the end of the session. */
    letGo() {
      const person = foot.person;
      if (!person) return;
      foot.person = null;
      if (foot.borrowed && crowd && crowd.handPersonBack) {
        crowd.handPersonBack({ person, character: foot.characterIndex, wardrobe: foot.wardrobe });
      } else person.remove();
      foot.borrowed = false;
      foot.role = null;
    },

    /**
     * How far along one axis the walker may actually go: the whole of it when the way is free, the length up
     * to the thing in front of him when it is not, and nothing at all when the hip is blocked by a face he
     * cannot step over. A step over it is the same answer the kerb needs, so it is taken here rather than by
     * the caller: `up` says the foot landed on something, and the caller lifts the body by the kerb's height.
     * @param {0|2} axis   X or Z
     * @param {number} want metres along it this step, signed
     */
    clear(axis, want, max = REACH) {
      wayOut.step = false;
      if (!physics || typeof physics.raycast !== 'function') { wayOut.room = want; return wayOut; }
      const len = Math.min(Math.abs(want), max), sign = Math.sign(want);
      const other = axis ? 0 : 2;                       // the axis we are *not* moving along
      cast[axis] = foot.pos[axis]; cast[other] = foot.pos[other];
      cast[1] = foot.pos[1] + HIP;
      dir[axis] = sign; dir[1] = 0; dir[other] = 0;
      const hit = foot.blocked(cast, dir, len);
      // The offer is the slice, never more: a ray that finds a wall two streets away is not permission to
      // walk there in one frame. `room` is the slice with whatever part of it the obstacle takes away.
      const room = hit < 0 ? len : Math.min(len, Math.max(0, hit - 0.3));
      if (room > 1e-4) { wayOut.room = room * sign; return wayOut; }
      wayOut.room = 0;
      if (!foot.grounded) return wayOut;
      // Blocked at the hip and clear at the head is a step, not a wall: a kerb, the lip of a drain, a
      // kerbside bollard. The foot goes over it and `step` tells the caller to lift the body with it.
      cast[1] = foot.pos[1] + CHEST + STEP_UP;
      if (foot.blocked(cast, dir, len) >= 0) return wayOut;
      wayOut.room = Math.min(len, 0.32) * sign; wayOut.step = true;
      return wayOut;
    },

    /**
     * A horizontal cast that answers for one step rather than for the world: the game's `raycast` reports the
     * nearest collider at any distance, and a wall 40 m away is not in the way of a foot going forward half
     * a metre. Returns the distance to the face, or -1 when nothing is inside the step.
     */
    blocked(origin, direction, len) {
      if (!physics || typeof physics.raycast !== 'function') return -1;
      const hit = physics.raycast(origin, direction, len + 0.3, null);
      return hit.hit && hit.dist <= len + 0.3 ? hit.dist : -1;
    },

    /** Plays a clip through the crowd's own role names, so the player and the pavement share a vocabulary.
     *  `options.stride` overrides the role's crowd cycle length for this body only (see RUN_STRIDE). */
    play(name, options = {}) {
      foot.role = name ? { name, options: { ...options } } : null;
      if (foot.person) foot.person.role(name, options);
      return foot;
    },

    /**
     * Takes any upper-body layer off (the pistol hold, a reload) without touching the full-body clip.
     * Idle no longer calls role(null) every frame — which is what keeps a reload playing — so a car
     * door that needs both arms for `interact`, `sitdown` and `standup` has to take the aim layer off
     * explicitly, or a man with a drawn gun climbs into his seat still aiming over his own shoulder.
     */
    clearUpper() {
      if (foot.person && foot.person.player) foot.person.player.clearLayer();
      return foot;
    },

    /**
     * One step. `intent` is the player's own wish, in the walker's frame; `car` is the player's car, for the
     * one thing a pedestrian must never be — inside it and walking about at the same time. `offer` is a car
     * that is not his, held out by the street (game/traffic.js's `nearestTo`) for the same measurement: a
     * man standing at somebody else's door is a man who is about to take it, and `near.tag` says which of
     * the two it was.
     * @param {number} dt seconds
     * @param {{forward?: number, strafe?: number, run?: number, crouch?: number, turn?: number, pitch?: number}} intent
     * @param {{x: number, z: number, yaw?: number, speed?: number, tag?: string}|null} [car]
     * @param {{x: number, z: number, yaw?: number, speed?: number, tag?: string}|null} [offer]
     */
    step(dt, intent = {}, car = null, offer = null) {
      const f = clamp(intent.forward || 0, -1, 1), s = clamp(intent.strafe || 0, -1, 1);
      const drive = Math.min(1, Math.hypot(f, s));
      const want = intent.run > 0.5 ? 1 : (intent.crouch > 0.5 ? -1 : 0);
      foot.gait = want;
      // An empty tank locks the run out until the wind has properly come back. Without the lock a man
      // sprints at one stride per frame — gait off when the tank reads 0, on again the frame the refill
      // touches it — which is a stutter on the screen and a flicker in the walk cycle.
      if (foot.gait > 0 && (foot.stamina <= 0 || foot.out)) foot.gait = 0;
      // Wind comes back at the same rate whether he stands or walks: tying it to how hard the legs are
      // working means a man who is refused by a wall (moving 0.05 m/s, intent full) never recovers at all.
      foot.stamina = clamp(foot.stamina + (foot.gait > 0 ? -RUN_DRAIN : RUN_FILL) * dt, 0, 1);
      if (foot.stamina <= 0) foot.out = true;
      else if (foot.out && foot.stamina >= RUN_RECOVER) foot.out = false;

      const wade = foot.swimming;                    // one step old: the depth is measured below, last frame
      // Holding run on an empty tank jogs. Before, an empty tank took the run key as a walk key: every
      // 13 s the man dropped from 4.4 to 1.65 m/s for over two seconds, then sprinted for three — once the
      // first tank was gone that cycle averaged ~3.3 m/s with the key held down, and it felt broken.
      const winded = want > 0 && foot.gait === 0;
      const speed = wade ? (foot.gait > 0 ? SWIM_RUN : SWIM_SPEED)
        : foot.gait > 0 ? RUN_SPEED : winded ? JOG_SPEED : foot.gait < 0 ? CROUCH_SPEED : WALK_SPEED;
      if (drive > 0.02) {
        // The feet turn towards the thumb, at a rate a person could manage: no instant spin, because a
        // body that snaps round has no weight in it. The thumb is a direction in the look's frame, so that
        // is the frame the heading is asked for in, and atan2(across, forward) of it is the yaw it points
        // at: a man walks the way he faces, and his feet are what catch up with the hand.
        const want_yaw = foot.look.yaw + Math.atan2(s, f);
        const turn = clamp(angleDelta(foot.yaw, want_yaw), -10 * dt, 10 * dt);
        foot.yaw += turn;
        if (foot.yaw > Math.PI) foot.yaw -= TAU; else if (foot.yaw < -Math.PI) foot.yaw += TAU;
      }
      // The renderer's own yaw convention (camera.js): `yaw 0` looks down +Z, and +X is to the LEFT of
      // that, because +Z is south on this map and a man facing south has east on his left. Forward is
      // (sin yaw, cos yaw) and the left hand is (cos yaw, -sin yaw) -- the same lateral axis a steering
      // wheel sits on, an aeroplane banks about and a motorcycle leans about, so a step to the left is on
      // the same side of the street as a driver's seat.
      //
      // He walks in the LOOK's frame and not in his feet's. The feet are turning towards the thumb, so
      // reading the thumb again in the feet's own frame turns it twice: hold one key and the man faces the
      // way he was asked and then walks off at a right angle to the hand that asked him, which is the
      // circling this convention note exists to warn about.
      const sin = Math.sin(foot.look.yaw), cos = Math.cos(foot.look.yaw);
      const wish = drive * speed;
      const mx = drive > 0.02 ? (sin * f + cos * s) / Math.hypot(f, s) * wish : 0;
      const mz = drive > 0.02 ? (cos * f - sin * s) / Math.hypot(f, s) * wish : 0;
      // Walkers do not coast: quicker to stop than to start (Ocean Drive's walker rule), and below uses
      // `foot.vel` itself — it used to smooth `vel` for the reader and then move by raw `mx`/`mz`, so the
      // body started and stopped on a dime whatever the smoothing said.
      const blend = 1 - Math.exp(-(drive > 0.02 ? 16 : 22) * dt);
      foot.vel[0] = lerp(foot.vel[0], mx, blend); foot.vel[2] = lerp(foot.vel[2], mz, blend);
      if (Math.hypot(foot.vel[0], foot.vel[2]) < 1e-3 && drive <= 0.02) foot.vel[0] = foot.vel[2] = 0;

      foot.landSeen = foot.state === 'land' || foot.state === 'fall';
      foot.turn = intent.turn || 0;
      foot.look.yaw += foot.turn * dt;
      if (foot.look.yaw > Math.PI) foot.look.yaw -= TAU; else if (foot.look.yaw < -Math.PI) foot.look.yaw += TAU;
      foot.look.pitch = clamp(foot.look.pitch + (intent.pitch || 0) * dt, -0.85, 0.55);

      // Move one axis at a time, refusing what a ray says is not free: a body pushed diagonally into a
      // wall loses the axis that hits it and keeps the one that does not. In slices of at most MOVE_SLICE,
      // because `clear` refuses to promise more than REACH (0.42 m) on one cast: loop.js allows 0.1 s
      // frames, and 0.1 s of a 6.5 m/s sprint is 0.65 m — one cast per frame silently capped a 10 fps
      // runner at 4.2 m/s whatever RUN_SPEED said.
      const x0 = foot.pos[0], z0 = foot.pos[2];
      let remX = foot.vel[0] * dt, remZ = foot.vel[2] * dt;
      const slices = Math.max(1, Math.ceil(Math.hypot(remX, remZ) / MOVE_SLICE));
      for (let i = 0; i < slices; i++) {
        const left = slices - i;
        for (let axis = 0; axis <= 2; axis += 2) {
          const want = (axis ? remZ : remX) / left;
          if (Math.abs(want) < 1e-6) continue;
          const way = foot.clear(axis, want);
          if (way.room !== 0) foot.pos[axis] += way.room;
          if (way.step) foot.pos[1] += STEP_UP;
          if (Math.abs(way.room) < Math.abs(want) - 1e-6) {
            // Refused in whole or in part: the rest of this frame along this axis meets the same face,
            // and traffic reading `vel` should see the speed the street actually allowed, not the wish.
            foot.vel[axis] = dt > 0 ? way.room / (dt / slices) : 0;
            if (axis) remZ = 0; else remX = 0;
          } else if (axis) remZ -= way.room; else remX -= way.room;
        }
      }
      // Straight-line ground covered, never |dx| + |dz|: the Manhattan sum made a diagonal run report
      // 1.41x its real speed to the legs, the gun's spread and the crowd.
      const moved = Math.hypot(foot.pos[0] - x0, foot.pos[2] - z0);
      // A zero-dt frame (paused, or a scene fade) holds the pose and pace it had rather than declaring
      // the man idle for one frame and popping back into his stride on resume.
      if (dt > 0) foot.moving = moved / dt;

      // The ground: whatever the world says is under the chest, and where the street's own floor is if the
      // cast found nothing (a pavement the tiles have not reached yet must not drop the player into the sea).
      let ground = land;
      if (physics && typeof physics.raycast === 'function') {
        // From the chest, downwards: CHEST + 1 of slack so that a kerb 0.2 high is not read as being
        // inside the body, and FALL_DEPTH of air, so that a man who has walked off the end of the island
        // sees the water coming and the tiles that have not streamed yet do not swallow him.
        const from = foot.pos[1] + CHEST;
        cast[0] = foot.pos[0]; cast[1] = from; cast[2] = foot.pos[2];
        const down = physics.raycast(cast, DOWN, CHEST + 1 + FALL_DEPTH, null);
        if (down.hit) ground = Math.max(underfloor, from - down.dist);
      }
      foot.ground = ground;
      // The water: wherever the coast map says the surface is, and deep enough to swim in rather than
      // wade. A swimmer is not a faller — gravity lets go of him and the surface takes him, at a draft
      // that leaves the chin out, or the whole body under while the dive key is held.
      const waterY = waterAt ? waterAt(foot.pos[0], foot.pos[2]) : null;
      foot.water = waterY;
      const deep = waterY !== null && ground < waterY - SWIM_DEPTH;
      foot.swimming = deep;
      foot.submerged = deep && intent.crouch > 0.5;
      if (deep) {
        const draft = foot.submerged ? DIVE_DRAFT : SWIM_DRAFT;
        const target = waterY - draft;
        foot.pos[1] += (target - foot.pos[1]) * (1 - Math.exp(-5 * dt));
        foot.vel[1] = 0;
        foot.grounded = false;
        foot.fall = 0;
        foot.state = 'swim';
      } else if (foot.pos[1] > ground + GROUND_SNAP) {
        foot.vel[1] = Math.max(-FALL_SPEED, foot.vel[1] - 24 * dt);
        foot.pos[1] += foot.vel[1] * dt;
        foot.grounded = false; foot.fall += dt;
        foot.state = 'fall';
      } else {
        const hard = foot.vel[1] < -HARD_LAND;
        const impact = -foot.vel[1];              // m/s downwards, for vitals to price the landing
        const wasAirborne = !foot.grounded;
        foot.pos[1] = ground; foot.vel[1] = 0; foot.grounded = true;
        if (wasAirborne) { foot.state = 'land'; foot.fall = 0; if (onLand) onLand(ground, hard, impact); }
      }
      // What is beside him. Boarding is offered by the world rather than guessed at by the UI: the car has
      // to be nearly stopped and he has to be at the door side, not under the wheels. Two cars may be in
      // reach -- the one he got out of, and one he is about to take off the street -- and his hand goes to
      // the nearer of them, which is what `tag` says out loud to whoever reads it.
      foot.near = null;
      let nearReach = BOARD_DISTANCE;
      for (let which = 0; which < 2; which++) {
        const c = which === 0 ? car : offer;
        if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.z)) continue;
        const dx = foot.pos[0] - c.x, dz = foot.pos[2] - c.z;
        const d = Math.hypot(dx, dz);
        if (Math.abs(c.speed || 0) >= BOARD_SPEED_LIMIT) continue;
        const yaw = c.yaw || 0;
        // A bus driver sits more than four metres ahead of the box's origin: measured from the origin
        // alone, its door could never be reached from outside. When the caller knows the half-size, reach
        // is measured from the body's oriented side; `distance` still reports the origin distance.
        const bodyD = c.halfWidth > 0 && c.halfLength > 0
          ? distanceToBody(foot.pos[0], foot.pos[2], c.x, c.z, yaw, c)
          : d;
        if (bodyD >= nearReach) continue;
        nearReach = bodyD;
        // Which side of the car he is standing on, +1 being its left: the dot of the offset with the
        // body's lateral axis, (cos yaw, -sin yaw). Along the nose would say whether he is in front of
        // the car or behind it, which is not a side, and a door is on a side — the ejected driver was
        // coming out towards whichever end of the car the player happened to be standing past.
        foot.near = { distance: d, doorDistance: bodyD, side: Math.cos(yaw) * dx - Math.sin(yaw) * dz > 0 ? 1 : -1, tag: c.tag || 'own' };
      }
      // The legs answer the speed actually made good (a winded man at 3.4 m/s is jogging, not walking,
      // and a sprinter held by a wall is not running), with a little hysteresis for an analogue stick
      // held between gaits. The air still outranks the legs: falling is falling, for one frame landing.
      if (dt > 0) {
        if (foot.state !== 'land' && foot.state !== 'fall' && foot.state !== 'swim') {
          foot.state = foot.moving <= 0.25 ? 'idle'
            : foot.gait < 0 ? 'crouch'
              : foot.moving > (foot.state === 'run' ? 1.95 : 2.3) ? 'run' : 'walk';
        }

        // The lens opens with ground speed, so a wall refused in front of the toes also closes it again.
        const fovWant = clamp((foot.moving - WALK_SPEED) / (RUN_SPEED - WALK_SPEED), 0, 1);
        foot.fovV += (fovWant - foot.fovV) * (1 - Math.exp(-5 * dt));
        // Head bob rides the same distance-driven stride as the legs (Ocean Drive's walker): lowest at each
        // footfall, nothing in the air or the water, faded in and out rather than switched.
        const stride = foot.state === 'run' ? (foot.gait > 0 ? RUN_STRIDE : JOG_STRIDE)
          : foot.state === 'crouch' ? SNEAK_STRIDE : WALK_STRIDE;
        if (foot.grounded && moved > 0) foot.phase = (foot.phase + (moved / stride) * TAU) % TAU;
        const bobWant = foot.grounded ? clamp(foot.moving / WALK_SPEED, 0, 1) : 0;
        foot.bobAmp += (bobWant - foot.bobAmp) * (1 - Math.exp(-6 * dt));
        foot.bob = -HEAD_BOB * (1 + 0.35 * foot.fovV) * foot.bobAmp * (1 - Math.abs(Math.sin(foot.phase)));

        // Locomotion is chosen from the legs unless a caller's full-body pose (reaching for a car door,
        // sitting into the seat) owns the body. That pose holds while the hand is off the legs and lets
        // go the moment the hand asks to walk — cleared here, not through play(null), so an upper-body
        // reload or aim layer survives. (Boarding zeroes forward/strafe in game.js while the door owns him.)
        const along = foot.vel[0] * Math.sin(foot.yaw) + foot.vel[2] * Math.cos(foot.yaw);
        const role = foot.state === 'swim' ? (foot.moving > 0.25 ? 'swim' : 'tread')
          : foot.state === 'run' ? 'run'
            : foot.state === 'crouch' ? 'sneak'
              : foot.state === 'walk' ? (along < -0.25 ? 'back' : 'walk') : 'idle';
        const roleStride = role === 'run' ? (foot.gait > 0 ? RUN_STRIDE : JOG_STRIDE)
          : role === 'sneak' ? SNEAK_STRIDE : null;
        if (foot.role && !LOCO_ROLES.has(foot.role.name) && drive > 0.05) foot.role = null;
        if (!foot.role || LOCO_ROLES.has(foot.role.name)) {
          const cur = foot.role;
          if (!cur || cur.name !== role || (cur.options.stride ?? null) !== roleStride) {
            // Standing used to pass null here, which dropped the rig into its bind pose until he moved.
            foot.play(role, roleStride === null ? NO_STRIDE : { stride: roleStride });
          }
        }
      }
      if (foot.person) {
        foot.person.place(foot.pos[0], foot.pos[1], foot.pos[2], foot.yaw);
        // A runner leans into his stride and a walker barely does; the clip cannot know the speed, so
        // the body's owner says it here, eased so the spine never snaps between gaits.
        if (foot.person.player) {
          const want = foot.state === 'run' ? lerp(0.08, 0.17, foot.fovV)
            : foot.state === 'walk' ? 0.035 : foot.state === 'crouch' ? 0.06 : 0;
          foot.leanV = (foot.leanV || 0) + (want - (foot.leanV || 0)) * (1 - Math.exp(-6 * dt));
          foot.person.player.lean = foot.leanV;
        }
        foot.person.frame(dt, moved);
      }
      return foot;
    },

    /** Where the eye is, for the renderer's camera and the audio listener. */
    eye(target = out) {
      const scale = height / 1.78;
      target[0] = foot.pos[0];
      target[1] = foot.pos[1] + (foot.gait < 0 ? EYE - 0.45 : EYE) * scale;
      target[2] = foot.pos[2];
      return target;
    },
    /** The direction a bullet leaves from: the eye's own, not the feet's. */
    aim(target = [0, 0, 0]) {
      const c = Math.cos(foot.look.pitch);
      // A positive pitch raises the eye, which is what the third-person camera does with the same number
      // (it drops below the shoulder as the view climbs) -- so a bullet leaves *up* when the view looks up.
      // The gun in game/weapons.js reads the identical sign off `look.pitch` for the same reason.
      target[0] = Math.sin(foot.look.yaw) * c; target[1] = Math.sin(foot.look.pitch); target[2] = Math.cos(foot.look.yaw) * c;
      return target;
    },
    /** Vertical field of view in radians for the on-foot lens ('free' camera mode). */
    fov(firstPerson = false) {
      return lerp(firstPerson ? FOV_FP_REST : FOV_TP_REST, firstPerson ? FOV_FP_RUN : FOV_TP_RUN, foot.fovV);
    },
    /** Metres of stride bob this frame. Added to both eye and aim point so the shot never wanders. */
    bobOffset() {
      return foot.bob;
    },
    /**
     * The third-person camera: over the right shoulder (so the runner's own back is not dead centre over
     * the pavement he is crossing), pulled in until the world stops being inside it. A camera that clips
     * through a wall on a pavement is worse than no walking at all, so the same ray that stops the feet
     * is asked here too.
     */
    camera(target = [0, 0, 0]) {
      const scale = height / 1.78;
      let back = CAM_BACK;
      const up = CAM_UP * scale + foot.pos[1] - land;
      const sy = Math.sin(foot.look.yaw), cy = Math.cos(foot.look.yaw);
      const eyeY = foot.pos[1] + EYE * scale;
      // Forward is (sin, cos) and left is (cos, -sin), so the right shoulder is (-cos, sin). A wall right
      // beside that shoulder takes the offset back first, before the arm behind has to shorten for it.
      let side = CAM_SIDE;
      cast[0] = foot.pos[0]; cast[1] = eyeY; cast[2] = foot.pos[2];
      if (physics && typeof physics.raycast === 'function') {
        dir[0] = -cy; dir[1] = 0; dir[2] = sy;
        const sh = physics.raycast(cast, dir, CAM_SIDE + 0.25, null);
        if (sh.hit && sh.dist < CAM_SIDE + 0.25) side = Math.max(0, sh.dist - 0.25);
      }
      const px = foot.pos[0] - cy * side, pz = foot.pos[2] + sy * side;
      const c = Math.cos(foot.look.pitch);
      if (physics && typeof physics.raycast === 'function') {
        // The way back along the *view*, which for a head is (−sin yaw·cos p, −sin p, −cos yaw·cos p):
        // looking up (positive pitch) puts the camera under the chin, so the cast that looks for a wall
        // has to go up-to-down, not down-to-up, or a shoulder camera clips straight through a facade.
        dir[0] = -sy * c; dir[1] = -Math.sin(foot.look.pitch); dir[2] = -cy * c;
        // The eye's own height, because that is where the eye is: a cast from the hip walks the camera
        // straight through a wall over its head. Low furniture is the price, and a shoulder camera that
        // ducked under every kerb would be worse than one that clips a bench.
        cast[0] = px; cast[1] = eyeY; cast[2] = pz;
        const hit = physics.raycast(cast, dir, back + 0.35, null);
        // At arm's length from a wall a 0.55 m floor used to push the lens *past* a face 0.3 m away.
        if (hit.hit && hit.dist < back) back = hit.dist > 0.8 ? Math.max(0.55, hit.dist - 0.35) : Math.max(0.2, hit.dist - 0.2);
      }
      target[0] = px - sy * c * back;
      target[1] = eyeY + up * 0.12 + back * Math.sin(-foot.look.pitch) + foot.bob * 0.35;
      target[2] = pz - cy * c * back;
      return target;
    },
    snapshot() {
      return {
        state: foot.state, gait: foot.gait, stamina: foot.stamina, moving: foot.moving,
        pos: [foot.pos[0], foot.pos[1], foot.pos[2]], yaw: foot.yaw, grounded: foot.grounded,
        near: foot.near ? Math.round(foot.near.distance * 100) / 100 : null, out: foot.out,
        body: !!foot.person, borrowed: foot.borrowed, surface: foot.surface,
        swimming: foot.swimming, submerged: foot.submerged,
        water: foot.water === null ? null : Math.round(foot.water * 100) / 100,
      };
    },
  };
  return foot;
}
