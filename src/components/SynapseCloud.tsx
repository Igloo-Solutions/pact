"use client";
import { useEffect, useRef, useState } from "react";
import type * as Three from "three";
import { TeamNetwork } from "./TeamNetwork";

/*
 * The sign-in picture: a drifting cloud of people (circles), agents (squares) and one shared
 * memory at the centre. Lightning carries what someone gives into the memory and back out to
 * someone else, and the signal ripples along the network like synapses firing.
 *
 * Particles move on the GPU. The same flow runs in JavaScript for the few "hub" particles that
 * bolts and pulses attach to, so those stay pinned to the particles they join.
 */

type Props = { paused: boolean };
type State = "loading" | "running" | "paused" | "still" | "fallback";

const MEMBERS = 16;
const PERSON = [[0.66, 0.8, 0.92], [0.5, 0.7, 0.9]];
const AGENT = [[0.29, 0.56, 0.83], [0.42, 0.65, 0.91]];
const MEMORY = [[1, 1, 1], [0.86, 0.92, 1]];
const HAZE = [[0.36, 0.49, 0.61], [0.3, 0.45, 0.62]];

const FLOW_GLSL = /* glsl */ `
uniform float uTime, uS, uA;
vec3 flow(vec3 p, float t) {
    vec3 q = p * uS;
    vec3 w1 = vec3(sin(q.y * 1.7 + t * 0.23), sin(q.z * 1.9 + t * 0.19), sin(q.x * 1.5 - t * 0.21));
    vec3 q2 = q + w1 * 0.9;
    vec3 d = vec3(sin(q2.y * 2.3 + t * 0.31 + 1.7), sin(q2.z * 2.1 - t * 0.27 + 4.1), sin(q2.x * 2.5 + t * 0.29 + 2.3));
    return (w1 * 0.45 + d * 0.55) * uA;
}`;

const PARTICLE_VERTEX = /* glsl */ `${FLOW_GLSL}
uniform float uDpr, uDist, uR;
attribute vec4 aSeed;
attribute vec3 aColor;
attribute float aSize, aShape, aBright, aEnergy;
varying vec3 vColor;
varying float vBright, vShape;
void main() {
    float ang = uTime * aSeed.y + aSeed.x;
    vec3 p = position + flow(position, uTime) + vec3(cos(ang), sin(ang * 1.3), sin(ang)) * aSeed.z;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * mv;
    float twinkle = 0.72 + 0.28 * sin(uTime * aSeed.w + aSeed.x * 3.1);
    float depth = smoothstep(-uR * 0.9, uR * 0.9, p.z);
    vBright = aBright * twinkle * (0.5 + 0.5 * depth) + aEnergy * 1.6;
    vColor = mix(aColor, vec3(1.0), clamp(aEnergy, 0.0, 1.0) * 0.7);
    vShape = aShape;
    gl_PointSize = aSize * (1.0 + aEnergy * 1.2) * 3.0 * uDpr * (uDist / -mv.z);
}`;

const PARTICLE_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vBright, vShape;
void main() {
    vec2 c = gl_PointCoord - 0.5;
    float d = length(c) * 2.0;
    float m = max(abs(c.x), abs(c.y)) * 2.0;
    float core = mix(1.0 - smoothstep(0.22, 0.33, d), 1.0 - smoothstep(0.2, 0.27, m), vShape);
    float halo = exp(-d * d * 7.0) * 0.32;
    float a = (core + halo * (1.0 - core)) * vBright;
    if (a < 0.003) discard;
    gl_FragColor = vec4(vColor, a);
}`;

const SPARK_VERTEX = /* glsl */ `
uniform float uDpr, uDist;
attribute float aSize, aAlpha;
attribute vec3 aColor;
varying vec3 vColor;
varying float vAlpha;
void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    vColor = aColor;
    vAlpha = aAlpha;
    gl_PointSize = aSize * uDpr * (uDist / -mv.z);
}`;

const SPARK_FRAGMENT = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float a = (exp(-d * d * 5.0) + exp(-d * d * 40.0) * 0.8) * vAlpha;
    if (a < 0.003) discard;
    gl_FragColor = vec4(mix(vColor, vec3(1.0), exp(-d * d * 30.0)), a);
}`;

const BOLT_VERTEX = /* glsl */ `
attribute float aSide, aAlong, aWidth;
varying float vSide, vAlong, vWidth;
void main() {
    vSide = aSide; vAlong = aAlong; vWidth = aWidth;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const BOLT_FRAGMENT = /* glsl */ `
uniform float uAge, uDur;
varying float vSide, vAlong, vWidth;
void main() {
    if (vAlong > clamp(uAge / 0.04, 0.0, 1.0)) discard;
    float life = 1.0 - smoothstep(0.06, 1.0, uAge / uDur);
    float s = abs(vSide);
    float core = exp(-s * s * 240.0);
    float glow = 0.52 * exp(-s * s * 28.0) + 0.21 * exp(-s * s * 3.8);
    float a = (1.4 * core + glow) * life * vWidth;
    gl_FragColor = vec4(mix(vec3(0.16, 0.5, 1.0), vec3(1.0), min(1.0, core * 2.0)), a);
}`;

function random(seed: number) {
    return () => {
        seed |= 0; seed = seed + 0x6d2b79f5 | 0;
        let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
        t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
        return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
}

export function SynapseCloud({ paused }: Props) {
    const host = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const pausedRef = useRef(paused);
    const wake = useRef<() => void>(() => undefined);
    const [state, setState] = useState<State>("loading");

    useEffect(() => { pausedRef.current = paused; wake.current(); }, [paused]);

    useEffect(() => {
        const element = canvas.current, box = host.current;
        const story = box?.closest<HTMLElement>(".login-scene");
        if (!element || !box || !story) return;
        let cancelled = false, dispose = () => undefined as void;
        import("three").then(THREE => {
            if (cancelled) return;
            try { dispose = start(THREE, element, story, box, pausedRef, wake, setState); }
            catch { setState("fallback"); }
        }, () => { if (!cancelled) setState("fallback"); });
        return () => { cancelled = true; dispose(); wake.current = () => undefined; };
    }, []);

    return <div className="synapse-cloud" ref={host} data-state={state} aria-hidden="true">
        {state === "fallback" ? <TeamNetwork /> : <canvas ref={canvas} />}
    </div>;
}

function start(THREE: typeof Three, canvas: HTMLCanvasElement, story: HTMLElement, viewport: HTMLElement, pausedRef: { current: boolean }, wake: { current: () => void }, setState: (state: State) => void) {
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: true, powerPreference: "low-power" });
    renderer.setClearColor(0x000000, 0);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    renderer.setPixelRatio(dpr);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 1, 8000);
    const group = new THREE.Group();
    scene.add(group);
    const additive = { transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending } as const;
    const shared = { uTime: { value: 0 }, uS: { value: 0.005 }, uA: { value: 30 }, uDpr: { value: dpr }, uDist: { value: 1000 }, uR: { value: 200 } };
    const particleMaterial = new THREE.ShaderMaterial({ ...additive, uniforms: shared, vertexShader: PARTICLE_VERTEX, fragmentShader: PARTICLE_FRAGMENT });
    const sparkMaterial = new THREE.ShaderMaterial({ ...additive, uniforms: { uDpr: shared.uDpr, uDist: shared.uDist }, vertexShader: SPARK_VERTEX, fragmentShader: SPARK_FRAGMENT });

    // Cloud state, rebuilt whenever the panel changes size.
    let radius = 200, base = new Float32Array(0), seed = new Float32Array(0), energyAttr: Three.BufferAttribute | null = null;
    let hubs: number[] = [], hubCluster: number[] = [];
    let points: Three.Points | null = null;
    const hubEnergy: number[] = [];
    let coreEnergy = 0;

    const SPARKS = 64;
    const sparkGeometry = new THREE.BufferGeometry();
    const sparkPositions = new Float32Array(SPARKS * 3), sparkSizes = new Float32Array(SPARKS), sparkAlphas = new Float32Array(SPARKS), sparkColors = new Float32Array(SPARKS * 3);
    sparkGeometry.setAttribute("position", new THREE.BufferAttribute(sparkPositions, 3).setUsage(THREE.DynamicDrawUsage));
    sparkGeometry.setAttribute("aSize", new THREE.BufferAttribute(sparkSizes, 1).setUsage(THREE.DynamicDrawUsage));
    sparkGeometry.setAttribute("aAlpha", new THREE.BufferAttribute(sparkAlphas, 1).setUsage(THREE.DynamicDrawUsage));
    sparkGeometry.setAttribute("aColor", new THREE.BufferAttribute(sparkColors, 3).setUsage(THREE.DynamicDrawUsage));
    const sparks = new THREE.Points(sparkGeometry, sparkMaterial);
    sparks.frustumCulled = false;
    group.add(sparks);

    // Bolts: a small pool of ribbons, each rebuilt when it strikes.
    // Per arm: one trunk, five branches, up to two twigs per branch.
    const BOLT_VERTS = (32 + 5 * 16 + 10 * 8) * 6;
    type Bolt = { mesh: Three.Mesh; material: Three.ShaderMaterial; geometry: Three.BufferGeometry; born: number; dur: number; live: boolean };
    const bolts: Bolt[] = Array.from({ length: 6 }, () => {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(BOLT_VERTS * 3), 3).setUsage(THREE.DynamicDrawUsage));
        for (const name of ["aSide", "aAlong", "aWidth"]) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(BOLT_VERTS), 1).setUsage(THREE.DynamicDrawUsage));
        const material = new THREE.ShaderMaterial({ ...additive, side: THREE.DoubleSide, forceSinglePass: true, uniforms: { uAge: { value: 0 }, uDur: { value: 0.4 } }, vertexShader: BOLT_VERTEX, fragmentShader: BOLT_FRAGMENT });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.frustumCulled = false; mesh.visible = false;
        group.add(mesh);
        return { mesh, material, geometry, born: 0, dur: 0.4, live: false };
    });

    type Pulse = { from: number; to: number; born: number; dur: number; depth: number };
    type Flash = { hub: number; born: number; dur: number; size: number };
    let pulses: Pulse[] = [], flashes: Flash[] = [];
    let neighbours: number[][] = [];
    const rand = Math.random;

    const flowAt = (x: number, y: number, z: number, t: number, out: number[]) => {
        const s = shared.uS.value, a = shared.uA.value;
        const qx = x * s, qy = y * s, qz = z * s;
        const wx = Math.sin(qy * 1.7 + t * 0.23), wy = Math.sin(qz * 1.9 + t * 0.19), wz = Math.sin(qx * 1.5 - t * 0.21);
        const rx = qx + wx * 0.9, ry = qy + wy * 0.9, rz = qz + wz * 0.9;
        out[0] = (wx * 0.45 + Math.sin(ry * 2.3 + t * 0.31 + 1.7) * 0.55) * a;
        out[1] = (wy * 0.45 + Math.sin(rz * 2.1 - t * 0.27 + 4.1) * 0.55) * a;
        out[2] = (wz * 0.45 + Math.sin(rx * 2.5 + t * 0.29 + 2.3) * 0.55) * a;
    };
    const scratch = [0, 0, 0];
    const positionOf = (i: number, t: number, out: number[]) => {
        const x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2];
        flowAt(x, y, z, t, scratch);
        const ang = t * seed[i * 4 + 1] + seed[i * 4], swirl = seed[i * 4 + 2];
        out[0] = x + scratch[0] + Math.cos(ang) * swirl;
        out[1] = y + scratch[1] + Math.sin(ang * 1.3) * swirl;
        out[2] = z + scratch[2] + Math.sin(ang) * swirl;
        return out;
    };

    const build = (width: number, height: number) => {
        const small = width <= 900;
        const cx = width * (small ? 0.5 : 0.38);
        const cy = height * (small ? 0.35 : 0.65);
        radius = Math.min(width * 0.37, height * 0.42);
        group.position.set(cx - width / 2, height / 2 - cy, 0);
        shared.uR.value = radius; shared.uS.value = 1.4 / radius; shared.uA.value = radius * 0.14;

        // Keep the composition stable across resizes, while strikes vary on each visit.
        const r = random(37);
        const gauss = () => Math.sqrt(-2 * Math.log(r() + 1e-9)) * Math.cos(2 * Math.PI * r());
        const pick = (palette: number[][]) => palette[r() < 0.5 ? 0 : 1];
        const count = small ? 2600 : 7600;
        base = new Float32Array(count * 3); seed = new Float32Array(count * 4);
        const color = new Float32Array(count * 3), size = new Float32Array(count), shape = new Float32Array(count), bright = new Float32Array(count), energy = new Float32Array(count);
        // A sweeping band across the entire viewport, with a second current under the glass.
        const centres = [[0, 0, 0], ...Array.from({ length: MEMBERS }, (_, i) => {
            const u = (i + 0.45 + r() * 0.3) / MEMBERS;
            const v = small ? u : 0.56 + 0.19 * Math.sin(6 * u + 0.45) + gauss() * 0.08 + (i === 13 || i === 15 ? 0.32 : 0);
            const x = small ? 0.5 + 0.38 * Math.sin(13 * u) : u;
            return [width * x - cx, cy - height * v, gauss() * radius * 0.28];
        })];
        const clusterCounts = centres.map(() => 0);
        hubs = []; hubCluster = [];
        for (let i = 0; i < count; i++) {
            const roll = r();
            // 0 is the memory, 1..MEMBERS the members (even indexes people, odd agents), -1 the haze around them.
            const cluster = roll < 0.042 ? 0 : roll < 0.64 ? 1 + Math.floor(r() * MEMBERS) : -1;
            const agent = cluster > 0 ? (cluster - 1) % 2 === 1 : r() < 0.45;
            const centre = cluster >= 0 ? centres[cluster] : [0, 0, 0];
            const spread = radius * (cluster === 0 ? 0.105 : 0.21);
            base[i * 3] = cluster < 0 ? width * (r() * 1.2 - 0.1) - cx : centre[0] + gauss() * spread * 1.3;
            base[i * 3 + 1] = cluster < 0 ? cy - height * (r() * 1.2 - 0.1) : centre[1] + gauss() * spread * 0.85;
            base[i * 3 + 2] = centre[2] + gauss() * spread;
            seed[i * 4] = r() * Math.PI * 2; seed[i * 4 + 1] = 0.15 + r() * 0.45; seed[i * 4 + 2] = 2 + r() * 9; seed[i * 4 + 3] = 0.6 + r() * 2.4;
            const palette = cluster === 0 ? MEMORY : cluster < 0 ? HAZE : agent ? AGENT : PERSON;
            color.set(pick(palette), i * 3);
            shape[i] = cluster === 0 ? 0 : agent ? 1 : 0;
            const hub = cluster >= 0 ? clusterCounts[cluster] < (cluster === 0 ? 6 : 7) : i % 3 !== 0 && hubs.length < 190 && r() < 0.052;
            if (cluster >= 0) clusterCounts[cluster]++;
            if (hub) { hubs.push(i); hubCluster.push(cluster); seed[i * 4 + 2] = 2 + r() * 4; }
            size[i] = hub ? 6 + r() * 5 : cluster === 0 ? 1.8 + r() * 2 : cluster > 0 ? 1.8 + r() * 2.6 : 1.5 + r() ** 3 * 4.5;
            bright[i] = hub ? 1 : cluster === 0 ? 0.75 : cluster > 0 ? 0.55 + r() * 0.3 : 0.29 + r() * 0.4;
        }
        hubPositions.length = 0;
        hubEnergy.length = 0; hubs.forEach(() => hubEnergy.push(0));
        neighbours = hubs.map(() => []);
        pulses = []; flashes = [];
        bolts.forEach(b => { b.live = false; b.mesh.visible = false; });

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(base, 3));
        geometry.setAttribute("aSeed", new THREE.BufferAttribute(seed, 4));
        geometry.setAttribute("aColor", new THREE.BufferAttribute(color, 3));
        geometry.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
        geometry.setAttribute("aShape", new THREE.BufferAttribute(shape, 1));
        geometry.setAttribute("aBright", new THREE.BufferAttribute(bright, 1));
        energyAttr = new THREE.BufferAttribute(energy, 1).setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute("aEnergy", energyAttr);
        if (points) { group.remove(points); points.geometry.dispose(); }
        points = new THREE.Points(geometry, particleMaterial);
        points.frustumCulled = false;
        group.add(points);
    };

    const a3 = [0, 0, 0];
    const hubPositions: number[][] = [];
    const strike = (origin: number[], to: number, t: number) => {
        const bolt = bolts.find(b => !b.live);
        if (!bolt) return;
        const jag = (start: number[], end: number[], levels: number, rough: number) => {
            let path = [start, end];
            let offset = Math.hypot(end[0] - start[0], end[1] - start[1]) * rough;
            for (let level = 0; level < levels; level++) {
                const next: number[][] = [path[0]];
                for (let k = 1; k < path.length; k++) {
                    const p = path[k - 1], q = path[k];
                    const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1;
                    const push = (rand() - 0.5) * 2 * offset;
                    next.push([(p[0] + q[0]) / 2 - dy / len * push, (p[1] + q[1]) / 2 + dx / len * push, (p[2] + q[2]) / 2 + (rand() - 0.5) * offset], q);
                }
                path = next; offset *= 0.55;
            }
            return path;
        };
        const position = bolt.geometry.getAttribute("position") as Three.BufferAttribute;
        const side = bolt.geometry.getAttribute("aSide") as Three.BufferAttribute, along = bolt.geometry.getAttribute("aAlong") as Three.BufferAttribute, width = bolt.geometry.getAttribute("aWidth") as Three.BufferAttribute;
        let v = 0;
        const halfWidth = Math.min(13, Math.max(8, radius * 0.034));
        // Adjacent segments share a normal at each joint so the glow stays continuous.
        function grow(start: number[], end: number[], depth: number, progress: number) {
            const path = jag(start, end, 5 - depth, 0.12 + 0.03 * depth);
            const steps = path.length - 1;
            const weight = 0.68 ** depth;
            const normal = path.map((_, i) => {
                const p = path[Math.max(0, i - 1)], q = path[Math.min(steps, i + 1)];
                const dx = q[0] - p[0], dy = q[1] - p[1], len = Math.hypot(dx, dy) || 1;
                return [-dy / len, dx / len];
            });
            const vertex = (i: number, sign: number) => {
                const p = path[i], n = normal[i], u = i / steps;
                const strength = depth ? weight * (1 - 0.8 * u ** 2) : 1;
                const w = sign * halfWidth * Math.sqrt(strength);
                position.setXYZ(v, p[0] + n[0] * w, p[1] + n[1] * w, p[2]);
                side.setX(v, sign);
                along.setX(v, progress + u * (1 - progress));
                width.setX(v++, strength);
            };
            for (let i = 0; i < steps; i++) {
                vertex(i, -1); vertex(i, 1); vertex(i + 1, 1);
                vertex(i, -1); vertex(i + 1, 1); vertex(i + 1, -1);
            }
            if (depth === 2) return;
            const length = Math.hypot(end[0] - start[0], end[1] - start[1]);
            const direction = Math.atan2(end[1] - start[1], end[0] - start[0]);
            const forks = depth ? 2 : 5;
            for (let i = 0; i < forks; i++) {
                const k = Math.floor(steps * (0.1 + 0.78 * (i + rand()) / forks));
                const p = path[k];
                const angle = direction + (i % 2 ? 1 : -1) * (0.36 + rand() * 0.87);
                const reach = length * (0.16 + rand() * 0.32);
                const tip = [p[0] + Math.cos(angle) * reach, p[1] + Math.sin(angle) * reach, p[2]];
                grow(p, tip, depth + 1, progress + (1 - progress) * k / steps);
            }
        }
        grow(origin, hubPositions[to], 0, 0);
        for (const attribute of [position, side, along, width]) attribute.needsUpdate = true;
        bolt.geometry.setDrawRange(0, v);
        bolt.born = t; bolt.dur = 0.41 + rand() * 0.17; bolt.live = true; bolt.mesh.visible = true;
        bolt.material.uniforms.uDur.value = bolt.dur; bolt.material.uniforms.uAge.value = 0;
        hubEnergy[to] = 0.65;
        for (const n of neighbours[to]) hubEnergy[n] = Math.max(hubEnergy[n], 0.48);
        flashes.push({ hub: to, born: t, dur: 0.36, size: radius * 0.2 });
        // The signal carries on from where the bolt landed, like a synapse firing its neighbours.
        neighbours[to].slice(0, 3).forEach(n => pulses.push({ from: to, to: n, born: t + 0.05, dur: 0.24 + rand() * 0.3, depth: 0 }));
    };

    const fire = (t: number) => {
        // Every arm shares the same memory origin. Choose destinations in opposing
        // directions, then sometimes add a shorter third arm across that axis.
        const origin = [0, 0, 0];
        flowAt(0, 0, 0, t, origin);
        coreEnergy = 0.7;
        const angle = rand() * 2 * Math.PI;
        const used = new Set<number>();
        const arm = (direction: number) => {
            const dx = Math.cos(direction), dy = Math.sin(direction);
            let best = -Infinity, target = -1;
            hubPositions.forEach((p, k) => {
                if (hubCluster[k] === 0 || used.has(k)) return;
                const x = p[0] - origin[0], y = p[1] - origin[1];
                const distance = Math.hypot(x, y);
                if (distance < radius * 0.55) return;
                // Allow an outlying particle to catch a root where the band has a gap.
                const alignment = (x * dx + y * dy) / distance;
                const score = alignment + rand() * 0.19 - Math.abs(distance / radius - 1.15) * 0.13
                    + (hubCluster[k] > 0 ? 0.12 : 0);
                if (score > best) { best = score; target = k; }
            });
            if (target < 0) return direction;
            used.add(target);
            strike(origin, target, t);
            const tip = hubPositions[target];
            return Math.atan2(tip[1] - origin[1], tip[0] - origin[0]);
        };
        const axis = arm(angle);
        arm(axis + Math.PI);
        if (rand() < 0.45) arm(axis + (rand() < 0.5 ? -1 : 1) * Math.PI / 2);
    };

    const update = (t: number, dt: number) => {
        shared.uTime.value = t;
        for (let k = 0; k < hubs.length; k++) { hubPositions[k] ??= [0, 0, 0]; positionOf(hubs[k], t, hubPositions[k]); hubEnergy[k] *= Math.exp(-dt * 3); }
        coreEnergy *= Math.exp(-dt * 2.5);
        if (energyAttr) {
            const energy = energyAttr.array as Float32Array;
            hubs.forEach((i, k) => { energy[i] = hubEnergy[k]; });
            energyAttr.needsUpdate = true;
        }

        // The neighbourhood only guides the travelling sparks. No persistent edges.
        if (dt === 0 || Math.floor(t * 5) !== Math.floor((t - dt) * 5)) {
            const reach2 = (radius * 0.61) ** 2;
            const near: [number, number][][] = hubs.map(() => []);
            for (let a = 0; a < hubs.length; a++) for (let b = a + 1; b < hubs.length; b++) {
                const p = hubPositions[a], q = hubPositions[b];
                const d2 = (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2;
                if (d2 <= reach2) { near[a].push([d2, b]); near[b].push([d2, a]); }
            }
            neighbours = near.map(list => list.sort((x, y) => x[0] - y[0]).slice(0, 4).map(([, k]) => k));
        }

        // Sparks: the memory's glow, flashes where bolts land, and pulses travelling the network.
        let s = 0;
        const spark = (p: number[], size: number, alpha: number, r: number, g: number, b: number) => {
            if (s >= SPARKS) return;
            sparkPositions.set(p, s * 3); sparkSizes[s] = size; sparkAlphas[s] = alpha; sparkColors[s * 3] = r; sparkColors[s * 3 + 1] = g; sparkColors[s * 3 + 2] = b; s++;
        };
        flowAt(0, 0, 0, t, a3);
        spark(a3, radius * 0.95, 0.13 + coreEnergy * 0.3, 0.45, 0.65, 1);
        spark(a3, radius * 0.3, 0.25 + coreEnergy * 0.5, 0.8, 0.9, 1);
        flashes = flashes.filter(f => t - f.born < f.dur);
        for (const f of flashes) { const life = 1 - (t - f.born) / f.dur; spark(hubPositions[f.hub], f.size * (0.6 + 0.4 * life), life * life * 0.9, 0.6, 0.8, 1); }
        const arrived: Pulse[] = [];
        pulses = pulses.filter(p => {
            const k = (t - p.born) / p.dur;
            if (k < 0) return true;
            if (k >= 1) { arrived.push(p); return false; }
            const e = k * k * (3 - 2 * k), from = hubPositions[p.from], to = hubPositions[p.to];
            spark([from[0] + (to[0] - from[0]) * e, from[1] + (to[1] - from[1]) * e, from[2] + (to[2] - from[2]) * e], radius * 0.07, 0.85 * Math.sin(Math.PI * k) + 0.15, 0.7, 0.85, 1);
            return true;
        });
        for (const p of arrived) {
            hubEnergy[p.to] = Math.max(hubEnergy[p.to], 0.7);
            if (hubCluster[p.to] === 0) coreEnergy = Math.max(coreEnergy, 0.5);
            if (p.depth < 3 && rand() < 0.45) {
                const next = neighbours[p.to]?.find(n => n !== p.from);
                if (next !== undefined) pulses.push({ from: p.to, to: next, born: t, dur: 0.45 + rand() * 0.4, depth: p.depth + 1 });
            }
        }
        sparkGeometry.setDrawRange(0, s);
        for (const name of ["position", "aSize", "aAlpha", "aColor"]) sparkGeometry.attributes[name].needsUpdate = true;

        for (const bolt of bolts) {
            if (!bolt.live) continue;
            const age = t - bolt.born;
            if (age > bolt.dur) { bolt.live = false; bolt.mesh.visible = false; continue; }
            bolt.material.uniforms.uAge.value = age;
        }
    };

    // Sizing.
    let width = 0, height = 0;
    const resize = () => {
        const rect = viewport.getBoundingClientRect();
        if (!rect.width || !rect.height || (width === rect.width && height === rect.height)) return false;
        width = rect.width; height = rect.height;
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        const distance = height / 2 / Math.tan(THREE.MathUtils.degToRad(15));
        camera.position.set(0, 0, distance);
        camera.near = distance / 10; camera.far = distance * 4;
        camera.updateProjectionMatrix();
        shared.uDist.value = distance;
        build(width, height);
        return true;
    };

    // Pointer parallax, eased.
    const pointer = { x: 0, y: 0, tx: 0, ty: 0 };
    const onPointer = (event: PointerEvent) => {
        const rect = viewport.getBoundingClientRect();
        pointer.tx = (event.clientX - rect.left) / rect.width * 2 - 1;
        pointer.ty = (event.clientY - rect.top) / rect.height * 2 - 1;
    };

    // Loop: runs only while the panel is visible, the tab is shown, motion is allowed and nobody paused it.
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let time = 6, last = 0, frame = 0, nextBolt = time + 0.4, onScreen = true;
    const render = () => {
        group.rotation.y = Math.sin(time * 0.07) * 0.28 + pointer.x * 0.12;
        group.rotation.x = Math.sin(time * 0.05) * 0.08 + pointer.y * 0.08;
        renderer.render(scene, camera);
    };
    const tick = (now: number) => {
        frame = 0;
        if (last && now - last < 1000 / 30 - 1) { frame = requestAnimationFrame(tick); return; }
        const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.016;
        last = now; time += dt;
        pointer.x += (pointer.tx - pointer.x) * Math.min(1, dt * 2.5);
        pointer.y += (pointer.ty - pointer.y) * Math.min(1, dt * 2.5);
        if (time >= nextBolt) { fire(time); nextBolt = time + 0.69 + rand() * 0.72; }
        update(time, dt);
        render();
        frame = requestAnimationFrame(tick);
    };
    const still = () => {
        // Freeze one complete tree even if motion was disabled during another strike.
        bolts.forEach(b => { b.live = false; b.mesh.visible = false; });
        update(time, 0);
        fire(time - 0.065);
        update(time, 0);
        render();
    };
    const schedule = () => {
        const running = onScreen && !document.hidden && !reduce.matches && !pausedRef.current;
        setState(reduce.matches ? "still" : running ? "running" : "paused");
        if (running && !frame) { last = 0; frame = requestAnimationFrame(tick); }
        if (!running && frame) { cancelAnimationFrame(frame); frame = 0; }
    };
    wake.current = schedule;

    resize();
    if (reduce.matches) still(); else { update(time, 0.016); render(); }
    const resizeObserver = new ResizeObserver(() => {
        if (!resize()) return;
        if (reduce.matches) still();
        else { update(time, 0); render(); }
    });
    resizeObserver.observe(viewport);
    const visibility = new IntersectionObserver(([entry]) => { onScreen = entry.isIntersecting; schedule(); });
    visibility.observe(story);
    const onMotion = () => { if (reduce.matches) still(); schedule(); };
    reduce.addEventListener("change", onMotion);
    document.addEventListener("visibilitychange", schedule);
    story.addEventListener("pointermove", onPointer);
    const onLost = () => { dispose(); wake.current = () => undefined; setState("fallback"); };
    canvas.addEventListener("webglcontextlost", onLost);
    schedule();

    let disposed = false;
    function dispose() {
        if (disposed) return;
        disposed = true;
        if (frame) cancelAnimationFrame(frame);
        resizeObserver.disconnect(); visibility.disconnect();
        reduce.removeEventListener("change", onMotion);
        document.removeEventListener("visibilitychange", schedule);
        story.removeEventListener("pointermove", onPointer);
        canvas.removeEventListener("webglcontextlost", onLost);
        points?.geometry.dispose(); sparkGeometry.dispose();
        bolts.forEach(b => { b.geometry.dispose(); b.material.dispose(); });
        particleMaterial.dispose(); sparkMaterial.dispose();
        renderer.dispose();
    }
    return dispose;
}
