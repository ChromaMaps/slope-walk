// ======================================================================
//  POV & Vehicle Cockpit Systems (src/pov.js)
//  Exports createPOV(ctx) -> { HEADTRACK, MIRRORS, SLING, RADIO }
//    - HEADTRACK: On-device Webcam 6-DOF head tracking (MediaPipe)
//    - MIRRORS:   Real-time Truck mirrors, backup cam & Heli belly cam PIP
//    - SLING:     Helicopter long-line sling load (Cargo net) + pendulum physics
//    - RADIO:     Truck cab live HTTPS radio + Radio Browser search + local MP3s
// ======================================================================
import * as THREE from 'three';
import { CREW } from './crew.js';

export function createPOV(ctx) {
  const {
    $, scene, camera, renderer, DCAM, HCAM, ME, saveMe, keys, kick, toast,
    groundY, wrapPI, truckGroup, heliGroup,
    getT, getMode, getVex, getDriveKind, getTruck, getTruckModel, getHeli, getHeliModel, getSiteLL,
  } = ctx;

  let SLING;

  // ---- HEADTRACK: On-device Webcam 3-DOF/6-DOF head tracking (MediaPipe Face Landmarker) ----
  const HEADTRACK = (() => {
    const DEF = { enabled: false, gain: 1.8, roll: 30, lean: 50, dead: 1.5, smooth: 40, invY: false, invP: false, invR: false };
    let cfg = { ...DEF };
    try {
      const raw = JSON.parse(localStorage.getItem('sw.ht') || '{}');
      if (raw && raw.source !== undefined && raw.enabled === undefined) raw.enabled = raw.source === 'webcam';
      cfg = Object.assign({}, DEF, raw);
      cfg.enabled = !!cfg.enabled;
    } catch (e) {}
    const save = () => { try { localStorage.setItem('sw.ht', JSON.stringify(cfg)); } catch (e) {} };

    let connected = false, lastPkt = 0, hz = 0, errMsg = '', pktTimes = [];
    let hasRaw = false, rawY = 0, rawP = 0, rawR = 0, rawTx = 0, rawTy = 0, rawTz = 0;
    let zeroed = false, zeroY = 0, zeroP = 0, zeroR = 0, zeroTx = 0, zeroTy = 0, zeroTz = 0;
    let tgtY = 0, tgtP = 0, tgtR = 0, curY = 0, curP = 0, curR = 0;
    let tgtTx = 0, tgtTy = 0, tgtTz = 0, curTx = 0, curTy = 0, curTz = 0;
    let lastUI = 0;

    let camStream = null, camVid = null, camLandmarker = null, camLoading = false, camLastT = -1, camLastMs = 0;
    const camMat = new THREE.Matrix4(), camPos = new THREE.Vector3(), camQuat = new THREE.Quaternion(), camScale = new THREE.Vector3(), camEul = new THREE.Euler(0, 0, 0, 'YXZ');

    const savedQ = new THREE.Quaternion(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
    const wrapDeg = a => { a = ((a + 180) % 360 + 360) % 360 - 180; return a; };
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const applyDead = (v, dz) => Math.abs(v) <= dz ? 0 : Math.sign(v) * (Math.abs(v) - dz);

    const sel = $('htMode'), box = $('htBox'), stat = $('htStat'), read = $('htRead'), actB = $('htAct');
    const gIn = $('htGain'), gV = $('htGainV'), rIn = $('htRoll'), rV = $('htRollV'), lIn = $('htLean'), lV = $('htLeanV'), dIn = $('htDead'), dV = $('htDeadV'), sIn = $('htSmooth'), sV = $('htSmoothV');
    const iy = $('htInvY'), ip = $('htInvP'), ir = $('htInvR');

    function syncUI() {
      if (sel) sel.value = cfg.enabled ? '1' : '0';
      if (box) box.classList.toggle('hidden', !cfg.enabled);
      if (gIn) { gIn.value = String(cfg.gain); gV.textContent = cfg.gain.toFixed(1) + '×'; }
      if (rIn) { rIn.value = String(cfg.roll); rV.textContent = cfg.roll + '%'; }
      if (lIn) { lIn.value = String(cfg.lean); lV.textContent = cfg.lean + '%'; }
      if (dIn) { dIn.value = String(cfg.dead); dV.textContent = cfg.dead.toFixed(1) + '°'; }
      if (sIn) { sIn.value = String(cfg.smooth); sV.textContent = cfg.smooth + '%'; }
      if (iy) iy.checked = !!cfg.invY;
      if (ip) ip.checked = !!cfg.invP;
      if (ir) ir.checked = !!cfg.invR;
      updateStatus();
    }

    function updateStatus() {
      if (!stat || !read) return;
      const live = isStreaming();
      if (actB) actB.classList.toggle('hidden', !(cfg.enabled && !camStream && !camLoading));
      if (!cfg.enabled) { stat.textContent = 'Off'; stat.style.color = ''; read.textContent = ''; return; }
      if (live) {
        stat.textContent = `Webcam · ${hz ? Math.round(hz) + ' Hz' : 'live'}`;
        stat.style.color = '#4fd1c5';
        read.textContent = `Yaw ${(curY * 180 / Math.PI).toFixed(1)}° · Pitch ${(curP * 180 / Math.PI).toFixed(1)}° · Roll ${(curR * 180 / Math.PI).toFixed(1)}°`;
        return;
      }
      if (errMsg) {
        stat.textContent = 'Unavailable';
        stat.style.color = '#ff9f6b';
        read.textContent = errMsg;
        return;
      }
      stat.textContent = camLoading ? 'Loading on-device face model…' : (camStream ? 'Looking for face…' : 'Webcam paused');
      stat.style.color = '#ffd27a';
      read.textContent = camStream ? 'Center your face in view · video stays on your PC' : 'Click Start webcam (100% on-device, never uploaded)';
    }

    function isStreaming() { return cfg.enabled && connected && (performance.now() - lastPkt < 2000); }

    function pushSample(yawDeg, pitchDeg, rollDeg, txCm = 0, tyCm = 0, tzCm = 0) {
      rawY = yawDeg; rawP = pitchDeg; rawR = rollDeg;
      rawTx = txCm; rawTy = tyCm; rawTz = tzCm;
      hasRaw = true;
      if (!zeroed) { zeroY = rawY; zeroP = rawP; zeroR = rawR; zeroTx = rawTx; zeroTy = rawTy; zeroTz = rawTz; zeroed = true; }
      const now = performance.now();
      lastPkt = now;
      pktTimes.push(now);
      while (pktTimes.length > 2 && now - pktTimes[0] > 1000) pktTimes.shift();
      if (pktTimes.length >= 2) hz = (pktTimes.length - 1) * 1000 / Math.max(1, now - pktTimes[0]);
      recomputeTarget();
      kick();
    }

    function stopWebcam() {
      if (camStream) {
        try { camStream.getTracks().forEach(t => t.stop()); } catch (e) {}
        camStream = null;
      }
      if (camVid) { try { camVid.pause(); camVid.srcObject = null; } catch (e) {} camVid = null; }
      camLoading = false; camLastT = -1;
      connected = false; lastPkt = 0; errMsg = ''; pktTimes = [];
      curY = curP = curR = tgtY = tgtP = tgtR = 0;
      curTx = curTy = curTz = tgtTx = tgtTy = tgtTz = 0;
      updateStatus();
    }

    async function connectWebcam() {
      if (camStream || camLoading) return;
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        errMsg = 'Camera API unavailable (needs HTTPS or localhost)';
        updateStatus(); return;
      }
      camLoading = true; errMsg = ''; updateStatus();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: 'user', frameRate: { ideal: 30 } }, audio: false });
        if (!cfg.enabled) { stream.getTracks().forEach(t => t.stop()); camLoading = false; return; }
        const vid = document.createElement('video');
        vid.srcObject = stream; vid.muted = true; vid.playsInline = true;
        camStream = stream; camVid = vid;
        await vid.play();
        if (!camLandmarker) {
          const mp = await import('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs');
          const vision = await mp.FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
          const model = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
          try {
            camLandmarker = await mp.FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'GPU' }, runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true });
          } catch (gpuErr) {
            camLandmarker = await mp.FaceLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath: model, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 1, outputFacialTransformationMatrixes: true });
          }
        }
        if (!cfg.enabled) { stopWebcam(); return; }
        connected = true; zeroed = false; camLastT = -1;
        toast('Webcam head tracking active (on-device) — press H to center', 2200);
      } catch (err) {
        console.warn('Webcam head tracking error', err);
        stopWebcam();
        errMsg = err.name === 'NotAllowedError' ? 'Camera permission denied' : 'Webcam init failed: ' + String(err.message || err);
      } finally {
        camLoading = false; updateStatus();
      }
    }

    function stepWebcam() {
      if (!cfg.enabled || !camVid || !camLandmarker || camVid.readyState < 2) return;
      if (camVid.currentTime === camLastT) return;
      camLastT = camVid.currentTime;
      try {
        const ts = Math.max(camLastMs + 1, Math.round(performance.now()));
        camLastMs = ts;
        const res = camLandmarker.detectForVideo(camVid, ts);
        const mat = res && res.facialTransformationMatrixes && res.facialTransformationMatrixes[0];
        if (!mat || !mat.data || mat.data.length < 16) return;
        camMat.fromArray(mat.data);
        camMat.decompose(camPos, camQuat, camScale);
        camEul.setFromQuaternion(camQuat, 'YXZ');
        const R2D = 180 / Math.PI;
        pushSample(-camEul.y * R2D, -camEul.x * R2D, camEul.z * R2D, camPos.x, camPos.y, camPos.z);
      } catch (e) {}
    }

    function recomputeTarget() {
      if (!hasRaw) return;
      const dy = applyDead(wrapDeg(rawY - zeroY), cfg.dead);
      const dp = applyDead(wrapDeg(rawP - zeroP), cfg.dead);
      const dr = applyDead(wrapDeg(rawR - zeroR), cfg.dead * 0.5);
      const D2R_L = Math.PI / 180;
      const yDeg = clamp(-dy * cfg.gain * (cfg.invY ? -1 : 1), -155, 155);
      const pDeg = clamp(dp * cfg.gain * (cfg.invP ? -1 : 1), -80, 80);
      const rDeg = clamp(-dr * (cfg.roll / 100) * (cfg.invR ? -1 : 1), -45, 45);
      tgtY = yDeg * D2R_L; tgtP = pDeg * D2R_L; tgtR = rDeg * D2R_L;
      const ls = (cfg.lean / 100) * 0.014;
      const lx = applyDead(-(rawTx - zeroTx), 1.0) * ls;
      const ly = applyDead((rawTy - zeroTy), 1.0) * ls * 0.7;
      const lz = applyDead(-(rawTz - zeroTz), 1.5) * ls * 0.85;
      tgtTx = clamp(lx, -0.16, 0.16);
      tgtTy = clamp(ly, -0.07, 0.08);
      tgtTz = clamp(lz, -0.12, 0.10);
    }

    function recenter(announce) {
      if (hasRaw) { zeroY = rawY; zeroP = rawP; zeroR = rawR; zeroTx = rawTx; zeroTy = rawTy; zeroTz = rawTz; zeroed = true; }
      tgtY = tgtP = tgtR = 0; curY = curP = curR = 0;
      tgtTx = tgtTy = tgtTz = 0; curTx = curTy = curTz = 0;
      const mode = getMode();
      if (mode === 'drive' || mode === 'heli') DCAM.yawOff = 0;
      kick();
      if (announce) toast('Head view recentered (H)', 1200);
    }

    function frame(dt) {
      if (!cfg.enabled) return;
      stepWebcam();
      const live = isStreaming();
      const rate = live ? (4 + (1 - cfg.smooth / 100) * 32) : 6;
      const k = 1 - Math.exp(-Math.min(dt, 0.05) * rate);
      const wy = live ? tgtY : 0, wp = live ? tgtP : 0, wr = live ? tgtR : 0;
      const wx = live ? tgtTx : 0, wty = live ? tgtTy : 0, wz = live ? tgtTz : 0;
      curY += (wy - curY) * k; curP += (wp - curP) * k; curR += (wr - curR) * k;
      curTx += (wx - curTx) * k; curTy += (wty - curTy) * k; curTz += (wz - curTz) * k;
      const now = performance.now();
      if (now - lastUI > 120) { lastUI = now; updateStatus(); }
    }

    function applyQuat(q, scale = 1) {
      tmpE.set(curP * scale, curY * scale, curR * scale, 'YXZ');
      tmpQ.setFromEuler(tmpE);
      q.multiply(tmpQ);
    }

    function beforeRender() {
      const mode = getMode();
      if (!isStreaming() || !(mode === 'walk' || mode === 'fly')) return false;
      savedQ.copy(camera.quaternion);
      applyQuat(camera.quaternion, 1);
      return true;
    }
    function afterRender() { camera.quaternion.copy(savedQ); }

    function setEnabled(on, userAction) {
      stopWebcam();
      cfg.enabled = !!on; save(); zeroed = false; syncUI();
      if (cfg.enabled) { if (userAction) connectWebcam(); else updateStatus(); }
      else if (userAction) toast('Head tracking off', 1200);
    }

    if (sel) sel.onchange = e => setEnabled(e.target.value === '1', true);
    if (actB) actB.onclick = e => { e.currentTarget.blur(); connectWebcam(); };
    if ($('htRecenter')) $('htRecenter').onclick = e => { e.currentTarget.blur(); recenter(true); };
    if (gIn) gIn.oninput = e => { cfg.gain = +e.target.value; gV.textContent = cfg.gain.toFixed(1) + '×'; save(); recomputeTarget(); };
    if (rIn) rIn.oninput = e => { cfg.roll = +e.target.value; rV.textContent = cfg.roll + '%'; save(); recomputeTarget(); };
    if (lIn) lIn.oninput = e => { cfg.lean = +e.target.value; lV.textContent = cfg.lean + '%'; save(); recomputeTarget(); };
    if (dIn) dIn.oninput = e => { cfg.dead = +e.target.value; dV.textContent = cfg.dead.toFixed(1) + '°'; save(); recomputeTarget(); };
    if (sIn) sIn.oninput = e => { cfg.smooth = +e.target.value; sV.textContent = cfg.smooth + '%'; save(); };
    if (iy) iy.onchange = e => { cfg.invY = e.target.checked; save(); recomputeTarget(); };
    if (ip) ip.onchange = e => { cfg.invP = e.target.checked; save(); recomputeTarget(); };
    if (ir) ir.onchange = e => { cfg.invR = e.target.checked; save(); recomputeTarget(); };
    addEventListener('pagehide', () => {
      if (camStream) stopWebcam();
      if (camLandmarker) { try { camLandmarker.close(); } catch (e) {} camLandmarker = null; }
    });

    syncUI();

    return {
      get enabled() { return cfg.enabled; },
      get connected() { return connected; },
      get streaming() { return isStreaming(); },
      get yaw() { return curY; },
      get pitch() { return curP; },
      get roll() { return curR; },
      get tx() { return curTx; },
      get ty() { return curTy; },
      get tz() { return curTz; },
      recenter, frame, applyQuat, beforeRender, afterRender, setEnabled,
    };
  })();

  // ---- MIRRORS: Real-time working Truck mirrors, backup cam & Heli belly landing cam PIP ----
  const MIRRORS = (() => {
    const vCam = new THREE.PerspectiveCamera(48, 1, 0.15, 2500);
    const vPos = new THREE.Vector3(), vQuat = new THREE.Quaternion(), vEul = new THREE.Euler(0, 0, 0, 'YXZ');
    let rtRear = null, rtMirL = null, rtMirR = null, rtBack = null, rtBelly = null;
    let boundTruck = null, boundHeli = null, tick = 0, warmT = false, warmH = false;
    let backMode = 'auto', revHold = 0;
    let bellyMode = 'auto';

    function makeRT(w, h, flipX) {
      const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, stencilBuffer: false });
      rt.texture.minFilter = THREE.LinearFilter; rt.texture.magFilter = THREE.LinearFilter;
      if (flipX) { rt.texture.wrapS = THREE.RepeatWrapping; rt.texture.repeat.x = -1; rt.texture.offset.x = 1; }
      return rt;
    }
    function ensureTruckRTs(m) {
      if (!rtRear) {
        rtRear = makeRT(256, 96, true);
        rtMirL = makeRT(160, 224, true);
        rtMirR = makeRT(160, 224, true);
        rtBack = makeRT(448, 252, true);
      }
      if (boundTruck !== m) {
        boundTruck = m; warmT = false;
        m.rear.material.map = rtRear.texture; m.rear.material.color.setHex(0xffffff); m.rear.material.needsUpdate = true;
        m.left.material.map = rtMirL.texture; m.left.material.color.setHex(0xffffff); m.left.material.needsUpdate = true;
        m.right.material.map = rtMirR.texture; m.right.material.color.setHex(0xffffff); m.right.material.needsUpdate = true;
        m.back.material.map = rtBack.texture; m.back.material.color.setHex(0xffffff); m.back.material.needsUpdate = true;
      }
    }
    function ensureHeliRT(pip) {
      if (!rtBelly) rtBelly = makeRT(256, 256, false);
      if (boundHeli !== pip) {
        boundHeli = pip; warmH = false;
        pip.mesh.material.map = rtBelly.texture; pip.mesh.material.color.setHex(0xffffff); pip.mesh.material.needsUpdate = true;
      }
    }
    function snapCam(group, lx, ly, lz, rx, ry, rz, fov, aspect, rt) {
      vCam.fov = fov; vCam.aspect = aspect; vCam.updateProjectionMatrix();
      vPos.set(lx, ly, lz); group.localToWorld(vPos); vCam.position.copy(vPos);
      vEul.set(rx, ry, rz, 'YXZ'); vQuat.setFromEuler(vEul);
      vCam.quaternion.copy(group.quaternion).multiply(vQuat);
      vCam.updateMatrixWorld();
      renderer.setRenderTarget(rt);
      renderer.render(scene, vCam);
    }
    function render() {
      const T = getT();
      if (!T) return;
      tick++;
      const mode = getMode(), driveKind = getDriveKind();
      const truck = getTruck(), truckModel = getTruckModel();
      const heli = getHeli(), heliModel = getHeliModel();
      const inTruckCab = mode === 'drive' && DCAM.view === 'cab' && driveKind === 'truck' && truck && truckModel && truckModel.parts && truckModel.parts.mirrors;
      const inHeliCockpit = mode === 'heli' && HCAM.view === 'cockpit' && heli && heliModel && heliModel.parts && heliModel.parts.bellyPip;
      if (!inTruckCab) {
        if (truckModel && truckModel.parts && truckModel.parts.mirrors) {
          truckModel.parts.mirrors.back.visible = false;
          truckModel.parts.mirrors.backHud.visible = false;
        }
        warmT = false;
      }
      if (!inHeliCockpit) {
        if (heliModel && heliModel.parts && heliModel.parts.bellyPip) {
          heliModel.parts.bellyPip.mesh.visible = false;
          heliModel.parts.bellyPip.hud.visible = false;
        }
        warmH = false;
      }
      if (!inTruckCab && !inHeliCockpit) return;

      const prevRT = renderer.getRenderTarget();
      try {
        if (inTruckCab) {
          const m = truckModel.parts.mirrors;
          ensureTruckRTs(m);
          truckGroup.updateMatrixWorld();
          const now = performance.now();
          if (truck.v < -0.25) revHold = now + 700;
          else if (truck.v > 0.15) revHold = 0;
          const reversing = truck.v < -0.25 || now < revHold;
          const wantBack = backMode === 'on' || (backMode === 'auto' && reversing);
          m.rear.visible = m.left.visible = m.right.visible = m.back.visible = m.backHud.visible = false;
          const doA = !warmT || (tick & 1) === 0;
          const doB = !warmT || (tick & 1) === 1;
          if (doA) {
            snapCam(truckGroup, 0, 2.02 - CREW.TRK_D.cgH, 0.62, -0.10, Math.PI, 0, 48, 256 / 96, rtRear);
            if (wantBack) snapCam(truckGroup, 0, 1.52 - CREW.TRK_D.cgH, 2.94, -0.38, Math.PI, 0, 74, 448 / 252, rtBack);
          }
          if (doB) {
            snapCam(truckGroup, -1.18, 1.74 - CREW.TRK_D.cgH, -0.94, -0.08, Math.PI - 0.08, 0, 44, 160 / 224, rtMirL);
            snapCam(truckGroup, 1.18, 1.74 - CREW.TRK_D.cgH, -0.94, -0.08, Math.PI + 0.08, 0, 44, 160 / 224, rtMirR);
          }
          m.rear.visible = m.left.visible = m.right.visible = true;
          m.back.visible = wantBack; m.backHud.visible = wantBack;
          warmT = true;
        } else if (inHeliCockpit) {
          const pip = heliModel.parts.bellyPip;
          ensureHeliRT(pip);
          const slingAgl = (SLING && SLING.active) ? 45 : 35;
          const wantBelly = bellyMode === 'on' || (bellyMode === 'auto' && (heli.landed || heli.agl < slingAgl || heli.vel.y < -1.5));
          if (wantBelly && (!warmH || (tick & 1) === 0)) {
            heliGroup.updateMatrixWorld();
            pip.mesh.visible = pip.hud.visible = false;
            snapCam(heliGroup, 0, 0.84 - CREW.HELI_D.skidH, -0.35, -1.38, 0, 0, 78, 1, rtBelly);
            warmH = true;
          }
          pip.mesh.visible = wantBelly; pip.hud.visible = wantBelly;
        }
      } catch (err) {
        console.warn('MIRRORS render error', err);
      } finally {
        renderer.setRenderTarget(prevRT);
      }
    }
    function toggle() {
      const mode = getMode(), driveKind = getDriveKind(), heli = getHeli();
      if (mode === 'drive' && driveKind === 'truck') {
        backMode = backMode === 'on' ? 'auto' : 'on';
        warmT = false; kick();
        toast(backMode === 'on' ? 'Rear / Trailer camera: On (B)' : 'Rear camera: Auto in Reverse (B)', 1600);
      } else if (mode === 'heli') {
        const slingAgl = (SLING && SLING.active) ? 45 : 35;
        const showing = bellyMode === 'on' || (bellyMode === 'auto' && heli && (heli.landed || heli.agl < slingAgl || heli.vel.y < -1.5));
        bellyMode = showing ? 'off' : 'on';
        warmH = false; kick();
        toast(bellyMode === 'on' ? 'MFD: Belly landing camera (B)' : 'MFD: Moving map (B)', 1600);
      }
    }
    addEventListener('pagehide', () => {
      for (const rt of [rtRear, rtMirL, rtMirR, rtBack, rtBelly]) if (rt) try { rt.dispose(); } catch (e) {}
      rtRear = rtMirL = rtMirR = rtBack = rtBelly = null; boundTruck = boundHeli = null;
    });
    return { render, toggle, get backMode() { return backMode; }, get bellyMode() { return bellyMode; } };
  })();

  // ---- SLING: Helicopter long-line sling load (Geotech Cargo net) ----
  SLING = (() => {
    const LINE_LEN = 12;
    const HOOK_LOC = new THREE.Vector3(0, 0.88 - CREW.HELI_D.skidH, 0.05);
    const root = new THREE.Group(); root.visible = false; scene.add(root);
    const cable = new THREE.Mesh(
      new THREE.CylinderGeometry(0.028, 0.028, 1, 6),
      new THREE.MeshLambertMaterial({ color: '#e6b822' })
    );
    cable.visible = false; scene.add(cable);
    const hookDot = new THREE.Mesh(
      new THREE.BoxGeometry(0.14, 0.14, 0.14),
      new THREE.MeshLambertMaterial({ color: '#ff6a1a' })
    );
    hookDot.visible = false; scene.add(hookDot);

    let curKind = 'none', loadMesh = null, topOff = 1.90, halfH = 0.05;
    let hooked = true, placedT = null;
    const pos = new THREE.Vector3(), vel = new THREE.Vector3(), H = new THREE.Vector3(), Ltop = new THREE.Vector3();
    const dir = new THREE.Vector3(), mid = new THREE.Vector3(), UP_V = new THREE.Vector3(0, 1, 0), tmpQ = new THREE.Quaternion(), tmpQ2 = new THREE.Quaternion();
    let yaw = 0, loadAgl = 0;

    function makeBridle(rx, rz, y0, yTop) {
      const out = [], A = new THREE.Vector3(0, yTop, 0);
      for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        const B = new THREE.Vector3(sx * rx, y0, sz * rz), L = A.distanceTo(B);
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, L, 5), new THREE.MeshLambertMaterial({ color: '#f2c300' }));
        m.position.copy(A).add(B).multiplyScalar(0.5);
        m.quaternion.setFromUnitVectors(UP_V, dir.copy(A).sub(B).normalize());
        out.push(m);
      }
      const ring = new THREE.Mesh(new THREE.TorusGeometry(0.10, 0.026, 6, 12), new THREE.MeshLambertMaterial({ color: '#9aa3a8' }));
      ring.position.set(0, yTop + 0.06, 0);
      out.push(ring);
      const shackle = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.14, 8), new THREE.MeshLambertMaterial({ color: '#ff6a1a' }));
      shackle.position.set(0, yTop + 0.15, 0);
      out.push(shackle);
      return out;
    }

    function buildLoad(kind) {
      if (kind !== 'cargo') { root.visible = cable.visible = hookDot.visible = false; return; }
      if (loadMesh) return;
      const g = new THREE.Group();
      g.add(new THREE.Mesh(CREW.vox([
        [1.55, .10, 1.35, 0, .05, 0, '#d8661f'],
        [.76, .42, .52, -.30, .31, -.22, '#e8b923'], [.78, .06, .54, -.30, .54, -.22, '#c99c14'],
        [.56, .34, .44, .38, .27, -.18, '#2b3136'], [.34, .46, .24, .36, .33, .30, '#2e78b8'],
        [1.45, .16, .18, -.02, .22, .36, '#b7c0c6'], [1.35, .14, .16, -.02, .38, .34, '#e06224'],
        ...[-.74, 0, .74].map(x => [.05, .62, 1.32, x, .36, 0, '#e86a1f']),
        ...[-.64, 0, .64].map(z => [1.52, .62, .05, 0, .36, z, '#e86a1f']),
      ]), CREW.bodyMat));
      makeBridle(0.72, 0.62, 0.62, 1.85).forEach(m => g.add(m));
      topOff = 2.02; halfH = 0.05;
      loadMesh = g; root.add(g);
    }

    function resetUnderHeli() {
      const heli = getHeli(), T = getT();
      if (!heli || !T) return;
      heliGroup.updateMatrixWorld();
      H.copy(HOOK_LOC); heliGroup.localToWorld(H);
      const vScale = getMode() === 'heli' ? 1 : getVex();
      const g = groundY(H.x, H.z);
      const floor = isFinite(g) ? g * vScale + halfH : H.y - LINE_LEN - topOff;
      pos.set(H.x, Math.max(floor, H.y - LINE_LEN - topOff), H.z);
      vel.set(0, 0, 0);
      yaw = heli.yaw;
      hooked = true; placedT = T;
    }

    function setKind(k) {
      const nk = k === 'cargo' ? 'cargo' : 'none';
      ME.sling = nk; saveMe();
      curKind = nk;
      buildLoad(nk);
      if (nk === 'cargo') {
        resetUnderHeli();
        toast('Heli sling: Cargo net (press U to release/hook)', 2400);
      } else {
        toast('Heli sling removed', 1400);
      }
      kick();
    }

    function toggleHook(forceDrop) {
      const heli = getHeli(), T = getT();
      if (curKind === 'none' || !heli || !T) return toast('Select a Heli sling load in Crew first', 1800);
      if (hooked) {
        if (loadAgl > 2.5 && !forceDrop) return toast(`Load is ${loadAgl.toFixed(1)} m up — descend to set it down, or Shift+U to drop`, 2400);
        hooked = false;
        toast('Sling load released — hover over it and press U to re-hook', 2400);
      } else {
        heliGroup.updateMatrixWorld();
        H.copy(HOOK_LOC); heliGroup.localToWorld(H);
        const hd = Math.hypot(H.x - pos.x, H.z - pos.z), vd = H.y - (pos.y + topOff);
        if (hd > 10 || vd < -1 || vd > LINE_LEN + 8) return toast(`Hover closer to the load (${Math.round(hd)} m away) to hook on`, 2000);
        hooked = true; vel.set(0, 0, 0);
        toast('Sling load hooked — climb smoothly', 1800);
      }
      kick();
    }

    function frame(dt) {
      const heli = getHeli(), T = getT();
      if (curKind !== ME.sling) { curKind = ME.sling; buildLoad(curKind); if (curKind !== 'none') resetUnderHeli(); }
      if (curKind === 'none' || !loadMesh || !heli || !heliGroup.visible || !T) {
        root.visible = cable.visible = hookDot.visible = false;
        return;
      }
      if (placedT !== T) resetUnderHeli();
      const h = Math.min(dt, 0.05);
      const vScale = getMode() === 'heli' ? 1 : getVex();
      heliGroup.updateMatrixWorld();
      H.copy(HOOK_LOC); heliGroup.localToWorld(H);
      hookDot.position.copy(H); hookDot.visible = true;

      const g = groundY(pos.x, pos.z);
      const floor = isFinite(g) ? g * vScale + halfH : -1e6;

      if (hooked) {
        vel.y -= 9.81 * h;
        const damp = Math.exp(-h * 0.55);
        vel.x *= damp; vel.z *= damp; vel.y *= Math.exp(-h * 0.8);
        pos.addScaledVector(vel, h);
        // constrain total distance from heli belly hook H to cargo base along the rigid bridle + cable
        const totalLen = LINE_LEN + topOff;
        dir.copy(pos).sub(H);
        const dist = dir.length();
        if (dist > totalLen && dist > 1e-4) {
          dir.divideScalar(dist);
          pos.addScaledVector(dir, -(dist - totalLen));
          const vn = vel.dot(dir);
          if (vn > 0) vel.addScaledVector(dir, -vn * 1.15);
        }
        const g2 = groundY(pos.x, pos.z);
        const fl2 = isFinite(g2) ? g2 * vScale + halfH : -1e6;
        if (pos.y <= fl2) {
          pos.y = fl2;
          if (vel.y < 0) vel.y = 0;
          const fr = Math.exp(-h * 9);
          vel.x *= fr; vel.z *= fr;
          loadAgl = 0;
        } else {
          loadAgl = pos.y - fl2;
          yaw += wrapPI(heli.yaw - yaw) * Math.min(1, h * 1.4);
        }
      } else {
        const dropFloor = isFinite(g) ? floor : pos.y;
        if (pos.y > dropFloor) {
          vel.y -= 9.81 * h;
          pos.addScaledVector(vel, h);
          if (pos.y <= dropFloor) { pos.y = dropFloor; vel.set(0, 0, 0); }
        } else {
          pos.y = dropFloor; vel.set(0, 0, 0);
        }
        loadAgl = Math.max(0, pos.y - dropFloor);
        cable.visible = false;
      }

      // orient the load FIRST so we can attach the cable to the exact rotated world position of the bridle ring/shackle
      root.position.copy(pos);
      if (hooked && loadAgl > 0.2) {
        dir.copy(H).sub(pos);
        if (dir.lengthSq() > 1e-6) dir.normalize(); else dir.copy(UP_V);
        tmpQ.setFromUnitVectors(UP_V, dir);
        root.quaternion.copy(tmpQ).multiply(tmpQ2.setFromAxisAngle(UP_V, -yaw));
      } else {
        root.quaternion.setFromAxisAngle(UP_V, -yaw);
      }
      if (hooked) {
        Ltop.set(0, topOff, 0).applyQuaternion(root.quaternion).add(pos);
        dir.copy(Ltop).sub(H);
        const cLen = dir.length();
        if (cLen > 0.1) {
          mid.copy(H).add(Ltop).multiplyScalar(0.5);
          cable.position.copy(mid);
          cable.scale.set(1, cLen, 1);
          cable.quaternion.setFromUnitVectors(UP_V, dir.divideScalar(cLen));
          cable.visible = true;
        } else cable.visible = false;
      }
      root.visible = true;
    }

    return {
      frame, setKind, toggleHook,
      get active() { return curKind !== 'none'; },
      get kind() { return curKind; },
      get hooked() { return hooked; },
      get loadAgl() { return loadAgl; },
    };
  })();

  // ---- RADIO: Live HTTPS FM/internet radio + location-based local FM + Radio Browser search + local MP3s ----
  const RADIO = (() => {
    const PRESETS = [
      { freq: '93.7 FM', name: 'CKUA Alberta', url: 'https://ais-sa1.streamon.fm/7000_48k.aac', region: 'Alberta' },
      { freq: '96.3 FM', name: 'Radio Paradise Rock', url: 'https://stream.radioparadise.com/rock-128', region: 'Global' },
      { freq: '98.9 FM', name: 'Radio Paradise Main', url: 'https://stream.radioparadise.com/mp3-128', region: 'Global' },
      { freq: '101.7 FM', name: 'KEXP 90.3 Indie', url: 'https://kexp-mp3-128.streamguys1.com/kexp128.mp3', kexp: true, region: 'Seattle, WA' },
      { freq: '103.5 FM', name: 'Chillsynth FM', url: 'https://stream.nightride.fm/chillsynth.mp3', nightride: 'chillsynth.mp3', region: 'Global' },
      { freq: '105.9 FM', name: 'Nightride FM', url: 'https://stream.nightride.fm/nightride.mp3', nightride: 'nightride.mp3', region: 'Global' },
      { freq: '107.3 FM', name: 'Datawave FM', url: 'https://stream.nightride.fm/datawave.mp3', nightride: 'datawave.mp3', region: 'Global' },
    ];
    const RB_HOSTS = ['de1.api.radio-browser.info', 'fi1.api.radio-browser.info', 'at1.api.radio-browser.info'];
    const SHARED_STREAM_HOSTS = /leanstream\.co|streamtheworld\.com|streamon\.fm|securenetsystems\.net|streamguys1\.com|radiojar\.com|radioco\.com|listen2myradio|zeno\.fm|akamaized\.net|cloudfront\.net|fastly\.net|icecast/i;
    const SUB_ABBR = {
      'Alberta': 'AB', 'British Columbia': 'BC', 'Saskatchewan': 'SK', 'Manitoba': 'MB', 'Ontario': 'ON', 'Quebec': 'QC',
      'New Brunswick': 'NB', 'Nova Scotia': 'NS', 'Prince Edward Island': 'PE', 'Newfoundland and Labrador': 'NL',
      'Yukon': 'YT', 'Northwest Territories': 'NT', 'Nunavut': 'NU',
      'Alaska': 'AK', 'Washington': 'WA', 'Oregon': 'OR', 'California': 'CA', 'Montana': 'MT', 'Idaho': 'ID',
      'Wyoming': 'WY', 'Colorado': 'CO', 'Utah': 'UT', 'Nevada': 'NV', 'Arizona': 'AZ', 'Texas': 'TX',
      'New York': 'NY', 'Florida': 'FL', 'Illinois': 'IL', 'Minnesota': 'MN', 'Michigan': 'MI',
    };

    let cfg = { vol: 55, anywhere: false, lastIdx: 0, locMode: 'me' };
    try { cfg = Object.assign(cfg, JSON.parse(localStorage.getItem('sw.rad') || '{}')); } catch (e) {}
    if (cfg.locMode !== 'me' && cfg.locMode !== 'site') cfg.locMode = 'me';
    const save = () => { try { localStorage.setItem('sw.rad', JSON.stringify(cfg)); } catch (e) {} };

    const audio = new Audio();
    audio.preload = 'none';
    let actx = null;
    let localStations = [], localRegion = '', locKey = '', locBusy = false, locGen = 0;
    let active = false, curIdx = -1, curFreq = '', curName = '', curUrl = '', curSong = '', curRegion = '', stateTxt = 'Off', curGain = 0;
    let metaTimer = 0, metaGen = 0;
    let localTracks = [], localIdx = -1;

    const sel = $('radSel'), box = $('radBox'), stat = $('radStat'), volIn = $('radVol'), volV = $('radVolV');
    const anyCb = $('radAnywhere'), qIn = $('radQ'), findB = $('radFind'), resBox = $('radRes'), fileIn = $('radFiles');
    const locSel = $('radLocMode'), locBtn = $('radGeo'), locStat = $('radLocStat');

    function dialList() { return localStations.length ? localStations.concat(PRESETS) : PRESETS; }

    function extractFreq(name) {
      const s = String(name || '');
      const fm = s.match(/\b(8[89]|9\d|10[0-7])\.\d\b/);
      if (fm) return fm[0] + ' FM';
      const am = s.match(/\b(?:AM\s*(\d{3,4})|(\d{3,4})\s*AM)\b/i) || s.match(/\b(5[3-9]0|[6-9]\d0|1[0-6]\d0)\b/);
      if (am) return (am[1] || am[2]) + ' AM';
      return 'LOCAL FM';
    }
    function cleanStationName(name, region) {
      let s = String(name || 'Local Radio').trim()
        .replace(/\s*\((?:AAC|MP3|OGG|HQ|LQ|Stream|AAC Stream|MP3 Stream)[^)]*\)/gi, '')
        .replace(/\s*[-–—]\s*$/, '')
        .replace(/\s+/g, ' ');
      if (region && s.length > 26) s = s.replace(/,\s*[A-Z]{2}\b/, '');
      return s.trim().slice(0, 30) || 'Local Radio';
    }
    function haversineKm(lat1, lon1, lat2, lon2) {
      const R = 6371, dLat = (lat2 - lat1) * Math.PI / 180, dLon = (lon2 - lon1) * Math.PI / 180;
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
      return 2 * R * Math.asin(Math.sqrt(a));
    }
    async function rbFetch(path) {
      for (const host of RB_HOSTS) {
        try {
          const r = await fetch(`https://${host}${path}`);
          if (r.ok) return await r.json();
        } catch (e) {}
      }
      throw new Error('Radio Browser unreachable');
    }
    function rebuildSelect() {
      if (!sel) return;
      const prevVal = sel.value;
      const customOpt = sel.querySelector('option[value="custom"]');
      const localOpt = sel.querySelector('option[value="local"]');
      sel.innerHTML = '';
      const off = document.createElement('option'); off.value = 'off'; off.textContent = 'Off';
      sel.appendChild(off);
      let idx = 0;
      if (localStations.length) {
        const og = document.createElement('optgroup');
        og.label = localRegion ? `Local · ${localRegion}` : 'Local stations';
        for (const p of localStations) {
          const o = document.createElement('option'); o.value = String(idx++);
          o.textContent = `${p.freq} · ${p.name}`;
          og.appendChild(o);
        }
        sel.appendChild(og);
      }
      const og2 = document.createElement('optgroup');
      og2.label = localStations.length ? 'Curated stations' : 'Stations';
      for (const p of PRESETS) {
        const o = document.createElement('option'); o.value = String(idx++);
        o.textContent = `${p.freq} · ${p.name}`;
        og2.appendChild(o);
      }
      sel.appendChild(og2);
      if (customOpt) sel.appendChild(customOpt);
      if (localOpt) sel.appendChild(localOpt);
      if (!active) sel.value = 'off';
      else if (curIdx >= 0) {
        const list = dialList();
        const found = list.findIndex(x => x.url === curUrl);
        if (found >= 0) { curIdx = found; sel.value = String(found); }
        else sel.value = prevVal;
      } else if (curIdx === -2 && localOpt) sel.value = 'local';
      else if (customOpt) sel.value = 'custom';
    }
    function updateLocUI(msg) {
      if (locSel) locSel.value = cfg.locMode;
      if (locStat) locStat.textContent = msg || (localRegion ? `Local dial: ${localRegion} (${localStations.length})` : 'Using curated stations');
    }

    async function fetchLocalStations(lat, lon, announce) {
      const gen = ++locGen;
      locBusy = true;
      updateLocUI('Finding local stations…');
      try {
        const hasCoords = Number.isFinite(lat) && Number.isFinite(lon);
        const geoUrl = hasCoords
          ? `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&localityLanguage=en`
          : 'https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en';
        const gr = await fetch(geoUrl);
        if (!gr.ok) throw new Error('Location lookup failed');
        const g = await gr.json();
        if (gen !== locGen) return;
        const cc = String(g.countryCode || '').toUpperCase();
        const state = String(g.principalSubdivision || '').trim();
        const rawCity = String(g.city || g.locality || '').replace(/\s*Regional District$/i, '').replace(/^Metro\s+/i, '').trim();
        const qLat = hasCoords ? lat : (Number.isFinite(g.latitude) ? g.latitude : NaN);
        const qLon = hasCoords ? lon : (Number.isFinite(g.longitude) ? g.longitude : NaN);
        if (!cc) throw new Error('Region unavailable');

        const abbr = SUB_ABBR[state] || state;
        const regLabel = rawCity && abbr ? `${rawCity}, ${abbr}` : (state || cc);
        const cacheKey = `${cc}|${state}|${rawCity}`.toLowerCase();
        if (cacheKey === locKey && localStations.length && !announce) {
          locBusy = false; updateLocUI(); return;
        }

        // Check sessionStorage cache first (instant on repeat visits)
        let picked = null;
        try {
          const cached = JSON.parse(sessionStorage.getItem('sw.radloc.' + cacheKey) || 'null');
          if (cached && Array.isArray(cached.stations) && cached.stations.length) picked = cached.stations;
        } catch (e) {}

        if (!picked) {
          let raw = [];
          if (state) {
            raw = await rbFetch(`/json/stations/search?countrycode=${encodeURIComponent(cc)}&state=${encodeURIComponent(state)}&limit=65&hidebroken=true&order=clickcount&reverse=true`);
          }
          const isPlayable = s => {
            const u = String(s.url_resolved || s.url || '');
            const c = String(s.codec || '').toUpperCase();
            return u.startsWith('https://') && !u.includes('.m3u8') && !u.includes('.pls') && !u.includes('.m3u') && !u.includes('somafm.com')
              && (c.includes('MP3') || c.includes('AAC') || c.includes('OGG')) && s.lastcheckok === 1;
          };
          let good = (Array.isArray(raw) ? raw : []).filter(isPlayable);
          if (good.length < 6) {
            const raw2 = await rbFetch(`/json/stations/search?countrycode=${encodeURIComponent(cc)}&limit=65&hidebroken=true&order=clickcount&reverse=true`);
            const seenU = new Set(good.map(x => x.url_resolved || x.url));
            for (const s of (Array.isArray(raw2) ? raw2 : [])) {
              const u = s.url_resolved || s.url;
              if (isPlayable(s) && !seenU.has(u)) { good.push(s); seenU.add(u); }
            }
          }
          if (gen !== locGen) return;

          const cityL = rawCity.toLowerCase();
          for (const s of good) {
            s._dist = (Number.isFinite(qLat) && Number.isFinite(qLon) && typeof s.geo_lat === 'number' && typeof s.geo_long === 'number')
              ? haversineKm(qLat, qLon, s.geo_lat, s.geo_long) : 9999;
            s._cityMatch = !!(cityL && cityL.length >= 3 && (String(s.name).toLowerCase().includes(cityL) || String(s.tags).toLowerCase().includes(cityL)));
          }
          good.sort((a, b) => {
            const sa = (a._cityMatch ? -450 : 0) + Math.min(a._dist, 1200) - Math.log10((a.clickcount || 1) + 1) * 95;
            const sb = (b._cityMatch ? -450 : 0) + Math.min(b._dist, 1200) - Math.log10((b.clickcount || 1) + 1) * 95;
            return sa - sb;
          });

          const seenUrl = new Set(), seenName = new Set(), seenCall = new Set(), seenHost = new Set();
          picked = [];
          for (const s of good) {
            const u = String(s.url_resolved || s.url);
            const rawName = String(s.name || '').trim();
            const norm = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 14);
            const callM = rawName.match(/\b([CKW][A-Z]{2,3})(?:-[FA]M)?\b/);
            const callKey = callM ? callM[1] : '';
            let host = '';
            try { host = new URL(u).hostname.toLowerCase(); } catch (e) {}
            if (seenUrl.has(u) || (norm && seenName.has(norm)) || (callKey && seenCall.has(callKey))) continue;
            if (host && !SHARED_STREAM_HOSTS.test(host) && seenHost.has(host)) continue;
            seenUrl.add(u);
            if (norm) seenName.add(norm);
            if (callKey) seenCall.add(callKey);
            if (host) seenHost.add(host);
            picked.push({
              freq: extractFreq(rawName),
              name: cleanStationName(rawName, regLabel),
              url: u,
              region: regLabel,
              local: true,
            });
            if (picked.length >= 8) break;
          }
          if (picked.length) {
            try { sessionStorage.setItem('sw.radloc.' + cacheKey, JSON.stringify({ region: regLabel, stations: picked })); } catch (e) {}
          }
        }

        if (gen !== locGen) return;
        localStations = picked || [];
        localRegion = localStations.length ? regLabel : '';
        locKey = cacheKey;
        rebuildSelect();
        updateLocUI();
        if (announce) {
          toast(localStations.length ? `Local FM loaded: ${regLabel} (${localStations.length} stations)` : `No local HTTPS stations found near ${regLabel}`, 2200);
        }
      } catch (err) {
        if (gen !== locGen) return;
        updateLocUI('Local lookup unavailable · using curated');
        if (announce) toast('Could not load local stations on this network', 2000);
      } finally {
        if (gen === locGen) locBusy = false;
      }
    }

    function refreshLocal(announce, useBrowserGPS) {
      if (useBrowserGPS) {
        if (!navigator.geolocation) { fetchLocalStations(NaN, NaN, announce); return; }
        updateLocUI('Getting GPS location…');
        navigator.geolocation.getCurrentPosition(
          pos => fetchLocalStations(pos.coords.latitude, pos.coords.longitude, announce),
          () => fetchLocalStations(NaN, NaN, announce),
          { timeout: 6000, maximumAge: 300000 }
        );
        return;
      }
      if (cfg.locMode === 'site' && typeof getSiteLL === 'function') {
        const pt = getSiteLL();
        if (pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
          fetchLocalStations(pt[0], pt[1], announce);
          return;
        }
      }
      fetchLocalStations(NaN, NaN, announce);
    }

    function onTerrainLoaded() {
      if (cfg.locMode === 'site') refreshLocal(false, false);
    }

    function clearMeta() { clearInterval(metaTimer); metaTimer = 0; metaGen++; }
    async function fetchMeta(p, gen) {
      try {
        let song = '';
        if (p.kexp) {
          const r = await fetch('https://api.kexp.org/v2/plays/?limit=3', { cache: 'no-store' });
          const j = await r.json();
          const tr = (j && Array.isArray(j.results) ? j.results : []).find(x => x.play_type === 'trackplay' && (x.artist || x.song));
          if (tr) song = [tr.artist, tr.song].filter(Boolean).join(' — ');
        } else if (p.nightride) {
          const r = await fetch('https://stream.nightride.fm/status-json.xsl', { cache: 'no-store' });
          const j = await r.json();
          const srcs = [].concat((j && j.icestats && j.icestats.source) || []);
          const key = typeof p.nightride === 'string' ? p.nightride : 'nightride.mp3';
          const nr = srcs.find(s => String(s.listenurl || '').includes(key));
          if (nr && nr.title) song = String(nr.title);
        }
        if (gen !== metaGen || !active) return;
        if (song) {
          curSong = song;
          if (!stateTxt.startsWith('Error') && !stateTxt.startsWith('Paused')) stateTxt = `♫ ${curFreq} · ${curSong}`;
          updateUI();
        }
      } catch (e) {}
    }

    function playStatic() {
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        if (!actx) actx = new AC();
        if (actx.state === 'suspended') actx.resume();
        const dur = 0.22, sr = actx.sampleRate, buf = actx.createBuffer(1, Math.floor(sr * dur), sr), d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) {
          const env = Math.sin((i / d.length) * Math.PI);
          d[i] = (Math.random() * 2 - 1) * env * 0.16;
        }
        const src = actx.createBufferSource(); src.buffer = buf;
        const filt = actx.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 1400; filt.Q.value = 1.2;
        const g = actx.createGain(); g.gain.value = (cfg.vol / 100) * 0.45;
        src.connect(filt); filt.connect(g); g.connect(actx.destination);
        src.start();
      } catch (e) {}
    }

    function updateUI() {
      if (box) box.classList.toggle('hidden', !active && sel && sel.value === 'off');
      if (volIn) { volIn.value = String(cfg.vol); volV.textContent = cfg.vol + '%'; }
      if (anyCb) anyCb.checked = !!cfg.anywhere;
      if (locSel) locSel.value = cfg.locMode;
      if (stat) {
        stat.textContent = stateTxt;
        stat.style.color = !active ? '' : stateTxt.startsWith('Error') ? '#ff9f6b' : stateTxt.startsWith('Paused') || stateTxt.startsWith('Buffering') ? '#ffd27a' : '#4fd1c5';
      }
    }

    function targetGain() {
      if (!active) return 0;
      const base = cfg.vol / 100;
      if (cfg.anywhere) return base;
      const mode = getMode(), driveKind = getDriveKind();
      if (mode === 'drive' && driveKind === 'truck') return DCAM.view === 'cab' ? base : base * 0.45;
      if (mode === 'drive' && driveKind === 'argo') return base * 0.55;
      return 0;
    }

    function stop(announce) {
      clearMeta();
      active = false; curIdx = -1; curFreq = ''; curName = ''; curUrl = ''; curSong = ''; curRegion = ''; stateTxt = 'Off'; curGain = 0;
      try { audio.pause(); audio.removeAttribute('src'); audio.load(); } catch (e) {}
      if (sel) sel.value = 'off';
      updateUI();
      if (announce) toast('Truck radio off', 1200);
    }

    function tune(name, url, idx, quiet, freq = 'WEB', presetObj = null) {
      clearMeta();
      active = true; curIdx = idx; curFreq = freq; curName = name; curUrl = url;
      curSong = idx === -2 ? name : '';
      curRegion = (presetObj && presetObj.region) ? presetObj.region : (idx === -2 ? 'Local MP3' : '');
      if (idx >= 0) { cfg.lastIdx = idx; save(); }
      if (box) box.classList.remove('hidden');
      playStatic();
      stateTxt = `Buffering · ${freq} ${name}`;
      updateUI();
      if (presetObj && (presetObj.kexp || presetObj.nightride)) {
        const gen = metaGen;
        fetchMeta(presetObj, gen);
        metaTimer = setInterval(() => { if (!document.hidden && targetGain() > 0) fetchMeta(presetObj, gen); }, 20000);
      }
      try {
        audio.src = url;
        const tg = targetGain();
        curGain = tg;
        audio.volume = Math.max(0, Math.min(1, tg));
        const p = audio.play();
        if (p && p.catch) p.catch(err => {
          stateTxt = err.name === 'NotAllowedError' ? 'Click play or press R to start audio' : 'Error · stream blocked or unavailable';
          updateUI();
        });
      } catch (e) {
        stateTxt = 'Error · could not open stream';
        updateUI();
      }
      if (!quiet) toast(targetGain() > 0 ? `♫ ${freq} · ${name}` : `Tuned ${freq} · ${name} (plays in Truck)`, 2000);
    }

    function tunePreset(idx, quiet) {
      const list = dialList();
      const k = ((idx % list.length) + list.length) % list.length;
      const p = list[k];
      if (sel) sel.value = String(k);
      tune(p.name, p.url, k, quiet, p.freq, p);
    }

    function cycle() {
      const list = dialList();
      if (localTracks.length && localIdx >= 0 && active) {
        if (localIdx + 1 >= localTracks.length) return stop(true);
        localIdx++;
        return tune(localTracks[localIdx].name, localTracks[localIdx].url, -2, false, 'MP3');
      }
      if (!active) return tunePreset(0, false);
      if (curIdx < 0 || curIdx + 1 >= list.length) return stop(true);
      tunePreset(curIdx + 1, false);
    }

    function step(dir) {
      const list = dialList();
      if (localTracks.length && localIdx >= 0 && active) {
        localIdx = (localIdx + dir + localTracks.length) % localTracks.length;
        const tr = localTracks[localIdx];
        tune(tr.name, tr.url, -2, false, 'MP3');
        return;
      }
      if (!active) { tunePreset(cfg.lastIdx || 0, false); return; }
      const next = curIdx < 0 ? 0 : (curIdx + dir + list.length) % list.length;
      tunePreset(next, false);
    }

    audio.addEventListener('playing', () => { if (!active) return; stateTxt = targetGain() > 0 ? `♫ ${curFreq} · ${curSong || curName}` : `Paused outside truck · ${curFreq} ${curName}`; updateUI(); });
    audio.addEventListener('waiting', () => { if (!active) return; stateTxt = `Buffering · ${curName}`; updateUI(); });
    audio.addEventListener('error', () => { if (!active) return; stateTxt = `Error · ${curName} unreachable (press R for next)`; updateUI(); });
    audio.addEventListener('ended', () => { if (localTracks.length && localIdx >= 0 && active) step(1); });

    async function searchStations() {
      const q = (qIn ? qIn.value : '').trim();
      if (!q || !resBox) return;
      if (findB) { findB.disabled = true; findB.textContent = '…'; }
      resBox.classList.remove('hidden');
      resBox.innerHTML = '<div class="k" style="font-size:11px">Searching HTTPS stations…</div>';
      try {
        const list = await rbFetch(`/json/stations/search?name=${encodeURIComponent(q)}&limit=18&hidebroken=true&order=clickcount&reverse=true`);
        const good = (Array.isArray(list) ? list : []).filter(s => {
          const u = String(s.url_resolved || s.url || '');
          const c = String(s.codec || '').toUpperCase();
          return u.startsWith('https://') && !u.includes('.m3u8') && !u.includes('somafm.com') && (c.includes('MP3') || c.includes('AAC') || c.includes('OGG'));
        }).slice(0, 6);
        if (!good.length) {
          resBox.innerHTML = '<div class="k" style="font-size:11px">No HTTPS MP3/AAC stations found. Try another keyword.</div>';
        } else {
          resBox.innerHTML = '';
          for (const s of good) {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.style.cssText = 'text-align:left;padding:4px 7px;font-size:11px;border-radius:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
            const nm = cleanStationName(s.name, '');
            const fq = extractFreq(s.name);
            btn.textContent = `${nm}${s.countrycode ? ' · ' + s.countrycode : ''}`;
            btn.onclick = () => {
              btn.blur();
              if (sel) {
                let opt = sel.querySelector('option[value="custom"]');
                if (!opt) { opt = document.createElement('option'); opt.value = 'custom'; sel.appendChild(opt); }
                opt.textContent = nm; sel.value = 'custom';
              }
              localIdx = -1;
              tune(nm, s.url_resolved || s.url, -1, false, fq, { region: [s.state, s.countrycode].filter(Boolean).join(', ') });
            };
            resBox.appendChild(btn);
          }
        }
      } catch (err) {
        resBox.innerHTML = '<div class="k" style="font-size:11px;color:#ff9f6b">Station search unavailable on this network.</div>';
      } finally {
        if (findB) { findB.disabled = false; findB.textContent = 'Find'; }
      }
    }

    function frame(dt) {
      if (!active) return;
      const tg = targetGain();
      curGain += (tg - curGain) * (1 - Math.exp(-Math.min(dt, 0.05) * 6));
      const v = Math.max(0, Math.min(1, curGain));
      if (Math.abs(audio.volume - v) > 0.005) audio.volume = v;
      if (tg === 0 && !audio.paused && curGain < 0.01) {
        audio.pause();
        stateTxt = `Paused outside truck · ${curName}`;
        updateUI();
      } else if (tg > 0 && audio.paused && curUrl) {
        audio.play().catch(() => {});
      }
    }

    if (sel) sel.onchange = e => {
      const v = e.target.value;
      if (v === 'off') return stop(true);
      localIdx = -1;
      const i = +v, list = dialList();
      if (Number.isInteger(i) && list[i]) tunePreset(i, false);
    };
    if (locSel) locSel.onchange = e => {
      cfg.locMode = e.target.value === 'site' ? 'site' : 'me';
      save(); locKey = '';
      refreshLocal(true, false);
    };
    if (locBtn) locBtn.onclick = e => {
      e.currentTarget.blur();
      locKey = '';
      refreshLocal(true, cfg.locMode === 'me');
    };
    if ($('radPrev')) $('radPrev').onclick = e => { e.currentTarget.blur(); step(-1); };
    if ($('radNext')) $('radNext').onclick = e => { e.currentTarget.blur(); step(1); };
    if (volIn) volIn.oninput = e => { cfg.vol = +e.target.value; volV.textContent = cfg.vol + '%'; save(); };
    if (anyCb) anyCb.onchange = e => { cfg.anywhere = e.target.checked; save(); };
    if (findB) findB.onclick = e => { e.currentTarget.blur(); searchStations(); };
    if (qIn) qIn.addEventListener('keydown', e => { if (e.key === 'Enter') searchStations(); });
    if ($('radLocal') && fileIn) {
      $('radLocal').onclick = e => { e.currentTarget.blur(); fileIn.click(); };
      fileIn.onchange = () => {
        const files = [...(fileIn.files || [])];
        if (!files.length) return;
        for (const t of localTracks) try { URL.revokeObjectURL(t.url); } catch (e) {}
        localTracks = files.map(f => ({ name: f.name.replace(/\.[^.]+$/, '').slice(0, 26), url: URL.createObjectURL(f) }));
        localIdx = 0;
        if (sel) {
          let opt = sel.querySelector('option[value="local"]');
          if (!opt) { opt = document.createElement('option'); opt.value = 'local'; sel.appendChild(opt); }
          opt.textContent = `Local (${localTracks.length} track${localTracks.length > 1 ? 's' : ''})`; sel.value = 'local';
        }
        tune(localTracks[0].name, localTracks[0].url, -2, false, 'MP3');
      };
    }
    addEventListener('pagehide', () => {
      stop(false);
      for (const t of localTracks) try { URL.revokeObjectURL(t.url); } catch (e) {}
      localTracks = [];
      if (actx) { try { actx.close(); } catch (e) {} actx = null; }
    });
    rebuildSelect();
    updateUI();
    updateLocUI('Loading local stations…');
    // Automatically populate local FM stations for your region in the background (non-blocking, no prompt)
    setTimeout(() => { if (!locBusy && !localStations.length) refreshLocal(false, false); }, 600);

    return {
      frame, step, cycle, stop, tunePreset, refreshLocal, onTerrainLoaded,
      get active() { return active; },
      get anywhere() { return !!cfg.anywhere; },
      get label() { return active && targetGain() > 0 ? `${curFreq} · ${curName}` : ''; },
      get info() {
        return {
          active: active && targetGain() > 0,
          freq: curFreq,
          station: curName,
          song: curSong,
          region: active ? (curRegion || localRegion) : localRegion,
        };
      },
    };
  })();

  return { HEADTRACK, MIRRORS, SLING, RADIO };
}
