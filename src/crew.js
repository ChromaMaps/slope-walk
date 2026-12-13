import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const CREW = (() => {
// =====================================================================================================
//  CREW: voxel field crew + vehicles for Slope Walk (shared by dev.html and the crew lab).
//  Needs THREE and mergeGeometries in scope. Everything is boxes merged per part with vertex colours,
//  so one crew member is ~10 draw calls and ~700 triangles, and far away a single 1-draw-call stand-in.
//
//  makeCharacter({ hat, seed, variety, body: 'm'|'f', gear: 'none'|'camera'|'clipboard'|'pack', outfit: 'none'|'rain'|'winter' })
//    .root                      add to the scene / a vehicle
//    .update(dt, { speed, action: 'idle'|'sit'|'photo'|'fly'|'tape', ride: null|'truck'|'heli'|'argo', role: 'drive'|'ride', sit, far })
//                               'fly': hovers upright with the cape hanging; from ~5 m/s goes horizontal, fist forward, cape streaming
//    .gesture('wave'|'point'|'thumbs'|'shrug'|'clap'|'laugh'|'look')      one-shot, ~1.8 s
//    .tapeMark()                quick crouch to mark a measuring-tape point (with action 'tape')
//    .dropPin(cb)               bend down and plant a flag; cb(worldPos) when it touches the ground
//    .setHat(hex) .setGear(g) .setOutfit(o) .setMud(0..1) .dispose()
//  makeTruck / makeHeli / makeArgo({ paint }) → { root, seats, doors, groundY, setPaint, parts, update(dt, opts) }
//    body frame: forward −Z, right +X, origin = centre of mass (same as Slope Walk's physics)
//  boardPose(veh, seatIndex, u) → { x, y, z, yaw, sit, speed }  u: 0 = standing at the door, 1 = seated (vehicle-local)
// =====================================================================================================
const HATS = ['#f2c300', '#f07a1f', '#d63a2f', '#2f7de1', '#3aa65a', '#8a5cd6', '#e65a9a', '#f4f6f7'];
const SKIN = ['#f0c6a0', '#d79e72', '#a8714a', '#6c482e'], SHIRT = ['#3d5a80', '#5b6d4e', '#7a4b3a', '#4a4f57', '#2f6f73'], PANTS = ['#353d4c', '#4a3f35', '#2d3644', '#575049'];
const HAIR = ['#2b211b', '#6b4a2d', '#b88a4a', '#1d1d1f', '#8a3b22'], VEST = '#d4ef2f', STRIPE = '#e3e9ec', BOOT = '#3a2b20', MUD = '#5b4632';
const OUTFIT = { rain: { body: '#f2d22e', trim: '#e3e9ec', low: '#f2d22e' }, winter: { body: '#e8692b', trim: '#e3e9ec', low: '#28344a', fur: '#cdbb9b', toque: '#7a2f3a' } };
const col = new THREE.Color();
function paintGeo(g, hex) { col.set(hex); const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = col.r; a[i * 3 + 1] = col.g; a[i * 3 + 2] = col.b; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; }
function mergeDispose(gs) { const m = mergeGeometries(gs); for (const g of gs) g.dispose(); return m; }
function vox(list) {                                    // [w, h, d, x, y, z, hex] boxes → one geometry with vertex colours
  return mergeDispose(list.map(([w, h, d, x, y, z, hex]) => paintGeo(new THREE.BoxGeometry(w, h, d).translate(x, y, z), hex)));
}
const plain = list => mergeDispose(list.map(([w, h, d, x, y, z]) => new THREE.BoxGeometry(w, h, d).translate(x, y, z)));
function strap(A, B, w, t, hex) { const L = A.distanceTo(B); return paintGeo(new THREE.BoxGeometry(w, t, L).applyMatrix4(new THREE.Matrix4().lookAt(A, B, new THREE.Vector3(0, 0, 1))).translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2), hex); }
const bodyMat = new THREE.MeshLambertMaterial({ vertexColors: true }), bodyMatI = bodyMat.clone();   // bodyMatI: instanced meshes (own program)
const screenMat = new THREE.MeshBasicMaterial({ color: '#9fdcff' });
const SHARED = new WeakSet([bodyMat, bodyMatI, screenMat]);
function markShared(v) {
  if (!v || typeof v !== 'object') return;
  if (v.isBufferGeometry || v.isMaterial || v.isTexture) { SHARED.add(v); if (v.map) SHARED.add(v.map); return; }
  SHARED.add(v);
  for (const val of Object.values(v)) if (val && typeof val === 'object' && (val.isBufferGeometry || val.isMaterial || val.isTexture)) markShared(val);
}
const geoCache = new Map(), cached = (k, f) => { if (!geoCache.has(k)) { const v = f(); markShared(v); geoCache.set(k, v); } return geoCache.get(k); };
function rng(s) { return () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const HIP = 0.78, SEAT_DROP = 0.72, GESTURES = ['wave', 'point', 'thumbs', 'shrug', 'clap', 'laugh', 'look'];
const sm = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };

function makeCharacter({ hat = HATS[0], seed = 1, variety = false, body: kind = 'm', gear = 'none', outfit = 'none' } = {}) {
  const r = rng(seed * 7919 + 13), pick = a => variety ? a[Math.floor(r() * a.length)] : a[0];
  const skin = pick(SKIN), shirt = pick(SHIRT), pants = pick(PANTS), hair = pick(HAIR), beard = variety && r() < 0.4, tall = variety ? 0.94 + r() * 0.12 : 1;
  const F = kind === 'f', key = [skin, shirt, pants, hair, beard && !F, kind].join(), sw = F ? .5 : .56, ax = F ? .35 : .38;
  const G = cached(key, () => ({
    leg: vox([[.22, .62, .24, 0, -.31, 0, pants], [.25, .16, .34, 0, -.70, .04, BOOT]]),
    torso: vox(F ? [[.5, .32, .3, 0, .46, 0, shirt], [.44, .32, .28, 0, .16, 0, shirt], [.54, .26, .34, 0, .45, 0, VEST], [.48, .2, .32, 0, .22, 0, VEST], [.55, .05, .35, 0, .41, 0, STRIPE], [.49, .05, .33, 0, .24, 0, STRIPE], [.48, .07, .32, 0, .03, 0, '#2a2420'], [.18, .06, .35, 0, .57, .01, shirt]]
                 : [[sw, .62, .32, 0, .31, 0, shirt], [sw + .04, .44, .36, 0, .36, 0, VEST], [sw + .05, .05, .37, 0, .27, 0, STRIPE], [sw + .05, .05, .37, 0, .45, 0, STRIPE], [sw + .02, .07, .34, 0, .03, 0, '#2a2420'], [.2, .06, .37, 0, .55, .01, shirt]]),
    arm: vox(F ? [[.16, .32, .18, 0, -.16, 0, shirt], [.15, .26, .17, 0, -.44, 0, shirt], [.14, .12, .16, 0, -.62, 0, skin]] : [[.18, .32, .2, 0, -.16, 0, shirt], [.17, .26, .19, 0, -.44, 0, shirt], [.16, .13, .18, 0, -.63, 0, skin]]),
    head: vox([[.44, .42, .42, 0, .23, 0, skin], [.48, .11, .47, 0, .475, -.01, hair], [.48, .08, .06, 0, .4, .21, hair],
      ...(F ? [[.06, .44, .4, -.24, .22, -.02, hair], [.06, .44, .4, .24, .22, -.02, hair], [.48, .56, .08, 0, .18, -.22, hair], [.3, .08, .05, -.08, .395, .22, hair], [.14, .05, .05, .15, .41, .22, hair],
              [.075, .11, .02, -.1, .25, .216, '#16191c'], [.075, .11, .02, .1, .25, .216, '#16191c'], [.025, .025, .01, -.115, .28, .228, '#ffffff'], [.025, .025, .01, .085, .28, .228, '#ffffff'],
              [.04, .03, .02, -.155, .3, .216, '#16191c'], [.04, .03, .02, .155, .3, .216, '#16191c'], [.07, .035, .01, -.14, .15, .217, '#e7a596'], [.07, .035, .01, .14, .15, .217, '#e7a596'], [.09, .03, .02, 0, .09, .215, '#b5675c']]
            : [[.05, .2, .38, -.235, .36, -.03, hair], [.05, .2, .38, .235, .36, -.03, hair], [.48, .34, .07, 0, .31, -.215, hair], [.06, .08, .02, -.1, .25, .215, '#16191c'], [.06, .08, .02, .1, .25, .215, '#16191c']]),
      [.08, .07, .05, 0, .17, .225, skin],
      ...(beard && !F ? [[.42, .14, .06, 0, .07, .2, hair], [.44, .2, .1, 0, .1, .15, hair]] : [])]),
    lids: vox(F ? [[.085, .12, .02, -.1, .25, .228, skin], [.085, .12, .02, .1, .25, .228, skin]] : [[.07, .09, .02, -.1, .25, .228, skin], [.07, .09, .02, .1, .25, .228, skin]]),
    tail: F ? vox([[.18, .06, .14, 0, 0, -.02, '#c94a6a'], [.17, .2, .14, 0, -.12, -.04, hair], [.14, .18, .12, 0, -.3, -.06, hair], [.1, .1, .09, 0, -.43, -.07, hair]]) : null,
  }));
  // ---- shared bits ----
  const C = {
    hat: cached('hat', () => plain([[.52, .19, .52, 0, .53, 0], [.6, .045, .66, 0, .45, .04], [.09, .05, .54, 0, .64, 0]])),
    set: cached('set', () => vox([[.52, .06, .12, 0, .54, 0, '#1d2124'], [.05, .24, .1, -.262, .42, 0, '#1d2124'], [.05, .24, .1, .262, .42, 0, '#1d2124'], [.09, .19, .19, -.28, .24, 0, '#55703f'], [.09, .19, .19, .28, .24, 0, '#55703f'],
      [.03, .03, .22, -.27, .13, .12, '#1d2124'], [.13, .03, .03, -.21, .13, .22, '#1d2124'], [.06, .05, .05, -.13, .13, .23, '#2b3136']])),
    helm: cached('helm', () => plain([[.56, .2, .56, 0, .5, -.01], [.07, .4, .5, -.265, .22, -.02], [.07, .4, .5, .265, .22, -.02], [.54, .42, .07, 0, .22, -.26], [.5, .08, .1, 0, .015, .22]])),
    visor: cached('visor', () => vox([[.5, .14, .05, 0, .31, .255, '#1b2228'], [.46, .03, .03, 0, .39, .27, '#e3e9ec']])),
    tab: cached('tab', () => vox([[.36, .26, .03, 0, 0, 0, '#22272b']])),
    stake: cached('stake', () => vox([[.03, .55, .03, 0, -.27, 0, '#c9cfd3']])), flag: cached('flag', () => plain([[.014, .2, .3, 0, -.09, .15]])),
    belt: cached('belt', () => mergeDispose([strap(new THREE.Vector3(-.2, .62, .19), new THREE.Vector3(.24, .06, .19), .09, .022, '#2a2f33'), vox([[.6, .07, .03, 0, .06, .2, '#2a2f33'], [.08, .08, .03, .24, .07, .215, '#b9c0c4']])])),
    thumb: cached('thumb', () => vox([[.05, .11, .05, -.05, -.56, .1, '#d79e72']])),
    camera: cached('camera', () => mergeDispose([vox([[.2, .13, .09, 0, .4, .22, '#1d2124'], [.09, .09, .07, .02, .4, .29, '#3b4146'], [.05, .05, .02, .02, .4, .33, '#5d8fb0'], [.05, .03, .04, -.06, .48, .22, '#1d2124']]),
      strap(new THREE.Vector3(-.15, .6, .12), new THREE.Vector3(-.08, .42, .22), .03, .02, '#1d2124'), strap(new THREE.Vector3(.15, .6, .12), new THREE.Vector3(.08, .42, .22), .03, .02, '#1d2124')])),
    clip: cached('clip', () => vox([[.04, .32, .24, 0, -.66, .1, '#8a6a45'], [.045, .28, .2, .005, -.67, .1, '#f4f2ea'], [.05, .04, .1, .006, -.5, .1, '#9aa3a8']])),
    pack: cached('pack', () => mergeDispose([vox([[.42, .46, .18, 0, .34, -.26, '#3f5a3a'], [.44, .1, .2, 0, .6, -.26, '#344a30'], [.3, .16, .06, 0, .22, -.36, '#344a30'], [.04, .5, .06, -.17, .32, -.2, '#2a3a28'], [.04, .5, .06, .17, .32, -.2, '#2a3a28']])])),
    mud1: cached('mud1', () => vox([[.27, .12, .37, 0, -.72, .04, MUD], [.26, .05, .27, 0, -.6, .03, '#6a5440']])),
    mud2: cached('mud2', () => vox([[.235, .2, .255, 0, -.48, 0, '#6a5440'], [.1, .08, .02, .04, -.3, .125, MUD], [.08, .06, .02, -.06, -.2, .125, MUD]])),
  };
  const jk = o => cached('jk' + o + F + sw, () => {
    const O = OUTFIT[o], w = F ? .52 : sw + .08;
    return { torso: vox([...(F ? [[.56, .34, .38, 0, .45, 0, O.body], [.5, .3, .36, 0, .16, 0, O.body]] : [[w, .64, .4, 0, .31, 0, O.body]]), [(F ? .57 : w + .01), .05, .41, 0, .26, 0, O.trim], [(F ? .57 : w + .01), .05, .41, 0, .44, 0, O.trim],
                       [.08, .3, .41, -.12, .36, 0, O.trim], [.08, .3, .41, .12, .36, 0, O.trim], [(F ? .46 : w - .04), .12, .34, 0, -.04, 0, O.low],
                       ...(o === 'rain' ? [[.42, .14, .18, 0, .62, -.17, O.body]] : [[.46, .12, .3, 0, .62, -.04, O.fur]])]),
             arm: vox([[F ? .18 : .2, .62, F ? .2 : .22, 0, -.3, 0, O.body], [F ? .19 : .21, .05, F ? .21 : .23, 0, -.38, 0, O.trim], ...(o === 'winter' ? [[F ? .16 : .18, .14, F ? .18 : .2, 0, -.63, 0, '#2b3136']] : [])]),
             toque: o === 'winter' ? vox([[.47, .08, .47, 0, .43, -.01, O.toque]]) : null, toqueFull: o === 'winter' ? vox([[.48, .2, .48, 0, .5, -.01, O.toque], [.12, .1, .12, 0, .65, -.01, '#e6e1d6'], [.49, .06, .49, 0, .41, -.01, '#5e2430']]) : null };
  });
  const hatMat = new THREE.MeshLambertMaterial({ color: hat });
  const M = (g, m = bodyMat) => { const o = new THREE.Mesh(g, m); o.castShadow = true; o.receiveShadow = true; return o; };   // same flags as mesh(): a shared material used with mixed flags makes three re-pick its program every draw
  const root = new THREE.Group(), body = new THREE.Group(), upper = new THREE.Group(), head = new THREE.Group();
  root.add(body); body.scale.setScalar(tall * (F ? .97 : 1));
  const legL = new THREE.Group(), legR = new THREE.Group(); legL.position.set(-.13, HIP, 0); legR.position.set(.13, HIP, 0);
  const mudL = [M(C.mud1), M(C.mud2)], mudR = [M(C.mud1), M(C.mud2)];
  legL.add(M(G.leg), ...mudL); legR.add(M(G.leg), ...mudR);
  upper.position.y = HIP; const torsoM = M(G.torso); upper.add(torsoM);
  const armL = new THREE.Group(), armR = new THREE.Group(); armL.add(M(G.arm)); armR.add(M(G.arm)); armL.position.set(-ax, .58, 0); armR.position.set(ax, .58, 0);
  const hatM = M(C.hat, hatMat), setM = M(C.set), helmM = new THREE.Group(); helmM.add(M(C.helm, hatMat), M(C.visor));
  const lids = M(G.lids); lids.visible = false;
  head.position.y = .62; head.add(M(G.head), hatM, setM, helmM, lids);
  let tail = null; if (G.tail) { tail = new THREE.Group(); tail.position.set(0, .36, -.27); tail.add(M(G.tail)); head.add(tail); }
  const tab = new THREE.Group(), scr = new THREE.Mesh(cached('tabScr', () => new THREE.PlaneGeometry(.31, .21)), screenMat); scr.position.z = -.016; scr.rotation.y = Math.PI; tab.add(M(C.tab), scr);
  tab.position.set(0, .3, .44); tab.rotation.x = .6;
  const inHand = new THREE.Group(); inHand.add(M(C.stake), M(C.flag, hatMat)); inHand.position.set(0, -.66, .04);
  const capeG = cached('cape', () => plain([[.52, .38, .035, 0, -.19, 0], [.56, .04, .05, 0, -.37, 0]]));
  const cape = [0, 1, 2].map(() => new THREE.Group()); cape.forEach((g, i) => { g.add(M(capeG, hatMat)); if (i) { g.position.y = -.37; cape[i - 1].add(g); } });
  cape[0].position.set(0, .6, -.19); cape[0].visible = false;
  const belt = M(C.belt), thumb = M(C.thumb), camM = M(C.camera), clipM = M(C.clip), packM = M(C.pack);
  const jacket = { torso: null, armL: null, armR: null, toque: null, toqueFull: null };
  // measuring tape: a yellow case in the right hand, the blade running out from it toward where you're measuring
  const tapeM = M(cached('tapeCase', () => vox([[.13, .13, .07, 0, -.66, .05, '#f2c300'], [.06, .06, .075, 0, -.66, .05, '#1f2326'], [.03, .015, .12, 0, -.72, .14, '#d9dde0']]))); tapeM.visible = false;
  armR.add(inHand, thumb, tapeM); armL.add(clipM); upper.add(armL, armR, head, tab, belt, camM, packM, cape[0]); body.add(legL, legR, upper);
  for (const o of [setM, helmM, tab, inHand, belt, thumb, ...mudL, ...mudR]) o.visible = false;
  // far stand-in: one mesh, one draw call, hat colour baked in
  let low = null;
  function buildLow() {
    if (low) { root.remove(low); low.geometry.dispose(); }
    const O = OUTFIT[outfit], top = O ? O.body : VEST;
    low = new THREE.Mesh(vox([[.42, .78, .26, 0, .39, 0, pants], [sw + .04, .62, .36, 0, 1.09, 0, top], [.16, .6, .18, -ax, 1.08, 0, O ? O.body : shirt], [.16, .6, .18, ax, 1.08, 0, O ? O.body : shirt], [.44, .42, .42, 0, 1.63, 0, skin], [.54, .2, .54, 0, 1.92, 0, '#' + hatMat.color.getHexString()]]), bodyMat);
    low.visible = false; low.scale.copy(body.scale); root.add(low);
  }
  function setGear(g) { gear = g; camM.visible = g === 'camera'; clipM.visible = g === 'clipboard'; packM.visible = g === 'pack'; }
  function setOutfit(o) {
    outfit = OUTFIT[o] ? o : 'none';
    for (const k of ['torso', 'armL', 'armR', 'toque', 'toqueFull']) if (jacket[k]) { jacket[k].parent.remove(jacket[k]); jacket[k] = null; }
    if (outfit !== 'none') { const J = jk(outfit); jacket.torso = M(J.torso); upper.add(jacket.torso); jacket.armL = M(J.arm); armL.add(jacket.armL); jacket.armR = M(J.arm); armR.add(jacket.armR);
      if (J.toque) { jacket.toque = M(J.toque); jacket.toqueFull = M(J.toqueFull); head.add(jacket.toque, jacket.toqueFull); } }
    torsoM.visible = outfit === 'none'; buildLow();
  }
  let mud = 0; function setMud(v) { mud = Math.max(0, Math.min(1, v)); mudL[0].visible = mudR[0].visible = mud > .25; mudL[1].visible = mudR[1].visible = mud > .65; }
  setGear(gear); setOutfit(outfit);
  const s = { ph: r() * 6, spd: 0, sit: 0, photo: 0, lap: 0, t: r() * 50, pin: -1, blink: 1 + r() * 4, sway: 0, swayV: 0, g: null, gt: 0, fly: 0, tape: 0 };
  const ease = (v, to, k, dt) => v + (to - v) * Math.min(1, dt * k);
  function update(dt, { speed = 0, action = 'idle', ride = null, role = 'drive', sit, far = false } = {}) {
    s.t += dt;
    if (far) { body.visible = false; low.visible = !(ride && (sit != null ? sit > .5 : action === 'sit')); return; }   // far: one-mesh stand-in; seated and far: the vehicle carries the look
    body.visible = true; low.visible = false;
    s.spd = ease(s.spd, speed, 6, dt); s.photo = ease(s.photo, action === 'photo' ? 1 : 0, 7, dt);
    s.sit = sit != null ? sit : ease(s.sit, action === 'sit' ? 1 : 0, 7, dt);
    s.lap = ease(s.lap, action === 'sit' && role === 'ride' ? 1 : 0, 7, dt);
    s.fly = ease(s.fly, action === 'fly' ? 1 : 0, 4, dt);
    s.tape = ease(s.tape, action === 'tape' ? 1 : 0, 6, dt);
    const seated = s.sit > .5 && ride;
    hatM.visible = !seated; setM.visible = seated && ride === 'heli'; helmM.visible = seated && ride === 'argo'; belt.visible = seated && (ride === 'truck' || ride === 'argo');
    if (jacket.toque) { jacket.toque.visible = !seated || ride === 'heli'; jacket.toqueFull.visible = seated && ride === 'truck'; if (seated && ride !== 'truck') jacket.toque.visible = false; }
    packM.visible = gear === 'pack' && s.sit < .3;
    s.ph += dt * s.spd * 3.4;
    const go = (1 - s.sit) * (1 - s.fly), amp = Math.min(.95, s.spd * .42) * go, sw = Math.sin(s.ph) * amp, run = Math.min(1, Math.max(0, (s.spd - 2) / 2));
    legL.rotation.set(sw - 1.5 * s.sit, 0, 0); legR.rotation.set(-sw - 1.5 * s.sit, 0, 0);
    const hold = Math.max(s.photo, s.sit), reach = 1.0 - .55 * s.lap;
    const inHeli = seated && ride === 'heli';
    armL.position.x = inHeli ? -ax + .055 : -ax;
    armR.position.x = inHeli ? ax - .055 : ax;
    armL.rotation.set(-sw * .85 * (1 - hold) - (inHeli ? .82 : reach) * s.sit - 1.15 * s.photo - run * .35 * go, 0, (inHeli ? .26 : -.04) + .22 * s.photo);
    armR.rotation.set(sw * .85 * (1 - hold) * (1 - s.tape) - (inHeli ? .72 : reach) * s.sit - 1.15 * s.photo - .75 * s.tape - run * .35 * go, 0, (inHeli ? -.16 : .04) - .22 * s.photo - .12 * s.tape);
    tapeM.visible = s.tape > .05;
    body.position.y = Math.abs(Math.sin(s.ph)) * .06 * Math.min(1, s.spd) * go - SEAT_DROP * s.sit * tall;
    upper.rotation.set((.05 * Math.min(1, s.spd) + .18 * run) * go + .06 * s.photo, 0, 0);
    upper.scale.y = 1 + Math.sin(s.t * 2.1) * .008 * (1 - Math.min(1, s.spd));
    head.rotation.set(.4 * s.photo - .08 * run, Math.sin(s.t * .37) * Math.sin(s.t * .11) * .45 * (1 - Math.min(1, s.spd)) * (1 - s.photo), 0);
    tab.visible = s.photo > .04; tab.scale.setScalar(Math.max(.001, s.photo));
    thumb.visible = false;
    // ---- measuring tape: crouched down on one knee holding the case to the ground while still; a quick crouch to mark each point ----
    s.tt = Math.max(0, (s.tt || 0) - dt);
    s.cr = ease(s.cr || 0, s.tape * Math.max(1 - Math.min(1, s.spd / 1.2), s.tt > 0 ? 1 : 0), 7, dt);
    if (s.cr > .01) {
      const c = s.cr, mx = (o, v) => o + (v - o) * c;
      body.position.y -= .44 * c * tall; legL.rotation.x = mx(legL.rotation.x, -1.45); legR.rotation.x = mx(legR.rotation.x, .3);
      upper.rotation.x += .5 * c; head.rotation.x += .2 * c; armR.rotation.x = mx(armR.rotation.x, -.55); armR.rotation.z = mx(armR.rotation.z, .05);
      armL.rotation.x = mx(armL.rotation.x, -.9); armL.rotation.z = mx(armL.rotation.z, -.15);       // left hand on the knee
    }
    // walking with the tape: bent over, tape case low in the right hand, so it reads as one continuous action
    s.stp = ease(s.stp || 0, s.tape * (1 - Math.min(1, s.cr * 1.4)), 6, dt);
    if (s.stp > .01) { const k = s.stp, mk = (o, v) => o + (v - o) * k;
      upper.rotation.x += .7 * k; head.rotation.x -= .3 * k; body.position.y -= .12 * k * tall;
      legL.rotation.x = mk(legL.rotation.x, legL.rotation.x * .6 - .25); legR.rotation.x = mk(legR.rotation.x, legR.rotation.x * .6 - .25);
      armR.rotation.x = mk(armR.rotation.x, -.35); armL.rotation.x = mk(armL.rotation.x, -.25); }
    // ---- flying: hover upright with the cape hanging; at speed, lie out flat, fist forward, cape streaming and flapping ----
    body.rotation.x = 0; body.position.z = 0; cape[0].visible = s.fly > .02;
    if (s.fly > .01) {
      const f = s.fly; s.sup = ease(s.sup || 0, f * Math.min(1, s.spd / 5), 2.5, dt); s.cph = ((s.cph || 0) + dt * (3.5 + 4.5 * s.sup)) % 628;   // eased: no snapping when speed jitters
      const sup = s.sup, A = 1.35 * sup, mix = (o, v, k) => o + (v - o) * k;
      body.rotation.x = A; body.position.z = -.9 * Math.sin(A); body.position.y += .9 * (1 - Math.cos(A)) + Math.sin(s.t * 2.2) * .05 * f;
      armR.rotation.x = mix(armR.rotation.x, -2.95, sup); armR.rotation.z = mix(armR.rotation.z, .3 * (1 - sup), f);
      armL.rotation.x = mix(armL.rotation.x, -.25 * sup, f); armL.rotation.z = mix(armL.rotation.z, -.3 * (1 - sup), f);
      legL.rotation.x = mix(legL.rotation.x, .06 + Math.sin(s.t * 2.6) * .1 * (1 - sup), f); legR.rotation.x = mix(legR.rotation.x, -.02 - Math.sin(s.t * 2.6) * .1 * (1 - sup), f);
      head.rotation.x = mix(head.rotation.x, -.95 * sup, f);
      for (let i = 0; i < 3; i++) cape[i].rotation.x = (i ? .1 * sup : .14 + .3 * sup) + Math.sin(s.cph - i * .9) * (.04 + .09 * sup) * (1 + .35 * i);   // a ripple running down the cape
    }
    // ---- gestures: one-shot poses layered on top, faded in and out ----
    if (s.g) {
      s.gt += dt; const T = s.gt, a = sm(0, .25, T) * (1 - sm(1.5, 1.8, T)), mixA = (o, v) => o * (1 - a) + v * a;
      switch (s.g) {
        case 'wave': armR.rotation.x = mixA(armR.rotation.x, -2.75); armR.rotation.z = mixA(armR.rotation.z, .25 + Math.sin(T * 11) * .4); head.rotation.z = .08 * a; break;
        case 'point': armR.rotation.x = mixA(armR.rotation.x, -1.55); upper.rotation.y = -.15 * a; head.rotation.y = mixA(head.rotation.y, -.1); break;
        case 'thumbs': armR.rotation.x = mixA(armR.rotation.x, -1.25 + Math.sin(T * 3) * .05); armR.rotation.z = mixA(armR.rotation.z, -.2); thumb.visible = a > .3; head.rotation.x -= .08 * a; break;
        case 'shrug': for (const [A, k] of [[armL, -1], [armR, 1]]) { A.rotation.x = mixA(A.rotation.x, -.55); A.rotation.z = mixA(A.rotation.z, k * .7); }
          head.rotation.z = .22 * a; upper.position.y = HIP + .05 * a; break;
        case 'clap': { const c = Math.abs(Math.sin(T * 9)); for (const [A, k] of [[armL, -1], [armR, 1]]) { A.rotation.x = mixA(A.rotation.x, -1.3); A.rotation.z = mixA(A.rotation.z, -k * (.1 + .22 * c)); } break; }
        case 'laugh': upper.rotation.x = mixA(upper.rotation.x, -.18 + Math.sin(T * 16) * .06); head.rotation.x = mixA(head.rotation.x, -.32); body.position.y += Math.abs(Math.sin(T * 16)) * .03 * a;
          for (const [A, k] of [[armL, -1], [armR, 1]]) A.rotation.x = mixA(A.rotation.x, -.35); break;
        case 'look': armR.rotation.x = mixA(armR.rotation.x, -2.55); armR.rotation.z = mixA(armR.rotation.z, .62); head.rotation.y = mixA(head.rotation.y, Math.sin(T * 1.8) * .6); break;
      }
      if (T > 1.8) { s.g = null; upper.position.y = HIP; }
    }
    s.blink -= dt; lids.visible = s.blink < .12; if (s.blink < 0) s.blink = 2.5 + Math.random() * 4;
    if (tail) {                                         // ponytail: a damped spring pushed by each step and by leaning
      const push = Math.cos(s.ph * 2) * Math.min(1, s.spd) * .9 + upper.rotation.x * 1.5;
      s.swayV += (push - s.sway * 9) * dt * 4; s.swayV *= Math.exp(-dt * 3); s.sway += s.swayV * dt * 4;
      tail.rotation.set(.25 + s.sway * .35 - head.rotation.x * .6 - s.sit * .2, 0, Math.sin(s.ph) * .18 * Math.min(1, s.spd));
    }
    // ---- drop a pin: lunge, bend at the hips, push the flag into the ground in front, straighten up (≈ 1.6 s) ----
    if (s.pin >= 0) {
      s.pin += dt; const P = s.pin, b = sm(0, .45, P) * (1 - sm(1.0, 1.5, P)), push = Math.sin(Math.min(1, Math.max(0, (P - .42) / .4)) * Math.PI);
      upper.rotation.x += 1.15 * b; body.position.y -= .2 * b; legL.rotation.x += -.6 * b; legR.rotation.x += .6 * b; head.rotation.x += .25 * b;
      armR.rotation.x = armR.rotation.x * (1 - b) + (-1.15 - .25 + .12 * push) * b; armL.rotation.x = armL.rotation.x * (1 - b) + (-.75) * b;
      if (!s.planted && P > .62) { s.planted = true; inHand.updateWorldMatrix(true, false); const w = new THREE.Vector3(0, -.55, 0).applyMatrix4(inHand.matrixWorld); inHand.visible = false; if (s.cb) s.cb(w); }
      if (P > 1.6) s.pin = -1;
    }
  }
  function tapeMark() { s.tt = .7; }
  function dropPin(cb) { if (s.pin >= 0) return false; s.pin = 0; s.planted = false; s.cb = cb; s.g = null; inHand.visible = true; return true; }
  function gesture(g) { if (!GESTURES.includes(g) || s.pin >= 0) return false; s.g = g; s.gt = 0; return true; }
  return { root, update, dropPin, gesture, tapeMark, kind, armL, armR, upper, head, get busy() { return s.pin >= 0 || !!s.g; }, get hat() { return '#' + hatMat.color.getHexString(); }, get gear() { return gear; }, get outfit() { return outfit; }, get mud() { return mud; },
    setHat(c) { hatMat.color.set(c); buildLow(); }, setGear, setOutfit, setMud,
    dispose() { hatMat.dispose(); if (low) low.geometry.dispose(); },
    tris: () => { let n = 0; body.traverse(o => { if (o.isMesh && o.visible) n += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; }); return n; } };
}

// =====================================================================================================
//  Vehicles at Slope Walk's real sizes and body frames (forward = −Z, right = +X, origin = centre of mass).
//  Authored in ground units (0 = ground / skid bottom) inside an offset group. Paint boxes ('P') share one material.
// =====================================================================================================
const glassMat = new THREE.MeshLambertMaterial({ color: '#a9cfe0', transparent: true, opacity: .3, depthWrite: false });
const lampMat = new THREE.MeshBasicMaterial({ color: '#fff3cf' }), redMat = new THREE.MeshBasicMaterial({ color: '#d8261d' }), amberMat = new THREE.MeshBasicMaterial({ color: '#ffb020' });
const greenMat = new THREE.MeshBasicMaterial({ color: '#2aff6a' }), scrMat = new THREE.MeshBasicMaterial({ color: '#59c8ff' });
[glassMat, lampMat, redMat, amberMat, greenMat, scrMat].forEach(m => SHARED.add(m));
const mesh = (g, m = bodyMat, shadow = true) => { const o = new THREE.Mesh(g, m); o.castShadow = shadow; o.receiveShadow = true; return o; };
function paintable(list, paintMat) {
  const g = new THREE.Group(), body = list.filter(b => b[6] !== 'P'), paint = list.filter(b => b[6] === 'P');
  const pm = mesh(plain(paint), paintMat); pm.userData.paint = true; g.add(mesh(vox(body)), pm); return g;
}
const lit = (m, list) => mesh(plain(list), m, false);
const TRK_D = { cgH: .9, wheelR: .42, wheelbase: 3.7, track: 1.75 }, HELI_D = { skidH: 1.35, rotorR: 5.1 }, ARGO_D = { cgH: .6, wheelR: .28, half: 1.1, track: 1.44 };
function disposeObj(root) {
  const seen = new Set();
  root.traverse(o => {
    if (o.geometry && !SHARED.has(o.geometry) && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) {
      if (!m || SHARED.has(m) || seen.has(m)) continue;
      seen.add(m);
      if (m.map && m.map.isCanvasTexture && !SHARED.has(m.map) && !m.map.userData?.shared && !seen.has(m.map)) {
        seen.add(m.map);
        if (m.map.image && m.map.image.tagName === 'CANVAS') { m.map.image.width = 0; m.map.image.height = 0; }
        m.map.dispose();
      }
      m.dispose();
    }
  });
}
function vehicle(root, groundY, seats, doors, paintMat, parts, update) {
  return { root, groundY, seats, doors, parts, update, dispose() { disposeObj(root); }, setPaint: c => paintMat.color.set(c), get paint() { return '#' + paintMat.color.getHexString(); }, paintMat };
}
function makeTruck({ paint = '#f1f2ee', stripe = '#3aa0e0' } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -TRK_D.cgH; root.add(g);
  const paintMat = new THREE.MeshLambertMaterial({ color: paint });
  const W = 'P', K = '#24292d', S = '#a3abb0', I = '#3d454b', D = '#2c3237';
  const fl = z => [[2.05, .09, 1.14, 0, .99, z, K], [2.05, .32, .09, 0, .82, z - .57, K], [2.05, .32, .09, 0, .82, z + .57, K]];
  g.add(paintable([
    // ---- hollow pickup chassis, engine bay, bed, and open cab shell (NO solid blocks inside the cab!) ----
    [.95, .22, 5.4, 0, .52, .05, K],
    [1.96, .66, 1.60, 0, 1.00, -2.10, W],                                                                                // engine bay front body
    [1.96, .66, 2.34, 0, 1.00, 1.75, W],                                                                                 // truck bed lower body
    [1.84, .06, 1.92, 0, .75, -.36, D], [.34, .14, 1.90, 0, .85, -.36, '#23282d'],                                       // cab floor pan + centre transmission tunnel
    [1.84, .78, .06, 0, 1.17, -1.30, '#23282d'],                                                                         // front firewall (below dash)
    [1.84, .78, .06, 0, 1.17, .58, W], [1.78, .74, .03, 0, 1.17, .54, '#32383e'],                                        // rear cab lower bulkhead (rear window above stays open!)
    ...[-1, 1].flatMap(sx => [
      [.07, .88, 1.92, sx * .945, 1.12, -.36, W],                                                                        // hollow left & right door lower outer skins
      [.025, .07, 5.77, sx * .985, 1.02, .05, stripe],                                                                   // thin exterior body stripe (doesn't cut through cab!)
      [.085, .62, .085, sx * .93, 1.88, -.34, W], [.085, .62, .085, sx * .93, 1.88, .58, W],                             // B-pillars & C-pillars
      [.06, .06, 1.66, sx * .92, 2.20, -.21, W],                                                                         // side roof drip rails
      // pickup tow mirrors mounted cleanly outside front door windows (visible when glancing left/right!)
      [.16, .24, .08, sx * 1.14, 1.73, -1.04, K], [.16, .035, .04, sx * 1.00, 1.79, -1.04, K], [.16, .035, .04, sx * 1.00, 1.67, -1.04, K],
      [.03, .05, .16, sx * .995, 1.50, -.74, K], [.03, .05, .16, sx * .995, 1.50, .20, K], [.02, .32, .02, sx * .985, 1.17, -.39, D],
    ]),
    ...fl(-1.85), ...fl(1.85),
    // sculpted hood, raised fender shoulders (visible from driver seat to judge width!), & black cowl grille
    [1.90, .12, 1.58, 0, 1.39, -2.12, W], [1.14, .06, 1.34, 0, 1.47, -2.16, '#e4e6e2'],
    ...[-1, 1].map(sx => [.16, .05, 1.48, sx * .85, 1.47, -2.12, W]), [1.86, .05, .16, 0, 1.51, -1.36, '#1c2024'],
    [1.72, .44, .08, 0, 1.06, -2.93, K], [1.5, .05, .09, 0, .96, -2.95, S], [1.5, .05, .09, 0, 1.08, -2.95, S], [1.5, .05, .09, 0, 1.2, -2.95, S],
    [2.08, .24, .3, 0, .6, -2.98, K], [2.06, .2, .24, 0, .6, 3.0, K], [.9, .06, .3, 0, .72, 3.06, S],
    [1.92, .10, 1.68, 0, 2.24, -.21, W],                                                                                 // cab roof (meets raked windshield header at z = -1.05)
    [1.2, .10, .26, 0, 2.34, -.78, K],                                                                                   // roof lightbar base
    [1.84, .05, 2.25, 0, 1.33, 1.72, I], ...[-1, 1].map(sx => [.08, .34, 2.3, sx * .94, 1.5, 1.72, W]), ...[-1, 1].map(sx => [.1, .05, 2.32, sx * .94, 1.69, 1.72, K]),
    [1.96, .36, .08, 0, 1.5, 2.87, W], [1.84, .34, .06, 0, 1.5, .6, W], [1.8, .3, .46, 0, 1.68, .88, S], [1.82, .03, .48, 0, 1.84, .88, '#c3c9cd'],
    [.5, .3, .36, .45, 1.5, 2.3, '#d9483b'], [.52, .06, .38, .45, 1.68, 2.3, '#f1f2ee'],
    [.09, .09, .34, 0, .56, 3.18, K], [.12, .12, .12, 0, .64, 3.32, S], [.04, .06, .04, 0, .58, 3.32, S],               // receiver + hitch ball
    ...[-1, 1].flatMap(sx => [[.26, .3, .03, sx * .86, .5, -1.3, K], [.26, .3, .03, sx * .86, .5, 2.42, K]]),
    [1.82, .22, .32, 0, 1.44, -1.16, '#2d3338'],                                                                         // lower dash core (recessed behind screens)
    // bolstered front bucket seats, headrests, & B-pillar seatbelts
    ...[-1, 1].flatMap(sx => [
      [.56, .13, .52, sx * .45, .94, -.20, I], [.56, .68, .13, sx * .45, 1.32, .14, I], [.30, .16, .11, sx * .45, 1.76, .16, '#2d3439'],
      [.06, .15, .48, sx * .45 - .25, .99, -.20, '#32393f'], [.06, .15, .48, sx * .45 + .25, .99, -.20, '#32393f'],      // seat bolsters
      [.03, .44, .03, sx * .87, 1.72, -.30, '#181c20'],                                                                  // B-pillar seatbelt strap
    ]),
  ], paintMat));
  // raked A-pillars (~25° pickup windshield rake from cowl z=-1.34 to roof header z=-1.04) + raked A-pillar grab handles
  const aPillarGeo = cached('truckAPillar', () => new THREE.BoxGeometry(.08, .72, .085));
  const aGrabGeo = cached('truckAGrab', () => new THREE.BoxGeometry(.032, .30, .032));
  const grabMat = new THREE.MeshLambertMaterial({ color: '#262b30' });
  for (const sx of [-1, 1]) {
    const ap = mesh(aPillarGeo, paintMat); ap.position.set(sx * .92, 1.88, -1.19); ap.rotation.x = .44; ap.userData.paint = true; g.add(ap);
    const ag = mesh(aGrabGeo, grabMat); ag.position.set(sx * .855, 1.86, -1.14); ag.rotation.x = .44; g.add(ag);
  }
  // clean separate glass panes: raked windshield (+ top sun-strip), left/right door glass, rear cab window
  const glass = glassMat.clone(); glass.side = THREE.DoubleSide;
  const wsGlass = mesh(cached('truckWsG', () => new THREE.PlaneGeometry(1.80, .70)), glass, false);
  wsGlass.position.set(0, 1.88, -1.19); wsGlass.rotation.x = .44; g.add(wsGlass);
  const sunStrip = mesh(cached('truckSunG', () => new THREE.PlaneGeometry(1.78, .11)), new THREE.MeshBasicMaterial({ color: '#0c1824', transparent: true, opacity: .38, depthWrite: false, side: THREE.DoubleSide }), false);
  sunStrip.position.set(0, 2.14, -1.07); sunStrip.rotation.x = .44; g.add(sunStrip);
  g.add(mesh(plain([
    [.016, .60, 1.62, -.92, 1.88, -.23], [.016, .60, 1.62, .92, 1.88, -.23],                                             // L & R door windows
    [1.76, .58, .016, 0, 1.88, .58],                                                                                     // unobstructed rear cab window!
  ]), glass, false));
  g.add(lit(lampMat, [[.36, .16, .05, -.74, 1.15, -2.96], [.36, .16, .05, .74, 1.15, -2.96]]), lit(amberMat, [[.12, .08, .05, -.96, .98, -2.94], [.12, .08, .05, .96, .98, -2.94]]),
        lit(redMat, [[.12, .34, .05, -.92, 1.5, 2.93], [.12, .34, .05, .92, 1.5, 2.93]]));
  const swl = mesh(new THREE.TorusGeometry(.19, .03, 6, 18), new THREE.MeshLambertMaterial({ color: '#1d2124' })); swl.position.set(-.45, 1.50, -.76); swl.rotation.x = -.36; g.add(swl);
  swl.add(mesh(cached('swSpk', () => vox([[.34, .03, .03, 0, 0, 0, '#1d2124'], [.03, .2, .03, 0, -.09, 0, '#1d2124'], [.1, .1, .05, 0, 0, .01, '#2e3438']]))));   // spokes + hub
  // cab interior: sculpted dash, footwell pedals, centre stack + 4x4 dial + trailer brake controller, console + cupholders + travel mug, VHF field radio, door cards + switches, overhead map console, visors, mirrors, passenger hard hat & clipboard
  g.add(mesh(cached('truckCab5', () => vox([
    [1.84, .055, .38, 0, 1.56, -1.15, '#2a2f33'], [.48, .04, .14, -.45, 1.675, -1.01, '#23272b'],                        // dash top + gauge hood (recessed cleanly behind live displays)
    [.44, .34, .06, 0, 1.35, -.99, '#23282d'], [.30, .022, .012, 0, 1.33, -.958, '#4fd1c5'],                             // centre stack bezel + climate bar (cleanly below floating screen)
    ...[-.09, 0, .09].map(x => [.038, .038, .03, x, 1.255, -.952, '#8d969b']),                                           // climate knobs
    [.048, .048, .03, -.175, 1.26, -.955, '#b9bec2'], [.075, .04, .04, -.275, 1.26, -.96, '#1a1e22'], [.045, .016, .01, -.275, 1.265, -.938, '#4fd1c5'],   // 4x4 selector dial + trailer brake controller
    ...[-.76, .76, -.26, .28].map(x => [.10, .05, .022, x, 1.44, -.955, '#16191c']),                                     // dash air vents (clear of center display)
    [.44, .20, .04, .54, 1.28, -1.00, '#33393e'], [.12, .025, .02, .54, 1.36, -.975, '#8d969b'],                         // passenger glovebox + latch
    [.34, .26, .96, 0, 1.00, -.40, '#2c3135'], [.31, .06, .36, 0, 1.15, -.05, '#3d454b'],                                // centre console + padded armrest
    [.088, .015, .088, -.075, 1.135, -.42, '#14171a'], [.088, .015, .088, .075, 1.135, -.42, '#14171a'],                 // twin cupholders
    [.072, .16, .072, -.075, 1.21, -.42, '#aeb7bd'], [.078, .028, .078, -.075, 1.295, -.42, '#1c2024'],                  // stainless field travel mug
    // 2-way VHF field radio + speaker-mic handset clipped beside centre stack
    [.15, .06, .14, .29, 1.25, -.96, '#1c2024'], [.085, .026, .01, .29, 1.255, -.888, '#2aff6a'],
    [.048, .088, .036, .25, 1.39, -.94, '#171a1d'], [.02, .02, .02, .25, 1.44, -.94, '#d8261d'],
    // steering column + turn-signal & wiper stalks + footwell gas / brake / dead pedals
    [.06, .06, .26, -.45, 1.50, -.88, '#1d2124'], [.16, .018, .018, -.58, 1.52, -.83, '#16191c'], [.14, .018, .018, -.32, 1.52, -.83, '#16191c'],
    [.11, .07, .025, -.43, .97, -1.16, '#1a1e22'], [.025, .24, .025, -.43, 1.10, -1.18, '#6a7278'],                      // hanging brake pedal
    [.055, .14, .02, -.28, .94, -1.18, '#1a1e22'], [.10, .18, .03, -.76, .91, -1.18, '#23282d'],                         // accelerator pedal + left dead-pedal footrest
    // door cards, padded armrests, silver latches, window switch pods, speaker grilles
    ...[-1, 1].flatMap(sx => [
      [.05, .52, 1.44, sx * .90, 1.28, -.35, '#3a4146'], [.085, .055, .66, sx * .86, 1.36, -.30, '#2c3135'],
      [.04, .04, .10, sx * .87, 1.45, -.55, '#b9bec2'], [.045, .025, .14, sx * .855, 1.395, -.46, '#16191c'],
      [.02, .18, .20, sx * .875, 1.06, -.64, '#1c2024'],
    ]),
    // headliner, overhead map-light console, sun visors, rearview mirror + reflective tow-mirror glass
    [1.78, .02, 1.62, 0, 2.185, -.21, '#cfcbc0'], [.22, .045, .36, 0, 2.16, -.78, '#2c3237'],
    ...[-.05, .05].map(x => [.04, .015, .04, x, 2.135, -.84, '#fff0c2']),
    ...[-.45, .45].map(x => [.46, .02, .18, x, 2.165, -.96, '#cfc8b5']),
    [.22, .06, .022, 0, 2.08, -1.04, '#16191c'], [.025, .08, .025, 0, 2.14, -1.04, '#16191c'],
    ...[-1, 1].map(sx => [.13, .055, .014, sx * 1.14, 1.64, -.994, '#87a8be']),                                          // lower convex blind-spot mirror strips
    // rubber floor mats, dash notebook, passenger-seat hard hat + wooden field clipboard
    ...[-.45, .45].map(x => [.62, .016, .74, x, .79, -.76, '#1a1d20']), [.13, .02, .28, -.20, 1.59, -1.18, '#f2c300'],
    [.22, .04, .26, .46, 1.03, -.24, '#f2c300'], [.18, .10, .20, .46, 1.09, -.24, '#f2c300'],                            // yellow hard hat on passenger seat
    [.22, .018, .28, .44, 1.02, -.46, '#8b5e34'], [.18, .01, .23, .44, 1.031, -.46, '#eef2f5'],                          // field clipboard + notes
  ]))));
  // animated console shifter + flush raked windshield wipers (sweeping in the raked glass plane when Rain is on)
  const shifter = new THREE.Group(); shifter.position.set(0, 1.13, -.62); g.add(shifter);
  shifter.add(mesh(cached('truckShift', () => vox([[.10, .03, .14, 0, .01, 0, '#181c20'], [.028, .20, .028, 0, .10, 0, '#16191c'], [.062, .062, .085, 0, .21, 0, '#b9bec2']]))));
  const wiperFrame = new THREE.Group(); wiperFrame.position.set(0, 1.56, -1.35); wiperFrame.rotation.x = .44; g.add(wiperFrame);
  const wiperGeo = cached('truckWiper', () => vox([[.018, .46, .016, 0, .23, 0, '#14171a'], [.014, .36, .012, .018, .27, 0, '#23282d']]));
  const wiperL = new THREE.Group(); wiperL.position.set(-.72, .02, 0); wiperL.rotation.z = -1.38; wiperL.add(mesh(wiperGeo));
  const wiperR = new THREE.Group(); wiperR.position.set(-.04, .02, 0); wiperR.rotation.z = -1.38; wiperR.add(mesh(wiperGeo));
  wiperFrame.add(wiperL, wiperR);
  // live instrument cluster (speedo + tach + gear/4WD) + raised widescreen center infotainment display (radio + clock + reverse cam)
  const gc = document.createElement('canvas'); gc.width = 384; gc.height = 112; const gg = gc.getContext('2d');
  const gtex = new THREE.CanvasTexture(gc); gtex.colorSpace = THREE.SRGBColorSpace;
  const gauges = new THREE.Mesh(cached('truckGaugeG', () => new THREE.PlaneGeometry(.45, .135)), new THREE.MeshBasicMaterial({ map: gtex, toneMapped: false }));
  gauges.position.set(-.45, 1.585, -.944); gauges.rotation.x = -.15; g.add(gauges);
  // raised tablet-style center infotainment unit, angled slightly toward the driver with zero dash clipping
  const screenGroup = new THREE.Group();
  screenGroup.position.set(.03, 1.525, -.908);
  screenGroup.rotation.order = 'YXZ';
  screenGroup.rotation.set(-.12, -.11, 0);
  g.add(screenGroup);
  screenGroup.add(mesh(cached('truckScrBezel', () => vox([
    [.408, .242, .020, 0, 0, -.012, '#14181c'],                                                                           // slim matte black tablet bezel
    [.414, .248, .010, 0, 0, -.018, '#465059'],                                                                           // brushed metallic outer trim ring
    [.13, .085, .075, 0, -.035, -.052, '#1d2227'],                                                                        // rear dash mount pedestal
  ]))));
  const scrGeo = cached('truckScrG4', () => new THREE.PlaneGeometry(.382, .215));
  const sc = document.createElement('canvas'); sc.width = 512; sc.height = 288; const sg = sc.getContext('2d');
  const stex = new THREE.CanvasTexture(sc); stex.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(scrGeo, new THREE.MeshBasicMaterial({ map: stex, toneMapped: false }));
  screenGroup.add(screen);
  // real-time working mirrors (rearview + L/R tow mirrors) and live reverse / trailer backup camera PIP on center screen
  const mirRear = new THREE.Mesh(cached('trkMirR', () => new THREE.PlaneGeometry(.20, .052)), new THREE.MeshBasicMaterial({ color: '#9cb6c7' }));
  mirRear.position.set(0, 2.08, -1.024); g.add(mirRear);
  const mirSideG = cached('trkMirS', () => new THREE.PlaneGeometry(.145, .185));
  const mirLeft = new THREE.Mesh(mirSideG, new THREE.MeshBasicMaterial({ color: '#a8c2d4' }));
  mirLeft.position.set(-1.14, 1.75, -.993); g.add(mirLeft);
  const mirRight = new THREE.Mesh(mirSideG, new THREE.MeshBasicMaterial({ color: '#a8c2d4' }));
  mirRight.position.set(1.14, 1.75, -.993); g.add(mirRight);
  const backCam = new THREE.Mesh(scrGeo, new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  backCam.position.set(0, 0, .002); backCam.visible = false; screenGroup.add(backCam);
  const bhc = document.createElement('canvas'); bhc.width = 512; bhc.height = 288; const bhg = bhc.getContext('2d');
  const bhtex = new THREE.CanvasTexture(bhc); bhtex.colorSpace = THREE.SRGBColorSpace;
  const backHud = new THREE.Mesh(scrGeo, new THREE.MeshBasicMaterial({ map: bhtex, transparent: true, depthWrite: false, toneMapped: false }));
  backHud.position.set(0, 0, .004); backHud.visible = false; screenGroup.add(backHud);
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const MOS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  function fmtClock() {
    const d = new Date(), h24 = d.getHours(), h12 = h24 % 12 || 12, mm = String(d.getMinutes()).padStart(2, '0'), ap = h24 >= 12 ? 'PM' : 'AM';
    return { hm: `${h12}:${mm}`, ap, full: `${h12}:${mm} ${ap}`, date: `${DAYS[d.getDay()]} · ${MOS[d.getMonth()]} ${d.getDate()}` };
  }
  function rrect(c, x, y, w, h, r) {
    c.beginPath(); c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y); c.closePath();
  }
  let lastBhKey = null;
  function drawBackHud(rad) {
    const ck = fmtClock();
    const key = `${ck.full}|${rad && rad.active ? `${rad.freq}|${rad.station}|${rad.song}` : ''}`;
    if (key === lastBhKey) return;
    lastBhKey = key;
    bhg.clearRect(0, 0, 512, 288);
    bhg.fillStyle = 'rgba(7,12,18,.74)'; bhg.fillRect(0, 0, 512, 34);
    bhg.fillStyle = '#ff5a3a'; bhg.beginPath(); bhg.arc(18, 17, 5, 0, Math.PI * 2); bhg.fill();
    bhg.fillStyle = '#eef5f8'; bhg.font = '700 14px system-ui,sans-serif'; bhg.textAlign = 'left'; bhg.fillText('REVERSE CAMERA', 30, 22);
    bhg.fillStyle = '#ffd27a'; bhg.font = '700 13px monospace'; bhg.textAlign = 'right'; bhg.fillText(`${ck.full}  ·  B CAM`, 498, 22);
    const guide = (y0, y1, w0, w1, col) => {
      bhg.strokeStyle = col; bhg.lineWidth = 3.5;
      bhg.beginPath(); bhg.moveTo(256 - w0, y0); bhg.lineTo(256 - w1, y1); bhg.moveTo(256 + w0, y0); bhg.lineTo(256 + w1, y1); bhg.stroke();
      bhg.lineWidth = 2.5; bhg.beginPath(); bhg.moveTo(256 - w1, y1); bhg.lineTo(256 - w1 + 28, y1); bhg.moveTo(256 + w1, y1); bhg.lineTo(256 + w1 - 28, y1); bhg.stroke();
    };
    guide(248, 206, 178, 144, 'rgba(255,90,58,.92)');
    guide(200, 154, 140, 108, 'rgba(255,210,122,.88)');
    guide(148, 102, 104, 74, 'rgba(79,209,197,.82)');
    bhg.strokeStyle = 'rgba(255,255,255,.38)'; bhg.lineWidth = 1.5; bhg.setLineDash([6, 6]);
    bhg.beginPath(); bhg.moveTo(256, 246); bhg.lineTo(256, 104); bhg.stroke(); bhg.setLineDash([]);
    bhg.fillStyle = 'rgba(7,12,18,.78)'; bhg.fillRect(0, 254, 512, 34);
    if (rad && rad.active) {
      bhg.fillStyle = '#4fd1c5'; bhg.font = '700 13px monospace'; bhg.textAlign = 'left';
      const txt = `♫ ${rad.freq || 'FM'} · ${rad.song || rad.station || ''}`;
      bhg.fillText(txt.slice(0, 52), 14, 276);
    } else {
      bhg.fillStyle = '#9db3c2'; bhg.font = '600 13px system-ui,sans-serif'; bhg.textAlign = 'center';
      bhg.fillText('Check surroundings while backing up', 256, 276);
    }
    bhtex.needsUpdate = true;
  }
  drawBackHud(null);
  const mirrors = { rear: mirRear, left: mirLeft, right: mirRight, back: backCam, backHud };
  function drawTruckGauges(st) {
    const kmh = Math.abs(st.speed || 0) * 3.6, v = st.speed || 0, gear = Math.abs(v) < 0.25 ? 'P' : v < 0 ? 'R' : 'D';
    const rpm = Math.min(6, 0.8 + (kmh / 18) % 3.2 + (kmh > 60 ? 1.4 : 0));
    const hdg = (((st.hdg || 0) % 360) + 360) % 360;
    // 1. Instrument cluster (384 × 112)
    gg.fillStyle = '#090d11'; gg.fillRect(0, 0, 384, 112);
    const dial = (cx, val, max, lab) => {
      gg.strokeStyle = '#253038'; gg.lineWidth = 6; gg.beginPath(); gg.arc(cx, 60, 40, Math.PI * .75, Math.PI * 2.25); gg.stroke();
      gg.strokeStyle = '#4fd1c5'; gg.lineWidth = 3; gg.beginPath(); gg.arc(cx, 60, 40, Math.PI * .75, Math.PI * .75 + Math.min(1, val / max) * Math.PI * 1.5); gg.stroke();
      const ang = Math.PI * .75 + Math.min(1, val / max) * Math.PI * 1.5;
      gg.strokeStyle = '#ff5a3a'; gg.lineWidth = 3; gg.beginPath(); gg.moveTo(cx, 60); gg.lineTo(cx + Math.cos(ang) * 34, 60 + Math.sin(ang) * 34); gg.stroke();
      gg.fillStyle = '#eef5f8'; gg.font = '700 18px monospace'; gg.textAlign = 'center'; gg.fillText(Math.round(val), cx, 84);
      gg.fillStyle = '#7f93a0'; gg.font = '600 10px monospace'; gg.fillText(lab, cx, 100);
    };
    dial(78, kmh, 120, 'KM/H');
    dial(306, rpm * 1000, 6000, 'RPM');
    gg.fillStyle = '#141b22'; gg.fillRect(142, 16, 100, 80);
    gg.fillStyle = gear === 'R' ? '#ff9f43' : '#4fd1c5'; gg.font = '700 32px monospace'; gg.textAlign = 'center'; gg.fillText(gear, 192, 54);
    gg.fillStyle = '#ffd27a'; gg.font = '700 12px monospace'; gg.fillText('4×4 HI', 192, 76);
    gg.fillStyle = '#8fa3ae'; gg.font = '600 11px monospace'; gg.fillText(`${String(Math.round(hdg)).padStart(3, '0')}°`, 192, 91);
    gtex.needsUpdate = true;
  }
  function drawTruckScreen(st) {
    const v = st.speed || 0, kmh = Math.abs(v) * 3.6, gear = Math.abs(v) < 0.25 ? 'P' : v < 0 ? 'R' : 'D';
    const pDeg = Math.round((st.pitch || 0) * 57.2958), rDeg = Math.round((st.roll || 0) * 57.2958);
    const hdg = (((st.hdg || 0) % 360) + 360) % 360;
    const ck = fmtClock(), rad = st.radio || {};
    const now = performance.now();
    // 2. Modern automotive widescreen infotainment display: FM Radio + Digital Clock + compact telemetry (512 × 288)
    sg.fillStyle = '#070e16'; sg.fillRect(0, 0, 512, 288);
    // Top status bar
    sg.fillStyle = '#0d1926'; sg.fillRect(0, 0, 512, 36);
    sg.strokeStyle = 'rgba(255,255,255,.08)'; sg.lineWidth = 1; sg.beginPath(); sg.moveTo(0, 36.5); sg.lineTo(512, 36.5); sg.stroke();
    // Signal bars icon + 4x4 / TOW badges
    for (let i = 0; i < 4; i++) {
      sg.fillStyle = i < 3 ? '#4fd1c5' : 'rgba(79,209,197,.35)';
      sg.fillRect(14 + i * 5, 22 - i * 3, 3.5, 5 + i * 3);
    }
    rrect(sg, 42, 9, 44, 18, 5); sg.fillStyle = 'rgba(79,209,197,.18)'; sg.fill();
    sg.fillStyle = '#4fd1c5'; sg.font = '700 11px monospace'; sg.textAlign = 'center'; sg.fillText('4×4', 64, 22);
    if (st.towing) {
      rrect(sg, 92, 9, 54, 18, 5); sg.fillStyle = 'rgba(255,210,122,.22)'; sg.fill();
      sg.fillStyle = '#ffd27a'; sg.fillText('TOW', 119, 22);
    }
    sg.fillStyle = '#9db5c4'; sg.font = '600 12px monospace'; sg.textAlign = 'right';
    sg.fillText(`HDG ${String(Math.round(hdg)).padStart(3, '0')}°  ·  ${Math.round(st.alt || 0)} m`, 498, 22);

    // ---- Left Main Card: Live FM Radio / Media Player (x=14, y=46, w=314, h=196) ----
    rrect(sg, 14, 46, 314, 196, 12);
    sg.fillStyle = '#0d1824'; sg.fill();
    sg.strokeStyle = rad.active ? 'rgba(79,209,197,.42)' : 'rgba(255,255,255,.10)'; sg.lineWidth = 1.5; sg.stroke();

    if (rad.active) {
      // Frequency pill + live dot + region label
      rrect(sg, 26, 58, 92, 26, 7); sg.fillStyle = '#4fd1c5'; sg.fill();
      sg.fillStyle = '#061119'; sg.font = '800 14px monospace'; sg.textAlign = 'center';
      sg.fillText(String(rad.freq || 'FM').slice(0, 9), 72, 76);
      sg.fillStyle = '#3ef08a'; sg.beginPath(); sg.arc(132, 71, 4, 0, Math.PI * 2); sg.fill();
      sg.fillStyle = '#7cdbb8'; sg.font = '700 11px monospace'; sg.textAlign = 'left'; sg.fillText('LIVE', 141, 75);
      if (rad.region) {
        sg.fillStyle = '#8ec5e6'; sg.font = '600 11px system-ui,sans-serif'; sg.textAlign = 'right';
        sg.fillText(String(rad.region).slice(0, 20), 316, 75);
      }
      // Station title (big, bright, readable from driver seat)
      sg.save(); sg.beginPath(); sg.rect(26, 94, 290, 34); sg.clip();
      sg.fillStyle = '#ffffff'; sg.font = '700 22px system-ui,sans-serif'; sg.textAlign = 'left';
      sg.fillText(String(rad.station || 'FM Radio'), 26, 120);
      sg.restore();
      // Now playing track / subtitle with smooth marquee scroll
      const song = rad.song || (rad.region ? `Local broadcast · ${rad.region}` : 'Live FM Stereo');
      sg.save(); sg.beginPath(); sg.rect(26, 134, 290, 28); sg.clip();
      sg.fillStyle = '#ffd27a'; sg.font = '600 14px system-ui,sans-serif'; sg.textAlign = 'left';
      const sw = sg.measureText(song).width;
      if (sw <= 272) sg.fillText(`♫ ${song}`, 26, 154);
      else {
        const gap = 52, span = sw + gap, ox = (now * 0.036) % span;
        sg.fillText(song, 26 - ox, 154);
        sg.fillText(song, 26 - ox + span, 154);
      }
      sg.restore();
      // Subtle animated audio spectrum equalizer bars
      const eqT = now * 0.005;
      for (let i = 0; i < 20; i++) {
        const bx = 26 + i * 14.5;
        const lv = 0.22 + 0.78 * Math.abs(Math.sin(eqT * (1.2 + (i % 5) * 0.35) + i * 0.9) * Math.cos(eqT * 0.7 + i * 0.4));
        const bh = Math.max(5, Math.round(lv * 38));
        sg.fillStyle = i % 3 === 0 ? '#4fd1c5' : 'rgba(79,209,197,.48)';
        sg.fillRect(bx, 224 - bh, 9, bh);
      }
    } else {
      // Standby Radio Off card
      sg.fillStyle = 'rgba(79,209,197,.12)'; sg.beginPath(); sg.arc(171, 102, 26, 0, Math.PI * 2); sg.fill();
      sg.fillStyle = '#4fd1c5'; sg.font = '700 26px system-ui,sans-serif'; sg.textAlign = 'center'; sg.fillText('♫', 171, 111);
      sg.fillStyle = '#dbe8f0'; sg.font = '700 19px system-ui,sans-serif'; sg.fillText('RADIO OFF', 171, 152);
      if (rad.region) {
        sg.fillStyle = '#7db9d9'; sg.font = '600 12px system-ui,sans-serif';
        sg.fillText(`Local stations · ${String(rad.region).slice(0, 26)}`, 171, 174);
      }
      rrect(sg, 84, 192, 174, 30, 8); sg.fillStyle = 'rgba(79,209,197,.22)'; sg.fill();
      sg.strokeStyle = 'rgba(79,209,197,.55)'; sg.lineWidth = 1.2; sg.stroke();
      sg.fillStyle = '#4fd1c5'; sg.font = '700 13px monospace'; sg.fillText('PRESS R TO TUNE', 171, 212);
    }

    // ---- Right Card: Big Digital Clock + Compact Vehicle Status (x=340, y=46, w=158, h=196) ----
    rrect(sg, 340, 46, 158, 196, 12);
    sg.fillStyle = '#0d1824'; sg.fill();
    sg.strokeStyle = 'rgba(255,255,255,.10)'; sg.lineWidth = 1.5; sg.stroke();

    sg.fillStyle = '#ffffff'; sg.font = '700 38px monospace'; sg.textAlign = 'center';
    sg.fillText(ck.hm, 419, 104);
    sg.fillStyle = '#4fd1c5'; sg.font = '700 13px monospace';
    sg.fillText(ck.ap, 419, 123);
    sg.fillStyle = '#8fa7b8'; sg.font = '600 11px monospace';
    sg.fillText(ck.date, 419, 143);

    sg.strokeStyle = 'rgba(255,255,255,.09)'; sg.lineWidth = 1;
    sg.beginPath(); sg.moveTo(354, 158); sg.lineTo(484, 158); sg.stroke();

    // Compact gear + speed + slope readout
    rrect(sg, 354, 168, 34, 32, 6); sg.fillStyle = gear === 'R' ? 'rgba(255,159,67,.22)' : 'rgba(79,209,197,.16)'; sg.fill();
    sg.fillStyle = gear === 'R' ? '#ff9f43' : '#4fd1c5'; sg.font = '800 20px monospace'; sg.textAlign = 'center'; sg.fillText(gear, 371, 191);
    sg.fillStyle = '#eef5f8'; sg.font = '700 22px monospace'; sg.textAlign = 'right'; sg.fillText(String(Math.round(kmh)), 448, 191);
    sg.fillStyle = '#7f93a0'; sg.font = '600 10px monospace'; sg.textAlign = 'left'; sg.fillText('KM/H', 453, 191);

    const pCol = Math.abs(pDeg) > 22 ? '#ff5a3a' : Math.abs(pDeg) > 12 ? '#ffd27a' : '#8fa7b8';
    const rCol = Math.abs(rDeg) > 22 ? '#ff5a3a' : Math.abs(rDeg) > 12 ? '#ffd27a' : '#8fa7b8';
    sg.font = '700 11px monospace';
    sg.fillStyle = pCol; sg.textAlign = 'left'; sg.fillText(`SLP ${pDeg >= 0 ? '+' : ''}${pDeg}°`, 354, 224);
    sg.fillStyle = rCol; sg.textAlign = 'right'; sg.fillText(`BNK ${rDeg >= 0 ? '+' : ''}${rDeg}°`, 484, 224);

    // ---- Bottom Automotive Control Dock (y=252..288) ----
    sg.fillStyle = '#09111a'; sg.fillRect(0, 252, 512, 36);
    sg.strokeStyle = 'rgba(255,255,255,.08)'; sg.lineWidth = 1; sg.beginPath(); sg.moveTo(0, 252.5); sg.lineTo(512, 252.5); sg.stroke();
    const dock = ['◀  [ PREV', 'R  RADIO', 'NEXT ]  ▶', 'B  REAR CAM'];
    sg.font = '700 11px monospace'; sg.textAlign = 'center';
    dock.forEach((lbl, i) => {
      const cx = 64 + i * 128;
      sg.fillStyle = i === 1 && rad.active ? '#4fd1c5' : '#8da3b2';
      sg.fillText(lbl, cx, 274);
    });
    stex.needsUpdate = true;
  }
  drawTruckGauges({}); drawTruckScreen({});
  const whip = mesh(new THREE.CylinderGeometry(.012, .02, 2.6, 5)); whip.position.set(.95, 2.8, 2.95);
  const flag = mesh(new THREE.BoxGeometry(.02, .22, .34).translate(0, 0, .17), new THREE.MeshLambertMaterial({ color: '#ff7a1a' })); flag.position.set(.95, 3.98, 2.95); g.add(whip, flag);
  // wheels live in the body frame (as in Slope Walk's physics: steer group y = suspension, steer.rotation.y, spin.rotation.x)
  const tyre = cached('tyreT', () => new THREE.CylinderGeometry(TRK_D.wheelR, TRK_D.wheelR, .3, 22).rotateZ(Math.PI / 2)), rimG = cached('rimT', () => new THREE.CylinderGeometry(.25, .25, .31, 12).rotateZ(Math.PI / 2)), hubG = cached('hubT', () => new THREE.BoxGeometry(.33, .07, .36));
  const tyreM = new THREE.MeshLambertMaterial({ color: '#17191b' }), rimM = new THREE.MeshLambertMaterial({ color: '#9aa3a8' });
  const steer = [], spin = [];
  for (const [x, z] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) { const st = new THREE.Group(), sp = new THREE.Group(); sp.add(mesh(tyre, tyreM), mesh(rimG, rimM), mesh(hubG, tyreM)); st.add(sp);
    st.position.set(x * TRK_D.track / 2 * 1.02, TRK_D.wheelR - TRK_D.cgH, z * TRK_D.wheelbase / 2); root.add(st); steer.push(st); spin.push(sp); }
  const y0 = 1.0 - TRK_D.cgH, seats = [{ p: new THREE.Vector3(-.45, y0, -.22), role: 'drive' }, { p: new THREE.Vector3(.45, y0, -.22), role: 'ride' }];
  const doors = [new THREE.Vector3(-1.4, -TRK_D.cgH, -.22), new THREE.Vector3(1.4, -TRK_D.cgH, -.22)];
  let roll = 0, t = 0, dashT = 0;
  // amber light bar on the roof: its own material so it can flash (beacon.at = glow anchors in the body frame)
  const barMat = new THREE.MeshBasicMaterial({ color: '#ffb020' }); g.add(lit(barMat, [-.42, -.14, .14, .42].map(x => [.24, .08, .2, x, 2.41, -.78])));
  const beacon = { mat: barMat, at: [-.42, -.14, .14, .42].map(x => [x, 2.45 - TRK_D.cgH, -.78]) };
  return vehicle(root, -TRK_D.cgH, seats, doors, paintMat, { steer, spin, swl, flag, beacon, glass, mirrors }, (dt, st = {}) => {
    const { speed = 0, steer: a = 0, wheels = true, rain = false, inCab = false } = st;
    t += dt; if (wheels) { roll -= speed * dt / TRK_D.wheelR; spin.forEach(s => { s.rotation.x = roll; }); steer[0].rotation.y = steer[1].rotation.y = -a * .47; }
    swl.rotation.z = a * 1.6;
    shifter.rotation.x = Math.abs(speed) < 0.25 ? -.22 : speed < 0 ? -.08 : .18;
    const wip = rain ? -1.38 + (Math.sin(t * 4.5) * .5 + .5) * 1.25 : -1.38;
    wiperL.rotation.z = wiperR.rotation.z = wip;
    flag.rotation.y = Math.sin(t * 3.3) * .3 + Math.min(.8, Math.abs(speed) * .05);
    if (inCab && (dashT -= dt) <= 0) {
      dashT = 0.1;
      drawTruckGauges(st);
      if (!backHud.visible) drawTruckScreen(st);
      else drawBackHud(st.radio);
    }
  });
}
function makeHeli({ paint = '#d8453c', trim = '#f1f2ee' } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -HELI_D.skidH; root.add(g);
  const paintMat = new THREE.MeshLambertMaterial({ color: paint });
  const R = 'P', W = trim, K = '#2b3136', I = '#3d454b', F = '#22272c';
  g.add(paintable([
    // ---- hollow utility fuselage shell (open cockpit, true chin-bubble windows, hollow rear cabin) ----
    [1.76, .24, 3.25, 0, 1.00, .15, R], [1.76, .04, 3.20, 0, 1.13, .12, F],                                              // subfloor belly pan + dark ribbed cabin floor
    [.44, .34, .48, 0, 1.24, -1.72, R], [1.42, .12, .22, 0, 1.09, -1.86, R], [.46, .05, .52, 0, 1.42, -1.72, '#1d2226'], // narrow centre nose keel + lower nose lip (leaves L/R chin bubbles open!)
    ...[-1, 1].flatMap(sx => [
      [.06, .44, 1.22, sx * .91, 1.34, -.86, R], [.05, .06, .34, sx * .90, 1.15, -1.58, R],                               // front lower door sills + lower side-chin sill
      [.06, .52, 2.02, sx * .91, 1.38, .75, R],                                                                          // rear lower cabin sidewalls
      [.025, .07, 3.28, sx * .945, 1.50, .14, W],                                                                        // exterior white trim stripe
      [.075, .82, .085, sx * .90, 2.00, -.26, R],                                                                        // B-pillar door posts
      [.06, .14, 1.26, sx * .91, 2.34, .38, R],                                                                          // rear side-window upper header
      [.06, .76, .74, sx * .91, 2.01, 1.39, R],                                                                          // aft cabin / engine-bay side fairing
      [.05, .74, .05, sx * .88, 2.01, -1.68, R],                                                                         // slim front corner canopy mullions
      [.04, .54, .04, sx * .86, 1.38, -1.66, '#1e2328'],                                                                 // chin-bubble corner frames
    ]),
    [1.82, 1.28, .08, 0, 1.76, 1.72, R], [1.74, 1.18, .03, 0, 1.75, 1.66, '#292f35'],                                    // rear cabin bulkhead (exterior + padded interior)
    [.04, .78, .04, 0, 2.00, -1.76, R], [1.82, .055, .06, 0, 2.40, -1.74, R], [1.80, .06, .08, 0, 2.42, -.24, R],       // center windscreen post + canopy headers
    [1.68, .04, 1.94, 0, 2.41, .75, '#2b3136'], [1.66, .10, 1.92, 0, 2.48, .75, R],                                      // rear cabin headliner + roof shell
    [.96, .5, 1.7, 0, 2.75, .75, W], [.6, .3, .8, 0, 2.65, -.1, R], [.26, .2, .34, 0, 2.86, 1.66, K], [.16, .26, .16, 0, 3.0, .3, K],
    [.7, .6, 1.4, 0, 2.0, 2.4, R], [.5, .45, 2.0, 0, 1.92, 4.0, R], [.34, .32, 2.3, 0, 1.86, 6.1, R], [.36, .06, 5.6, 0, 1.92, 4.6, W],
    [.08, 1.3, .75, 0, 2.3, 7.0, R], [.08, .5, .4, 0, 1.45, 7.05, R], [1.7, .06, .38, 0, 1.82, 6.2, W], ...[-1, 1].map(sx => [.05, .3, .3, sx * .85, 1.86, 6.2, R]),
    ...[-1, 1].flatMap(sx => [[.07, .8, .07, sx * .88, .45, -.6, K], [.07, .8, .07, sx * .88, .45, .85, K]]), [1.82, .07, .07, 0, .82, -.6, K], [1.82, .07, .07, 0, .82, .85, K],
    // ---- authentic narrow Bell 407 / AS350 instrument binnacle (leaves wide L/R chin-bubble visibility!) ----
    [1.08, .30, .14, .04, 1.72, -1.42, '#22272c'], [.96, .24, .28, .04, 1.67, -1.58, '#171b1f'],                         // narrow instrument binnacle + forward shroud
    [1.14, .028, .20, .04, 1.88, -1.41, '#191d21'], [1.10, .016, .018, .04, 1.865, -1.315, '#3a4249'],                   // matte glareshield coaming + brow lip
    [.56, .12, .10, .04, 1.52, -1.39, '#23282e'],                                                                        // lower switch bar under binnacle
    ...Array.from({ length: 8 }, (_, i) => [.02, .036, .024, -.19 + i * .066, 1.52, -1.33, i === 7 ? '#d8261d' : '#cfd6dc']),
    // center pedestal (sloped slightly aft, sits cleanly between pilot & co-pilot knees)
    [.32, .42, .64, 0, 1.36, -1.04, '#262c31'], [.33, .03, .65, 0, 1.585, -1.04, '#181c20'],
    [.30, .28, .32, 0, 1.32, -1.48, '#1d2226'],                                                                          // forward pedestal knee support into nose keel
    ...[[-.12, -.80], [.12, -.80], [-.12, -1.26], [.12, -1.26]].map(([x, z]) => [.026, .02, .026, x, 1.605, z, '#8f989e']),
    // front pilot/co-pilot seats (bolstered cushions, backrests, headrests, 4-pt harnesses) + rear passenger bench
    ...[-1, 1].flatMap(sx => [
      [.54, .11, .50, sx * .45, 1.19, -.55, I], [.54, .58, .11, sx * .45, 1.51, -.26, I],
      [.28, .14, .09, sx * .45, 1.86, -.24, '#2d3439'],
      [.045, .42, .02, sx * .45 - .14, 1.55, -.325, '#1a1e22'], [.045, .42, .02, sx * .45 + .14, 1.55, -.325, '#1a1e22'],
      [.05, .14, .46, sx * .45 + sx * .25, 1.24, -.55, '#31383e'],                                                       // outer thigh bolster
    ]),
    [1.62, .12, .48, 0, 1.19, .74, I], [1.62, .58, .12, 0, 1.51, 1.03, I],
    ...[-.52, 0, .52].map(x => [.28, .13, .09, x, 1.85, 1.05, '#2d3439']),                                               // rear bench headrests
    // door window rails, interior pull handles, red quick-release door latches, vent frames, B-pillar grab handles
    ...[-1, 1].flatMap(sx => [
      [.04, .04, 1.44, sx * .89, 1.58, -.97, '#1d2226'], [.04, .04, 1.44, sx * .89, 2.38, -.97, '#1d2226'],
      [.035, .26, .035, sx * .84, 2.02, -.34, '#24292e'],                                                                // B-pillar grab handles
      [.03, .036, .18, sx * .86, 1.52, -.66, '#1a1e22'], [.032, .032, .085, sx * .85, 1.56, -.86, '#d8261d'],            // door pull bar + red release latch
      [.022, .14, .16, sx * .885, 1.80, -1.14, '#2f373e'],                                                               // sliding vent window bezel
    ]),
    // overhead switch console spine between the two roof skylights + guarded red rotor brake lever
    [.34, .07, 1.42, 0, 2.39, -.98, '#23282d'], [.36, .02, 1.44, 0, 2.35, -.98, '#161a1e'],
    ...Array.from({ length: 6 }, (_, i) => [.02, .028, .02, -.09 + (i % 3) * .09, 2.33, -1.35 + Math.floor(i / 3) * .16, '#cfd6db']),
    [.035, .045, .28, .08, 2.31, -.56, '#262b30'], [.048, .048, .10, .08, 2.28, -.70, '#d8261d'],                        // guarded red rotor-brake lever
    // co-pilot aviation headset on left seat + yellow field clipboard beside pedestal + fire extinguisher on left B-pillar
    [.18, .028, .14, -.45, 1.32, -.55, '#191d21'], [.048, .085, .085, -.54, 1.27, -.55, '#1b2024'], [.048, .085, .085, -.36, 1.27, -.55, '#1b2024'], [.018, .018, .12, -.36, 1.26, -.64, '#111417'],
    [.022, .24, .30, -.18, 1.38, -.82, '#f2c300'], [.014, .20, .25, -.195, 1.38, -.82, '#eef2f5'],                       // yellow clipboard + field sheet
    [.088, .32, .088, -.80, 1.48, -.28, '#c82820'], [.04, .075, .04, -.80, 1.67, -.28, '#171a1d'], [.094, .028, .094, -.80, 1.46, -.28, '#aeb6bc'],   // fire extinguisher
    // rear cabin gear behind bench (yellow Pelican gear case + orange survey tripod bag)
    [.56, .24, .36, -.36, 1.28, 1.32, '#e8b923'], [.58, .04, .38, -.36, 1.41, 1.32, '#c99c14'],
    [.84, .16, .18, .28, 1.23, 1.36, '#e06224'], [.18, .17, .19, .62, 1.23, 1.36, '#1c2024'],
  ], paintMat));
  // ---- animated cockpit controls: S-curved dual cyclics, pilot collective w/ twist throttle, dual anti-torque pedals ----
  const cyclicGeo = cached('heliCyclic2', () => vox([
    [.13, .06, .13, 0, .03, 0, '#161a1e'], [.036, .18, .036, 0, .14, .02, K],                                           // rubber floor boot + lower shaft
    [.034, .22, .034, 0, .32, .06, K], [.032, .12, .032, 0, .45, .03, K],                                               // S-curved upper column
    [.058, .13, .068, 0, .54, .02, '#111417'], [.026, .026, .026, 0, .615, .03, '#d8261d'],                              // utility grip + red PTT/trim hat
    [.022, .022, .022, -.024, .595, -.005, '#f2c300'],                                                                   // yellow force-trim switch
  ]));
  const cyclic = new THREE.Group(); cyclic.position.set(.45, 1.15, -.92); cyclic.add(mesh(cyclicGeo));
  const cyclicCo = new THREE.Group(); cyclicCo.position.set(-.45, 1.15, -.92); cyclicCo.add(mesh(cyclicGeo));
  g.add(cyclic, cyclicCo);
  const collective = new THREE.Group(); collective.position.set(.18, 1.23, -.48); g.add(collective);
  collective.add(mesh(cached('heliColl2', () => vox([
    [.08, .08, .10, 0, 0, 0, '#161a1e'], [.042, .042, .40, 0, .045, -.20, K],                                           // boot + main shaft
    [.058, .058, .04, 0, .065, -.34, '#707a82'], [.064, .064, .14, 0, .082, -.44, '#111417'],                            // friction collar + twist throttle grip
    [.085, .055, .075, -.018, .102, -.52, '#24292e'], [.02, .02, .02, -.018, .135, -.52, '#f2c300'],                     // switch box head
  ]))));
  const pedalGeo = cached('heliPedal2', () => vox([
    [.022, .11, .022, 0, .05, -.03, '#6c767e'], [.095, .03, .16, 0, .015, 0, '#3b4146'], [.08, .07, .022, 0, .065, -.065, '#869098'],
  ]));
  const pedalL = new THREE.Group(); pedalL.position.set(.33, 1.19, -1.32); pedalL.add(mesh(pedalGeo));
  const pedalR = new THREE.Group(); pedalR.position.set(.57, 1.19, -1.32); pedalR.add(mesh(pedalGeo));
  const pedalCL = new THREE.Group(); pedalCL.position.set(-.57, 1.19, -1.32); pedalCL.add(mesh(pedalGeo));
  const pedalCR = new THREE.Group(); pedalCR.position.set(-.33, 1.19, -1.32); pedalCR.add(mesh(pedalGeo));
  g.add(pedalL, pedalR, pedalCL, pedalCR);
  // standby magnetic whiskey compass housing on center windscreen post
  g.add(mesh(cached('heliCompBox', () => vox([[.115, .085, .085, 0, 2.15, -1.70, '#181c20'], [.028, .028, .06, 0, 2.15, -1.75, '#2b3136']]))));
  // clean separate window panes (windscreen, L/R doors, L/R chin bubbles, twin roof skylights, rear cabin windows) — no boxy cube artifacts
  const glass = glassMat.clone(); glass.side = THREE.DoubleSide;
  g.add(mesh(plain([
    [1.76, .76, .016, 0, 2.01, -1.75],                                                                                   // front windscreen
    [.016, .76, 1.44, -.90, 2.01, -.98], [.016, .76, 1.44, .90, 2.01, -.98],                                             // L & R front door windows
    [.58, .44, .016, -.54, 1.38, -1.76], [.58, .44, .016, .54, 1.38, -1.76],                                             // L & R open front chin-bubble windows!
    [.016, .44, .30, -.90, 1.38, -1.60], [.016, .44, .30, .90, 1.38, -1.60],                                             // L & R lower door side-chin windows!
    [.62, .018, 1.44, -.52, 2.41, -.98], [.62, .018, 1.44, .52, 2.41, -.98],                                             // L & R overhead skylights flanking console
    [.016, .58, 1.18, -.91, 1.96, .40], [.016, .58, 1.18, .91, 1.96, .40],                                               // L & R rear cabin windows
  ]), glass, false));
  const sk = cached('skid', () => new THREE.CylinderGeometry(.065, .065, 3.0, 8).rotateX(Math.PI / 2)), tip = cached('skidTip', () => new THREE.CylinderGeometry(.065, .065, .5, 8).rotateX(-(Math.PI / 2 - .6)));
  for (const sx of [-1, 1]) { const a = mesh(sk); a.position.set(sx * .95, .065, .15); const b = mesh(tip); b.position.set(sx * .95, .206, -1.556); g.add(a, b); }
  // glass cockpit: narrow binnacle main panel + glareshield annunciators + center pedestal GPS/radio stack + standby compass + backlit overhead panel
  const pc = document.createElement('canvas'); pc.width = 1024; pc.height = 176; const pg = pc.getContext('2d');
  const ptex = new THREE.CanvasTexture(pc); ptex.colorSpace = THREE.SRGBColorSpace; ptex.anisotropy = 4;
  const face = new THREE.Mesh(new THREE.PlaneGeometry(1.02, .252), new THREE.MeshBasicMaterial({ map: ptex, toneMapped: false })); face.position.set(.04, 1.72, -1.348); g.add(face);
  // live belly / skid-landing PIP camera inset cleanly inside the left MFD bezel (auto on low-AGL approach or press B)
  const bellyPipMesh = new THREE.Mesh(cached('heliBellyG', () => new THREE.PlaneGeometry(.285, .220)), new THREE.MeshBasicMaterial({ color: '#ffffff' }));
  bellyPipMesh.position.set(-.315, 1.72, -1.345); bellyPipMesh.visible = false; g.add(bellyPipMesh);
  const bellyPipHud = new THREE.Mesh(cached('heliBellyG', () => new THREE.PlaneGeometry(.285, .220)), cached('heliBellyHudM', () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 256; const x = c.getContext('2d');
    x.fillStyle = 'rgba(6,12,16,.68)'; x.fillRect(0, 0, 256, 26);
    x.fillStyle = '#4fd1c5'; x.font = '700 13px monospace'; x.textAlign = 'left'; x.fillText('BELLY CAM', 10, 18);
    x.fillStyle = '#ffd27a'; x.textAlign = 'right'; x.fillText('B · MAP', 246, 18);
    x.strokeStyle = 'rgba(79,209,197,.82)'; x.lineWidth = 2;
    x.beginPath(); x.arc(128, 134, 34, 0, 7); x.stroke();
    x.beginPath(); x.moveTo(128, 86); x.lineTo(128, 114); x.moveTo(128, 154); x.lineTo(128, 182);
    x.moveTo(80, 134); x.lineTo(108, 134); x.moveTo(148, 134); x.lineTo(176, 134); x.stroke();
    // skid alignment guide rails
    x.strokeStyle = 'rgba(255,210,122,.72)'; x.lineWidth = 2; x.setLineDash([6, 5]);
    x.beginPath(); x.moveTo(46, 54); x.lineTo(46, 224); x.moveTo(210, 54); x.lineTo(210, 224); x.stroke();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false });
  }));
  bellyPipHud.position.set(-.315, 1.72, -1.343); bellyPipHud.visible = false; g.add(bellyPipHud);
  const bellyPip = { mesh: bellyPipMesh, hud: bellyPipHud };
  const gc2 = document.createElement('canvas'); gc2.width = 512; gc2.height = 48; const gg2 = gc2.getContext('2d');
  const gtex = new THREE.CanvasTexture(gc2); gtex.colorSpace = THREE.SRGBColorSpace;
  const glareLed = new THREE.Mesh(new THREE.PlaneGeometry(.50, .042), new THREE.MeshBasicMaterial({ map: gtex, toneMapped: false }));
  glareLed.position.set(.28, 1.902, -1.345); glareLed.rotation.x = -.15; g.add(glareLed);
  const cc2 = document.createElement('canvas'); cc2.width = 256; cc2.height = 96; const cg2 = cc2.getContext('2d');
  const ctex = new THREE.CanvasTexture(cc2); ctex.colorSpace = THREE.SRGBColorSpace;
  const compFace = new THREE.Mesh(new THREE.PlaneGeometry(.098, .05), new THREE.MeshBasicMaterial({ map: ctex, toneMapped: false }));
  compFace.position.set(0, 2.15, -1.656); g.add(compFace);
  const pdc = document.createElement('canvas'); pdc.width = 256; pdc.height = 384; const pdg = pdc.getContext('2d');
  const pdtex = new THREE.CanvasTexture(pdc); pdtex.colorSpace = THREE.SRGBColorSpace;
  const pedFace = new THREE.Mesh(new THREE.PlaneGeometry(.26, .54), new THREE.MeshBasicMaterial({ map: pdtex, toneMapped: false }));
  pedFace.position.set(0, 1.603, -1.04); pedFace.rotation.x = -Math.PI / 2; g.add(pedFace);
  const ohFace = new THREE.Mesh(new THREE.PlaneGeometry(.28, .92), cached('heliOhM', () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 640; const x = c.getContext('2d');
    x.fillStyle = '#12161a'; x.fillRect(0, 0, 256, 640);
    x.strokeStyle = '#39444d'; x.lineWidth = 3; x.strokeRect(6, 6, 244, 628);
    x.fillStyle = '#9fb6c4'; x.font = '700 16px monospace'; x.textAlign = 'center'; x.fillText('OVERHEAD SYSTEM', 128, 34);
    const groups = [['ELECTRICAL', ['BATT', 'GEN', 'BUS1', 'AVION']], ['FUEL / ENG', ['BOOST', 'VALVE', 'IGN', 'PITOT']], ['EXT LIGHTING', ['NAV', 'STROBE', 'BEAC', 'LDG']]];
    groups.forEach(([title, labs], gi) => {
      const y0 = 64 + gi * 145;
      x.fillStyle = '#1b2228'; x.fillRect(16, y0, 224, 128);
      x.fillStyle = '#ffd27a'; x.font = '700 13px monospace'; x.textAlign = 'left'; x.fillText(title, 26, y0 + 22);
      labs.forEach((lb, i) => {
        const sx = 28 + i * 52, sy = y0 + 44;
        x.fillStyle = '#090c0f'; x.fillRect(sx, sy, 38, 52);
        x.fillStyle = i < 3 ? '#24c96b' : '#4a5560'; x.fillRect(sx + 6, sy + 8, 26, 12);
        x.fillStyle = '#d9e4ea'; x.font = '700 11px monospace'; x.textAlign = 'center'; x.fillText(lb, sx + 19, sy + 72);
      });
    });
    x.fillStyle = '#1b2228'; x.fillRect(16, 504, 224, 114);
    x.fillStyle = '#ff6d5a'; x.font = '700 14px monospace'; x.textAlign = 'center'; x.fillText('CIRCUIT BREAKERS', 128, 528);
    for (let r = 0; r < 2; r++) for (let col = 0; col < 7; col++) {
      x.fillStyle = '#2e363d'; x.beginPath(); x.arc(36 + col * 30, 558 + r * 32, 9, 0, 7); x.fill();
      x.fillStyle = '#d4dde3'; x.beginPath(); x.arc(36 + col * 30, 558 + r * 32, 4, 0, 7); x.fill();
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    return new THREE.MeshBasicMaterial({ map: t, toneMapped: false });
  }));
  ohFace.position.set(0, 2.338, -1.16); ohFace.rotation.x = Math.PI / 2; g.add(ohFace);
  const panel = { tex: ptex, draw(st) {
    const s = st || {};
    drawPanel(pg, s); ptex.needsUpdate = true;
    drawHeliAux(gg2, cg2, pdg, s); gtex.needsUpdate = true; ctex.needsUpdate = true; pdtex.needsUpdate = true;
  } };
  panel.draw({});
  const dot = (m, x, y, z, r = .08) => { const o = new THREE.Mesh(new THREE.BoxGeometry(r, r, r), m); o.position.set(x, y, z); g.add(o); return o; };
  dot(redMat, -.98, 1.45, .1); dot(greenMat, .98, 1.45, .1); dot(lampMat, 0, .9, -1.7, .14);
  const tailLight = dot(new THREE.MeshBasicMaterial({ color: '#ffffff' }), 0, 1.86, 7.42), beacon = dot(new THREE.MeshBasicMaterial({ color: '#ff3020' }), 0, 3.05, 1.45, .12);
  const blades = new THREE.Group(); blades.position.set(0, 3.12, .3); g.add(blades);
  blades.add(mesh(vox([[HELI_D.rotorR * 2, .05, .3, 0, 0, 0, K], [.36, .14, .36, 0, 0, 0, '#3b4146'], [.06, .1, .06, .16, -.1, 0, '#9aa3a8'], [.06, .1, .06, -.16, -.1, 0, '#9aa3a8']])));
  const disc = new THREE.Mesh(new THREE.CircleGeometry(HELI_D.rotorR, 40).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#1a1f24', transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide }));
  disc.position.copy(blades.position); g.add(disc);
  const tail = new THREE.Group(); tail.position.set(.14, 2.3, 7.15); g.add(tail); tail.add(mesh(vox([[.04, 1.45, .12, 0, 0, 0, K], [.04, .12, 1.45, 0, 0, 0, K]])));
  const y0 = 1.24 - HELI_D.skidH;
  const seats = [{ p: new THREE.Vector3(.40, y0, -.62), role: 'drive' }, { p: new THREE.Vector3(-.40, y0, -.62), role: 'ride' }, { p: new THREE.Vector3(-.42, y0, .68), role: 'ride' }, { p: new THREE.Vector3(.42, y0, .68), role: 'ride' }];
  const doors = seats.map(s => new THREE.Vector3(Math.sign(s.p.x) * 1.6, -HELI_D.skidH, s.p.z));
  // light anchors in the body frame, for the glow sprites (port, starboard, tail, beacon)
  const lights = [[-.98, .1, .1], [.98, .1, .1], [0, .51, 7.42], [0, 1.7, 1.45]];
  let a = 0, t = 0;
  const controls = { cyclic, cyclicCo, collective, pedalL, pedalR, pedalCL, pedalCR };
  return vehicle(root, -HELI_D.skidH, seats, doors, paintMat, { rotor: blades, disc, tail, tailLight, beacon, lights, glass, panel, controls, bellyPip }, (dt, { rotor = 1 } = {}) => {
    t += dt; a += dt * rotor * 26; blades.rotation.y = -a; tail.rotation.x = a * 4.5; disc.material.opacity = .14 * rotor; beacon.visible = (t * 1.6) % 1 < .15; });
}
// auxiliary cockpit displays: glareshield annunciators, standby whiskey compass, center pedestal GPS/comm stack
function drawHeliAux(gg, cg, pg, st) {
  const n = v => (isFinite(v) ? v : 0);
  const hdg = ((n(st.hdg) % 360) + 360) % 360, agl = n(st.agl), vs = n(st.vs), kt = n(st.kt), slope = st.slope;
  const landed = !!st.landed, rpm = st.rpm == null ? 1 : st.rpm;
  const warnSlope = isFinite(slope) && slope > 7.5 && agl < 6;
  const lowAgl = !landed && agl > 0.5 && agl < 12 && vs < -1.5;
  const caut = warnSlope || lowAgl || vs < -5;
  // 1. Glareshield annunciators (512 × 48)
  gg.fillStyle = '#0d1013'; gg.fillRect(0, 0, 512, 48);
  const pills = [
    ['MASTER CAUT', caut ? '#ff9d1a' : '#252a2f', caut ? '#161005' : '#556068'],
    ['LOW AGL', lowAgl ? '#ff4a3d' : '#252a2f', lowAgl ? '#fff' : '#556068'],
    ['SLOPE', warnSlope ? '#ffb020' : '#252a2f', warnSlope ? '#161005' : '#556068'],
    [landed ? 'SKIDS DN' : 'ROTOR OK', landed ? '#286078' : (rpm > 0.85 ? '#1c5a34' : '#6b221e'), landed ? '#7ce8ff' : (rpm > 0.85 ? '#6dff9b' : '#ffb8b0')],
  ];
  pills.forEach(([lb, bg, fg], i) => {
    const x = 6 + i * 126;
    gg.fillStyle = bg; gg.fillRect(x, 6, 120, 36);
    gg.strokeStyle = 'rgba(255,255,255,.12)'; gg.lineWidth = 1; gg.strokeRect(x, 6, 120, 36);
    gg.fillStyle = fg; gg.font = '700 15px monospace'; gg.textAlign = 'center'; gg.fillText(lb, x + 60, 29);
  });
  // 2. Standby whiskey compass (256 × 96)
  cg.fillStyle = '#070a0d'; cg.fillRect(0, 0, 256, 96);
  cg.strokeStyle = '#33404a'; cg.lineWidth = 3; cg.strokeRect(3, 3, 250, 90);
  const pxPerDeg = 2.6, baseDeg = Math.floor(hdg / 10) * 10;
  cg.save(); cg.beginPath(); cg.rect(8, 8, 240, 80); cg.clip();
  for (let d = baseDeg - 50; d <= baseDeg + 50; d += 5) {
    const dd = ((d % 360) + 360) % 360, off = (d - hdg) * pxPerDeg, x = 128 + off;
    const major = dd % 10 === 0;
    cg.strokeStyle = '#dce8ef'; cg.lineWidth = major ? 2 : 1;
    cg.beginPath(); cg.moveTo(x, 66); cg.lineTo(x, major ? 82 : 76); cg.stroke();
    if (dd % 30 === 0) {
      const lbl = dd === 0 ? 'N' : dd === 90 ? 'E' : dd === 180 ? 'S' : dd === 270 ? 'W' : String(dd / 10);
      cg.fillStyle = dd === 0 ? '#ff684a' : '#eef5f8'; cg.font = '700 22px monospace'; cg.textAlign = 'center'; cg.fillText(lbl, x, 54);
    }
  }
  cg.restore();
  cg.strokeStyle = '#ff9f1a'; cg.lineWidth = 3; cg.beginPath(); cg.moveTo(128, 6); cg.lineTo(128, 88); cg.stroke();
  // 3. Center pedestal GPS / Comm / Transponder stack (256 × 384)
  pg.fillStyle = '#0e1216'; pg.fillRect(0, 0, 256, 384);
  const box = (y, h, title) => {
    pg.fillStyle = '#1b2127'; pg.fillRect(8, y, 240, h);
    pg.fillStyle = '#05080b'; pg.fillRect(14, y + 22, 228, h - 28);
    pg.fillStyle = '#8fa3ae'; pg.font = '700 12px monospace'; pg.textAlign = 'left'; pg.fillText(title, 16, y + 16);
  };
  box(8, 128, 'FIELD GPS · UTM');
  pg.fillStyle = '#5dff8f'; pg.font = '700 18px monospace'; pg.textAlign = 'left';
  pg.fillText(`E ${Math.round(n(st.E))}`, 24, 58);
  pg.fillText(`N ${Math.round(n(st.N))}`, 24, 84);
  pg.fillStyle = '#8fe2ff'; pg.font = '600 15px monospace';
  pg.fillText(`GS ${Math.round(kt)} KT  HDG ${String(Math.round(hdg)).padStart(3, '0')}°`, 24, 114);
  box(146, 110, 'VHF / FM FIELD COMM');
  pg.fillStyle = '#ffb020'; pg.font = '700 20px monospace';
  pg.fillText('AIR  123.450', 24, 198);
  pg.fillStyle = '#7ce8ff'; pg.fillText('FM1  154.680', 24, 232);
  box(266, 110, 'AUDIO / XPDR · ICS');
  ['COM1', 'FM1', 'ICS', 'MKR'].forEach((l, i) => {
    const x = 22 + i * 54;
    pg.fillStyle = i < 3 ? '#185432' : '#252c33'; pg.fillRect(x, 298, 46, 26);
    pg.fillStyle = i < 3 ? '#6dff9b' : '#6c7983'; pg.font = '700 12px monospace'; pg.textAlign = 'center'; pg.fillText(l, x + 23, 315);
  });
  pg.fillStyle = '#5dff8f'; pg.font = '700 17px monospace'; pg.textAlign = 'left';
  pg.fillText('XPDR 1200  ALT', 24, 356);
}
// instruments, drawn on the heli panel canvas (1024 × 176). st: { pitch, roll (rad), kt, alt (m), agl (m), hdg (°), vs (m/s), nr, tq (%), E, N }
function drawPanel(g, st) {
  const W = 1024, H = 176, n = v => (isFinite(v) ? v : 0);
  const pitch = n(st.pitch), roll = n(st.roll), kt = n(st.kt), alt = n(st.alt), agl = n(st.agl), hdg = ((n(st.hdg) % 360) + 360) % 360, vs = n(st.vs), nr = st.nr == null ? 100 : st.nr, tq = n(st.tq);
  g.fillStyle = '#0a0d0f'; g.fillRect(0, 0, W, H);
  const bez = (x, w) => { g.fillStyle = '#1d2226'; g.fillRect(x, 4, w, H - 8); g.fillStyle = '#04070a'; g.fillRect(x + 7, 11, w - 14, H - 22); for (let i = 0; i < 6; i++) { g.fillStyle = '#353c42'; g.fillRect(x + 14 + i * ((w - 40) / 5), H - 8, 12, 4); } };
  const txt = (t, x, y, c = '#e9f2f6', f = '600 15px monospace', a = 'left') => { g.fillStyle = c; g.font = f; g.textAlign = a; g.fillText(t, x, y); };
  // ---- MFD: moving map, north up, track line and range rings ----
  bez(6, 300); g.save(); g.beginPath(); g.rect(13, 11, 286, H - 22); g.clip();
  g.fillStyle = '#0d1a14'; g.fillRect(13, 11, 286, H - 22);
  const cx = 156, cy = 92, e0 = n(st.E), n0 = n(st.N);
  g.strokeStyle = 'rgba(120,200,150,.16)'; g.lineWidth = 1;
  for (let k = -6; k <= 6; k++) { const gx = cx + ((k * 100 - (e0 % 100)) * 0.35), gy = cy + ((k * 100 + (n0 % 100)) * 0.35); g.beginPath(); g.moveTo(gx, 11); g.lineTo(gx, H); g.stroke(); g.beginPath(); g.moveTo(13, gy); g.lineTo(300, gy); g.stroke(); }
  g.strokeStyle = 'rgba(120,220,255,.45)'; for (const r of [30, 60]) { g.beginPath(); g.arc(cx, cy, r, 0, 7); g.stroke(); }
  g.save(); g.translate(cx, cy); g.rotate(hdg * Math.PI / 180);
  g.strokeStyle = '#ff4fd8'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -80); g.stroke();
  g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(0, -9); g.lineTo(7, 7); g.lineTo(0, 3); g.lineTo(-7, 7); g.closePath(); g.fill(); g.restore();
  txt('N', cx, 26, '#9fe6b8', '700 13px monospace', 'center'); txt('MAP  0.25 NM', 20, H - 18, '#9fe6b8', '600 12px monospace');
  txt(`E ${Math.round(e0)}`, 292, 28, '#cfe8ff', '600 12px monospace', 'right'); txt(`N ${Math.round(n0)}`, 292, 43, '#cfe8ff', '600 12px monospace', 'right');
  g.restore();
  // ---- middle: warning lights, rotor / torque dials, fuel, radios ----
  bez(316, 392);
  const ann = [['ENG', 0], ['XMSN', 0], ['FUEL', 0], ['GEN', 1], ['BATT', 1], ['CHIP', 0], ['DOOR', 0], ['LITS', 1]];
  ann.forEach(([t, on], i) => { const x = 328 + i * 46.5; g.fillStyle = on ? '#123d1f' : '#1c1f22'; g.fillRect(x, 16, 42, 20); txt(t, x + 21, 31, on ? '#5dff8f' : '#59626a', '700 11px monospace', 'center'); });
  const dial = (x, y, r, v, lo, hi, lab, unit) => {
    g.lineWidth = 6; g.strokeStyle = '#2b3237'; g.beginPath(); g.arc(x, y, r, Math.PI * .75, Math.PI * 2.25); g.stroke();
    g.strokeStyle = '#2fd16a'; g.beginPath(); g.arc(x, y, r, Math.PI * .75 + (lo / 120) * Math.PI * 1.5, Math.PI * .75 + (hi / 120) * Math.PI * 1.5); g.stroke();
    const a = Math.PI * .75 + Math.min(120, Math.max(0, v)) / 120 * Math.PI * 1.5;
    g.strokeStyle = '#ffffff'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(a) * (r - 4), y + Math.sin(a) * (r - 4)); g.stroke();
    txt(Math.round(v) + unit, x, y + r * .72, '#ffffff', '700 15px monospace', 'center'); txt(lab, x, y + r + 16, '#8fa3ae', '600 11px monospace', 'center');
  };
  dial(378, 92, 34, nr, 95, 104, 'NR', '%'); dial(466, 92, 34, tq, 20, 85, 'TQ', '%');
  g.fillStyle = '#1c1f22'; g.fillRect(522, 50, 18, 92); g.fillStyle = '#2fd16a'; g.fillRect(522, 50 + 92 * .28, 18, 92 * .72); txt('FUEL', 531, 156, '#8fa3ae', '600 10px monospace', 'center');
  g.fillStyle = '#0c0f11'; g.fillRect(556, 48, 140, 92);
  txt('COM1', 564, 66, '#8fa3ae', '600 11px monospace'); txt('123.450', 690, 66, '#ffb020', '700 17px monospace', 'right');
  txt('NAV1', 564, 92, '#8fa3ae', '600 11px monospace'); txt('113.90', 690, 92, '#ffb020', '700 17px monospace', 'right');
  txt('XPDR', 564, 118, '#8fa3ae', '600 11px monospace'); txt('1200', 690, 118, '#5dff8f', '700 17px monospace', 'right');
  txt('ALT', 564, 134, '#59626a', '600 10px monospace');
  // ---- PFD: attitude ball, speed tape, altitude tape, heading ----
  bez(716, 302); g.save(); g.beginPath(); g.rect(723, 11, 288, H - 22); g.clip();
  const ax = 867, ay = 88, ppd = 3.2;
  g.save(); g.translate(ax, ay); g.rotate(-roll); g.translate(0, pitch * 180 / Math.PI * ppd);
  g.fillStyle = '#2f6fcf'; g.fillRect(-400, -400, 800, 400); g.fillStyle = '#7a4f2a'; g.fillRect(-400, 0, 800, 400);
  g.strokeStyle = '#ffffff'; g.lineWidth = 2; g.beginPath(); g.moveTo(-400, 0); g.lineTo(400, 0); g.stroke();
  g.lineWidth = 1.5; for (let d = -30; d <= 30; d += 10) { if (!d) continue; const y = -d * ppd, w = d % 20 ? 18 : 30; g.beginPath(); g.moveTo(-w, y); g.lineTo(w, y); g.stroke(); }
  g.restore();
  g.strokeStyle = '#ffd400'; g.lineWidth = 4; g.beginPath(); g.moveTo(ax - 46, ay); g.lineTo(ax - 14, ay); g.lineTo(ax - 8, ay + 8); g.moveTo(ax + 46, ay); g.lineTo(ax + 14, ay); g.lineTo(ax + 8, ay + 8); g.stroke();
  g.fillStyle = '#ffd400'; g.fillRect(ax - 3, ay - 3, 6, 6);
  const tape = (x, v, lab) => { g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(x, 20, 52, H - 52); g.fillStyle = '#000'; g.fillRect(x - 2, ay - 14, 56, 28); g.strokeStyle = '#ffffff'; g.lineWidth = 1.5; g.strokeRect(x - 2, ay - 14, 56, 28);
    txt(String(Math.round(v)), x + 26, ay + 6, '#ffffff', '700 17px monospace', 'center'); txt(lab, x + 26, 34, '#9fe6ff', '600 11px monospace', 'center'); };
  tape(730, kt, 'KT'); tape(952, alt * 3.281, 'FT');
  txt(`AGL ${Math.round(agl * 3.281)}`, 1004, H - 36, '#5dff8f', '700 12px monospace', 'right');
  txt(`VS ${vs >= 0 ? '+' : ''}${Math.round(vs * 196.85)}`, 730, H - 36, '#cfe8ff', '600 12px monospace');
  g.fillStyle = '#000'; g.fillRect(ax - 34, H - 34, 68, 22); g.strokeStyle = '#ffffff'; g.strokeRect(ax - 34, H - 34, 68, 22);
  txt(String(Math.round(hdg)).padStart(3, '0') + '°', ax, H - 17, '#ffffff', '700 15px monospace', 'center');
  g.restore();
}

// ---------- Argo 8×8 (Frontier class, ≈ 3.3 m × 1.6 m): plastic tub on eight wheels inside rubber tracks, roll cage, tiller steering ----------
function makeArgo({ paint = '#5c625f' } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -ARGO_D.cgH; root.add(g);
  const paintMat = new THREE.MeshLambertMaterial({ color: paint }), P = 'P', K = '#1f2326', I = '#3a3f43';
  const cage = [], tube = (x0, y0, z0, x1, y1, z1) => { const A = new THREE.Vector3(x0, y0, z0), B = new THREE.Vector3(x1, y1, z1), L = A.distanceTo(B);
    cage.push(new THREE.BoxGeometry(.07, .07, L).applyMatrix4(new THREE.Matrix4().lookAt(A, B, Math.abs(y1 - y0) > L * .9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0))).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)); };
  for (const sx of [-1, 1]) {
    const x = sx * .84;
    tube(x, 1.12, -1.62, x, 2.22, -.88);                                                                            // raked front ROPS A-pillar down to front fender corner
    tube(x, 1.1, -.95, x, 2.25, -.88); tube(x, 1.1, 1.3, x, 2.25, 1.25);                                            // mid & rear ROPS uprights
    tube(x, 2.25, -.88, x, 2.25, 1.25); tube(x, 1.6, -.9, x, 1.6, 1.28);                                            // top & side rails
    tube(sx * .78, .96, -1.96, sx * .78, 1.12, -1.78);                                                              // front brush guard corner braces
  }
  tube(-.84, 2.25, -.88, .84, 2.25, -.88); tube(-.84, 2.25, 1.25, .84, 2.25, 1.25); tube(-.84, 2.25, .2, .84, 2.25, .2);
  tube(-.82, 1.06, -1.98, .82, 1.06, -1.98); tube(-.52, .86, -2.04, .52, .86, -2.04);                               // front tubular brush guard & winch bar
  tube(-.52, .86, -2.04, -.52, 1.06, -1.98); tube(.52, .86, -2.04, .52, 1.06, -1.98);
  g.add(mesh(mergeDispose(cage), new THREE.MeshLambertMaterial({ color: '#17191b' })));
  g.add(paintable([
    [1.84, .1, 3.2, 0, .74, 0, P], [1.6, .3, 3.0, 0, .6, 0, I], ...[-1, 1].map(sx => [.1, .4, 3.2, sx * .9, .99, 0, P]), [1.84, .4, .1, 0, .99, 1.58, P],
    [1.84, .34, .42, 0, .94, -1.72, P], [1.64, .24, .26, 0, .78, -1.94, P], [1.84, .14, .72, 0, 1.14, -1.52, P],    // full front tub & upper cowl deck
    // sculpted raised Argo center hood, louver vents, & raised fender humps (clearly visible in driver POV!)
    [.86, .12, .68, 0, 1.24, -1.56, P], [.68, .08, .54, 0, 1.29, -1.62, P],
    ...[-.22, 0, .22].map(x => [.12, .025, .26, x, 1.335, -1.58, '#1b1f23']),                                       // hood cooling louver slots
    ...[-1, 1].flatMap(sx => [[.38, .12, .66, sx * .68, 1.21, -1.56, P], [.26, .06, .36, sx * .68, 1.27, -1.64, '#24292e']]), // front fender humps + recessed light pods
    ...[-1, 1].map(sx => [.4, .06, 3.3, sx * .75, .82, 0, P]),
    [.6, .12, .55, 0, .9, -.55, I], [.6, .55, .12, 0, 1.17, -.25, I], ...[-1, 1].flatMap(sx => [[.5, .12, .5, sx * .42, .9, .62, I], [.5, .5, .12, sx * .42, 1.15, .93, I]]),
    [.72, .16, .22, 0, 1.12, -1.24, K],                                                                             // compact ATV/UTV dash pod housing forward of handlebars
    ...[-1, 1].map(sx => [.04, .22, .04, sx * .79, 1.85, -.90, '#2a2f34']),                                         // front ROPS cage grab handles
    [.44, .2, .22, 0, .82, -2.06, K], [.06, .06, .14, 0, .80, -2.18, '#a3abb0'], [.12, .3, .12, .78, 1.55, 1.35, '#d8261d'], [.06, .06, .06, .78, 1.73, 1.35, '#17191b'],
    [.03, .9, .03, -.84, 2.7, 1.25, K], [1.5, .06, .5, 0, 1.24, 1.42, K],
  ], paintMat));
  // animated ATV/quad handlebars (steer column + swept bars + grips + handguards + controls) + live digital dash
  const stem = mesh(vox([[.055, .26, .055, 0, .13, 0, '#22262a'], [.11, .05, .07, 0, .25, 0, '#363c42']]));
  stem.position.set(0, 1.00, -1.04); stem.rotation.x = .24; g.add(stem);
  const hbar = new THREE.Group(); hbar.position.set(0, 1.24, -.98); hbar.rotation.x = .20;
  hbar.add(mesh(vox([
    [.14, .055, .065, 0, .02, 0, '#181c20'], [.10, .035, .05, 0, .048, 0, '#4fd1c5'],                               // center clamp & pad
    [.44, .032, .032, 0, .045, .01, '#262b30'],                                                                     // main steel center bar
    // left & right swept-back ATV bars + knurled grips
    [.18, .032, .032, -.28, .065, .055, '#262b30'], [.18, .032, .032, .28, .065, .055, '#262b30'],
    [.15, .044, .044, -.40, .072, .105, '#14171a'], [.15, .044, .044, .40, .072, .105, '#14171a'],                  // left & right rubber grips
    // left brake lever + switch pod (with red kill switch) & right thumb throttle
    [.055, .052, .058, -.30, .076, .085, '#1e2226'], [.022, .022, .022, -.30, .104, .085, '#d8261d'],
    [.10, .014, .022, -.38, .062, .052, '#8b949a'],                                                                 // left brake lever
    [.05, .046, .052, .30, .076, .085, '#1e2226'], [.055, .016, .024, .34, .064, .128, '#2b3136'],                  // right thumb throttle
    // rugged black ATV brush handguards in front of each grip
    [.16, .095, .025, -.40, .082, .015, '#1c2024'], [.16, .095, .025, .40, .082, .015, '#1c2024'],
    [.025, .075, .095, -.48, .078, .06, '#1c2024'], [.025, .075, .095, .48, .078, .06, '#1c2024'],
  ])));
  g.add(hbar);
  const ac = document.createElement('canvas'); ac.width = 256; ac.height = 112; const ag = ac.getContext('2d');
  const atex = new THREE.CanvasTexture(ac); atex.colorSpace = THREE.SRGBColorSpace;
  const argoDash = new THREE.Mesh(cached('argoDashG', () => new THREE.PlaneGeometry(.46, .125)), new THREE.MeshBasicMaterial({ map: atex, toneMapped: false }));
  argoDash.position.set(0, 1.215, -1.16); argoDash.rotation.x = -.42; g.add(argoDash);
  function drawArgoDash(st) {
    const kmh = Math.abs(st.speed || 0) * 3.6, pDeg = Math.round((st.pitch || 0) * 57.2958), rDeg = Math.round((st.roll || 0) * 57.2958);
    const hdg = (((st.hdg || 0) % 360) + 360) % 360;
    ag.fillStyle = '#081014'; ag.fillRect(0, 0, 256, 112);
    ag.strokeStyle = '#2c3d47'; ag.lineWidth = 2; ag.strokeRect(3, 3, 250, 106);
    ag.fillStyle = '#4fd1c5'; ag.font = '700 11px monospace'; ag.textAlign = 'left'; ag.fillText('ARGO 8×8 TRACK', 12, 20);
    ag.fillStyle = '#ffd27a'; ag.textAlign = 'right'; ag.fillText(`HDG ${String(Math.round(hdg)).padStart(3, '0')}°`, 244, 20);
    ag.fillStyle = '#eef5f8'; ag.font = '700 32px monospace'; ag.textAlign = 'left'; ag.fillText(String(Math.round(kmh)).padStart(2, '0'), 14, 62);
    ag.fillStyle = '#7f93a0'; ag.font = '600 11px monospace'; ag.fillText('KM/H', 58, 62);
    const col = Math.max(Math.abs(pDeg), Math.abs(rDeg)) > 24 ? '#ff5a3a' : '#5dff8f';
    ag.fillStyle = col; ag.font = '700 15px monospace'; ag.textAlign = 'right';
    ag.fillText(`SLOPE ${pDeg >= 0 ? '+' : ''}${pDeg}°`, 244, 48);
    ag.fillText(`BANK  ${rDeg >= 0 ? '+' : ''}${rDeg}°`, 244, 68);
    ag.fillStyle = '#9fd4ef'; ag.font = '600 11px monospace'; ag.textAlign = 'left';
    ag.fillText(`E ${Math.round(st.E || 0)}  N ${Math.round(st.N || 0)}`, 12, 98);
    atex.needsUpdate = true;
  }
  drawArgoDash({});
  const fl = mesh(new THREE.BoxGeometry(.02, .3, .42).translate(0, 0, .21), new THREE.MeshLambertMaterial({ color: '#ff5a3a' })); fl.position.set(-.84, 3.0, 1.25); g.add(fl);
  g.add(lit(lampMat, [[.2, .14, .04, -.55, .95, -1.89], [.2, .14, .04, .55, .95, -1.89]]));
  const beaMat = new THREE.MeshBasicMaterial({ color: '#ffb020' }), bea = mesh(new THREE.BoxGeometry(.14, .12, .14), beaMat, false); bea.position.set(.3, 2.33, -.85); g.add(bea);
  const wg = cached('wheelA', () => new THREE.CylinderGeometry(ARGO_D.wheelR, ARGO_D.wheelR, .26, 14).rotateZ(Math.PI / 2)), hg = cached('hubA', () => new THREE.CylinderGeometry(.12, .12, .27, 8).rotateZ(Math.PI / 2));
  const wm = new THREE.MeshLambertMaterial({ color: '#2b2f32' }), hub = new THREE.MeshLambertMaterial({ color: '#8d969b' }), wheels = [];
  for (const sx of [-1, 1]) for (const z of [-1.1, -.37, .37, 1.1]) { const w = new THREE.Group(); w.add(mesh(wg, wm), mesh(hg, hub)); w.position.set(sx * ARGO_D.track / 2, .34, z); g.add(w); wheels.push(w); }
  const loopR = .34, straight = ARGO_D.half * 2, per = 2 * straight + 2 * Math.PI * loopR, nL = 34;
  const lugs = new THREE.InstancedMesh(cached('lug', () => vox([[.34, .07, .1, 0, 0, 0, '#1c1e20'], [.36, .03, .04, 0, .045, 0, '#2a2d30']])), bodyMatI, nL * 2); lugs.castShadow = true; g.add(lugs);
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3(1, 1, 1), pv = new THREE.Vector3();
  let offL = 0, offR = 0;
  function placeSide(sideOff, sx, baseIdx) {
    for (let k = 0; k < nL; k++) {
      let u = ((k / nL) * per + sideOff) % per; if (u < 0) u += per; let y, z, an;
      if (u < straight) { z = -ARGO_D.half + u; y = .035; an = 0; }
      else if ((u -= straight) < Math.PI * loopR) { an = u / loopR; z = ARGO_D.half + Math.sin(an) * loopR; y = .34 - Math.cos(an) * (loopR - .035); }
      else if ((u -= Math.PI * loopR) < straight) { z = ARGO_D.half - u; y = .645; an = Math.PI; }
      else { u -= straight; an = Math.PI + u / loopR; z = -ARGO_D.half + Math.sin(an) * loopR; y = .34 - Math.cos(an) * (loopR - .035); }
      q.setFromEuler(e.set(-an, 0, 0));
      m4.compose(pv.set(sx * ARGO_D.track / 2, y, z), q, one); lugs.setMatrixAt(baseIdx + k, m4);
    }
  }
  function layLugs() {
    placeSide(offL, -1, 0);
    placeSide(offR, 1, nL);
    lugs.instanceMatrix.needsUpdate = true;
  }
  layLugs();
  const y0 = .96 - ARGO_D.cgH, seats = [{ p: new THREE.Vector3(0, y0, -.62), role: 'drive' }, { p: new THREE.Vector3(-.42, y0, .55), role: 'ride' }, { p: new THREE.Vector3(.42, y0, .55), role: 'ride' }];
  const doors = [new THREE.Vector3(-1.4, -ARGO_D.cgH, -.62), new THREE.Vector3(-1.4, -ARGO_D.cgH, .55), new THREE.Vector3(1.4, -ARGO_D.cgH, .55)];
  let t = 0, dashT = 0;
  return vehicle(root, -ARGO_D.cgH, seats, doors, paintMat, { wheels, lugs, flag: fl, beacon: { mat: beaMat, at: [[.3, 2.36 - ARGO_D.cgH, -.85]], mesh: bea } }, (dt, st = {}) => {
    const { speed = 0, steer = 0 } = st;
    t += dt;
    const turnV = steer * Math.min(1.4, Math.abs(speed) * 0.4), vL = speed + turnV, vR = speed - turnV;
    if (Math.abs(vL) > 1e-4 || Math.abs(vR) > 1e-4) {
      offL -= vL * dt; offR -= vR * dt; layLugs();
      for (let i = 0; i < wheels.length; i++) wheels[i].rotation.x -= (i < 4 ? vL : vR) * dt / ARGO_D.wheelR;
    }
    hbar.rotation.y = -steer * .52;
    fl.rotation.y = Math.sin(t * 3.1) * .35 + Math.sin(t * 7.3) * .08; bea.visible = (t * 1.4) % 1 < .5;
    if (st.inCab && (dashT -= dt) <= 0) { dashT = 0.12; drawArgoDash(st); }
  });
}
// ---------- tandem-axle deck trailer with an Argo strapped on (towed by the truck) ----------
//  local frame: origin = the coupler on the truck's hitch ball, forward −Z (toward the truck), the trailer trails along +Z.
//  TRAILER.L = coupler → axle centre (the no-slip point the trailer pivots about); TRAILER.h = ball height above ground.
const TRAILER_D = { L: 3.4, h: .58, wheelR: .33, half: 1.08, axles: [3.05, 3.75], deckTop: .62 };
function makeTrailer({ paint = '#3b4248', argoPaint = '#5c625f', cargo = true } = {}) {
  const root = new THREE.Group(), g = new THREE.Group(); g.position.y = -TRAILER_D.h; root.add(g);      // author in ground units
  const paintMat = new THREE.MeshLambertMaterial({ color: paint }), P = 'P', K = '#1f2326', S = '#a3abb0', Y = '#f2c300', D = TRAILER_D.deckTop;
  g.add(paintable([
    [.12, .1, .12, 0, .58, 0, S], [.16, .14, .34, 0, .58, .2, K],                                        // coupler on the ball
    [.08, .1, 1.5, -.42, .55, .9, P], [.08, .1, 1.5, .42, .55, .9, P], [.9, .1, .1, 0, .55, 1.25, P],    // A-frame tongue
    [.06, .42, .06, -.25, .34, .55, K], [.16, .04, .16, -.25, .12, .55, K], [.1, .08, .1, -.25, .6, .55, S],   // jack
    [.03, .03, .55, -.12, .5, .3, '#5b6166'], [.03, .03, .55, .12, .5, .3, '#5b6166'],                   // safety chains
    [2.0, .1, 4.4, 0, D - .05, 3.4, '#4a3a28'], ...Array.from({ length: 11 }, (_, i) => [2.0, .012, .03, 0, D + .002, 1.3 + i * .42, '#3a2c1d']),   // wood deck
    ...[-1, 1].map(sx => [.1, .16, 4.4, sx * 1.0, D - .08, 3.4, P]), [2.0, .16, .1, 0, D - .08, 1.2, P], [2.0, .16, .1, 0, D - .08, 5.6, P],     // frame
    ...[-1, 1].flatMap(sx => [[.32, .05, 1.5, sx * 1.15, .82, 3.4, P], [.32, .22, .05, sx * 1.15, .72, 2.66, P], [.32, .22, .05, sx * 1.15, .72, 4.14, P]]),   // fenders
    ...[-1, 1].map(sx => [.06, .06, 4.4, sx * .99, D + .2, 3.4, K]), ...[1.4, 2.5, 3.6, 4.7].flatMap(z => [[.06, .22, .06, -.99, D + .1, z, K], [.06, .22, .06, .99, D + .1, z, K]]),   // side rail
    [.08, .26, .05, -.95, D - .05, 5.72, K], [.08, .26, .05, .95, D - .05, 5.72, K],
    ...[-1, 1].map(sx => [.5, .03, .9, sx * .55, .35, 3.4, '#2b3136']),                                    // leaf springs
  ], paintMat));
  // ramp gate on a hinge at the deck's back edge: up for travel, down to the ground to load / unload
  const ramp = new THREE.Group(); ramp.position.set(0, D, 5.64); g.add(ramp);
  const RL = 1.6;                                                                            // ramp length: ~23° down to the ground
  ramp.add(mesh(vox([[2.0, RL, .05, 0, RL / 2, .02, '#2c3237'], ...Array.from({ length: 8 }, (_, i) => [1.9, .03, .06, 0, .1 + i * .2, .04, S]), [.08, RL, .07, -.96, RL / 2, .03, K], [.08, RL, .07, .96, RL / 2, .03, K]])));
  const RA = Math.asin(Math.min(.95, D / RL)), RAMP_DOWN = Math.PI / 2 + RA, Z_EDGE = 5.64, Z_FOOT = Z_EDGE + RL * Math.cos(RA);
  g.add(lit(redMat, [[.14, .08, .04, -.92, D - .1, 5.74], [.14, .08, .04, .92, D - .1, 5.74]]), lit(amberMat, [[.07, .05, .04, -1.28, .86, 2.64], [.07, .05, .04, 1.28, .86, 2.64]]));
  const tyre = cached('tyreTr', () => new THREE.CylinderGeometry(TRAILER_D.wheelR, TRAILER_D.wheelR, .22, 18).rotateZ(Math.PI / 2)), rim = cached('rimTr', () => new THREE.CylinderGeometry(.18, .18, .23, 10).rotateZ(Math.PI / 2)), hub = cached('hubTr', () => new THREE.BoxGeometry(.24, .05, .26));
  const tm = new THREE.MeshLambertMaterial({ color: '#17191b' }), rm = new THREE.MeshLambertMaterial({ color: '#c3c9cd' }), wheels = [];
  for (const z of TRAILER_D.axles) for (const sx of [-1, 1]) { const w = new THREE.Group(); w.add(mesh(tyre, tm), mesh(rim, rm), mesh(hub, tm)); w.position.set(sx * TRAILER_D.half, TRAILER_D.wheelR, z); g.add(w); wheels.push(w); }
  // the Argo, strapped down: four ratchet straps from the deck edge to the tub, chocks at the tracks
  let argo = null, strapsM = null;
  if (cargo) {
    argo = makeArgo({ paint: argoPaint }); argo.root.position.set(0, D + ARGO_D.cgH, 3.3); g.add(argo.root);
    const st = [];
    for (const [sx, z, tz] of [[-1, 1.9, 2.15], [1, 1.9, 2.15], [-1, 4.7, 4.45], [1, 4.7, 4.45]]) {
      st.push(strap(new THREE.Vector3(sx * .98, D + .02, z), new THREE.Vector3(sx * .78, D + .55, tz), .05, .012, Y));
      st.push(paintGeo(new THREE.BoxGeometry(.07, .05, .1).translate(sx * .9, D + .25, (z + tz) / 2), '#8d969b'));   // ratchet
    }
    st.push(vox([[.5, .1, .14, -.72, D + .05, 1.95, K], [.5, .1, .14, .72, D + .05, 1.95, K], [.5, .1, .14, -.72, D + .05, 4.62, K], [.5, .1, .14, .72, D + .05, 4.62, K]]));
    strapsM = mesh(mergeDispose(st)); g.add(strapsM);
  }
  let roll = 0;
  // the tracks ride the deck, then the ramp, then the ground: height under the front and back ends sets height and pitch
  const surf = z => z <= Z_EDGE ? D : z >= Z_FOOT ? 0 : D * (Z_FOOT - z) / (Z_FOOT - Z_EDGE), AH = 1.25;   // AH: half the track contact length
  function cargoAt(u) {
    if (!argo) return; const r = argo.root, z0 = 3.3, z1 = Z_FOOT + AH + 1.2, z = z0 + (z1 - z0) * u;
    const yf = surf(z - AH), yb = surf(z + AH);
    r.position.set(0, (yf + yb) / 2 + ARGO_D.cgH / Math.cos(Math.atan2(yf - yb, 2 * AH)), z);
    r.rotation.set(Math.atan2(yf - yb, 2 * AH), 0, 0);                                      // front higher → nose up
    if (strapsM) strapsM.visible = u < .02;
  }
  return { root, wheels, argo, paintMat, ramp, cargoAt, dispose() { disposeObj(root); }, setRamp: k => { ramp.rotation.x = RAMP_DOWN * k; }, setPaint: c => paintMat.color.set(c),
    update(dt, { speed = 0 } = {}) { roll -= speed * dt / TRAILER_D.wheelR; for (const w of wheels) w.rotation.x = roll; } };
}
// trailer kinematics: the axle can't slide sideways, so each step it is pulled straight toward the hitch (a tractrix).
// st: { x, z } axle position (world) — pass null to start straight behind. H: hitch (world), F: truck forward (world, unit).
// Returns the new state with yaw (heading the trailer faces), the hitch angle and whether it jackknifed (clamped at ~80°).
function towStep(st, H, F) {
  const L = TRAILER_D.L;
  if (!st) st = { x: H.x - F.x * L, z: H.z - F.z * L, jack: false };
  let dx = H.x - st.x, dz = H.z - st.z, d = Math.hypot(dx, dz) || 1; dx /= d; dz /= d;
  const fl = Math.hypot(F.x, F.z) || 1, fx = F.x / fl, fz = F.z / fl;
  let ang = Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz);          // hitch angle: trailer vs truck
  st.jack = Math.abs(ang) > 1.4;
  if (st.jack) { const a = Math.sign(ang) * 1.4, c = Math.cos(a), s = Math.sin(a); dx = fx * c - fz * s; dz = fx * s + fz * c; ang = a; }
  st.x = H.x - dx * L; st.z = H.z - dz * L; st.dx = dx; st.dz = dz; st.ang = ang;
  return st;
}
// place a trailer: coupler on H, axle on the ground at st (gL / gR: ground heights under the left / right wheels)
function poseTrailer(tr, st, H, gL, gR) {
  const r = tr.root, R = TRAILER_D, ay = (gL + gR) / 2 + R.wheelR;
  r.position.copy(H); r.up.set(0, 1, 0);
  r.lookAt(st.x, ay + (R.h - R.wheelR), st.z);           // +Z toward the axle; lifted by (ball − axle height) so a level ball and axle give a level deck
  r.rotateZ(Math.atan2(gR - gL, R.half * 2));
}

// getting in and out: walk from the door to beside the seat, then step / climb up and turn to face forward while sitting down
function boardPose(veh, i, u) {
  const st = veh.seats[i], d = veh.doors[i], side = Math.sign(d.x) || 1, gy = veh.groundY;
  const bx = st.p.x + side * .62, a = sm(0, .5, u), b = sm(.5, 1, u);
  const climb = veh.groundY > -.8 ? .55 : .25;                                   // the Argo: a leg over the side
  const x = u < .5 ? d.x + (bx - d.x) * a : bx + (st.p.x - bx) * b;
  const y = u < .5 ? gy : gy + (st.p.y - gy) * b + Math.sin(b * Math.PI) * climb;
  const y0 = side > 0 ? -Math.PI / 2 : Math.PI / 2, y1 = side > 0 ? -Math.PI : Math.PI;   // face the vehicle, then turn to face forward (the short way round)
  const yaw = u < .5 ? y0 : y0 + (y1 - y0) * b;
  return { x, y, z: st.p.z, yaw, sit: sm(.55, 1, u), speed: u < .5 ? 1.3 : 0 };
}

// =====================================================================================================
//  INSTRUMENTS — what sits at a monitoring site. Ground origin at the borehole, +Y up, metres.
//    makeInstrument(type) → { root, type, update(dt), toggle(), setOpen(b), get open }   (only the SAA station opens)
//    types: 'SI' red casing, silver cap · 'SAA' station: SAA casing with a green cap + pole, whip antenna, solar panel,
//    white enclosure (door opens: logger, charge controller, modem, interface, battery) · 'Water level' white PVC casing
//    and cap · 'Survey Pin'. No concrete pads. (VWPs aren't drawn: they sit in SI casings.)
// =====================================================================================================
const INSTR_TYPES = ['SAA', 'SI', 'Water level', 'Survey Pin'];
function cyl(r, h, x, y, z, hex, seg = 14, r2 = r) { return paintGeo(new THREE.CylinderGeometry(r, r2, h, seg).translate(x, y, z), hex); }
const tube = (A, B, r, hex) => { const L = A.distanceTo(B), g = new THREE.CylinderGeometry(r, r, L, 6).rotateX(Math.PI / 2); g.applyMatrix4(new THREE.Matrix4().lookAt(A, B, new THREE.Vector3(0, 1, 0))).translate((A.x + B.x) / 2, (A.y + B.y) / 2, (A.z + B.z) / 2); return paintGeo(g, hex); };
const CONC = '#9d9b94', RED = '#c62828', ALU = '#c9ced2', GALV = '#a7adb1', DARK = '#2a2f33';
const stat = (root, type) => ({ root, type, update() { return false; }, toggle() {}, setOpen() {}, get open() { return false; } });
function canvasTex(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; }
const decal = (key, w, h, tw, th, draw) => new THREE.Mesh(cached(key + 'G', () => new THREE.PlaneGeometry(w, h)), cached(key + 'M', () => new THREE.MeshLambertMaterial({ map: canvasTex(tw, th, draw) })));
// a VWP lead: comes out from under the cap, loops over the rim and hangs down the casing to the ground
const vwpLead = (top, r) => [new THREE.Vector3(0, top - .02, 0), new THREE.Vector3(r + .02, top + .03, 0), new THREE.Vector3(r + .035, top - .12, -.01), new THREE.Vector3(r + .03, top * .55, -.03), new THREE.Vector3(r + .06, .1, -.05), new THREE.Vector3(r + .2, .02, -.12), new THREE.Vector3(r + .34, .02, .02)];
const leadGeo = (P, r = .009, hex = DARK) => P.slice(1).map((B, i) => tube(P[i], B, r, hex));
// SI: red casing, flat-top silver locking cap. opts.vwp: a VWP lead hangs from under the cap (VWPs sit in the SI casing)
function makeSI(opts = {}) {
  const root = new THREE.Group();
  root.add(mesh(cached(opts.vwp ? 'inSIv3' : 'inSI3', () => mergeDispose([
    cyl(.085, .92, 0, .44, 0, RED, 16), cyl(.102, .12, 0, .94, 0, ALU, 16),
    paintGeo(new THREE.BoxGeometry(.05, .07, .05).translate(.1, .93, 0), '#8d969b'),
    ...(opts.vwp ? leadGeo(vwpLead(.9, .1)) : []),
  ]))));
  return stat(root, opts.vwp ? 'VWP' : 'SI');
}
// water level standpipe: white PVC casing with a white PVC cap
function makeWell() {
  const root = new THREE.Group();
  root.add(mesh(cached('inWL3', () => mergeDispose([cyl(.055, .86, 0, .41, 0, '#f1f1ea', 14), cyl(.064, .07, 0, .87, 0, '#fbfbf6', 14), cyl(.05, .012, 0, .91, 0, '#e8e8e0', 14)]))));
  return stat(root, 'Water level');
}
function makeSurveyPin() {
  const root = new THREE.Group();
  root.add(mesh(cached('inSP', () => mergeDispose([
    cyl(.012, .14, 0, .05, 0, '#7a4a2a', 8), cyl(.03, .035, 0, .125, 0, '#ff7a1a', 10),
    paintGeo(new THREE.BoxGeometry(.04, .9, .012).translate(.18, .45, 0), '#e2cc9a'), paintGeo(new THREE.BoxGeometry(.012, .2, .05).translate(.18, .82, .03), '#ff4fa3'),
  ]))));
  return stat(root, 'Survey Pin');
}
// SAA station (after the AR-ARS-01 photos): SAA casing with a green cap at the origin; galvanised pole beside it with a whip
// antenna on top, solar panel on a side arm, a white enclosure on the pole and a black battery box under it, corrugated
// conduit down to the casing. Inside: white perforated backplate, datalogger with green terminal strips, solar charge
// controller, SAA-to-RS232 interface, humidity card, red / black looms, a coil of cable, desiccant packs; on the door a
// wiring sheet in a clear pocket and a mesh pouch. The front faces −Z.
function makeSAA() {
  const root = new THREE.Group(), PX = .8, EW = .4, EH = .5, ED = .2, EY = 1.35, EX = PX - .27, EZ = -.06 - ED / 2, front = EZ - ED / 2;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  root.add(mesh(cached('inSAA10', () => mergeDispose([
    cyl(.085, .92, 0, .44, 0, RED, 16), cyl(.1, .1, 0, .95, 0, '#2f8f3a', 16), cyl(.06, .015, 0, 1.005, 0, '#3aa846', 16),          // the SI's red casing, now with the SAA's green cap
    cyl(.03, 3.0, PX, 1.5, 0, GALV, 12), cyl(.034, .04, PX, 3.0, 0, '#8d969b', 12),                                                        // pole
    cyl(.012, .75, PX, 3.42, 0, '#7d8489', 8), cyl(.022, .14, PX, 3.08, 0, '#b9bec2', 8),                                                   // whip antenna + clamp
    paintGeo(new THREE.BoxGeometry(.06, .05, .05).translate(PX, EY + .2, -.04), '#b9bec2'), paintGeo(new THREE.BoxGeometry(.06, .05, .05).translate(PX, EY - .2, -.04), '#b9bec2'),   // pole clamps
    paintGeo(new THREE.BoxGeometry(.32, .03, .03).translate(PX - .16, EY + .2, -.05), '#b9bec2'), paintGeo(new THREE.BoxGeometry(.32, .03, .03).translate(PX - .16, EY - .2, -.05), '#b9bec2'),  // mounting rails
    // enclosure shell: back, sides, top, bottom (the door is the front), latches on the right
    paintGeo(new THREE.BoxGeometry(EW, EH, .012).translate(EX, EY, EZ + ED / 2 - .006), '#efefe9'), paintGeo(new THREE.BoxGeometry(.012, EH, ED).translate(EX + EW / 2 + .006, EY, EZ), '#efefe9'),
    paintGeo(new THREE.BoxGeometry(.012, EH, ED).translate(EX - EW / 2 - .006, EY, EZ), '#efefe9'), paintGeo(new THREE.BoxGeometry(EW, .012, ED).translate(EX, EY + EH / 2 - .006, EZ), '#efefe9'),
    paintGeo(new THREE.BoxGeometry(EW, .012, ED).translate(EX, EY - EH / 2 + .006, EZ), '#efefe9'),
    ...[.16, -.16].map(y => paintGeo(new THREE.BoxGeometry(.03, .05, .02).translate(EX - EW / 2 + .008, EY + y, front + .02), '#c4c9cd')),
    // inside: detailed field hardware (Campbell-style datalogger, Morningstar-style solar controller, Measurand SAA-232 interface)
    // 1) Datalogger (top-left): brushed aluminum housing, dark end-caps, Phoenix green terminal blocks, brass ground lug
    paintGeo(new THREE.BoxGeometry(.214, .092, .036).translate(EX + .06, EY + .15, EZ + .056), '#c4cbd0'),
    paintGeo(new THREE.BoxGeometry(.206, .084, .006).translate(EX + .06, EY + .15, EZ + .038), '#23282d'),
    paintGeo(new THREE.BoxGeometry(.188, .018, .018).translate(EX + .064, EY + .192, EZ + .037), '#2a9d4e'),
    paintGeo(new THREE.BoxGeometry(.030, .026, .016).translate(EX + .152, EY + .122, EZ + .036), '#2a9d4e'),
    cyl(.006, .018, EX - .022, EY + .122, EZ + .034, '#d4af37', 8),
    paintGeo(new THREE.BoxGeometry(.034, .014, .010).translate(EX + .04, EY + .118, EZ + .036), '#9aa4ac'),
    // 2) Solar charge controller (top-right): ribbed aluminum heatsink + dark body + 6-screw terminal strip
    paintGeo(new THREE.BoxGeometry(.124, .064, .030).translate(EX - .12, EY + .142, EZ + .058), '#1c2126'),
    ...[-.048, -.032, -.016, 0, .016, .032, .048].map(dx => paintGeo(new THREE.BoxGeometry(.005, .068, .008).translate(EX - .12 + dx, EY + .142, EZ + .072), '#98a2aa')),
    paintGeo(new THREE.BoxGeometry(.108, .017, .016).translate(EX - .12, EY + .108, EZ + .046), '#2b3238'),
    ...[-.042, -.025, -.008, .009, .026, .043].map(dx => cyl(.0035, .006, EX - .12 + dx, EY + .108, EZ + .039, '#cfd6dc', 6)),
    // 3) SAA-to-RS232 interface (mid-left): DIN rail + slate converter module + dual green Phoenix blocks
    paintGeo(new THREE.BoxGeometry(.068, .016, .006).translate(EX + .14, EY - .07, EZ + .074), '#b0b8be'),
    paintGeo(new THREE.BoxGeometry(.044, .104, .032).translate(EX + .14, EY - .07, EZ + .058), '#232930'),
    paintGeo(new THREE.BoxGeometry(.016, .032, .016).translate(EX + .156, EY - .046, EZ + .040), '#2a9d4e'),
    paintGeo(new THREE.BoxGeometry(.016, .032, .016).translate(EX + .156, EY - .094, EZ + .040), '#2a9d4e'),
    // wiring, dressed like the real panel: square runs with red / black pairs side by side, one horizontal loom across
    // the middle, cable ties on it, a spare-cable coil by the gland. All on one plane just proud of the backplate.
    ...(() => { const z = EZ + .064, R = '#d8263a', B = '#17191b', w = .0032, out = [];
      const run = (pts, hex, r = w) => out.push(...leadGeo(pts.map(([x, y]) => V(EX + x, EY + y, z)), r, hex));
      const pair = (pts, d = .007) => { run(pts, R); run(pts.map(([x, y]) => [x + d, y - d]), B); };   // black runs alongside the red
      run([[-.1, .108], [-.1, .03], [.06, .03], [.06, -.128]], R); run([[-.093, .108], [-.093, .023], [.1, .023], [.1, -.128]], B);   // controller → battery (down, along the loom, down to each post)
      pair([[-.07, .108], [-.07, .075], [.15, .075], [.15, .11]]);                      // controller → logger power
      pair([[-.14, .108], [-.14, .003]]);                                               // controller load → modem
      run([[.135, -.02], [.135, .105]], '#7a8187', .003); run([[.145, -.02], [.145, .105]], '#2e9e4f', .003);   // interface ↔ logger COM (grey / green)
      run([[.165, -.1], [.18, -.1], [.18, -EH / 2 + .01]], DARK, .006);                 // SAA cable down the left wall to its gland
      run([[-.165, -.04], [-.185, -.04], [-.185, -EH / 2 + .01]], DARK, .004);          // modem coax down to a bottom gland
      for (const x of [-.05, .02, .1]) out.push(paintGeo(new THREE.BoxGeometry(.006, .03, .012).translate(EX + x, EY + .03, z + .004), '#f2f2ee'));    // cable ties on the loom
      return out; })(),
    cyl(.018, .03, EX + .18, EY - EH / 2 - .015, EZ + .04, '#5b6166', 8),                                                                       // SAA cable gland
    // battery box under the enclosure, conduit down the pole and across to the casing, solar lead
    tube(V(EX + .18, EY - EH / 2 - .03, EZ + .04), V(PX - .03, EY - .4, -.06), .03, '#1d2023'),
    ...leadGeo([V(EX + .18, EY - EH / 2 - .03, EZ + .04), V(PX - .03, EY - .4, -.06), V(PX - .03, .4, -.05), V(PX - .1, .05, -.08), V(.5, .03, -.2), V(.2, .03, -.12), V(.06, .3, -.02)]).map(g => g.scale(1, 1, 1)),
    ...[[PX - .03, EY - .4, -.06], [PX - .03, .4, -.05], [PX - .1, .05, -.08], [.5, .03, -.2], [.2, .03, -.12]].map(([x, y, z], i, A) => i < A.length - 1 ? tube(V(x, y, z), V(...A[i + 1]), .03, '#1d2023') : tube(V(x, y, z), V(.07, .25, -.03), .03, '#1d2023')),
    // 4) 12V SLA AGM Battery (floor, left) with lid seam, red/black terminal boots & brass spade posts
    paintGeo(new THREE.BoxGeometry(.134, .088, .072).translate(EX + .1, EY - EH / 2 + .056, EZ + .02), '#23282d'),
    paintGeo(new THREE.BoxGeometry(.136, .014, .074).translate(EX + .1, EY - EH / 2 + .104, EZ + .02), '#171a1d'),
    paintGeo(new THREE.BoxGeometry(.020, .014, .016).translate(EX + .06, EY - EH / 2 + .115, EZ + .04), '#d8263a'),
    paintGeo(new THREE.BoxGeometry(.020, .014, .016).translate(EX + .10, EY - EH / 2 + .115, EZ + .04), '#17191b'),
    cyl(.004, .010, EX + .06, EY - EH / 2 + .124, EZ + .04, '#d4af37', 6), cyl(.004, .010, EX + .10, EY - EH / 2 + .124, EZ + .04, '#d4af37', 6),
    // 5) Cellular Modem (AirLink-style ribbed aluminum chassis, gold SMA coax jack, status LED bezel)
    paintGeo(new THREE.BoxGeometry(.064, .094, .032).translate(EX - .13, EY - .04, EZ + .058), '#2e3844'),
    ...[-.030, -.015, 0, .015, .030].map(dy => paintGeo(new THREE.BoxGeometry(.068, .005, .024).translate(EX - .13, EY - .04 + dy, EZ + .060), '#475565')),
    cyl(.0055, .014, EX - .166, EY - .04, EZ + .054, '#d4af37', 8),
    cyl(.0045, .010, EX - .114, EY + .008, EZ + .046, '#d4af37', 6),
    // coax out the bottom, a drip loop under the box, across to the pole and up its side to the whip
    ...leadGeo([V(EX - .185, EY - EH / 2 - .02, EZ + .02), V(EX - .185, EY - EH / 2 - .045, EZ + .02), V(PX - .045, EY - EH / 2 - .045, EZ + .02), V(PX - .045, EY - EH / 2 - .045, -.035),
      V(PX - .035, EY - EH / 2, -.035), V(PX - .035, 2.95, -.035), V(PX, 3.05, -.03)], .004),   // coax: down from the gland, square along under the box, up the pole
    cyl(.016, .025, EX - .185, EY - EH / 2 - .005, EZ + .02, '#5b6166', 8),                                                                    // bottom gland for the coax
    // solar side arm + bracket
    paintGeo(new THREE.BoxGeometry(.3, .04, .04).translate(PX + .15, 2.32, -.02), '#c4c9cd'), paintGeo(new THREE.BoxGeometry(.04, .3, .04).translate(PX + .3, 2.2, -.04), '#c4c9cd'),
  ]))));
  // the backplate: white with a diamond perforation, plus the humidity card
  const plate = decal('saaPlate', EW - .04, EH - .04, 256, 320, (g, w, h) => { g.fillStyle = '#f4f4ef'; g.fillRect(0, 0, w, h); g.fillStyle = '#c9c9c0';
    for (let y = 10; y < h; y += 22) for (let x = (y / 22 % 2) * 11 + 8; x < w; x += 22) { g.beginPath(); g.moveTo(x, y - 5); g.lineTo(x + 5, y); g.lineTo(x, y + 5); g.lineTo(x - 5, y); g.fill(); } });
  plate.position.set(EX, EY, EZ + ED / 2 - .02); plate.rotation.y = Math.PI; root.add(plate);
  const card = decal('saaHum', .045, .08, 64, 112, (g, w, h) => { g.fillStyle = '#f7f7f2'; g.fillRect(0, 0, w, h); for (const y of [28, 58, 88]) { g.fillStyle = '#1b1f22'; g.beginPath(); g.arc(40, y, 12, 0, 7); g.fill(); g.fillStyle = '#5aa9e6'; g.beginPath(); g.arc(40, y, 9, 0, 7); g.fill(); }
    g.fillStyle = '#555'; for (const y of [24, 54, 84]) g.fillRect(6, y, 18, 3); });
  card.position.set(EX - .0, EY - .12, EZ + ED / 2 - .022); card.rotation.y = Math.PI; root.add(card);
  // 1) Datalogger faceplate (CR1000X-style: labeled green Phoenix screw strips, ports, LEDs)
  const face = decal('saaLogger2', .204, .082, 256, 104, (g, w, h) => {
    g.fillStyle = '#1e242a'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#9aa6b0'; g.lineWidth = 3; g.strokeRect(2, 2, w - 4, h - 4);
    // Top green Phoenix terminal strip with individual brass screws
    g.fillStyle = '#258f47'; g.fillRect(10, 6, 236, 18);
    for (let i = 0; i < 16; i++) { g.fillStyle = '#d4af37'; g.beginPath(); g.arc(18 + i * 14.6, 15, 3, 0, 7); g.fill(); }
    // Brand & model header
    g.fillStyle = '#eef4f8'; g.font = '700 15px monospace'; g.fillText('CR1000X', 14, 46);
    g.fillStyle = '#7fa3b8'; g.font = '600 10px monospace'; g.fillText('DATALOGGER · TELEMETRY', 92, 46);
    // Status LEDs (PWR / STAT / COM)
    for (const [x, c, lb] of [[20, '#3ef08a', 'PWR'], [54, '#ffd27a', 'COM'], [88, '#4fd1c5', 'LOG']]) {
      g.fillStyle = c; g.beginPath(); g.arc(x, 66, 4.5, 0, 7); g.fill();
      g.fillStyle = '#9fb2bf'; g.font = '600 9px monospace'; g.fillText(lb, x - 9, 82);
    }
    // CS I/O DB9 + Ethernet + USB-C + 12V terminal block
    g.fillStyle = '#aeb8c0'; g.fillRect(118, 58, 34, 18); g.fillStyle = '#161a1e'; g.fillRect(123, 62, 24, 10);
    g.fillStyle = '#aeb8c0'; g.fillRect(160, 58, 22, 18); g.fillStyle = '#161a1e'; g.fillRect(164, 62, 14, 10);
    g.fillStyle = '#258f47'; g.fillRect(192, 56, 48, 22);
    for (let i = 0; i < 3; i++) { g.fillStyle = '#d4af37'; g.beginPath(); g.arc(202 + i * 14, 67, 3, 0, 7); g.fill(); }
    g.fillStyle = '#8fa3ae'; g.font = '600 8px monospace'; g.fillText('CS I/O   ETH     12V  G', 118, 92);
  });
  face.position.set(EX + .06, EY + .148, EZ + .034); face.rotation.y = Math.PI; root.add(face);
  // 2) Solar Charge Controller faceplate (Morningstar SunSaver-style)
  const ctrl = decal('saaCtrl2', .116, .056, 160, 78, (g, w, h) => {
    g.fillStyle = '#181e24'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#f2c300'; g.fillRect(0, 0, w, 16);
    g.fillStyle = '#11161a'; g.font = '800 10px system-ui,sans-serif'; g.fillText('SUNSAVER 10A · SOLAR', 8, 12);
    for (const [x, c, lb] of [[32, '#3ef08a', 'CHG'], [80, '#4fd1c5', 'BATT'], [128, '#ffd27a', 'LOAD']]) {
      g.fillStyle = c; g.beginPath(); g.arc(x, 34, 5, 0, 7); g.fill();
      g.fillStyle = '#c4d2dc'; g.font = '700 9px monospace'; g.textAlign = 'center'; g.fillText(lb, x, 50);
    }
    g.fillStyle = '#2b343c'; g.fillRect(6, 56, w - 12, 16);
    g.fillStyle = '#9db2c0'; g.font = '600 8px monospace'; g.textAlign = 'center';
    g.fillText('SOL + -   BAT + -   LD + -', w / 2, 67);
  });
  ctrl.position.set(EX - .12, EY + .144, EZ + .041); ctrl.rotation.y = Math.PI; root.add(ctrl);
  // 3) Cellular Modem faceplate (Sierra Wireless AirLink LTE-style)
  const modemDec = decal('saaModem', .058, .086, 96, 144, (g, w, h) => {
    g.fillStyle = '#26313d'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#627487'; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4);
    g.fillStyle = '#eef4f8'; g.font = '700 11px monospace'; g.fillText('AIRLINK', 10, 22);
    g.fillStyle = '#4fd1c5'; g.font = '700 9px monospace'; g.fillText('4G LTE · CELL', 10, 36);
    const leds = [['PWR', '#3ef08a'], ['NET', '#3ef08a'], ['SIG', '#4fd1c5'], ['ACT', '#ffd27a'], ['GPS', '#3ef08a']];
    leds.forEach(([lb, c], i) => {
      const y = 56 + i * 16;
      g.fillStyle = c; g.beginPath(); g.arc(18, y, 4, 0, 7); g.fill();
      g.fillStyle = '#cfdce5'; g.font = '700 10px monospace'; g.fillText(lb, 30, y + 3.5);
    });
    g.fillStyle = '#14191e'; g.fillRect(10, 128, 76, 10);
  });
  modemDec.position.set(EX - .13, EY - .04, EZ + .041); modemDec.rotation.y = Math.PI; root.add(modemDec);
  // 4) SAA-232 Interface faceplate
  const intfDec = decal('saaIntf', .038, .096, 72, 160, (g, w, h) => {
    g.fillStyle = '#1e242b'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#4a5763'; g.lineWidth = 2; g.strokeRect(2, 2, w - 4, h - 4);
    g.fillStyle = '#3aa846'; g.fillRect(6, 8, w - 12, 18);
    g.fillStyle = '#ffffff'; g.font = '800 11px monospace'; g.textAlign = 'center'; g.fillText('SAA-232', w / 2, 21);
    for (const [y, c, lb] of [[48, '#3ef08a', 'PWR'], [70, '#ffd27a', 'TX'], [92, '#4fd1c5', 'RX']]) {
      g.fillStyle = c; g.beginPath(); g.arc(18, y, 4, 0, 7); g.fill();
      g.fillStyle = '#c8d6df'; g.font = '700 10px monospace'; g.textAlign = 'left'; g.fillText(lb, 28, y + 3.5);
    }
    g.fillStyle = '#8da0ad'; g.font = '600 9px monospace'; g.textAlign = 'center';
    g.fillText('RS-232', w / 2, 124); g.fillText('INTERF.', w / 2, 138);
  });
  intfDec.position.set(EX + .135, EY - .07, EZ + .041); intfDec.rotation.y = Math.PI; root.add(intfDec);
  // 5) 12V SLA AGM Battery front label
  const batDec = decal('saaBat', .122, .072, 180, 104, (g, w, h) => {
    g.fillStyle = '#21262b'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#d8263a'; g.fillRect(0, 0, w, 20);
    g.fillStyle = '#ffffff'; g.font = '800 12px system-ui,sans-serif'; g.fillText('12V · 12Ah AGM', 10, 14);
    g.fillStyle = '#e5edf2'; g.font = '700 12px monospace'; g.fillText('SEALED LEAD-ACID', 10, 42);
    g.fillStyle = '#9aaab5'; g.font = '600 10px monospace'; g.fillText('FLOAT: 13.5–13.8V', 10, 62);
    g.fillText('CYCLE: 14.4–15.0V', 10, 78);
    g.fillStyle = '#ff6b6b'; g.font = '800 14px monospace'; g.fillText('+', 154, 44);
    g.fillStyle = '#9aaab5'; g.fillText('−', 154, 78);
  });
  batDec.position.set(EX + .10, EY - EH / 2 + .056, EZ - .017); batDec.rotation.y = Math.PI; root.add(batDec);
  // solar panel, portrait, steep tilt, on the side arm
  const panel = new THREE.Group(); panel.position.set(PX + .32, 2.2, -.1); panel.rotation.set(.32, 0, 0); root.add(panel);
  panel.add(mesh(cached('inPanel2', () => mergeDispose([paintGeo(new THREE.BoxGeometry(.46, .6, .03), '#d0d4d7'), paintGeo(new THREE.BoxGeometry(.42, .56, .01).translate(0, 0, -.017), '#1d2a3f'),
    ...[-.07, .07].map(x => paintGeo(new THREE.BoxGeometry(.004, .56, .004).translate(x * 1.5, 0, -.023), '#8a9ab0')), ...[-.21, -.14, -.07, 0, .07, .14, .21].map(y => paintGeo(new THREE.BoxGeometry(.42, .003, .004).translate(0, y, -.023), '#8a9ab0'))]))));
  // the door: hinged on its left edge (as you face it), swings out to the left; laminated wiring schematic, open-top mesh pouch with spare tools, LTE SIM card & silica gel desiccant pack
  const door = new THREE.Group(); door.position.set(EX + EW / 2, EY, front); root.add(door);
  door.add(mesh(cached('inDoor4', () => mergeDispose([
    // Door outer shell, inner gasket frame, latches & hinges
    paintGeo(new THREE.BoxGeometry(EW, EH, .03).translate(-EW / 2, 0, -.015), '#f2f2ec'),
    paintGeo(new THREE.BoxGeometry(EW - .03, EH - .03, .01).translate(-EW / 2, 0, .004), '#e6e6df'),
    ...[.16, -.16].map(y => paintGeo(new THREE.BoxGeometry(.03, .045, .02).translate(-EW + .005, y, -.02), '#c4c9cd')),
    ...[.18, -.18].map(y => paintGeo(new THREE.BoxGeometry(.02, .06, .03).translate(.005, y, -.01), '#b9bec2')),
    // Clear document sleeve frame + top stainless retaining clips around the wiring diagram
    paintGeo(new THREE.BoxGeometry(EW - .086, .248, .003).translate(-EW / 2, .086, .0095), '#cfd6d9'),
    ...[-.28, -.12].map(x => paintGeo(new THREE.BoxGeometry(.026, .012, .009).translate(x, .208, .013), '#adb5bd')),
    // 3D open-top utility pouch (back, bottom, side gussets, front wall + top elastic binding lip)
    paintGeo(new THREE.BoxGeometry(.304, .118, .004).translate(-EW / 2, -.156, .010), '#15181c'),
    paintGeo(new THREE.BoxGeometry(.304, .008, .030).translate(-EW / 2, -.213, .023), '#1d2127'),
    paintGeo(new THREE.BoxGeometry(.008, .118, .028).translate(-EW / 2 - .148, -.156, .022), '#1d2127'),
    paintGeo(new THREE.BoxGeometry(.008, .118, .028).translate(-EW / 2 + .148, -.156, .022), '#1d2127'),
    paintGeo(new THREE.BoxGeometry(.304, .106, .006).translate(-EW / 2, -.162, .036), '#20252b'),
    paintGeo(new THREE.BoxGeometry(.308, .010, .010).translate(-EW / 2, -.109, .036), '#111418'),
    // Spare Tool 1 (far left): Campbell/Wera-style precision flathead terminal screwdriver (yellow/black fluted handle + thin steel shaft)
    cyl(.0095, .062, -.312, -.112, .022, '#f2c200', 10),
    cyl(.0102, .022, -.312, -.092, .022, '#1b1f24', 10),
    cyl(.0078, .010, -.312, -.078, .022, '#f2c200', 10),
    cyl(.0022, .068, -.312, -.166, .022, '#cfd6dc', 8),
    // Spare Tool 2 (mid-left): Red-handled mini needle-nose pliers peeking out of pouch
    paintGeo(new THREE.BoxGeometry(.008, .056, .008).rotateZ(.14).translate(-.276, -.104, .022), '#d62828'),
    paintGeo(new THREE.BoxGeometry(.008, .056, .008).rotateZ(-.14).translate(-.258, -.104, .022), '#d62828'),
    cyl(.0075, .009, -.267, -.134, .022, '#8b959e', 10),
    paintGeo(new THREE.BoxGeometry(.009, .038, .006).translate(-.267, -.156, .022), '#b8c0c8'),
    // Spare Tool 3 (left-center): Roll of black vinyl electrical tape facing viewer, peeking above pouch lip
    paintGeo(new THREE.CylinderGeometry(.024, .024, .014, 16).rotateX(Math.PI / 2).translate(-.215, -.104, .022), '#16181c'),
    paintGeo(new THREE.CylinderGeometry(.012, .012, .015, 12).rotateX(Math.PI / 2).translate(-.215, -.104, .022), '#d8cfb8'),
    // Spare LTE SIM card carrier (center-right): rigid white/teal carrier card peeking cleanly above pouch lip
    paintGeo(new THREE.BoxGeometry(.054, .078, .0035).rotateZ(-.04).translate(-.152, -.096, .023), '#f7f9fa'),
    // Desiccant Pack ("desi pack", far right): puffy Tyvek silica gel pillow pack tucked in right side of pouch
    paintGeo(new THREE.BoxGeometry(.074, .086, .012).rotateZ(.05).translate(-.088, -.098, .022), '#f4f2eb'),
    paintGeo(new THREE.BoxGeometry(.078, .008, .004).rotateZ(.05).translate(-.086, -.055, .022), '#e2dfd5'),
    paintGeo(new THREE.BoxGeometry(.064, .072, .015).rotateZ(.05).translate(-.088, -.098, .022), '#faf8f2'),
  ]))));
  // Woven mesh front texture on the tool pouch (gives authentic stitched pocket look instead of flat black slab)
  const pouchMesh = decal('saaPouch2', .296, .100, 256, 96, (g, w, h) => {
    g.fillStyle = '#1b2026'; g.fillRect(0, 0, w, h);
    g.strokeStyle = 'rgba(255,255,255,0.09)'; g.lineWidth = 1;
    for (let x = 0; x < w; x += 6) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
    for (let y = 0; y < h; y += 6) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); }
    // Subtle dark stitched seam & vertical divider pockets
    g.strokeStyle = '#36414d'; g.lineWidth = 2; g.strokeRect(3, 3, w - 6, h - 6);
    g.setLineDash([4, 3]);
    for (const x of [96, 178]) { g.beginPath(); g.moveTo(x, 4); g.lineTo(x, h - 4); g.stroke(); }
    g.setLineDash([]);
    g.fillStyle = 'rgba(210,222,232,0.52)'; g.font = '700 9px monospace'; g.textAlign = 'center';
    g.fillText('SPARE TOOLS', 48, h - 10);
    g.fillText('SIM / FUSES', 137, h - 10);
    g.fillText('DESICCANT', 217, h - 10);
  });
  pouchMesh.position.set(-EW / 2, -.162, .040); door.add(pouchMesh);
  // Crisp printed LTE SIM card carrier decal (gold micro-SIM chip positioned cleanly above pouch lip)
  const simDec = decal('saaSim2', .052, .076, 96, 140, (g, w, h) => {
    g.fillStyle = '#f8fafb'; g.fillRect(0, 0, w, h);
    g.fillStyle = '#0f6c74'; g.fillRect(0, 0, w, 22);
    g.fillStyle = '#ffffff'; g.font = '800 10.5px system-ui,sans-serif'; g.fillText('4G LTE SIM', 7, 15);
    g.fillStyle = '#2a3540'; g.font = '700 8.5px monospace'; g.fillText('SPARE · DATA', 7, 34);
    // Punch-out SIM card frame + metallic gold contact chip (upper half so fully visible above pouch lip)
    g.strokeStyle = '#9aa8b4'; g.lineWidth = 1.4; g.setLineDash([3, 2]);
    g.strokeRect(16, 40, 64, 42); g.setLineDash([]);
    g.fillStyle = '#e2b84c'; g.fillRect(28, 46, 40, 30);
    g.strokeStyle = '#8f6b18'; g.lineWidth = 1.2; g.strokeRect(28, 46, 40, 30);
    g.beginPath();
    g.moveTo(41, 46); g.lineTo(41, 76); g.moveTo(55, 46); g.lineTo(55, 76);
    g.moveTo(28, 57); g.lineTo(68, 57); g.moveTo(28, 65); g.lineTo(68, 65);
    g.stroke();
    g.fillStyle = '#60707d'; g.font = '600 8px monospace';
    g.fillText('ICCID: 89302', 8, 98); g.fillText('APN: m2m.tel', 8, 110);
  });
  simDec.position.set(-.152, -.096, .0255); simDec.rotation.z = -.04; door.add(simDec);
  // Crisp Tyvek Silica Gel Desiccant Pack decal ("SILICA GEL · DESICCANT · DO NOT EAT" + blue DRY dot above pouch lip)
  const desiDec = decal('saaDesi2', .064, .072, 128, 144, (g, w, h) => {
    g.fillStyle = '#f8f6ef'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#2b5ea8'; g.lineWidth = 3; g.strokeRect(5, 5, w - 10, h - 10);
    g.fillStyle = '#2b5ea8'; g.fillRect(8, 9, w - 16, 22);
    g.fillStyle = '#ffffff'; g.font = '800 12.5px system-ui,sans-serif'; g.textAlign = 'center';
    g.fillText('SILICA GEL', w / 2, 24);
    g.fillStyle = '#1e3f73'; g.font = '800 11px system-ui,sans-serif';
    g.fillText('DESICCANT', w / 2, 44);
    g.fillStyle = '#c62828'; g.font = '800 9.5px system-ui,sans-serif';
    g.fillText('DO NOT EAT', w / 2, 59);
    // Moisture indicator bead window (blue = dry, positioned cleanly above pouch lip)
    g.fillStyle = '#2563eb'; g.beginPath(); g.arc(w / 2, 78, 10, 0, 7); g.fill();
    g.strokeStyle = '#1e3a8a'; g.lineWidth = 1.5; g.stroke();
    g.fillStyle = '#ffffff'; g.font = '700 7px monospace'; g.fillText('DRY', w / 2, 81);
    g.fillStyle = '#475569'; g.font = '600 8px monospace';
    g.fillText('50g · NON-TOXIC', w / 2, 106);
    g.fillText('REPLACE IF PINK', w / 2, 120);
  });
  desiDec.position.set(-.088, -.098, .0302); desiDec.rotation.z = .05; door.add(desiDec);
  // High-res color-coded SAA Telemetry Electrical Wiring Schematic in the upper clear sleeve
  const sheet = decal('saaSheet2', EW - .094, .236, 440, 310, (g, w, h) => {
    g.fillStyle = '#f8f8f3'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#27313b'; g.lineWidth = 2.5; g.strokeRect(8, 8, w - 16, h - 16);
    // Title banner
    g.fillStyle = '#1d2731'; g.fillRect(8, 8, w - 16, 30);
    g.fillStyle = '#ffffff'; g.font = '800 13px system-ui,sans-serif'; g.fillText('SAA STATION · ELECTRICAL SCHEMATIC', 18, 28);
    g.fillStyle = '#4fd1c5'; g.font = '700 10px monospace'; g.textAlign = 'right'; g.fillText('12V DC · REV 2.1', w - 18, 27);
    g.textAlign = 'left';
    const box = (x, y, bw, bh, hdr, col, lines) => {
      g.fillStyle = '#ffffff'; g.fillRect(x, y, bw, bh);
      g.fillStyle = col; g.fillRect(x, y, bw, 18);
      g.strokeStyle = '#2b3642'; g.lineWidth = 1.8; g.strokeRect(x, y, bw, bh);
      g.fillStyle = '#ffffff'; g.font = '800 9.5px monospace'; g.fillText(hdr, x + 6, y + 12.5);
      g.fillStyle = '#1e293b'; g.font = '600 8.5px monospace';
      lines.forEach((ln, i) => g.fillText(ln, x + 6, y + 31 + i * 12));
    };
    const wire = (pts, col, lw = 2.4, dash = []) => {
      g.strokeStyle = col; g.lineWidth = lw; g.setLineDash(dash);
      g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke();
      g.setLineDash([]);
    };
    // Components matching the cabinet layout
    box(22, 54, 96, 54, 'SOLAR 20W', '#1e40af', ['PV+  (RED)', 'PV−  (BLK)']);
    box(156, 50, 126, 66, 'SUNSAVER 10A', '#d97706', ['SOLAR  BATT  LOAD', '+  −   +  −  +  −', 'PWM 12V REG.']);
    box(318, 54, 98, 58, '12V 12Ah AGM', '#b91c1c', ['+ POS  (RED)', '− NEG  (BLK)', '10A INLINE FUSE']);
    box(22, 152, 126, 76, 'CR1000X LOGGER', '#2f8f3a', ['12V / G   PWR IN', 'C1/C2     RS-232', 'SW12V     MODEM', 'GND LUG → POLE']);
    box(180, 156, 102, 66, 'SAA-232 INTF', '#334155', ['RS-232 ← LOG', '4-WIRE → SAA', 'PWR / TX / RX']);
    box(314, 154, 102, 68, 'AIRLINK 4G LTE', '#0f766e', ['12V DC  SW12', 'ETH/SER  LOG', 'ANT → WHIP']);
    // Wires: Solar -> SunSaver (Red/Blk)
    wire([[118, 76], [156, 76]], '#dc2626'); wire([[118, 86], [156, 86]], '#1e293b');
    // Wires: SunSaver -> Battery with 10A Fuse symbol
    wire([[282, 74], [318, 74]], '#dc2626'); wire([[282, 86], [318, 86]], '#1e293b');
    g.fillStyle = '#fff'; g.fillRect(292, 69, 16, 10); g.strokeStyle = '#dc2626'; g.lineWidth = 1.6; g.strokeRect(292, 69, 16, 10);
    g.fillStyle = '#b91c1c'; g.font = '700 7.5px monospace'; g.fillText('10A', 293, 66);
    // Wires: SunSaver LOAD -> 12V DC Power Bus -> CR1000X & AirLink
    wire([[248, 116], [248, 132], [68, 132], [68, 152]], '#dc2626');
    wire([[258, 116], [258, 138], [78, 138], [78, 152]], '#1e293b');
    wire([[248, 132], [356, 132], [356, 154]], '#dc2626');
    wire([[258, 138], [366, 138], [366, 154]], '#1e293b');
    // Wires: CR1000X -> SAA-232 (4-color RS-232 bundle)
    wire([[148, 178], [180, 178]], '#16a34a', 2); wire([[148, 185], [180, 185]], '#eab308', 2);
    wire([[148, 192], [180, 192]], '#2563eb', 2); wire([[148, 199], [180, 199]], '#1e293b', 2);
    // Downhole SAA Array callout
    wire([[231, 222], [231, 246]], '#16a34a', 3);
    g.fillStyle = '#166534'; g.font = '800 9.5px monospace'; g.fillText('▼ DOWNHOLE SAA ARRAY', 166, 258);
    // Bottom legend / service box
    g.fillStyle = '#eef2f5'; g.fillRect(18, 268, w - 36, 26);
    g.strokeStyle = '#94a3b8'; g.lineWidth = 1; g.strokeRect(18, 268, w - 36, 26);
    g.fillStyle = '#1e293b'; g.font = '700 9px monospace';
    g.fillText('RED:+12V  BLK:GND  GRN:TX  YEL:RX  BLU:12V-SAA   |   CHECK DESICCANT & SIM', 26, 284);
  });
  sheet.position.set(-EW / 2, .086, .012); door.add(sheet);
  let open = false, k = 0;
  return { root, type: 'SAA', door,
    update(dt) { const t = open ? 1 : 0; if (Math.abs(t - k) < 1e-3) return false; k += (t - k) * Math.min(1, dt * 5); if (Math.abs(t - k) < 1e-3) k = t; door.rotation.y = -1.95 * k; return true; },
    toggle() { open = !open; }, setOpen(b) { open = !!b; }, get open() { return open; } };
}
function makeInstrument(type, opts = {}) {
  const t = String(type || '').toLowerCase();
  if (t.startsWith('saa')) return makeSAA();
  if (t.includes('water') || t.includes('standpipe') || t.includes('well')) return makeWell();
  if (t.includes('survey') || t.includes('pin')) return makeSurveyPin();
  return makeSI(opts);
}
  return { makeInstrument, INSTR_TYPES, makeTrailer, towStep, poseTrailer, TRAILER_D, makeCharacter, makeTruck, makeHeli, makeArgo, boardPose, HATS, GESTURES, TRK_D, HELI_D, ARGO_D, vox, plain, bodyMat, disposeObj };
})();
