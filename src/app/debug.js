// window.__lab: the hook the headless checks in tools/ drive and inspect. Keep its surface stable.
import * as THREE from 'three';
import { canvas, renderer, camera, composer, gtao, body, fill } from './stage.js';
import * as figure from './figure.js';
import { armAngles0 } from '../human.js';
import { ray, setRay } from './view.js';
import { pick, dragKind } from './input.js';
import { update, perf, pace } from './loop.js';
import * as sound from './sound.js';
import * as rings from './rings.js';
import { LIMBS } from './limbs.js';

export function installDebug() {
  window.__lab = { legwear: figure.legwear, get humanData() { return figure.H; }, async shot() { composer.render(); const b = await (await fetch(canvas.toDataURL('image/png'))).blob(); await fetch('/__shot', { method: 'POST', body: b }); return b.size; }, tick(n = 30, dt = 1 / 60) { for (let i = 0; i < n; i++) update(dt); renderer.shadowMap.needsUpdate = true; composer.render(); figure.markUploaded(); }, // the moving picture's quality on a slow device (loop.js): { on, slow, moving, now }
    pace,
    bench(n = 10) { const gl = renderer.getContext(), px = new Uint8Array(4); const t0 = performance.now(); for (let i = 0; i < n; i++) { composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return (performance.now() - t0) / n; }, perf, gtao, renderer, get braMesh() { return figure.braMesh; }, camera, ray, THREE, pickAt(x, y) { setRay({ clientX: x, clientY: y }); const p = pick(); return p && { kind: p.kind, layer:p.layer?.asset.id, d: p.hit.distance }; }, all(x, y) { setRay({ clientX: x, clientY: y }); const { proxy, braMesh } = figure; proxy.visible = true; const a = ray.intersectObject(proxy, false).map(h => h.distance); proxy.visible = false; braMesh.geometry.computeBoundingSphere(); return { skin: a.slice(0, 3), bra: ray.intersectObject(braMesh, false).map(h => h.distance).slice(0, 3) }; }, params: figure.params, get soft() { return figure.soft; }, get bra() { return figure.bra; }, motion: figure.motion,
    // reflex.enabled = false: the body no longer sways when pulled (see the checks that measure a still body)
    reflex: figure.reflex, get held() { return figure.held; }, sound,
    // what the pointer holds now (app/input.js: drag.kind), null when nothing
    get dragKind() { return dragKind(); },
    // lower-body and waist sliders (human.js: SHAPE_KEYS, -1..1), rebuilt at once
    setLegs(values) { figure.setLegs(values); figure.rebuildIfQueued(); },
    // the stance, 'natural' or one of the body's stances (figure.stanceIds; human.js: withStance), rebuilt at once
    setStance(stance) { figure.setStance(stance); figure.rebuildIfQueued(); },
    // the arm pose, 'down', one of the body's arm poses (figure.armIds) or each arm's angles ({L, R}: src/pose.js,
    // ARM_KEYS; human.js: withArms), rebuilt at once
    setArms(arms) { figure.setArms(arms); figure.rebuildIfQueued(); },
    // the leg pose ({L, R: a leg's angles, src/legs.js LEG_KEYS, or null; shift: [x, z]}; null: the legs as the stance has
    // them; human.js: withLegPose), rebuilt at once; legPose: the one worn now
    setLegPose(pose) { figure.setLegPose(pose); figure.rebuildIfQueued(); },
    get legPose() { return figure.params.legPose ?? null; },
    // the leg drag in progress ({side, which, state, pose, joints()} or null; figure.js beginLegDrag)
    get legDrag() { return figure.legDragNow(); },
    // one angle of one leg as its slider sets it (followed over the next frames), then let go (rebuilt at once)
    setLegAngle(side, key, value) { figure.setLegAngle(side, key, value); },
    endLegAngle() { figure.endLegDrag(); figure.rebuildIfQueued(); },
    // each arm's angles as drawn ({L, R}: human.js armAngles0), and the arm drag in progress ({side, which, state, joints()}
    // or null; figure.js beginArmDrag)
    get armState() { return { L: armAngles0(figure.H, 'L'), R: armAngles0(figure.H, 'R') }; },
    get armDrag() { return figure.armDragNow(); },
    // one angle of one arm as its slider sets it (followed over the next frames), then let go (rebuilt at once)
    setArmAngle(side, key, value) { figure.setArmAngle(side, key, value); },
    endArmAngle() { figure.endArmDrag(); figure.rebuildIfQueued(); },
    // the joint whose rotation rings are shown ({limb, joint, keys} or null; rings.js), and a limb's ring joints as drawn
    // now ([{ name, centre, axes: {key: axis} }], body frame; limbs.js)
    get rings() { return rings.selected(); },
    ringJoints(limb) { const L = LIMBS[limb]; return L.rings(L.drawn()).map(r => ({ name: r.joint.name, centre: r.centre, axes: r.axes })); },
    // the groove under brief leg openings, on or off (before/after views)
    setLegOpeningMarks: figure.setLegOpeningMarks, pullLips: figure.pullLips, releaseLips: figure.releaseLips, get lips() { return figure.lipsDrawn(); },
    // the drawn pull reaction: pose (null at rest), drawn, offsets { D0, D1, D2, D3, R3, NR3 } while drawn
    reaction: figure.reaction,
    // the soft tissue of the buttocks and thighs (null without lower-body sliders); lowerTissue: { on, dyn3, P3, N3 }:
    // on while it is drawn off its rest (through reaction.offsets), the drawn vertices it moves, the rest skin
    get low() { return figure.low; }, lowerTissue: figure.lowerTissue,
    // the skin's rest-space detail (skin.js), 1 on, 0 off: before/after views
    skinDetail: figure.skinMat.userData.uniforms.uDetail,
    // the figure's transform: body-frame points (humanData) to the world
    body,
    // the fill light (it turns to come from below with the camera under the floor)
    fill };
}
