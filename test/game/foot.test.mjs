import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createFoot, walkIntent, WALK_SPEED, RUN_SPEED, JOG_SPEED,
  RUN_STRIDE, JOG_STRIDE, SNEAK_STRIDE, BOARD_DISTANCE,
} from '../../web/src/game/foot.js';
import { MAX_FRAME_DT } from '../../web/src/game/loop.js';

/**
 * A world of three things, all of them measured the way the game's own physics is measured: a ray that

/**
 * A world of three solids, measured the way the game's own physics measures it: a ray that answers with a
 * distance. `yaw 0` looks down +Z (the renderer's convention, camera.js), so everything a walker meets is
 * ahead of him —
 *   the kerb   z 2.0 .. 2.4, solid from y 0 to 0.2     (a step, not a wall)
 *   the wall   z 4.0 .. 4.5, solid from y 0 to 2.5      (a wall)
 *   the floor  y 0, the kerb's top at y 0.2 over its own stretch, and the water at -6 past z = 8
 * An origin inside a box answers 0, which is what Rapier does for a ray that starts in a collider.
 */
function fakeWorld() {
  const out = { hit: false, dist: 0, normal: [0, 0, 0], kind: 0, body: null };
  const BOXES = [{ z0: 2, z1: 2.4, y0: 0, y1: 0.2 }, { z0: 4, z1: 4.5, y0: 0, y1: 2.5 }];
  const top = (oz) => (oz > 2 && oz < 2.4 ? 0.2 : oz > 8 ? -6 : 0);
  const world = {
    rays: 0,
    raycast(origin, dir, maxDist) {
      world.rays++;
      out.hit = false; out.dist = maxDist; out.kind = 0; out.body = null;
      out.normal[0] = 0; out.normal[1] = 0; out.normal[2] = 0;
      const [, oy, oz] = origin, [, dy, dz] = dir;
      const len = Math.hypot(dy, dz) || 1;
      const uy = dy / len;
      if (uy < -0.9) {                                   // the floor, or the kerb's top, or the water
        const y = top(oz);
        if (oy <= y + 1e-3) return out;
        const d = (oy - y) / -uy;
        if (d > maxDist) return out;
        out.hit = true; out.dist = d; out.kind = 0; out.normal[1] = 1;
        return out;
      }
      if (Math.abs(uy) > 0.9) return out;                 // straight up: nothing there
      for (const b of BOXES) {                            // the two faces, from the side you are on
        if (oy <= b.y0 || oy >= b.y1) continue;
        if (dz > 0) { if (oz < b.z1) return face(Math.max(0, b.z0 - oz), [0, 0, -1]); }
        else if (oz > b.z0) return face(Math.max(0, oz - b.z1), [0, 0, 1]);
      }
      return out;
      function face(d, normal) {
        if (!(d >= 0 && d <= maxDist)) return out;
        out.hit = true; out.dist = d; out.kind = 1;
        out.normal[0] = normal[0]; out.normal[1] = normal[1]; out.normal[2] = normal[2];
        return out;
      }
    },
  };
  return world;
}

/** A person as the cast hands one over: the calls the crowd and the walker make, counted for the test. */
function fakePerson() {
  const p = {
    handle: 7, frames: 0, metres: 0, roles: [], placed: null, removed: false,
    stats: { vertices: 1200, triangles: 480, seed: 0 },
    dynamic: { matrix: new Float32Array(16), visible: true },
    place(x, y, z, yaw) { p.placed = [x, y, z, yaw]; return p; },
    role(name, options) { p.roles.push({ name, options }); return p; },
    frame(dt, metres) { p.frames++; p.metres += metres; return p; },
    visible(on) { p.visible = !!on; p.dynamic.visible = !!on; return p; },
    remove() { p.removed = true; },
  };
  return p;
}

function fakeCrowd(person) {
  const shelf = { taken: 0, returned: 0 };
  return {
    shelf,
    takePerson() { shelf.taken++; return person; },
    handPersonBack(entry) { shelf.returned++; entry.person.dynamic.visible = false; },
  };
}

const march = (foot, dt, n, intent) => { for (let i = 0; i < n; i++) foot.step(dt, intent); };
const walk = (foot, seconds, intent = { forward: 1 }) => march(foot, 1 / 60, Math.round(seconds * 60), intent);

test('a walker walks: the ground passes under him at walking speed, and the legs are fed metres', () => {
  const world = fakeWorld();
  const foot = createFoot({ physics: world, land: 0 });
  foot.place(0, 0, -2, 0);
  walk(foot, 1);
  assert.ok(foot.pos[2] + 2 > WALK_SPEED * 0.55 && foot.pos[2] + 2 < WALK_SPEED * 1.25,
    `one second of walking covered ${foot.pos[2]} m`);
  assert.ok(world.rays > 60, 'the walker did not ask the world whether the way was free');
  assert.equal(foot.state, 'walk');
  assert.equal(foot.pos[1], 0, `the street is flat for a metre and a half: he is at y=${foot.pos[1]}`);
});

test('the thumb to the left is a step to the left, and he faces the way he goes', () => {
  // `strafe` arrives with the same sign the steering wheel uses, because a walker's left and a driver's
  // left are the same side of the same street: input.js makes all three devices agree (A is bound to
  // `left` and gives +1, the stick's axis is negated on the way in, and the touch strip documents itself
  // as "positive = left (the car's +X)"). And on a map whose +Z is south, a man at yaw 0 faces south with
  // east on his left, so his left hand is (cos yaw, -sin yaw) and a positive strafe is a step towards +X.
  //
  // It was handed over negated, and it was read again in the feet's own frame rather than the look's, so
  // the two errors did not even cancel: A stepped him to his right, and then his feet turned to face the
  // step and turned the thumb with them, walking him off at an angle to the key he was holding.
  const left = createFoot({ physics: fakeWorld(), land: 0 });
  left.place(0, 0, -2, 0);
  march(left, 1 / 60, 60, { strafe: 1 });
  assert.ok(left.pos[0] > WALK_SPEED * 0.5, `a left thumb carried him to x=${left.pos[0].toFixed(2)} m, and +X is his left`);
  assert.ok(Math.abs(left.pos[2] + 2) < 0.25, `without walking him along the street to z=${left.pos[2].toFixed(2)}`);
  // A quarter turn to the left is where his feet end up, and it is where he is going.
  assert.ok(Math.abs(left.yaw - Math.PI / 2) < 0.05, `his feet came round to ${left.yaw.toFixed(2)} rad`);
  const pace = Math.hypot(left.vel[0], left.vel[2]) || 1;
  const along = (Math.sin(left.yaw) * left.vel[0] + Math.cos(left.yaw) * left.vel[2]) / pace;
  assert.ok(along > 0.95, `and he is walking the way he is facing (${along.toFixed(2)} of it forwards)`);

  const right = createFoot({ physics: fakeWorld(), land: 0 });
  right.place(0, 0, -2, 0);
  march(right, 1 / 60, 60, { strafe: -1 });
  assert.ok(right.pos[0] < -WALK_SPEED * 0.5, `and the other thumb is the other way, to x=${right.pos[0].toFixed(2)} m`);
  assert.ok(Math.abs(right.yaw + Math.PI / 2) < 0.05, `with his feet round to ${right.yaw.toFixed(2)} rad to match`);

  // The look is the frame the thumb is read in, so turning the neck turns the walk: the same key held
  // while he looks the other way is a step the other way in the world, and still to his own left.
  const turned = createFoot({ physics: fakeWorld(), land: 0 });
  turned.place(0, 0, -2, 0);
  turned.look.yaw = Math.PI;                             // looking north, back the way he came
  march(turned, 1 / 60, 60, { strafe: 1 });
  assert.ok(turned.pos[0] < -WALK_SPEED * 0.5,
    `facing north his left is west, and he went to x=${turned.pos[0].toFixed(2)} m`);
});

test('the walker is driven with the same controls as the car, and nothing is remapped on the way', () => {
  // game.js hands the frame's controls straight to `walkIntent` and puts the result straight into the
  // walker, so this is the whole chain from a key to a step: the pedals are the legs, the wheel is the
  // strafe, the nitrous is the run and the look-back is the crouch. A pedestrian who had to learn new keys
  // would be a mode rather than the same street with a man in it, and a sign turned over on the way is a
  // man who steps right when he asks to step left.
  assert.equal(walkIntent({ steer: 1 }).strafe, 1, 'a left on the wheel is a left on the pavement');
  assert.equal(walkIntent({ steer: -1 }).strafe, -1, 'and a right is a right');
  assert.equal(walkIntent({ throttle: 1 }).forward, 1, 'the throttle is a step forwards');
  assert.equal(walkIntent({ brake: 1 }).forward, -1, 'and the brake is a step back');
  assert.equal(walkIntent({ throttle: 1, brake: 1 }).forward, 0, 'both at once is standing still');
  assert.equal(walkIntent({ boost: 1 }).run, 1, 'the nitrous is the run');
  assert.equal(walkIntent({ lookBack: 1 }).crouch, 1, 'and the look-back is the crouch');
  assert.deepEqual(walkIntent({}), { forward: 0, strafe: 0, run: 0, crouch: 0 }, 'no controls is standing still');
  // The same intent, filled into the object the frame already holds, so nothing is allocated per step.
  const held = { forward: 9, strafe: 9, run: 9, crouch: 9 };
  assert.equal(walkIntent({ steer: 1 }, held), held, 'and it fills the intent it is given');
  assert.equal(held.strafe, 1);

  const keyed = createFoot({ physics: fakeWorld(), land: 0 });
  keyed.place(0, 0, -2, 0);
  march(keyed, 1 / 60, 60, walkIntent({ steer: 1, throttle: 0, brake: 0 }));
  assert.ok(keyed.pos[0] > WALK_SPEED * 0.5,
    `the A key walked him to x=${keyed.pos[0].toFixed(2)} m, which is the left of a man facing south`);
});

test('a wall is a wall, and a kerb is a step', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, 3.7, 0);                        // facing the wall face at z = 4
  walk(foot, 4);
  assert.ok(foot.pos[2] < 4, `walked through a wall to z=${foot.pos[2]}`);
  assert.ok(foot.pos[2] > 3.7 - 0.1, `stopped a whole arm's length short of a wall he could have touched`);
  // The kerb: walked up, not stopped at. A man's hip is above a 0.2 m kerb, so nothing refuses him — the
  // floor is what changes under him, and the body has to follow the floor rather than scrape along it.
  const kerb = createFoot({ physics: fakeWorld(), land: 0 });
  kerb.place(0, 0, 0, 0);
  let onKerb = false, airFrame = false;
  for (let i = 0; i < 150; i++) {
    kerb.step(1 / 60, { forward: 1 });
    if (kerb.pos[2] > 2 && kerb.pos[2] < 2.4 && Math.abs(kerb.pos[1] - 0.2) < 0.02) onKerb = true;
    if (!kerb.grounded && kerb.pos[2] > 1.8) airFrame = true;
  }
  assert.ok(kerb.pos[2] > 2, `a 0.2 m kerb stopped a man dead at z=${kerb.pos[2]}`);
  assert.ok(onKerb, 'the body never rose with the pavement: he scraped along the kerb instead of standing on it');
  assert.ok(!airFrame, 'a 0.2 m step left a man in the air');
  walk(kerb, 3);
  assert.ok(kerb.pos[2] < 4, `walked through a wall to z=${kerb.pos[2]}`);
  assert.ok(Math.abs(kerb.pos[1]) < 0.02, `he came down off the kerb onto the flat at y=${kerb.pos[1]}`);
});

test('a man with no floor under him falls, and the landing is reported', () => {
  const landings = [];
  // `floor: -6`: the water is somewhere below and the game says where. A cast that finds it 9 m down is a
  // man in the air, and the street's own level is a fallback rather than a floor from the sky.
  // `floor: -6`: the water is somewhere below and the game says where; a walker with no floor at all is a
  // walker who drops, which is the only honest answer past the end of the island.
  const foot = createFoot({ physics: fakeWorld(), land: 0, floor: -6, onLand: (y, hard) => landings.push([y, hard]) });
  foot.place(0, 0, 8.5, 0);                        // past the edge of the island
  march(foot, 1 / 60, 12, {});
  assert.ok(foot.pos[1] < -0.1, `he was standing on nothing at y=${foot.pos[1]}`);
  assert.equal(foot.grounded, false, 'twelve frames past the edge of the world and he is already landed');
  march(foot, 1 / 60, 120, {});
  assert.ok(foot.pos[1] <= -6 + 1e-6, `the water is at -6 and he is at ${foot.pos[1]}`);
  const jump = createFoot({ physics: fakeWorld(), land: 0, onLand: (y, hard) => landings.push([y, hard]) });
  jump.place(0, 2.2, 0, 0);                        // a first-floor balcony
  march(jump, 1 / 60, 240, {});
  assert.ok(Math.abs(jump.pos[1]) < 0.02, `the street did not catch him (y=${jump.pos[1]})`);
  assert.ok(jump.grounded);
  assert.ok(landings.length > 0, 'nothing was told about a two-metre fall');
  assert.ok(landings.some(([, hard]) => hard === true), 'a fall was reported as a step');
});

test('running costs stamina, and an empty tank jogs rather than dropping to a walk', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, -12, 0);                        // room ahead to reach full sprint before the kerb at z = 2
  const sprint = { forward: 1, run: 1 };
  const back = { forward: -1, run: 1 };            // and a way back, so a held run never parks on the wall
  walk(foot, 0.2, sprint);
  assert.ok(foot.stamina < 1, 'a sprint cost nothing');
  walk(foot, 1, sprint);
  const pace = Math.hypot(foot.vel[0], foot.vel[2]);
  assert.ok(pace > RUN_SPEED * 0.95, `a sprint settled at ${pace} m/s, short of RUN_SPEED ${RUN_SPEED}`);
  assert.ok(foot.moving > RUN_SPEED * 0.95, `and the street really passed at ${foot.moving} m/s`);
  // The emptying is watched rather than timed, because the exact frame the tank hits zero depends on the
  // frames spent getting here: a sprint held long enough must pass through a locked sprint, and while it
  // is locked the legs still jog (JOG_SPEED) instead of stuttering down to a walk every couple of seconds.
  let locked = false, jogged = false, windedFrames = 0;
  for (let i = 0; i < 60 * 24; i++) {
    foot.step(1 / 60, i % 240 < 120 ? back : sprint);
    if (foot.out) locked = true;
    windedFrames = foot.gait === 0 && foot.out ? windedFrames + 1 : 0;
    if (locked && windedFrames > 24 && foot.stamina < 0.1) {
      jogged = true;
      assert.ok(foot.moving > JOG_SPEED * 0.9 && foot.moving < JOG_SPEED * 1.1,
        `winded with the run key held should jog near ${JOG_SPEED} m/s, moved at ${foot.moving}`);
    }
  }
  assert.ok(locked, 'a long sprint never emptied the tank');
  assert.ok(jogged, 'an empty tank went straight back to sprinting, which is the stutter the lock exists for');
  march(foot, 1 / 60, 60 * 3, { forward: -1 });
  assert.equal(foot.out, false, 'the run stayed locked out after three seconds of rest');
  march(foot, 1 / 60, 60 * 8, { forward: -1 });
  assert.ok(foot.stamina > 0.9, `the wind never came back (${foot.stamina})`);
  foot.place(0, 0, -12, 0);
  march(foot, 1 / 60, 60, sprint);
  assert.equal(foot.gait, 1, 'a rested man could not start running');
});

test('the body is the cast’s, borrowed from the street and given back', () => {
  const person = fakePerson();
  const crowd = fakeCrowd(person);
  const foot = createFoot({ physics: fakeWorld(), crowd, land: 0 });
  assert.equal(foot.attach(null, {}), person);
  assert.equal(crowd.shelf.taken, 1);
  assert.equal(crowd.shelf.returned, 0);
  foot.place(1, 0, 0, 0.5);
  walk(foot, 0.5);
  assert.ok(person.frames > 0, 'the body was never animated');
  assert.ok(person.metres > 0.1, `the legs were fed ${person.metres} m of walking`);
  assert.equal(Math.round(person.placed[2] * 100) / 100, Math.round(foot.pos[2] * 100) / 100,
    'the body was left behind by the walker');
  assert.equal(person.placed[3], 0.5, 'the body did not turn with the walker');
  assert.ok(person.roles.some((r) => r.name === 'walk'), 'a walking man with no walk clip');
  foot.letGo();
  assert.equal(crowd.shelf.returned, 1, 'a borrowed body was not given back');
  assert.equal(person.removed, false, 'a borrowed body was destroyed as well as returned');
});

test('a body that is not borrowed is removed, and no body at all is not an error', () => {
  const made = fakePerson();
  const foot = createFoot({ physics: fakeWorld(), land: 0 });   // no crowd: nothing to borrow from
  const built = foot.attach(null, { note: 'renderer' }, (renderer, cast, index, options) => {
    assert.equal(options.height, 1.78);
    void renderer; void cast; void index;
    return made;
  });
  assert.equal(built, made);
  assert.equal(foot.borrowed, false);
  walk(foot, 0.1);
  foot.letGo();
  assert.equal(made.removed, true, 'a body the player owned was left in the world');

  const bare = createFoot({ physics: fakeWorld(), land: 0 });
  assert.equal(bare.attach(null, null), null, 'a walker needs a renderer before he can be built');
  walk(bare, 0.5, { forward: 1 });                               // and he walks anyway
  assert.ok(bare.pos[2] > 0.5);
});

test('a car at the kerb is something to get into, and a moving one is not', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, 0, 0);
  foot.step(1 / 60, {}, { x: 1.2, z: 0, yaw: 0, speed: 0 });
  assert.ok(foot.near && foot.near.distance < 1.3, 'a car at arm’s length was not offered');
  foot.step(1 / 60, {}, { x: BOARD_DISTANCE + 1, z: 0, yaw: 0, speed: 0 });
  assert.equal(foot.near, null, 'a car eight metres away was offered');
  foot.step(1 / 60, {}, { x: 0.5, z: 0, yaw: 0, speed: 22 });
  assert.equal(foot.near, null, 'a boarding pass was offered for a car at 50 mph');
});

test('the camera hangs behind him and the eye is where a man’s is', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, 0, 0);                        // looking down +Z at the wall
  const eye = foot.eye();
  assert.ok(eye[1] > 1.5 && eye[1] < 1.9, `a camera at eye height ${eye[1]}`);
  const cam = foot.camera();
  assert.ok(cam[2] < foot.pos[2], 'the camera was in front of the man it follows');
  const back = foot.pos[2] - cam[2];
  assert.ok(back > 1 && back < 4.5, `the camera was ${back} m away, not over a shoulder`);
  const aim = foot.aim();
  assert.ok(Math.abs(aim[2] - 1) < 0.05 && Math.abs(aim[0]) < 0.05, 'a bullet left in a direction the eye was not looking');
  // The same ray that stops the feet stops the eye: a camera inside a wall is a wall of nothing.
  // Something *behind* him is what a third-person camera has to dodge: the eye looks away from the wall,
  // and the camera hangs in the wall unless the cast is answered.
  const close = createFoot({ physics: fakeWorld(), land: 0 });
  close.place(0, 0, 3.7, Math.PI);                 // back against the wall at z = 4, looking down -Z
  const ducked = close.camera();
  assert.ok(ducked[2] > close.pos[2], 'the camera went through the man into the wall behind him');
  const pulled = ducked[2] - close.pos[2];
  assert.ok(pulled < 1.2, `the camera hung ${pulled} m out, inside the wall it was looking at`);
});

test('a 10 fps frame covers the same sprint as a 60 fps frame, not the 0.42 m one cast can promise', () => {
  // `clear` caps one cast at REACH (0.42 m). loop.js hands a struggling machine up to MAX_FRAME_DT (0.1 s),
  // in which a 6.5 m/s runner wants 0.65 m: before substepping, 10 fps silently ran at 4.2 m/s.
  const runAt = (dt) => {
    const foot = createFoot({ physics: fakeWorld(), land: 0 });
    foot.place(0, 0, -40, 0);
    march(foot, dt, Math.round(2 / dt), { forward: 1, run: 1 });
    return { metres: foot.pos[2] + 40, moving: foot.moving };
  };
  const smooth = runAt(1 / 60), slow = runAt(MAX_FRAME_DT);
  assert.ok(smooth.metres > RUN_SPEED * 1.9, `60 fps covered ${smooth.metres.toFixed(2)} m in 2 s`);
  assert.ok(slow.metres > RUN_SPEED * 1.85, `10 fps covered only ${slow.metres.toFixed(2)} m in 2 s: REACH taxed the sprint`);
  assert.ok(Math.abs(slow.metres - smooth.metres) < RUN_SPEED * 0.04,
    `10 fps (${slow.metres.toFixed(2)} m) and 60 fps (${smooth.metres.toFixed(2)} m) disagree about the same two seconds`);
  assert.ok(slow.moving > RUN_SPEED * 0.99, `settled 10 fps ground speed was ${slow.moving.toFixed(2)} m/s`);
});

test('a diagonal sprint moves at RUN_SPEED, not √2 times it', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, -30, 0);
  walk(foot, 0.5, { forward: 1, strafe: 1, run: 1 });          // settled before measuring
  const x0 = foot.pos[0], z0 = foot.pos[2];
  walk(foot, 1, { forward: 1, strafe: 1, run: 1 });
  const covered = Math.hypot(foot.pos[0] - x0, foot.pos[2] - z0);
  assert.ok(Math.abs(covered - RUN_SPEED) < RUN_SPEED * 0.02,
    `one settled second diagonally covered ${covered.toFixed(2)} m, not ${RUN_SPEED}`);
  assert.ok(Math.abs(foot.moving - RUN_SPEED) < RUN_SPEED * 0.02,
    `and reported ${foot.moving.toFixed(2)} m/s to the legs and gun (|dx|+|dz| would say ${(RUN_SPEED * Math.SQRT2).toFixed(2)})`);
});

test('idle, crouch, back, jog and sprint each have a clip, and a door pose holds until the hand walks', () => {
  const person = fakePerson();
  const foot = createFoot({ physics: fakeWorld(), crowd: fakeCrowd(person), land: 0 });
  foot.attach(null, {});
  const last = () => person.roles[person.roles.length - 1];

  foot.place(0, 0, -20, 0);
  walk(foot, 0.2, {});
  assert.equal(last().name, 'idle', 'standing still dropped the clip instead of idling (the old bind-pose bug)');

  walk(foot, 0.4, { forward: 1, crouch: 1 });
  assert.equal(foot.state, 'crouch');
  assert.equal(last().name, 'sneak', 'crouching slid around in no clip at all');
  assert.equal(last().options.stride, SNEAK_STRIDE);

  foot.place(0, 0, -20, 0);
  walk(foot, 0.6, { forward: 1, run: 1 });
  assert.equal(last().name, 'run');
  assert.equal(last().options.stride, RUN_STRIDE, 'a 6.5 m/s sprint kept the 2.35 m crowd stride, spinning the legs at 2.2x');

  foot.stamina = 0;
  walk(foot, 0.6, { forward: 1, run: 1 });
  assert.equal(foot.out, true);
  assert.equal(last().name, 'run', 'a 3.4 m/s winded jog played a walk clip');
  assert.equal(last().options.stride, JOG_STRIDE, 'a jog kept the sprint stride, skating the feet');

  // Backing up before the feet have come about is Walking_Backwards, not a forward walk reversed by eye.
  foot.place(0, 0, -20, 0);
  march(foot, 1 / 60, 5, { forward: -1 });               // yaw ~48°, still facing the way he stepped back from
  assert.equal(last().name, 'back', 'stepping backwards while still facing south played the forward walk');
  walk(foot, 0.6, { forward: -1 });
  assert.equal(last().name, 'walk', 'once turned round to face his step he walks forwards');

  // A caller's full-body pose (boarding's reach) survives standing frames, then yields straight to walk
  // without passing through play(null), which would wipe an upper-body reload or aim layer.
  foot.play('interact');
  const mark = person.roles.length;
  walk(foot, 0.3, {});
  assert.equal(person.roles.length, mark, 'standing frames stomped the caller\'s interact pose');
  walk(foot, 0.3, { forward: 1 });
  assert.equal(last().name, 'walk', 'asking to move did not hand the body back to the legs');
  assert.ok(person.roles.slice(mark).every((r) => r.name !== null), 'clearing a pose passed null through role(), wiping layers');
});

test('the lens opens with ground made good and closes at a wall, and the head bobs without moving the eye', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, -30, 0);
  const restTp = foot.fov(false), restFp = foot.fov(true);
  assert.equal(foot.bobOffset(), 0);
  let lo = 0, hi = 0, eyeY = null;
  for (let i = 0; i < 90; i++) {
    foot.step(1 / 60, { forward: 1, run: 1 });
    const b = foot.bobOffset();
    lo = Math.min(lo, b); hi = Math.max(hi, b);
    const y = foot.eye()[1];
    if (eyeY === null) eyeY = y;
    assert.equal(y, eyeY, 'the head bob moved the physical eye that aims bullets');
  }
  assert.ok(foot.fov(false) > restTp + 0.12, `third-person lens barely opened: ${restTp} -> ${foot.fov(false)}`);
  assert.ok(foot.fov(true) > restFp + 0.12, `first-person lens barely opened: ${restFp} -> ${foot.fov(true)}`);
  assert.ok(hi - lo > 0.015 && lo >= -0.035 && hi <= 1e-6, `bob ranged ${lo.toFixed(4)}..${hi.toFixed(4)} m`);

  foot.place(0, 0, 3.7, 0);                            // nose against the wall at z = 4
  walk(foot, 1.2, { forward: 1, run: 1 });
  assert.ok(foot.moving < 0.05, `running into a wall still reports ${foot.moving} m/s`);
  assert.ok(Math.abs(foot.fov(false) - restTp) < 0.01, 'pushing against a wall kept the sprint lens wide open');
});

test('the third-person camera sits over the right shoulder and stays on the near side of a close wall', () => {
  const foot = createFoot({ physics: fakeWorld(), land: 0 });
  foot.place(0, 0, 0, 0);                              // facing +Z: +X is his left, so his right shoulder is -X
  const cam = foot.camera();
  assert.ok(cam[0] < -0.25, `camera was at x=${cam[0].toFixed(2)}, not over the right shoulder`);
  foot.place(0, 0, 3.7, Math.PI);                      // 0.3 m in front of the wall at z = 4, looking away
  const close = foot.camera();
  assert.ok(close[2] > 3.7 && close[2] < 4.0, `pulled in to z=${close[2].toFixed(3)}, inside the wall at z = 4`);
});

test('no physics at all still walks, because the world may not be up yet', () => {
  const foot = createFoot({ land: 3.5 });
  foot.place(0, 3.5, 0, 0);
  walk(foot, 1);
  assert.ok(foot.pos[2] > 1, 'a walker with no world could not walk');
  assert.equal(foot.pos[1], 3.5, 'he fell through the street the game says it is at');
});
