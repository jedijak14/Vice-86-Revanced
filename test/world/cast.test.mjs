// The cast, against the real vendored files: the loader, the retarget, and the skinning.
//
// These read web/assets/models/**, which is what the browser will fetch, so a pack that moved, a clip
// renamed upstream, or a manifest that no longer matches the bytes on disk fails here rather than showing
// up as an empty pavement. No GL and no DOM are involved: buildMeshData and skinInto are pure.

import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import assert from 'node:assert/strict';

import { Gltf } from '../../web/src/core/gltf.js';
import { Rig, Player, createPose, sampleClip, resetPose } from '../../web/src/core/animate.js';
import { loadCast, retargetClips, skinInto, newPerson, ROLES, CHARACTERS, CHARACTER_PACK, ANIMATION_PACK, WARDROBE } from '../../web/src/world/people/cast.js';
import { RUN_STRIDE } from '../../web/src/game/foot.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, '..', '..');
const fetchFile = async (rel) => (await readFile(path.join(root, 'web', rel))).buffer;
const readJSON = async (rel) => JSON.parse(await readFile(path.join(root, 'web', rel), 'utf8'));

test('a GLB parses into the parts the game needs', async () => {
  const gltf = new Gltf(await fetchFile(`assets/models/${CHARACTER_PACK}/Rogue.glb`));
  assert.equal(gltf.skins.length, 1, 'one skin, the character');
  assert.ok(gltf.json.accessors.length > 10);
  assert.ok(gltf.meshes.length >= 4, 'a body, a head, arms and legs are separate meshes in the pack');
  const prim = gltf.primitives().find((p) => p.skin !== null && p.skin !== undefined);
  assert.ok(prim, 'at least one skinned primitive');
  const pos = gltf.attribute(prim.prim, 'POSITION');
  assert.ok(pos.count > 50);
  const joints = gltf.attribute(prim.prim, 'JOINTS_0');
  assert.ok(joints, 'the pack weights its vertices');
  assert.equal(joints.components, 4);
});

test('the clip library is complete enough to move a person through a street', async () => {
  const cast = await loadCast({ fetchFile, only: ['Rogue'] });
  const names = new Set(cast.clips.map((c) => c.name));
  for (const role of Object.values(ROLES)) {
    assert.ok(names.has(role.clip), `the game asks for "${role.clip}" and the vendored clips do not have it`);
  }
  assert.ok(names.size > 40, `${names.size} clips is too few for a street: walk, run, aim, shoot, hit, die, sit`);
  for (const clip of cast.clips) {
    assert.ok(clip.duration > 0, `${clip.name} has no length`);
    assert.ok(clip.channels.length > 0, `${clip.name} moves nothing`);
  }
});

test('the manifest is the gate: an unlisted file is not loaded', async () => {
  const manifest = await readJSON('assets/models/manifest.json');
  assert.ok(manifest.packs.length >= 2, 'both packs are accounted for');
  for (const pack of manifest.packs) {
    assert.ok(pack.licence, `${pack.pack} has no recorded licence`);
    assert.ok(pack.files.length > 0);
    const detail = await readJSON(`assets/models/${pack.pack}/manifest.json`);
    assert.equal(detail.totalBytes, pack.bytes, `${pack.pack}: the two manifests disagree about size`);
  }
  // What a page downloads for the pavement is the cast, and the cast is two packs; loadCast counts the
  // same bytes at run time against the same budget, so the two cannot drift apart. The player's own body
  // is a third pack that the crowd never fetches, and it is weighed on its own rather than hidden inside
  // a number that says "pedestrians".
  const cast = manifest.packs.filter((p) => p.pack === CHARACTER_PACK || p.pack === ANIMATION_PACK);
  assert.equal(cast.length, 2, 'the cast is the character pack and the animation pack, and nothing else');
  const castBytes = cast.reduce((sum, p) => sum + p.bytes, 0);
  assert.ok(castBytes < 8e6, `the cast is ${(castBytes / 1e6).toFixed(1)} MB, which is more than a page should download for pedestrians`);

  // One figure, fetched once, and heavy because it is 370 304 triangles of a person rather than five of a
  // street: the project owner's own upload, so the ceiling is stated rather than argued with. The pack
  // holds the upload as the source of record plus what tools/rig_player.py made from it -- the shaped,
  // skinned figure and the constants that re-home the clips -- and it is the rigged file the game would
  // fetch, so it is the file the ceiling weighs. If it is ever decimated -- and on the weakest tier it
  // should be -- this number comes down with it.
  const own = manifest.packs.find((p) => p.pack === 'player');
  assert.ok(own, `the player's body is in the manifest, so the licence and the bytes are accounted for`);
  assert.deepEqual(own.files.sort(), ['player/model.glb', 'player/rig.json', 'player/rigged.glb']);
  const detail = await readJSON('assets/models/player/manifest.json');
  const rigged = detail.files.find((f) => f.local === 'player/rigged.glb');
  assert.ok(rigged.bytes < 10e6, `the rigged player is ${(rigged.bytes / 1e6).toFixed(1)} MB, which is more than one figure should weigh`);
  await assert.rejects(
    () => loadCast({ fetchFile, only: ['NobodyFromAnUnlistedFile'] }),
    /not in the asset manifest|ENOENT/,
    'a name nobody vouched for has to be refused or missing, not silently fetched',
  );
});

test('clips are re-pointed by bone name, and every role lands on bones', async () => {
  const cast = await loadCast({ fetchFile, only: ['Rogue'] });
  const character = cast.characters[0];
  const retargeted = retargetClips(cast, character);
  const byName = new Map(retargeted.map((c) => [c.name, c]));
  for (const role of Object.values(ROLES)) {
    const clip = byName.get(role.clip);
    assert.ok(clip, `${role.clip} survived retargeting with no channels`);
    assert.ok(clip.channels.length >= 6, `${role.clip} moves ${clip.channels.length} bones: that is not a walk`);
    const nodes = new Set(clip.channels.map((c) => c.node));
    for (const n of nodes) assert.ok(n >= 0 && n < character.gltf.nodes.length, 'a channel points outside the character');
  }
  // The pack has IK and control bones the clips never touch; the point of matching by name is that the
  // 41-joint character still takes the 23-bone clip.
  assert.ok(character.rig.joints.length > 23, 'the character carries more joints than the clips name');
});

test('a rest pose skins to itself, and a walk does not', async () => {
  const cast = await loadCast({ fetchFile, only: ['Rogue'] });
  const character = cast.characters[0];
  const clips = retargetClips(cast, character);
  const player = new Player(character.rig, createPose(character.gltf), clips);

  const out = new Float32Array(character.vertexCount * 3);
  const outN = new Float32Array(character.vertexCount * 3);
  const walk = () => { player.solve(1); skinInto(character, {}, 1, out, outN); return Float64Array.from(out); };

  const rest = walk();
  let maxDrift = 0;
  for (let i = 0; i < rest.length; i++) maxDrift = Math.max(maxDrift, Math.abs(rest[i] - character.positions[i]));
  assert.ok(maxDrift < 5e-3, `the bind pose moved the mesh by ${maxDrift.toFixed(4)} m, so the bind matrices are wrong`);
  for (let v = 0; v < character.vertexCount; v++) {
    const len = Math.hypot(outN[v * 3], outN[v * 3 + 1], outN[v * 3 + 2]);
    assert.ok(Math.abs(len - 1) < 1e-3 || len === 0, 'normals come out of skinning unit length');
  }

  player.play('Walking_A', { stride: 1.34, restart: true });
  player.update(0.25, 0.34);
  const mid = walk();
  let moved = 0;
  for (let v = 0; v < character.vertexCount; v++) {
    moved = Math.max(moved, Math.hypot(mid[v * 3] - rest[v * 3], mid[v * 3 + 2] - rest[v * 3 + 2]));
  }
  assert.ok(moved > 0.03, `a walk cycle moved the furthest vertex only ${moved.toFixed(4)} m`);
  assert.ok(moved < 1.2, `the walk threw a vertex ${moved.toFixed(2)} m across the body: a broken retarget, not a stride`);

  // The clip clock is driven by metres, so a person who does not move does not animate -- and a person
  // who moves twice as far does. That is the whole anti-slide rule, and it has to hold.
  // Standing at the start of the cycle is not the bind pose -- a walk's first frame has the legs apart
  // and the hips low -- so the invariant is periodic: one stride of ground is exactly one cycle of the
  // clip, and half a stride is mid-cycle.
  const at = (metres) => {
    const p = new Player(character.rig, createPose(character.gltf), clips).play('Walking_A', { stride: 1.34, restart: true });
    p.update(0.5, metres);
    p.solve(1);
    skinInto(character, {}, 1, out, outN);
    return Float64Array.from(out);
  };
  const diff = (a, b) => { let d = 0; for (let k = 0; k < a.length; k++) d = Math.max(d, Math.abs(a[k] - b[k])); return d; };
  const a0 = at(0), aHalf = at(0.67), aFull = at(1.34), aAgain = at(0);
  assert.ok(diff(a0, aAgain) < 1e-6, 'the same playhead produced two different poses');
  assert.ok(diff(aHalf, a0) > 1e-2, `half a stride changed the rig by ${diff(aHalf, a0).toFixed(4)} m: the clip is not driven by distance`);
  assert.ok(diff(aFull, a0) < 1e-2, `a full stride left the cycle ${diff(aFull, a0).toFixed(4)} m out of itself: stride and clip length disagree`);
});

test('a walk-to-run crossfade keeps both clips on the same foot instead of knotting the legs', async () => {
  const cast = await loadCast({ fetchFile, only: ['Rogue'] });
  const character = cast.characters[0];
  const clips = retargetClips(cast, character);
  const out = new Float32Array(character.vertexCount * 3), outN = new Float32Array(character.vertexCount * 3);
  const snap = (p) => { p.solve(1); skinInto(character, {}, 1, out, outN); return Float64Array.from(out); };
  const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };

  // Walking_A lasts 1.0417 s and Running_A 0.7917 s. Sampled at the same second during the 0.22 s fade,
  // they were at unrelated points of the stride. Sampled at the same *cycle fraction* they stay in step.
  const jumpAtSwitch = (unsync) => {
    let worst = 0;
    for (const m0 of [0.1, 0.25, 0.4, 0.55, 0.7, 0.85, 1.0, 1.15]) {
      const p = new Player(character.rig, createPose(character.gltf), clips);
      p.play('Walking_A', { stride: 1.34, restart: true });
      p.update(0.2, m0);
      const before = snap(p);
      p.play('Running_A', { stride: RUN_STRIDE });
      if (unsync) p._syncFade = false;
      p.update(1 / 60, 4 / 60);
      worst = Math.max(worst, maxDiff(before, snap(p)));
    }
    return worst;
  };
  const synced = jumpAtSwitch(false), unsynced = jumpAtSwitch(true);
  assert.ok(synced < 0.13, `switching walk to run jumped a vertex ${synced.toFixed(3)} m in one frame`);
  assert.ok(unsynced > synced * 2, `the check should be able to tell out-of-phase blending apart (${unsynced.toFixed(3)} vs ${synced.toFixed(3)})`);
});

test('a body can be given its own run stride without changing the crowd’s', async () => {
  const cast = await loadCast({ fetchFile, only: ['Rogue'] });
  const renderer = {
    createMesh: () => ({}),
    addDynamic: () => ({ matrix: new Float32Array(16), visible: true, remove() {} }),
    refreshMesh() {}, destroyMesh() {},
  };
  const person = newPerson(renderer, cast, cast.characters[0]);
  const crowdStride = ROLES.run.stride;
  person.role('run', { stride: RUN_STRIDE });
  assert.equal(person.player.stride, RUN_STRIDE, 'the explicit stride was ignored');
  assert.equal(ROLES.run.stride, crowdStride, 'the shared role table was mutated for everybody');
  person.role('run');
  assert.equal(person.player.stride, crowdStride, 'a caller without an override did not get the role stride back');
  person.remove();
});

test('the figure is scaled to a metre that means something, and one cycle covers its stride', async () => {
  const cast = await loadCast({ fetchFile, only: CHARACTERS });
  for (const character of cast.characters) {
    // The body, not the hat: bounds cover every vertex the mesh carries, authored is the skinned figure.
    const tall = character.authored;
    assert.ok(tall > 1.9 && tall < 2.5, `${character.name}'s body is authored ${tall.toFixed(2)} m tall, and the cast should be one scale`);
    assert.ok(character.bounds[4] - character.bounds[1] >= tall, `${character.name}'s body is taller than the mesh that carries it`);
    assert.equal(Math.round(character.authored * 100) / 100, Math.round(character.bodyHeight * 100) / 100);
    assert.equal(character.rig.joints.length > 20, true, `${character.name} has too few joints to be a person`);
    assert.ok(character.vertexCount > 300 && character.vertexCount < 20000, `${character.name} has ${character.vertexCount} vertices`);
    assert.ok(character.triangles.length % 3 === 0);
  }
  // The same clips play on all of them, which is the point of one shared skeleton.
  const rogue = cast.characters.find((c) => c.name === 'Rogue');
  const knight = cast.characters.find((c) => c.name === 'Knight');
  const a = retargetClips(cast, rogue).map((c) => c.name).sort();
  const b = retargetClips(cast, knight).map((c) => c.name).sort();
  assert.deepEqual(a, b, 'the cast cannot share a clip library, so each character would need its own animations');
  assert.ok(a.length > 40);
  assert.ok(WARDROBE.length >= 4, 'a crowd of one tint is a queue, not a crowd');
});

test('a car door owns both arms: clearing aim lets standup play once and hold its last frame', async () => {
  const cast = await loadCast({ fetchFile, only: ['Rogue'] });
  const renderer = {
    createMesh: () => ({}),
    addDynamic: () => ({ matrix: new Float32Array(16), visible: true, remove() {} }),
    refreshMesh() {}, destroyMesh() {},
  };
  const person = newPerson(renderer, cast, cast.characters[0]);
  const out = new Float32Array(person.character.vertexCount * 3), outN = new Float32Array(person.character.vertexCount * 3);
  const skin = () => { skinInto(person.character, {}, 1, out, outN); return Array.from(out); };
  const maxDiff = (a, b) => { let d = 0; for (let i = 0; i < a.length; i++) d = Math.max(d, Math.abs(a[i] - b[i])); return d; };
  person.place(0, 0, 0, 0);
  person.role('idle');
  person.role('aim', { upper: true });
  person.frame(0.3, 0);
  const aimed = skin();

  // Getting out of a car: the upper-body pistol hold is cleared and StandUp plays once, on the spot.
  person.player.clearLayer();
  person.role('standup', { once: true });
  person.frame(0.3, 0);
  const standingEarly = skin();
  assert.ok(maxDiff(standingEarly, aimed) > 0.02,
    `with the aim layer cleared, the stand-up pose moves the body off the pistol hold (${maxDiff(standingEarly, aimed).toFixed(3)} m)`);

  // Past the 0.792 s clip length with metres = 0: clamped at the end, not wrapped back to frame 0.
  for (let i = 0; i < 10; i++) person.frame(0.1, 0);
  const atEnd = skin();
  person.frame(0.2, 0);
  const later = skin();
  const drift = maxDiff(atEnd, later);
  assert.ok(drift < 1e-5, `a finished once-clip holds its final pose (drift ${drift})`);
  assert.ok(maxDiff(atEnd, standingEarly) > 0.02, 'and its final pose is not its first frame');
  assert.ok(atEnd.every(Number.isFinite), 'no NaN in the skinned vertices');
  person.remove();
});
