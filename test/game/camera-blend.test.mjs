// The camera across a car door: a swing, not a jump cut.
//
// Stepping out of a car used to call `camera.snap()`, teleporting the eye from seven metres behind the
// bumper to the man's shoulder in one frame (and smearing or popping on entry). `blendFrom` keeps the
// pose the last frame stood at and eases it into the new mode before shake.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCamera } from '../../web/src/game/camera.js';

function carSubject() {
  return {
    pos: [0, 0, 0], quat: [0, 0, 0, 1], yaw: 0, vel: [0, 0, 0], forwardSpeed: 0, yawRate: 0,
    lookBack: false, roughness: 0, bonnet: null, length: 4.5, height: 1.3, boost: 0,
  };
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test('a door swing starts at the old eye, arrives at the new one, and never flags a history cut', () => {
  const cam = createCamera();
  const car = carSubject();
  cam.setMode('chase');
  cam.update(0, car);
  cam.snap();
  const chaseEye = [...cam.position];

  // Step out: free camera over his shoulder, two metres from the chase arm's eye.
  cam.setMode('free', {
    position: [1.8, 1.65, -0.4], target: [0.4, 1.5, 3.0], fov: 50,
  });
  cam.blendFrom(0.5);
  assert.equal(cam.blending, true);
  cam.update(1 / 60, car);
  assert.equal(cam.cut, false, 'blending must not ask the renderer to drop its history');
  const earlyGap = dist(cam.position, chaseEye);
  assert.ok(earlyGap < 1.2, `one frame in, the eye is still near where it was (${earlyGap.toFixed(2)} m from chase)`);

  cam.place([1.8, 1.65, -0.4], [0.4, 1.5, 3.0], 50 * Math.PI / 180);
  cam.update(0.25, car);
  const midGap = dist(cam.position, chaseEye), remaining = dist(cam.position, [1.8, 1.65, -0.4]);
  assert.ok(midGap > earlyGap && remaining > 0.05, 'halfway through it is between the two poses');

  cam.place([1.8, 1.65, -0.4], [0.4, 1.5, 3.0], 50 * Math.PI / 180);
  cam.update(0.3, car);
  assert.equal(cam.blending, false, 'the swing ends on time');
  assert.ok(dist(cam.position, [1.8, 1.65, -0.4]) < 1e-9, 'and lands exactly on the shoulder camera');
});

test('snap() cancels a swing, and a rear-view cut cancels one too', () => {
  const cam = createCamera();
  const car = carSubject();
  cam.setMode('chase');
  cam.update(0, car);
  cam.snap();
  cam.setMode('bonnet');
  cam.blendFrom(0.5);
  cam.snap();
  assert.equal(cam.blending, false, 'an explicit cut (recover, placeCar, title) wins over a door swing');
  cam.update(0, car);
  assert.equal(cam.cut, true);

  cam.blendFrom(0.5);
  cam.update(0.1, { ...car, lookBack: true });
  assert.equal(cam.blending, false, 'looking back is still an instant cut to the rear window');
  assert.equal(cam.cut, true);
});
