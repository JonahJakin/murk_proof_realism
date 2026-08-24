"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import * as THREE from "three";
import { createCreature } from "./creature";

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const BOAT_Z = 105;
const WORLD_LIMIT = 132;
const OPENING_SECLUSION_MS = 70000;

function keepInsideLake(point: THREE.Vector3, radius = 108) {
  const normalizedX = point.x / 1.04;
  const distance = Math.hypot(normalizedX, point.z);
  if (distance <= radius) return point;
  const scale = radius / distance;
  point.x *= scale;
  point.z *= scale;
  return point;
}

function terrainHeight(x: number, z: number) {
  const basin = -24 + Math.sin(x * 0.055) * 1.9 + Math.cos(z * 0.047) * 1.4 + Math.sin((x + z) * 0.025) * 1.2;
  const cliffEdge = 31 + Math.sin(z * .11) * 1.35 + Math.sin(z * .031) * .7;
  const rawCliff = THREE.MathUtils.clamp((x - cliffEdge) / 4.2, 0, 1);
  const cliffT = rawCliff * rawCliff * (3 - 2 * rawCliff);
  const drop = cliffT * (23 + Math.sin(z * .17) * 2.8);
  const northShore = THREE.MathUtils.smoothstep(z, 68, 126) * 19;
  const westernShelf = THREE.MathUtils.smoothstep(-x, 88, 132) * 7;
  const shoreDistance = Math.hypot(x / 1.04, z);
  const shoreVariation = Math.sin(Math.atan2(z, x) * 5) * 3.4
    + Math.sin(Math.atan2(z, x) * 11 + 1.7) * 1.7;
  const shorelineRise = THREE.MathUtils.smoothstep(shoreDistance, 108 + shoreVariation, 132 + shoreVariation) * 78;
  return basin - drop + northShore + westernShelf + shorelineRise;
}

function mulberry32(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const postVertex = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const postFragment = /* glsl */ `
  precision highp float;
  uniform sampler2D tDiffuse;
  uniform vec2 resolution;
  uniform float time;
  uniform float breathDebt;
  uniform float flashBlind;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i+vec2(1.,0.)), f.x),
               mix(hash21(i+vec2(0.,1.)), hash21(i+vec2(1.)), f.x), f.y);
  }

  void main() {
    vec2 centered = vUv * 2.0 - 1.0;
    centered.x *= resolution.x / resolution.y;
    float r2 = dot(centered, centered);
    vec2 warped = centered * (1.0 + 0.064 * r2 + 0.012 * r2 * r2);
    warped.x /= resolution.x / resolution.y;
    vec2 uv = warped * .5 + .5;

    vec2 texel = 1.0 / max(resolution, vec2(1.0));
    float chroma = (.35 + r2 * 1.25) * texel.x;
    vec3 col;
    col.r = texture2D(tDiffuse, uv + vec2(chroma, 0.0)).r;
    col.g = texture2D(tDiffuse, uv).g;
    col.b = texture2D(tDiffuse, uv - vec2(chroma, 0.0)).b;
    vec3 soft = (
      texture2D(tDiffuse, uv + vec2(texel.x * 2.0, 0.0)).rgb
      + texture2D(tDiffuse, uv - vec2(texel.x * 2.0, 0.0)).rgb
      + texture2D(tDiffuse, uv + vec2(0.0, texel.y * 2.0)).rgb
      + texture2D(tDiffuse, uv - vec2(0.0, texel.y * 2.0)).rgb
    ) * .25;
    float halation = smoothstep(.58, 1.35, max(max(soft.r, soft.g), soft.b));
    col += soft * halation * .055;
    float vignette = smoothstep(1.16, .34, length(centered * vec2(.78, .96)));

    vec2 dropUv = centered * vec2(7., 5.5) + vec2(1.7, -time*.006);
    vec2 cell = floor(dropUv); vec2 fp = fract(dropUv) - .5;
    vec2 seed = vec2(hash21(cell), hash21(cell + 8.17));
    vec2 dropCenter = (seed - .5) * .54;
    float drop = smoothstep(.24, .075, length(fp - dropCenter));
    drop *= step(.79, hash21(cell + 2.4));
    float haze = noise(centered * 2.3 + vec2(0., time*.008)) * .025;

    float grain = hash21(gl_FragCoord.xy + fract(time * 61.7)) - .5;
    float scanline = sin((gl_FragCoord.y + time * 5.4) * 1.54) * .0045;
    float tracking = smoothstep(.985, 1.0, sin(vUv.y * 39.0 - time * .46) * .5 + .5);
    float edgeWet = smoothstep(.62, 1.05, length(centered * vec2(.72, 1.0)));
    col += grain * .021 + scanline + drop * .046 + haze;
    col *= 1.0 - tracking * .012;
    col = pow(max(col, 0.0), vec3(.96));
    col *= vec3(.965, 1.012, .982);
    col += vec3(.021, .031, .019) * vignette;
    col *= .92 + vignette * .08;
    col *= mix(.18, 1.0, vignette);
    float tunnelRadius = .94 - breathDebt * .36;
    float tunnelEdge = smoothstep(tunnelRadius * .58, tunnelRadius, length(centered * vec2(.7, .96)));
    float heartPulse = .95 + .05 * sin(time * (5.0 + breathDebt * 6.0));
    col *= mix(1.0, 1.0 - tunnelEdge * .88, breathDebt * .78);
    col *= mix(1.0, heartPulse, breathDebt);

    float flashBloom = smoothstep(1.28, .08, length(centered * vec2(.8, 1.0)));
    col = mix(col, vec3(1.0, .92, .69), flashBlind * (.72 + flashBloom * .28));

    float outside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
    gl_FragColor = vec4(col * outside, 1.0);
  }
`;

export default function MurkGame() {
  const mountRef = useRef<HTMLDivElement>(null);
  const startRef = useRef<() => void>(() => undefined);
  const resumeRef = useRef<() => void>(() => undefined);
  const restartRef = useRef<() => void>(() => undefined);
  const [started, setStarted] = useState(false);
  const [locked, setLocked] = useState(false);
  const [air, setAir] = useState(100);
  const [depth, setDepth] = useState(0);
  const [mapPosition, setMapPosition] = useState({ x: 50, y: 10 });
  const [lampOn, setLampOn] = useState(true);
  const [floodOn, setFloodOn] = useState(false);
  const [mapHeld, setMapHeld] = useState(false);
  const [cameraHeld, setCameraHeld] = useState(false);
  const [breathHeld, setBreathHeld] = useState(false);
  const [breathEvent, setBreathEvent] = useState("");
  const [fatalCause, setFatalCause] = useState("");
  const [fatalDetail, setFatalDetail] = useState("");
  const [exposures, setExposures] = useState(6);
  const [dropLights, setDropLights] = useState(2);
  const [divePhase, setDivePhase] = useState<"briefing" | "onboat" | "entry" | "search" | "complete">("briefing");
  const [carryLabels, setCarryLabels] = useState<string[]>([]);
  const [photoCount, setPhotoCount] = useState(0);
  const [evidencePrompt, setEvidencePrompt] = useState("");
  const [evidenceEvent, setEvidenceEvent] = useState("");
  const [bankedValue, setBankedValue] = useState(0);
  const [photoPreviews, setPhotoPreviews] = useState<string[]>([]);
  const [reviewingPhotos, setReviewingPhotos] = useState(false);
  const [photoReviewIndex, setPhotoReviewIndex] = useState(0);
  const [sonarBearing, setSonarBearing] = useState<number | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const registerServiceWorker = () => {
      const serviceWorkerUrl = new URL("sw.js", document.baseURI).toString();
      void navigator.serviceWorker.register(serviceWorkerUrl).catch(() => undefined);
    };
    if (document.readyState === "complete") registerServiceWorker();
    else window.addEventListener("load", registerServiceWorker, { once: true });
    return () => window.removeEventListener("load", registerServiceWorker);
  }, []);

  useEffect(() => {
    const mountNode = mountRef.current;
    if (!mountNode) return;
    const mount: HTMLDivElement = mountNode;

    const scene = new THREE.Scene();
    const shallowWater = new THREE.Color(0x315d3c);
    const thermoWater = new THREE.Color(0x665926);
    const deepWater = new THREE.Color(0x010302);
    const waterColor = new THREE.Color(0x243629);
    const stormWater = new THREE.Color(0x7b8885);
    const atmosphereColor = new THREE.Color();
    scene.background = waterColor;
    scene.fog = new THREE.FogExp2(waterColor, 0.125);

    const camera = new THREE.PerspectiveCamera(72, 1, 0.06, 285);
    const searchParams = new URLSearchParams(window.location.search);
    const auditBand = searchParams.get("band");
    const lakeAudit = searchParams.get("lake");
    const descentAudit = searchParams.get("descent") === "1";
    const evidenceAudit = searchParams.get("evidence") === "1";
    const nestAudit = searchParams.get("nest") === "1";
    const returnAudit = searchParams.get("return") === "1";
    const directAudit = !descentAudit && [...searchParams.keys()].length > 0;
    const auditHold = searchParams.get("hold") === "1";
    const auditHide = searchParams.get("hide") === "1";
    const auditY = auditBand === "shallow" ? -5.5 : auditBand === "thermocline" ? -12.5 : -18.2;
    camera.position.set(0, auditY, 16);
    if (!directAudit) camera.position.set(0, 2.18, BOAT_Z - 2.65);
    if (auditHide) {
      camera.position.set(-7.2, terrainHeight(-7.2, 8) + 1.62, 8);
    }
    if (lakeAudit === "village") camera.position.set(11.3, -7, -20);
    if (lakeAudit === "villagefloor") camera.position.set(3.8, -18, -6.2);
    if (lakeAudit === "villagehouses") camera.position.set(5, -18, -9.5);
    if (lakeAudit === "forest") camera.position.set(-38, -19, 12.5);
    if (lakeAudit === "lines") camera.position.set(13, -18.2, 15.5);
    if (lakeAudit === "dropoff") camera.position.set(28, -20.2, 2);
    if (evidenceAudit) camera.position.set(-3, terrainHeight(-3, 6) + 1.72, 8.15);
    if (nestAudit) camera.position.set(42, terrainHeight(42, -24) + 1.72, -21.85);
    if (returnAudit) camera.position.set(0, -1.15, BOAT_Z - 3);
    camera.rotation.order = "YXZ";

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.35));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.9;
    renderer.domElement.className = "game-canvas";
    mount.appendChild(renderer.domElement);

    const target = new THREE.WebGLRenderTarget(2, 2, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
    });
    target.texture.colorSpace = THREE.SRGBColorSpace;

    const postScene = new THREE.Scene();
    const postCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const postMaterial = new THREE.ShaderMaterial({
      vertexShader: postVertex,
      fragmentShader: postFragment,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDiffuse: { value: target.texture },
        resolution: { value: new THREE.Vector2(1, 1) },
        time: { value: 0 },
        breathDebt: { value: 0 },
        flashBlind: { value: 0 },
      },
    });
    postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMaterial));

    const hemi = new THREE.HemisphereLight(0xc4c8c3, 0x071009, 0.78);
    scene.add(hemi);
    const daylight = new THREE.DirectionalLight(0xd8ded8, 1.45);
    daylight.position.set(-24, 52, 18);
    scene.add(daylight);
    const diverLight = new THREE.SpotLight(0xffe4ac, 190, 31, Math.PI * 0.22, 0.72, 1.18);
    const pilotLight = new THREE.SpotLight(0xffca82, 26, 3.2, Math.PI * 0.26, .82, 1.7);
    const floodLight = new THREE.SpotLight(0xffe1a8, 0, 58, Math.PI * .27, .48, 1.02);
    const flashLight = new THREE.PointLight(0xffedc7, 0, 22, 1.25);
    flashLight.position.set(0, .02, -.28);
    camera.add(flashLight);
    const lightTarget = new THREE.Object3D();
    const floodTarget = new THREE.Object3D();
    scene.add(diverLight, pilotLight, floodLight, lightTarget, floodTarget);
    diverLight.target = lightTarget;
    pilotLight.target = lightTarget;
    floodLight.target = floodTarget;

    const beamGeo = new THREE.ConeGeometry(4.2, 15, 12, 1, true);
    beamGeo.rotateX(Math.PI / 2);
    beamGeo.translate(0, 0, -7.5);
    const beamMaterial = new THREE.MeshBasicMaterial({
      color: 0xffcc6c,
      transparent: true,
      opacity: .072,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const beamVolume = new THREE.Mesh(beamGeo, beamMaterial);
    beamVolume.renderOrder = 2;
    camera.add(beamVolume);
    const coreGeo = new THREE.ConeGeometry(1.85, 12.5, 12, 1, true);
    coreGeo.rotateX(Math.PI / 2);
    coreGeo.translate(0, 0, -6.25);
    const coreMaterial = new THREE.MeshBasicMaterial({
      color: 0xffe8b5,
      transparent: true,
      opacity: .065,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const coreVolume = new THREE.Mesh(coreGeo, coreMaterial);
    coreVolume.renderOrder = 3;
    camera.add(coreVolume);

    const floodBeamGeo = new THREE.ConeGeometry(10.8, 38, 24, 1, true);
    floodBeamGeo.rotateX(Math.PI / 2);
    floodBeamGeo.translate(.44, -.22, -19);
    const floodBeamMaterial = new THREE.MeshBasicMaterial({
      color: 0xffcf7a,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
    });
    const floodBeamVolume = new THREE.Mesh(floodBeamGeo, floodBeamMaterial);
    floodBeamVolume.renderOrder = 2;
    camera.add(floodBeamVolume);

    const floodRig = new THREE.Group();
    const floodHousingMaterial = new THREE.MeshStandardMaterial({ color: 0x272d27, roughness: .72, metalness: .38, flatShading: true });
    const floodTrimMaterial = new THREE.MeshStandardMaterial({ color: 0x777967, roughness: .42, metalness: .62, flatShading: true });
    const floodLensMaterial = new THREE.MeshBasicMaterial({ color: 0xffd58b, transparent: true, opacity: .82 });
    const floodHousing = new THREE.Mesh(new THREE.BoxGeometry(.76, .43, .42), floodHousingMaterial);
    const floodLens = new THREE.Mesh(new THREE.CylinderGeometry(.27, .31, .08, 10), floodLensMaterial);
    floodLens.rotation.x = Math.PI / 2;
    floodLens.position.z = -.24;
    const floodHandle = new THREE.Mesh(new THREE.TorusGeometry(.31, .055, 5, 10, Math.PI), floodTrimMaterial);
    floodHandle.rotation.z = Math.PI;
    floodHandle.position.y = .34;
    floodRig.add(floodHousing, floodLens, floodHandle);
    floodRig.position.set(.54, -.43, -.82);
    floodRig.rotation.set(-.13, -.18, -.08);
    floodRig.visible = false;
    camera.add(floodRig);

    const cameraRig = new THREE.Group();
    const cameraBodyMaterial = new THREE.MeshStandardMaterial({ color: 0x242923, roughness: .68, metalness: .46, flatShading: true });
    const cameraTrimMaterial = new THREE.MeshStandardMaterial({ color: 0x777b6d, roughness: .42, metalness: .62, flatShading: true });
    const cameraBody = new THREE.Mesh(new THREE.BoxGeometry(.72, .48, .34), cameraBodyMaterial);
    const cameraLens = new THREE.Mesh(new THREE.CylinderGeometry(.19, .24, .2, 10), cameraTrimMaterial);
    cameraLens.rotation.x = Math.PI / 2;
    cameraLens.position.z = -.25;
    const cameraFinder = new THREE.Mesh(new THREE.BoxGeometry(.24, .16, .12), cameraTrimMaterial);
    cameraFinder.position.set(.16, .3, -.02);
    cameraRig.add(cameraBody, cameraLens, cameraFinder);
    cameraRig.position.set(.48, -.5, -.86);
    cameraRig.rotation.set(-.12, -.2, -.06);
    cameraRig.visible = false;
    camera.add(cameraRig);

    const floorGeo = new THREE.PlaneGeometry(280, 280, 128, 128);
    floorGeo.rotateX(-Math.PI / 2);
    const floorPositions = floorGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < floorPositions.count; i++) {
      const x = floorPositions.getX(i);
      const z = floorPositions.getZ(i);
      floorPositions.setY(i, terrainHeight(x, z));
    }
    floorGeo.computeVertexNormals();
    const lakebedCanvas = document.createElement("canvas");
    lakebedCanvas.width = 256;
    lakebedCanvas.height = 256;
    const lakebedContext = lakebedCanvas.getContext("2d");
    const lakebedRand = mulberry32(0x5eabed);
    if (lakebedContext) {
      lakebedContext.fillStyle = "#343b2c";
      lakebedContext.fillRect(0, 0, 256, 256);
      for (let index = 0; index < 720; index++) {
        const size = 1 + Math.floor(lakebedRand() * 5);
        const shade = 48 + Math.floor(lakebedRand() * 38);
        lakebedContext.fillStyle = `rgba(${shade + 10},${shade + 12},${shade - 2},${.16 + lakebedRand() * .32})`;
        lakebedContext.fillRect(lakebedRand() * 256, lakebedRand() * 256, size * 1.8, size);
      }
      lakebedContext.lineWidth = 1;
      for (let line = 0; line < 16; line++) {
        const baseY = line * 17 + lakebedRand() * 9;
        lakebedContext.beginPath();
        for (let x = -12; x <= 268; x += 8) {
          const y = baseY + Math.sin(x * .07 + line * 1.9) * (2 + lakebedRand() * 2.5);
          if (x < 0) lakebedContext.moveTo(x, y);
          else lakebedContext.lineTo(x, y);
        }
        lakebedContext.strokeStyle = "rgba(96,101,72,.2)";
        lakebedContext.stroke();
      }
    }
    const lakebedTexture = new THREE.CanvasTexture(lakebedCanvas);
    lakebedTexture.wrapS = lakebedTexture.wrapT = THREE.RepeatWrapping;
    lakebedTexture.repeat.set(22, 22);
    lakebedTexture.colorSpace = THREE.SRGBColorSpace;
    const floor = new THREE.Mesh(floorGeo, new THREE.MeshStandardMaterial({
      color: 0x4d543e,
      map: lakebedTexture,
      emissive: 0x070906,
      emissiveIntensity: .22,
      roughness: 1,
      metalness: 0,
    }));
    scene.add(floor);

    const rand = mulberry32((Date.now() ^ 0x6ce01742) >>> 0);
    const coverMeshes: THREE.Mesh[] = [];
    interface CreatureObstacle {
      x: number;
      z: number;
      radius: number;
      minY: number;
      maxY: number;
    }
    const creatureObstacles: CreatureObstacle[] = [];
    const addCreatureObstacle = (x: number, z: number, radius: number, minY: number, maxY: number) => {
      creatureObstacles.push({ x, z, radius, minY, maxY });
    };
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x20271b, roughness: 1, flatShading: true });
    for (let i = 0; i < 96; i++) {
      const x = (rand() - .5) * 252;
      const z = (rand() - .5) * 252;
      const scale = .35 + rand() * 1.7;
      const rockFloor = terrainHeight(x, z);
      const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(scale, 0), rockMat);
      rock.position.set(x, rockFloor + scale * .45, z);
      rock.scale.set(1.2 + rand(), .45 + rand() * .45, .7 + rand() * .8);
      rock.rotation.set(rand() * 2, rand() * 4, rand() * 2);
      scene.add(rock);
      if (scale > .9) {
        coverMeshes.push(rock);
        addCreatureObstacle(x, z, scale * 1.9, rockFloor, rockFloor + scale * 2.2);
      }
    }
    const witnessRock = new THREE.Mesh(new THREE.IcosahedronGeometry(1.1, 0), rockMat);
    witnessRock.position.set(-2.4, terrainHeight(-2.4, 9.5) + .55, 9.5);
    witnessRock.scale.set(1.8, .65, 1.05);
    witnessRock.rotation.set(.4, .7, -.2);
    scene.add(witnessRock);
    coverMeshes.push(witnessRock);
    addCreatureObstacle(-2.4, 9.5, 3.1, terrainHeight(-2.4, 9.5), terrainHeight(-2.4, 9.5) + 2.2);

    const pebbleGeometry = new THREE.IcosahedronGeometry(.15, 0);
    const pebbleMaterial = new THREE.MeshStandardMaterial({ color: 0x4a4d37, roughness: 1, flatShading: true });
    const pebbleCount = 2200;
    const pebbles = new THREE.InstancedMesh(pebbleGeometry, pebbleMaterial, pebbleCount);
    const pebbleMatrix = new THREE.Matrix4();
    const pebbleQuaternion = new THREE.Quaternion();
    const pebbleScale = new THREE.Vector3();
    for (let index = 0; index < pebbleCount; index++) {
      const x = (rand() - .5) * 258;
      const z = (rand() - .5) * 258;
      const scale = .55 + rand() * 2.1;
      pebbleQuaternion.setFromEuler(new THREE.Euler(rand() * 2, rand() * 4, rand() * 2));
      pebbleScale.set(scale * (1 + rand()), scale * (.28 + rand() * .32), scale * (.65 + rand() * .7));
      pebbleMatrix.compose(new THREE.Vector3(x, terrainHeight(x, z) + .07, z), pebbleQuaternion, pebbleScale);
      pebbles.setMatrixAt(index, pebbleMatrix);
    }
    pebbles.instanceMatrix.needsUpdate = true;
    scene.add(pebbles);

    const shellGeometry = new THREE.TorusGeometry(.16, .035, 4, 7, Math.PI * 1.55);
    const shellMaterial = new THREE.MeshStandardMaterial({ color: 0x6d6a51, roughness: .92, flatShading: true });
    const shellCount = 260;
    const shells = new THREE.InstancedMesh(shellGeometry, shellMaterial, shellCount);
    for (let index = 0; index < shellCount; index++) {
      const x = (rand() - .5) * 220;
      const z = (rand() - .5) * 220;
      const scale = .65 + rand() * .85;
      pebbleQuaternion.setFromEuler(new THREE.Euler(Math.PI / 2 + (rand() - .5) * .28, rand() * Math.PI * 2, 0));
      pebbleScale.setScalar(scale);
      pebbleMatrix.compose(new THREE.Vector3(x, terrainHeight(x, z) + .1, z), pebbleQuaternion, pebbleScale);
      shells.setMatrixAt(index, pebbleMatrix);
    }
    shells.instanceMatrix.needsUpdate = true;
    scene.add(shells);

    const pillarMaterial = new THREE.MeshStandardMaterial({ color: 0x252c21, roughness: 1, flatShading: true });
    const pillarSites = [
      [-96, -58, -6], [-72, 36, -7], [-45, -72, -4.5], [-18, 42, -6],
      [14, -78, -5], [39, 18, -8], [63, -58, -4], [82, 42, -6],
      [104, -8, -5], [-112, 5, -7], [24, 70, -8], [-52, 78, -6],
    ] as const;
    for (const [x, z, topY] of pillarSites) {
      const pillar = new THREE.Group();
      const baseY = terrainHeight(x, z);
      const height = Math.max(12, topY - baseY);
      const sections = Math.max(3, Math.round(height / 4));
      for (let section = 0; section < sections; section++) {
        const t = section / sections;
        const radius = THREE.MathUtils.lerp(3.8, 1.35, t) * (.86 + rand() * .3);
        const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 0), pillarMaterial);
        rock.scale.set(radius, 2.3 + rand() * 1.2, radius * (.72 + rand() * .3));
        rock.position.set((rand() - .5) * .8, section * 3.65 + 1.6, (rand() - .5) * .8);
        rock.rotation.set(rand(), rand() * Math.PI, rand() * .35);
        pillar.add(rock);
        coverMeshes.push(rock);
      }
      pillar.position.set(x, baseY, z);
      scene.add(pillar);
      addCreatureObstacle(x, z, 5.2, baseY, baseY + height + 2);
    }

    const surfaceGeometry = new THREE.PlaneGeometry(286, 286, 96, 96);
    const surfaceMaterial = new THREE.MeshStandardMaterial({
      color: 0x526f61,
      emissive: 0x050807,
      roughness: .34,
      metalness: .08,
      transparent: true,
      opacity: .96,
      side: THREE.DoubleSide,
      depthWrite: true,
    });
    const surface = new THREE.Mesh(surfaceGeometry, surfaceMaterial);
    surface.rotation.x = -Math.PI / 2;
    surface.position.y = 0;
    scene.add(surface);
    const surfacePositions = surfaceGeometry.attributes.position as THREE.BufferAttribute;
    const surfaceBase = new Float32Array(surfacePositions.array as ArrayLike<number>);

    const waterTextureCanvas = document.createElement("canvas");
    waterTextureCanvas.width = 256;
    waterTextureCanvas.height = 256;
    const waterTextureContext = waterTextureCanvas.getContext("2d");
    const waterTextureRand = mulberry32(0x7a7e12);
    if (waterTextureContext) {
      const waterBaseGradient = waterTextureContext.createLinearGradient(0, 0, 256, 256);
      waterBaseGradient.addColorStop(0, "#17352f");
      waterBaseGradient.addColorStop(.46, "#29483d");
      waterBaseGradient.addColorStop(1, "#102822");
      waterTextureContext.fillStyle = waterBaseGradient;
      waterTextureContext.fillRect(0, 0, 256, 256);
      waterTextureContext.lineCap = "round";
      for (let line = 0; line < 42; line++) {
        const baseY = line * 6.3 + waterTextureRand() * 7 - 6;
        const waveScale = 2.2 + waterTextureRand() * 4.4;
        waterTextureContext.beginPath();
        for (let x = -18; x <= 274; x += 5) {
          const y = baseY
            + Math.sin(x * (.048 + (line % 5) * .004) + line * 1.17) * waveScale
            + Math.sin(x * .16 - line * .73) * 1.1;
          if (x < 0) waterTextureContext.moveTo(x, y);
          else waterTextureContext.lineTo(x, y);
        }
        waterTextureContext.strokeStyle = `rgba(6,20,17,${.24 + waterTextureRand() * .2})`;
        waterTextureContext.lineWidth = 4 + waterTextureRand() * 5;
        waterTextureContext.stroke();
        waterTextureContext.strokeStyle = `rgba(156,188,174,${.12 + waterTextureRand() * .18})`;
        waterTextureContext.lineWidth = .75 + waterTextureRand() * 1.7;
        waterTextureContext.stroke();
      }
      for (let index = 0; index < 96; index++) {
        const x = waterTextureRand() * 256;
        const y = waterTextureRand() * 256;
        const radius = 3 + waterTextureRand() * 13;
        waterTextureContext.beginPath();
        waterTextureContext.ellipse(x, y, radius, radius * (.16 + waterTextureRand() * .18), waterTextureRand() * .35, 0, Math.PI * 2);
        waterTextureContext.strokeStyle = `rgba(186,210,199,${.07 + waterTextureRand() * .16})`;
        waterTextureContext.lineWidth = .7 + waterTextureRand() * 1.2;
        waterTextureContext.stroke();
      }
    }
    const waterTexture = new THREE.CanvasTexture(waterTextureCanvas);
    waterTexture.wrapS = waterTexture.wrapT = THREE.RepeatWrapping;
    waterTexture.repeat.set(7, 9);
    waterTexture.colorSpace = THREE.SRGBColorSpace;
    waterTexture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    surfaceMaterial.map = waterTexture;
    surfaceMaterial.color.setHex(0x74877d);
    surfaceMaterial.roughness = .46;
    surfaceMaterial.needsUpdate = true;
    const waterHighlightTexture = waterTexture.clone();
    waterHighlightTexture.repeat.set(9, 12);
    const waterDetailMaterial = new THREE.MeshBasicMaterial({
      color: 0x9db7ab,
      map: waterHighlightTexture,
      transparent: true,
      opacity: .12,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    const waterDetail = new THREE.Mesh(surfaceGeometry, waterDetailMaterial);
    waterDetail.rotation.x = -Math.PI / 2;
    waterDetail.position.y = .025;
    scene.add(waterDetail);

    const skyGeometry = new THREE.SphereGeometry(205, 48, 24);
    const skyMaterial = new THREE.ShaderMaterial({
      uniforms: { time: { value: 0 }, visibility: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vDirection;
        void main() {
          vDirection = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform float time;
        uniform float visibility;
        varying vec3 vDirection;

        float hash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                     mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0)), f.x), f.y);
        }
        float fbm(vec2 p) {
          float value = 0.0;
          float weight = 0.54;
          for (int i = 0; i < 4; i++) {
            value += noise(p) * weight;
            p = p * 2.03 + vec2(17.7, 9.2);
            weight *= 0.5;
          }
          return value;
        }
        void main() {
          vec3 direction = normalize(vDirection);
          float height = smoothstep(-0.12, 0.72, direction.y);
          float horizonMist = 1.0 - smoothstep(0.0, 0.34, abs(direction.y));
          vec2 cloudUv = direction.xz * (3.2 + max(0.0, direction.y) * 2.2);
          cloudUv += vec2(time * 0.0022, -time * 0.0013);
          float broadCloud = fbm(cloudUv);
          float fineCloud = fbm(cloudUv * 2.7 + 8.4);
          float cloud = smoothstep(0.38, 0.83, broadCloud * 0.72 + fineCloud * 0.34);
          vec3 horizon = vec3(0.40, 0.48, 0.46);
          vec3 zenith = vec3(0.79, 0.84, 0.82);
          vec3 color = mix(horizon, zenith, height);
          color = mix(color, vec3(0.28, 0.34, 0.33), cloud * (0.38 + height * 0.27));
          color += vec3(0.12, 0.14, 0.13) * horizonMist;
          gl_FragColor = vec4(color, visibility);
        }
      `,
      side: THREE.BackSide,
      depthWrite: false,
      transparent: true,
    });
    const skyDome = new THREE.Mesh(skyGeometry, skyMaterial);
    skyDome.renderOrder = -10;
    skyDome.frustumCulled = false;
    scene.add(skyDome);

    const boat = new THREE.Group();
    const hullMaterial = new THREE.MeshStandardMaterial({
      color: 0x3f4941,
      emissive: 0x070a07,
      roughness: .94,
      metalness: .04,
      flatShading: true,
    });
    const hullTrimMaterial = new THREE.MeshStandardMaterial({ color: 0x222a25, roughness: .86, metalness: .18, flatShading: true });
    const hullRivetMaterial = new THREE.MeshStandardMaterial({ color: 0x798071, roughness: .62, metalness: .48, flatShading: true });
    const hull = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 6), hullMaterial);
    hull.scale.set(2.42, .55, 4.25);
    hull.position.y = .42;
    boat.add(hull);

    const gunwale = new THREE.Mesh(new THREE.BoxGeometry(4.55, .2, 6.8), hullTrimMaterial);
    gunwale.position.y = .76;
    boat.add(gunwale);
    const deckMaterial = new THREE.MeshStandardMaterial({ color: 0x5a5447, roughness: .94, flatShading: true });
    const deck = new THREE.Mesh(new THREE.BoxGeometry(4.15, .12, 6.25), deckMaterial);
    deck.position.y = .91;
    boat.add(deck);
    for (const side of [-1, 1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(.1, .08, 6.35), hullTrimMaterial);
      rail.position.set(side * 2.05, 1.55, .08);
      boat.add(rail);
      for (let postIndex = 0; postIndex < 5; postIndex++) {
        const railPost = new THREE.Mesh(new THREE.BoxGeometry(.07, .68, .07), hullTrimMaterial);
        railPost.position.set(side * 2.05, 1.23, -2.55 + postIndex * 1.28);
        boat.add(railPost);
      }
    }
    const cabin = new THREE.Group();
    const cabinWallMaterial = new THREE.MeshStandardMaterial({ color: 0x39423b, roughness: .88, metalness: .08, flatShading: true });
    const cabinShell = new THREE.Mesh(new THREE.BoxGeometry(2.72, 1.72, 2.12), cabinWallMaterial);
    cabinShell.position.y = .86;
    cabin.add(cabinShell);
    const cabinRoof = new THREE.Mesh(new THREE.BoxGeometry(3.12, .18, 2.52), hullTrimMaterial);
    cabinRoof.position.y = 1.78;
    cabin.add(cabinRoof);
    const door = new THREE.Mesh(new THREE.PlaneGeometry(.72, 1.36), hullTrimMaterial);
    door.position.set(-.62, .72, -1.066);
    cabin.add(door);
    const cabinGlassMaterial = new THREE.MeshBasicMaterial({ color: 0x14231f });
    const doorWindow = new THREE.Mesh(new THREE.PlaneGeometry(.38, .36), cabinGlassMaterial);
    doorWindow.position.set(-.62, 1.05, -1.071);
    cabin.add(doorWindow);
    const frontWindow = new THREE.Mesh(new THREE.PlaneGeometry(.7, .52), cabinGlassMaterial);
    frontWindow.position.set(.52, 1.02, -1.071);
    cabin.add(frontWindow);
    for (const side of [-1, 1]) {
      const sideWindow = new THREE.Mesh(new THREE.PlaneGeometry(.86, .48), cabinGlassMaterial);
      sideWindow.position.set(side * 1.366, 1.02, .12);
      sideWindow.rotation.y = side * Math.PI / 2;
      cabin.add(sideWindow);
    }
    const roofVent = new THREE.Mesh(new THREE.CylinderGeometry(.16, .21, .54, 6), hullTrimMaterial);
    roofVent.position.set(.72, 2.1, .25);
    cabin.add(roofVent);
    cabin.position.set(0, .91, 1.12);
    boat.add(cabin);
    const keel = new THREE.Mesh(new THREE.BoxGeometry(.28, .24, 7.45), hullTrimMaterial);
    keel.position.set(0, -.08, -.08);
    boat.add(keel);
    for (const side of [-1, 1]) {
      const chine = new THREE.Mesh(new THREE.BoxGeometry(.13, .12, 6.55), hullTrimMaterial);
      chine.position.set(side * 1.48, .04, .12);
      chine.rotation.z = side * -.055;
      boat.add(chine);
    }
    for (const side of [-1, 1]) {
      const plankSeam = new THREE.Mesh(new THREE.BoxGeometry(.055, .065, 7.05), hullTrimMaterial);
      plankSeam.position.set(side * .68, -.07, -.04);
      boat.add(plankSeam);
    }
    for (let ribIndex = 0; ribIndex < 5; ribIndex++) {
      const z = -2.4 + ribIndex * 1.2;
      const rib = new THREE.Mesh(new THREE.BoxGeometry(3.5, .055, .075), hullTrimMaterial);
      rib.position.set(0, -.015 + Math.abs(z) * .008, z);
      boat.add(rib);
      for (const side of [-1, 1]) {
        const rivet = new THREE.Mesh(new THREE.SphereGeometry(.055, 5, 3), hullRivetMaterial);
        rivet.position.set(side * 1.6, -.075, z);
        boat.add(rivet);
      }
    }
    const bowStem = new THREE.Mesh(new THREE.BoxGeometry(.34, .34, 1.15), hullTrimMaterial);
    bowStem.position.set(0, .02, -3.72);
    bowStem.rotation.x = -.23;
    boat.add(bowStem);
    const propeller = new THREE.Group();
    const propellerMaterial = new THREE.MeshStandardMaterial({ color: 0x77715a, roughness: .56, metalness: .58, flatShading: true });
    const propellerHub = new THREE.Mesh(new THREE.SphereGeometry(.16, 6, 4), propellerMaterial);
    propeller.add(propellerHub);
    for (let bladeIndex = 0; bladeIndex < 3; bladeIndex++) {
      const bladeAngle = bladeIndex * (Math.PI * 2 / 3);
      const blade = new THREE.Mesh(new THREE.BoxGeometry(.16, 1.05, .075), propellerMaterial);
      blade.position.set(-Math.sin(bladeAngle) * .37, Math.cos(bladeAngle) * .37, 0);
      blade.rotation.z = bladeAngle;
      propeller.add(blade);
    }
    propeller.position.set(0, -.18, -4.28);
    boat.add(propeller);
    const rudder = new THREE.Mesh(new THREE.BoxGeometry(.62, .92, .11), hullTrimMaterial);
    rudder.position.set(0, -.42, -3.72);
    boat.add(rudder);
    const hawse = new THREE.Mesh(new THREE.TorusGeometry(.19, .052, 5, 10), hullRivetMaterial);
    hawse.rotation.x = Math.PI / 2;
    hawse.position.set(0, -.16, -.96);
    boat.add(hawse);
    boat.position.set(0, 0, BOAT_Z);
    scene.add(boat);
    addCreatureObstacle(0, BOAT_Z, 5.8, -8, 4.5);

    const chainMaterial = new THREE.MeshBasicMaterial({ color: 0x4a5047 });
    const chainLinkGeometry = new THREE.TorusGeometry(.087, .024, 4, 8);
    const chainLinkCount = 43;
    const anchorChain = new THREE.InstancedMesh(chainLinkGeometry, chainMaterial, chainLinkCount);
    const chainMatrix = new THREE.Matrix4();
    const chainQuaternion = new THREE.Quaternion();
    const chainScale = new THREE.Vector3(1, 1, 1);
    const chainEuler = new THREE.Euler();
    for (let linkIndex = 0; linkIndex < chainLinkCount; linkIndex++) {
      const chainY = -.23 - linkIndex * .218;
      const chainX = Math.sin(linkIndex * .43) * .035;
      const chainZ = BOAT_Z - .96 + Math.sin(linkIndex * .31) * .025;
      chainEuler.set(0, linkIndex % 2 === 0 ? 0 : Math.PI / 2, 0);
      chainQuaternion.setFromEuler(chainEuler);
      chainMatrix.compose(new THREE.Vector3(chainX, chainY, chainZ), chainQuaternion, chainScale);
      anchorChain.setMatrixAt(linkIndex, chainMatrix);
    }
    anchorChain.instanceMatrix.needsUpdate = true;
    scene.add(anchorChain);

    const timberMaterial = new THREE.MeshStandardMaterial({ color: 0x404638, roughness: 1, flatShading: true });
    const drownedStoneMaterial = new THREE.MeshStandardMaterial({ color: 0x454c3e, roughness: 1, flatShading: true });
    const drownedRoofMaterial = new THREE.MeshStandardMaterial({ color: 0x484e40, roughness: 1, flatShading: true });
    const wireMaterial = new THREE.MeshStandardMaterial({ color: 0x34392f, roughness: .74, metalness: .36 });
    const roadTextureCanvas = document.createElement("canvas");
    roadTextureCanvas.width = 128;
    roadTextureCanvas.height = 128;
    const roadTextureContext = roadTextureCanvas.getContext("2d");
    const roadTextureRand = mulberry32(0x70ad51);
    if (roadTextureContext) {
      roadTextureContext.fillStyle = "#252b24";
      roadTextureContext.fillRect(0, 0, 128, 128);
      for (let mark = 0; mark < 260; mark++) {
        const shade = 34 + Math.floor(roadTextureRand() * 34);
        roadTextureContext.fillStyle = `rgba(${shade},${shade + 7},${shade - 2},${.18 + roadTextureRand() * .34})`;
        const size = .6 + roadTextureRand() * 2.4;
        roadTextureContext.fillRect(roadTextureRand() * 128, roadTextureRand() * 128, size * 1.8, size);
      }
      roadTextureContext.strokeStyle = "rgba(87,91,70,.28)";
      roadTextureContext.lineWidth = 2.2;
      for (const rutX of [40, 88]) {
        roadTextureContext.beginPath();
        for (let y = -8; y <= 136; y += 8) {
          const x = rutX + Math.sin(y * .09 + rutX) * 3.4;
          if (y < 0) roadTextureContext.moveTo(x, y);
          else roadTextureContext.lineTo(x, y);
        }
        roadTextureContext.stroke();
      }
    }
    const roadTexture = new THREE.CanvasTexture(roadTextureCanvas);
    roadTexture.wrapS = roadTexture.wrapT = THREE.RepeatWrapping;
    roadTexture.colorSpace = THREE.SRGBColorSpace;
    const roadMaterial = new THREE.MeshStandardMaterial({
      color: 0x657060,
      map: roadTexture,
      roughness: 1,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -1,
      side: THREE.DoubleSide,
    });
    const driftingDeadheads: THREE.Group[] = [];

    const churchX = 3.8;
    const churchZ = -20;
    const churchFloor = terrainHeight(churchX, churchZ);
    const nave = new THREE.Mesh(new THREE.BoxGeometry(6.8, 4.6, 10.5), drownedStoneMaterial);
    nave.position.set(churchX, churchFloor + 2.3, churchZ + 4.1);
    scene.add(nave);
    coverMeshes.push(nave);
    addCreatureObstacle(churchX, churchZ + 4.1, 8.4, churchFloor, churchFloor + 8);
    const gableWidth = 7.5;
    const gableLength = 11.2;
    const gableHeight = 3.25;
    const gableGeometry = new THREE.BufferGeometry();
    gableGeometry.setAttribute("position", new THREE.Float32BufferAttribute([
      -gableWidth / 2, 0, -gableLength / 2, 0, gableHeight, -gableLength / 2, 0, gableHeight, gableLength / 2,
      -gableWidth / 2, 0, -gableLength / 2, 0, gableHeight, gableLength / 2, -gableWidth / 2, 0, gableLength / 2,
      gableWidth / 2, 0, -gableLength / 2, gableWidth / 2, 0, gableLength / 2, 0, gableHeight, gableLength / 2,
      gableWidth / 2, 0, -gableLength / 2, 0, gableHeight, gableLength / 2, 0, gableHeight, -gableLength / 2,
      -gableWidth / 2, 0, gableLength / 2, 0, gableHeight, gableLength / 2, gableWidth / 2, 0, gableLength / 2,
      gableWidth / 2, 0, -gableLength / 2, 0, gableHeight, -gableLength / 2, -gableWidth / 2, 0, -gableLength / 2,
    ], 3));
    gableGeometry.computeVertexNormals();
    const naveRoof = new THREE.Mesh(gableGeometry, drownedRoofMaterial);
    naveRoof.position.set(churchX, churchFloor + 4.6, churchZ + 4.1);
    scene.add(naveRoof);
    const tower = new THREE.Mesh(new THREE.BoxGeometry(2.7, 15.8, 2.7), drownedStoneMaterial);
    tower.position.set(churchX, churchFloor + 7.9, churchZ - 1.8);
    scene.add(tower);
    coverMeshes.push(tower);
    addCreatureObstacle(churchX, churchZ - 1.8, 5.7, churchFloor, churchFloor + 23);
    const belfryVoid = new THREE.Mesh(new THREE.PlaneGeometry(.72, 2.05), new THREE.MeshBasicMaterial({ color: 0x050806 }));
    belfryVoid.position.set(churchX, churchFloor + 13.15, churchZ - .444);
    scene.add(belfryVoid);
    const belfrySideVoid = belfryVoid.clone();
    belfrySideVoid.position.set(churchX + 1.356, churchFloor + 13.15, churchZ - 1.8);
    belfrySideVoid.rotation.y = Math.PI / 2;
    scene.add(belfrySideVoid);
    const towerLedge = new THREE.Mesh(new THREE.BoxGeometry(3.15, .28, 3.15), drownedRoofMaterial);
    towerLedge.position.set(churchX, churchFloor + 15.45, churchZ - 1.8);
    scene.add(towerLedge);
    const belfryRoof = new THREE.Mesh(new THREE.ConeGeometry(2.45, 5.1, 4), drownedRoofMaterial);
    belfryRoof.position.set(churchX, churchFloor + 18.35, churchZ - 1.8);
    belfryRoof.rotation.y = Math.PI / 4;
    scene.add(belfryRoof);
    const steepleNeedle = new THREE.Mesh(new THREE.CylinderGeometry(.045, .16, 2.5, 5), wireMaterial);
    steepleNeedle.position.set(churchX, churchFloor + 22.05, churchZ - 1.8);
    scene.add(steepleNeedle);

    const villageSites = [
      [-1.2, -13.2, 4.4, 5.8, .12], [9.2, -14.8, 4.7, 6.2, -.1], [7.2, -25.2, 4.5, 5.9, .16],
      [-9, -8, 4.8, 6.4, .18], [13, -12, 5.2, 7.1, -.12], [-10, -28, 6.3, 5.7, -.25],
      [14, -34, 4.8, 6.8, .22], [-6, -43, 5.8, 7.3, .08], [11, -50, 5.2, 6.1, -.18],
    ] as const;
    for (const [x, z, width, length, lean] of villageSites) {
      const y = terrainHeight(x, z);
      const shell = new THREE.Mesh(new THREE.BoxGeometry(width, 3.3, length), drownedStoneMaterial);
      shell.position.set(x, y + 1.65, z);
      shell.rotation.y = lean;
      scene.add(shell);
      coverMeshes.push(shell);
      addCreatureObstacle(x, z, Math.hypot(width, length) * .5 + 2.8, y, y + 6.2);
      const roof = new THREE.Mesh(new THREE.ConeGeometry(width * .72, 2.2, 4), drownedRoofMaterial);
      roof.position.set(x, y + 4.35, z);
      roof.rotation.y = Math.PI / 4 + lean;
      roof.scale.z = length / width;
      scene.add(roof);
      const door = new THREE.Mesh(new THREE.PlaneGeometry(.9, 1.8), new THREE.MeshBasicMaterial({ color: 0x080b09 }));
      door.position.set(x, y + .9, z + length / 2 + .006);
      door.rotation.y = lean;
      scene.add(door);
    }

    const roadStrips: THREE.Mesh[] = [];
    const addRoad = (startX: number, startZ: number, endX: number, endZ: number, segmentCount: number) => {
      const deltaX = endX - startX;
      const deltaZ = endZ - startZ;
      const length = Math.hypot(deltaX, deltaZ);
      const sideX = -deltaZ / length;
      const sideZ = deltaX / length;
      const samples = segmentCount * 5;
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      for (let index = 0; index <= samples; index++) {
        const progress = index / samples;
        const x = THREE.MathUtils.lerp(startX, endX, progress);
        const z = THREE.MathUtils.lerp(startZ, endZ, progress);
        const halfWidth = 2.55 + Math.sin(index * 1.73) * .18;
        const leftX = x + sideX * halfWidth;
        const leftZ = z + sideZ * halfWidth;
        const rightX = x - sideX * halfWidth;
        const rightZ = z - sideZ * halfWidth;
        positions.push(leftX, terrainHeight(leftX, leftZ) + .045, leftZ);
        positions.push(rightX, terrainHeight(rightX, rightZ) + .045, rightZ);
        uvs.push(0, progress * length / 7, 1, progress * length / 7);
        if (index < samples) {
          const vertex = index * 2;
          indices.push(vertex, vertex + 2, vertex + 1, vertex + 2, vertex + 3, vertex + 1);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
      geometry.setIndex(indices);
      geometry.computeVertexNormals();
      const road = new THREE.Mesh(geometry, roadMaterial);
      scene.add(road);
      roadStrips.push(road);
    };
    addRoad(12, 78, 12, -60, 19);
    addRoad(-58, -20, 12, -20, 11);
    addRoad(12, -34, 61, -56, 9);

    for (let i = 0; i < 11; i++) {
      const x = 14 + Math.sin(i * .92) * 1.85;
      const z = 13 - i * 5.9;
      const y = terrainHeight(x, z);
      const poleHeight = 5.35 + (i % 3) * .32;
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(.12, .18, poleHeight, 6), timberMaterial);
      pole.position.set(x, y + poleHeight / 2, z);
      pole.rotation.z = (i % 2 ? -1 : 1) * .035;
      scene.add(pole);
      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(4.1, .25, .24), timberMaterial);
      crossbar.position.set(x, y + poleHeight - .42, z);
      crossbar.rotation.z = pole.rotation.z;
      scene.add(crossbar);
      addCreatureObstacle(x, z, 1.15, y, y + poleHeight + .5);
    }

    const forestRand = mulberry32(9927);
    for (let i = 0; i < 39; i++) {
      const x = -29 - forestRand() * 42;
      const z = -37 + forestRand() * 77;
      const baseY = terrainHeight(x, z);
      const trunk = new THREE.Group();
      trunk.position.set(x, baseY, z);
      const segments = 3 + Math.floor(forestRand() * 2);
      let segmentY = 0;
      let bendX = 0;
      let bendZ = 0;
      for (let j = 0; j < segments; j++) {
        const height = 2.1 + forestRand() * 1.2;
        const radius = .18 - j * .028 + forestRand() * .035;
        const segment = new THREE.Mesh(new THREE.CylinderGeometry(Math.max(.055, radius * .72), radius, height, 5), timberMaterial);
        bendX += (forestRand() - .5) * .32;
        bendZ += (forestRand() - .5) * .32;
        segment.position.set(bendX, segmentY + height / 2, bendZ);
        segment.rotation.z = (forestRand() - .5) * .15;
        segment.rotation.x = (forestRand() - .5) * .15;
        trunk.add(segment);
        segmentY += height * .94;
        if (j === 1 && i % 3 === 0) {
          const branch = new THREE.Mesh(new THREE.CylinderGeometry(.035, .085, 2.1, 4), timberMaterial);
          branch.position.set(.65, segmentY - .35, 0);
          branch.rotation.z = -Math.PI * .36;
          trunk.add(branch);
        }
      }
      trunk.rotation.y = forestRand() * Math.PI * 2;
      scene.add(trunk);
      addCreatureObstacle(x, z, 1.5, baseY, baseY + segmentY + 1);
    }
    const witnessTrunks = [
      [-41.4, 10.1, .16], [-36.2, 9.4, -.12], [-38.4, 8.2, .07], [-40.1, 7.4, -.09],
      [-35.5, 6.8, .15], [-39.1, 5.7, .24], [-42.3, 5.2, -.17], [-37.2, 4.3, .11],
      [-34.8, 3.2, -.2], [-40.6, 2.7, .08], [-43.1, 1.4, .13], [-36.3, .6, -.14],
      [-39.7, -1.1, .18], [-37.1, -1.8, -.08],
    ] as const;
    for (const [x, z, lean] of witnessTrunks) {
      const baseY = terrainHeight(x, z);
      const trunk = new THREE.Group();
      trunk.position.set(x, baseY, z);
      for (let j = 0; j < 4; j++) {
        const segment = new THREE.Mesh(new THREE.CylinderGeometry(.075 + (3 - j) * .018, .14 - j * .017, 2.75, 5), timberMaterial);
        segment.position.set(Math.sin(j * .9 + lean) * .32, 1.34 + j * 2.54, Math.sin(j * .61) * .18);
        segment.rotation.z = lean + Math.sin(j * .8) * .08;
        trunk.add(segment);
      }
      scene.add(trunk);
      addCreatureObstacle(x, z, 1.45, baseY, baseY + 11.5);
    }

    const deadheadMaterial = new THREE.MeshStandardMaterial({ color: 0x121711, roughness: 1, flatShading: true });
    for (let i = 0; i < 6; i++) {
      const deadhead = new THREE.Group();
      const length = 3.4 + rand() * 3.8;
      const log = new THREE.Mesh(new THREE.CylinderGeometry(.24 + rand() * .13, .32 + rand() * .16, length, 6), deadheadMaterial);
      log.rotation.z = Math.PI / 2;
      log.rotation.y = (rand() - .5) * .45;
      deadhead.add(log);
      const snag = new THREE.Mesh(new THREE.CylinderGeometry(.04, .09, 1.55, 4), deadheadMaterial);
      snag.position.set(length * .18, .45, 0);
      snag.rotation.z = -.78;
      deadhead.add(snag);
      if (i === 0) {
        deadhead.position.set(-14, -12.4, 36);
      } else {
        let deadheadX = -20 + rand() * 54;
        let deadheadZ = -47 + rand() * 83;
        if (Math.hypot(deadheadX, deadheadZ - 20) < 16) {
          deadheadX += deadheadX >= 0 ? 16 : -16;
          deadheadZ -= 10;
        }
        deadhead.position.set(deadheadX, -8 - rand() * 9, deadheadZ);
      }
      deadhead.userData.baseX = deadhead.position.x;
      deadhead.userData.baseZ = deadhead.position.z;
      deadhead.userData.phase = rand() * Math.PI * 2;
      deadhead.userData.drift = .11 + rand() * .12;
      scene.add(deadhead);
      driftingDeadheads.push(deadhead);
    }
    if (lakeAudit === "logs" && driftingDeadheads[0]) {
      camera.position.copy(driftingDeadheads[0].position).add(new THREE.Vector3(0, 0, 4.8));
    }
    if (lakeAudit) {
      mount.dataset.lakeFeature = lakeAudit;
      mount.dataset.movingContactCount = String(driftingDeadheads.length);
    }

    for (let i = 0; i < 18; i++) {
      const z = -69 + i * 8.1;
      const x = 28.2 + rand() * 5.5;
      const ledge = new THREE.Mesh(new THREE.IcosahedronGeometry(.65 + rand() * .8, 0), rockMat);
      ledge.position.set(x, terrainHeight(x, z) + .2 + rand() * 1.2, z);
      ledge.scale.set(1.05, 1.05 + rand() * .8, .75 + rand() * .75);
      ledge.rotation.set(rand(), rand() * 3, rand());
      scene.add(ledge);
      coverMeshes.push(ledge);
    }

    type EvidenceRecord = {
      id: string;
      label: string;
      value: number;
      nearNest: boolean;
      group: THREE.Group;
      taken: boolean;
    };
    const evidenceMaterial = new THREE.MeshStandardMaterial({
      color: 0x77765d,
      emissive: 0x0b0c08,
      roughness: .72,
      metalness: .08,
      flatShading: true,
    });
    const evidenceDarkMaterial = new THREE.MeshStandardMaterial({ color: 0x31372e, roughness: 1, flatShading: true });
    const evidenceSites = [
      { id: "scale-shallow", label: "RIDGED SCALE", x: -3, z: 6, value: 1, nearNest: false, kind: "scale" },
      { id: "net-cut", label: "SHEARED NET CLASP", x: 12, z: -6, value: 2, nearNest: false, kind: "clasp" },
      { id: "forest-scale", label: "CURVED SCALE", x: -38, z: 5, value: 2, nearNest: false, kind: "scale" },
      { id: "church-gouge", label: "GOUGED BELL PLATE", x: 5.8, z: -27, value: 3, nearNest: false, kind: "plate" },
      { id: "ledge-tooth", label: "TOOTH-LIKE FRAGMENT", x: 28, z: -11, value: 3, nearNest: false, kind: "tooth" },
      { id: "nest-scale", label: "FRESH SCALE", x: 42, z: -24, value: 5, nearNest: true, kind: "scale" },
      { id: "nest-bone", label: "CRUSHED TAG COLLAR", x: 45, z: 18, value: 5, nearNest: true, kind: "clasp" },
      { id: "forest-bone", label: "SCARRED VERTEBRA", x: -59, z: -19, value: 3, nearNest: false, kind: "tooth" },
    ] as const;
    const evidenceRecords: EvidenceRecord[] = [];
    for (const site of evidenceSites) {
      const group = new THREE.Group();
      if (site.kind === "scale") {
        const scale = new THREE.Mesh(new THREE.SphereGeometry(.42, 7, 4), evidenceMaterial);
        scale.scale.set(1.35, .12, .75);
        scale.rotation.z = .18;
        group.add(scale);
        for (let ridge = -1; ridge <= 1; ridge++) {
          const line = new THREE.Mesh(new THREE.BoxGeometry(.035, .07, .62), evidenceDarkMaterial);
          line.position.x = ridge * .18;
          line.position.y = .08;
          group.add(line);
        }
      } else if (site.kind === "tooth") {
        const tooth = new THREE.Mesh(new THREE.ConeGeometry(.22, 1.05, 6), evidenceMaterial);
        tooth.rotation.z = Math.PI / 2.5;
        tooth.position.y = .28;
        group.add(tooth);
      } else if (site.kind === "plate") {
        const plate = new THREE.Mesh(new THREE.BoxGeometry(1.05, .12, .68), evidenceMaterial);
        plate.rotation.y = .24;
        group.add(plate);
        const gouge = new THREE.Mesh(new THREE.BoxGeometry(.68, .025, .06), evidenceDarkMaterial);
        gouge.position.y = .075;
        gouge.rotation.y = -.35;
        group.add(gouge);
      } else {
        const clasp = new THREE.Mesh(new THREE.TorusGeometry(.38, .1, 4, 7), evidenceMaterial);
        clasp.rotation.x = Math.PI / 2;
        group.add(clasp);
        const tornBand = new THREE.Mesh(new THREE.BoxGeometry(1.05, .08, .18), evidenceDarkMaterial);
        tornBand.position.x = .48;
        group.add(tornBand);
      }
      group.position.set(site.x, terrainHeight(site.x, site.z) + .24, site.z);
      group.rotation.y = rand() * Math.PI * 2;
      scene.add(group);
      evidenceRecords.push({
        id: site.id,
        label: site.label,
        value: site.value,
        nearNest: site.nearNest,
        group,
        taken: false,
      });
    }

    const nest = new THREE.Group();
    const nestX = 42;
    const nestZ = -24;
    nest.position.set(nestX, terrainHeight(nestX, nestZ) + .12, nestZ);
    for (let i = 0; i < 11; i++) {
      const rib = new THREE.Mesh(new THREE.CylinderGeometry(.035, .07, 1.4 + rand() * 1.4, 4), evidenceDarkMaterial);
      const angle = (i / 11) * Math.PI * 2;
      rib.position.set(Math.cos(angle) * (1.1 + rand() * .55), .12, Math.sin(angle) * (1.1 + rand() * .55));
      rib.rotation.z = Math.PI / 2;
      rib.rotation.y = angle + (rand() - .5) * .5;
      nest.add(rib);
    }
    scene.add(nest);

    const creatureRig = createCreature();
    const creature = creatureRig.group;
    const head = creatureRig.head;
    const creatureMaterial = creatureRig.material;
    creature.position.set(104, -20, -44);
    scene.add(creature);
    const shafts = new THREE.Group();
    const shaftMaterials: THREE.MeshBasicMaterial[] = [];
    const shaftSpots = Array.from({ length: 4 }, (_, index) => [
      (rand() - .5) * 72,
      BOAT_Z - 6 - rand() * 58,
      .9 + rand() * 1.5,
      [.048, .036, .022, .012][index],
    ]);
    for (const [x, z, radius, opacity] of shaftSpots) {
      const geometry = new THREE.CylinderGeometry(radius * .16, radius, 24, 8, 1, true);
      const material = new THREE.MeshBasicMaterial({
        color: 0xc9c58a,
        transparent: true,
        opacity,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      });
      const shaft = new THREE.Mesh(geometry, material);
      shaft.position.set(x, -12, z);
      shaft.rotation.z = (x as number) * .005;
      shafts.add(shaft);
      shaftMaterials.push(material);
    }
    scene.add(shafts);

    const scatterCount = 320;
    const scatterPositions = new Float32Array(scatterCount * 3);
    for (let i = 0; i < scatterCount; i++) {
      scatterPositions[i * 3] = (rand() - .5) * 18;
      scatterPositions[i * 3 + 1] = (rand() - .5) * 14;
      scatterPositions[i * 3 + 2] = -rand() * 13;
    }
    const moteCanvas = document.createElement("canvas");
    moteCanvas.width = 32;
    moteCanvas.height = 32;
    const moteContext = moteCanvas.getContext("2d");
    if (moteContext) {
      const gradient = moteContext.createRadialGradient(16, 16, 1, 16, 16, 15);
      gradient.addColorStop(0, "rgba(255,244,200,.95)");
      gradient.addColorStop(.25, "rgba(255,238,184,.62)");
      gradient.addColorStop(1, "rgba(255,238,184,0)");
      moteContext.fillStyle = gradient;
      moteContext.fillRect(0, 0, 32, 32);
    }
    const moteTexture = new THREE.CanvasTexture(moteCanvas);
    const scatterGeo = new THREE.BufferGeometry();
    scatterGeo.setAttribute("position", new THREE.BufferAttribute(scatterPositions, 3));
    const scatter = new THREE.Points(scatterGeo, new THREE.PointsMaterial({
      color: 0xffedba,
      size: .044,
      transparent: true,
      opacity: .44,
      map: moteTexture,
      alphaTest: .015,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }));
    scatter.visible = directAudit;
    camera.add(scatter);

    const bubbleCount = 34;
    const bubblePositions = new Float32Array(bubbleCount * 3);
    for (let i = 0; i < bubbleCount; i++) {
      bubblePositions[i * 3] = (rand() - .5) * 1.6;
      bubblePositions[i * 3 + 1] = -1.8 + rand() * 4.6;
      bubblePositions[i * 3 + 2] = -1.2 - rand() * 2.8;
    }
    const bubbleGeo = new THREE.BufferGeometry();
    bubbleGeo.setAttribute("position", new THREE.BufferAttribute(bubblePositions, 3));
    const bubbles = new THREE.Points(bubbleGeo, new THREE.PointsMaterial({
      color: 0xd9e0bb,
      size: .085,
      transparent: true,
      opacity: .42,
      map: moteTexture,
      alphaTest: .02,
      depthWrite: false,
    }));
    bubbles.visible = directAudit;
    camera.add(bubbles);

    const sedimentCount = 90;
    const sedimentPositions = new Float32Array(sedimentCount * 3);
    for (let i = 0; i < sedimentCount; i++) {
      sedimentPositions[i * 3] = (rand() - .5) * 4.5;
      sedimentPositions[i * 3 + 1] = -1.7 + rand() * 1.2;
      sedimentPositions[i * 3 + 2] = -1.5 - rand() * 5;
    }
    const sedimentGeo = new THREE.BufferGeometry();
    sedimentGeo.setAttribute("position", new THREE.BufferAttribute(sedimentPositions, 3));
    const sedimentMaterial = new THREE.PointsMaterial({
      color: 0x9b8756,
      size: .12,
      transparent: true,
      opacity: 0,
      map: moteTexture,
      alphaTest: .015,
      depthWrite: false,
    });
    const sediment = new THREE.Points(sedimentGeo, sedimentMaterial);
    camera.add(sediment);
    scene.add(camera);

    const markerBodyGeometry = new THREE.CylinderGeometry(.14, .18, .72, 7);
    const markerBodyMaterial = new THREE.MeshStandardMaterial({ color: 0x37392f, roughness: .86, metalness: .34, flatShading: true });
    const markerGlowGeometry = new THREE.SphereGeometry(.18, 7, 4);
    const markerGlowMaterial = new THREE.MeshBasicMaterial({ color: 0xffc66d });
    const markerHaloGeometry = new THREE.SphereGeometry(1.5, 10, 6);
    const markerHaloMaterial = new THREE.MeshBasicMaterial({
      color: 0xffb95e,
      transparent: true,
      opacity: .11,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
    });
    const droppedMarkers: Array<{ group: THREE.Group; light: THREE.PointLight; position: THREE.Vector3 }> = [];

    const keys = new Set<string>();
    let yaw = lakeAudit === "village" ? Math.PI / 2 : lakeAudit === "dropoff" ? -Math.PI / 2 : lakeAudit === "lines" ? -.16 : 0;
    let pitch = lakeAudit === "village" || lakeAudit === "villagefloor" || lakeAudit === "villagehouses" ? .05 : lakeAudit === "lines" ? .18 : lakeAudit === "forest" ? .08 : lakeAudit === "logs" ? 0 : lakeAudit === "dropoff" ? -.58 : auditBand === "shallow" ? .16 : directAudit ? -.48 : -.2;
    let running = false;
    let sessionStarted = false;
    let paused = false;
    let onBoat = !directAudit;
    let last = performance.now();
    let frame = 0;
    let nextHudUpdate = 0;
    let nextHeartbeat = 0;
    let airValue = Number(searchParams.get("air")) || 100;
    let breathDebtValue = Number(searchParams.get("debt")) || 0;
    let forcedBreathUntil = 0;
    let mainLampOn = true;
    let floodlightOn = false;
    let mapIsHeld = false;
    let cameraIsHeld = false;
    let airGasped = false;
    let gaspMessageUntil = 0;
    let lastBreathEvent = "";
    let audioContext: AudioContext | null = null;
    let masterBus: GainNode | null = null;
    let suitBus: GainNode | null = null;
    let waterBus: GainNode | null = null;
    let eventBus: GainNode | null = null;
    let waterFilter: BiquadFilterNode | null = null;
    let waterNoise: AudioBufferSourceNode | null = null;
    let waterSub: OscillatorNode | null = null;
    const creatureAudio = new Map<string, AudioBuffer>();
    const creatureAudioUrls = {
      "aggro-engaged": "audio/creature/aggro-engaged.wav",
      attack: "audio/creature/attack.wav",
      "far-aggro-1": "audio/creature/far-aggro-1.wav",
      "far-aggro-2": "audio/creature/far-aggro-2.wav",
      "favorite-non-aggro": "audio/creature/favorite-non-aggro.wav",
      "mid-aggro": "audio/creature/mid-aggro.wav",
      "random-1": "audio/creature/random-1.wav",
      "random-2": "audio/creature/random-2.wav",
    } as const;
    let nextBreathAt = 0;
    let nextCreatureCallAt = 0;
    let nextPresentEventAt = 0;
    let creatureSighted = false;
    let centralSightBeganAt = 0;
    let lastConfirmedVisibleAt = Number.NEGATIVE_INFINITY;
    let creatureWasConfirmedVisible = false;
    let heartSurgeUntil = 0;
    let diveStartedAt = Number.POSITIVE_INFINITY;
    let sightingGraceUntil = 0;
    let silhouettePassScheduledAt = 0;
    let silhouettePassStartedAt = 0;
    let silhouettePassComplete = false;
    let flashCuriosityUntil = 0;
    const passStart = new THREE.Vector3();
    const passEnd = new THREE.Vector3();
    let flashBlindValue = 0;
    let flashPeakUntil = 0;
    let exposuresLeft = 6;
    let markersLeft = 2;
    let descentActive = false;
    let enteredWater = false;
    let diveComplete = false;
    let fatalTriggered = false;
    let returnAvailable = false;
    let nextEvidenceUpdate = 0;
    let evidenceEventUntil = 0;
    let lastEvidenceEvent = "";
    let boostCooldownUntil = 0;
    let sonarCooldownUntil = 0;
    let sonarVisibleUntil = 0;
    let landingSiltUntil = 0;
    let wasGrounded = false;
    const carriedEvidence: EvidenceRecord[] = [];
    const photographedEvidence = new Set<string>();
    let floodlightTotal = 0;
    let droppedLampTotal = 0;
    const soundAudit = searchParams.get("sound") === "1";
    const creatureAudit = searchParams.get("creature") === "1";
    const instrumentsAudit = searchParams.get("instruments") === "1";
    type CreatureState = "Present" | "Investigating" | "Committed";
    const aggroInputs = {
      mainLamp: 0,
      floodLight: 0,
      cameraFlash: 0,
      disturbingSediment: 0,
      nearNestTheft: 0,
      sonar: 0,
    };
    const aggroTotals = {
      mainLamp: 0,
      floodLight: 0,
      cameraFlash: 0,
      disturbingSediment: 0,
      nearNestTheft: 0,
      sonar: 0,
    };
    let aggro = creatureAudit ? .9 : 0;
    let creatureState: CreatureState = "Present";
    let stateEnteredAt = performance.now();
    let pendingEscalationAt = 0;
    let commitBeganAt = 0;
    let nextRoamTargetAt = 0;
    let isHidden = false;
    let wasHidden = false;
    let concealmentFailure = "";
    let shyRetreatUntil = 0;
    let lastShyRetreatAt = Number.NEGATIVE_INFINITY;
    let lastProximityRetreatAt = Number.NEGATIVE_INFINITY;
    const lastKnownPosition = camera.position.clone();
    const creatureTarget = new THREE.Vector3(-4, -16, -24);
    const shyRetreatTarget = new THREE.Vector3();
    const coverDirection = new THREE.Vector3();
    const creatureTravel = new THREE.Vector3();
    const creatureForwardTarget = new THREE.Vector3();
    const cameraToCreature = new THREE.Vector3();
    const velocity = new THREE.Vector3();
    const move = new THREE.Vector3();
    const forward = new THREE.Vector3();
    const right = new THREE.Vector3();
    const beamDir = new THREE.Vector3();
    const contactDirection = new THREE.Vector3();
    const creatureHeadWorld = new THREE.Vector3();
    const projectedCreature = new THREE.Vector3();
    const creatureProbe = new THREE.Vector3();
    const creatureAvoidance = new THREE.Vector3();
    const creatureTangent = new THREE.Vector3();
    const creatureRetreatDirection = new THREE.Vector3();
    const creatureFacingPoint = new THREE.Vector3();
    const creatureLookHelper = new THREE.Object3D();
    const silhouettePoint = new THREE.Vector3();
    const sightRay = new THREE.Raycaster();

    function keepCreaturePointClear(point: THREE.Vector3, clearance = 5.6) {
      for (let pass = 0; pass < 3; pass++) {
        for (const obstacle of creatureObstacles) {
          if (point.y < obstacle.minY - 4 || point.y > obstacle.maxY + 4) continue;
          creatureAvoidance.set(point.x - obstacle.x, 0, point.z - obstacle.z);
          const distance = creatureAvoidance.length();
          const safeDistance = obstacle.radius + clearance;
          if (distance >= safeDistance) continue;
          if (distance < .001) creatureAvoidance.set(1, 0, 0);
          else creatureAvoidance.multiplyScalar(1 / distance);
          point.x = obstacle.x + creatureAvoidance.x * safeDistance;
          point.z = obstacle.z + creatureAvoidance.z * safeDistance;
        }
      }
      keepInsideLake(point, 106);
      return point;
    }

    function scheduleShyRetreat(now: number, duration: number, distance: number, reason: string) {
      creatureRetreatDirection.subVectors(creature.position, camera.position);
      creatureRetreatDirection.y *= .16;
      if (creatureRetreatDirection.lengthSq() < .01) creatureRetreatDirection.set(1, .08, 0);
      creatureRetreatDirection.normalize();
      shyRetreatTarget.copy(creature.position).addScaledVector(creatureRetreatDirection, distance);
      keepInsideLake(shyRetreatTarget, 104);
      const retreatFloor = terrainHeight(shyRetreatTarget.x, shyRetreatTarget.z) + 4.2;
      shyRetreatTarget.y = THREE.MathUtils.clamp(creature.position.y + 1.4, retreatFloor, -3.8);
      keepCreaturePointClear(shyRetreatTarget);
      shyRetreatUntil = Math.max(shyRetreatUntil, now + duration);
      if (creatureAudit) mount.dataset.creatureReaction = reason;
    }

    function orientCreatureAlongTravel(dt: number) {
      if (creatureTravel.lengthSq() < .0001) return;
      creatureFacingPoint.copy(creature.position).add(creatureTravel);
      creatureLookHelper.position.copy(creature.position);
      creatureLookHelper.lookAt(creatureFacingPoint);
      creatureLookHelper.rotateY(Math.PI);
      creature.quaternion.slerp(creatureLookHelper.quaternion, 1 - Math.exp(-dt * 2.4));
    }

    function moveCreatureSafely(goal: THREE.Vector3, speed: number, dt: number) {
      creatureTravel.subVectors(goal, creature.position);
      const distanceToGoal = creatureTravel.length();
      if (distanceToGoal <= .2) return distanceToGoal;
      creatureTravel.multiplyScalar(1 / distanceToGoal);
      const verticalIntent = creatureTravel.y;
      const step = Math.min(distanceToGoal, speed * dt);
      const lookAhead = Math.max(6.5, step * 6);
      creatureProbe.copy(creature.position).addScaledVector(creatureTravel, lookAhead);

      for (const obstacle of creatureObstacles) {
        if (creature.position.y < obstacle.minY - 4 || creature.position.y > obstacle.maxY + 4) continue;
        const safeDistance = obstacle.radius + 5.8;
        const probeDistance = Math.hypot(creatureProbe.x - obstacle.x, creatureProbe.z - obstacle.z);
        if (probeDistance >= safeDistance) continue;

        creatureAvoidance.set(creature.position.x - obstacle.x, 0, creature.position.z - obstacle.z);
        if (creatureAvoidance.lengthSq() < .001) {
          creatureAvoidance.set(-creatureTravel.z, 0, creatureTravel.x);
        } else {
          creatureAvoidance.normalize();
        }
        creatureTangent.set(-creatureAvoidance.z, 0, creatureAvoidance.x);
        if (creatureTangent.dot(creatureTravel) < 0) creatureTangent.negate();
        creatureTravel.copy(creatureTangent).multiplyScalar(.86).addScaledVector(creatureAvoidance, .62);
        creatureTravel.y = verticalIntent;
        creatureTravel.normalize();
        creatureProbe.copy(creature.position).addScaledVector(creatureTravel, lookAhead);
      }

      creature.position.addScaledVector(creatureTravel, step);
      keepCreaturePointClear(creature.position, 5.2);
      return distanceToGoal;
    }

    function createNoiseBuffer(seconds: number) {
      if (!audioContext) return null;
      const length = Math.floor(audioContext.sampleRate * seconds);
      const buffer = audioContext.createBuffer(1, length, audioContext.sampleRate);
      const data = buffer.getChannelData(0);
      let brown = 0;
      for (let i = 0; i < length; i++) {
        brown = brown * .965 + (Math.random() * 2 - 1) * .035;
        data[i] = brown * 3.2;
      }
      return buffer;
    }

    function ensureAudio() {
      if (!audioContext) {
        audioContext = new AudioContext();
        const limiter = audioContext.createDynamicsCompressor();
        limiter.threshold.value = -10;
        limiter.knee.value = 8;
        limiter.ratio.value = 6;
        limiter.attack.value = .01;
        limiter.release.value = .24;
        masterBus = audioContext.createGain();
        suitBus = audioContext.createGain();
        waterBus = audioContext.createGain();
        eventBus = audioContext.createGain();
        masterBus.gain.value = .82;
        suitBus.gain.value = .92;
        waterBus.gain.value = .2;
        eventBus.gain.value = .78;
        suitBus.connect(masterBus);
        waterBus.connect(masterBus);
        eventBus.connect(masterBus);
        masterBus.connect(limiter).connect(audioContext.destination);

        const waterBuffer = createNoiseBuffer(4.2);
        if (waterBuffer) {
          waterNoise = audioContext.createBufferSource();
          waterFilter = audioContext.createBiquadFilter();
          waterNoise.buffer = waterBuffer;
          waterNoise.loop = true;
          waterFilter.type = "lowpass";
          waterFilter.frequency.value = 260;
          waterFilter.Q.value = 1.8;
          waterNoise.connect(waterFilter).connect(waterBus);
          waterNoise.start();
        }
        waterSub = audioContext.createOscillator();
        const subGain = audioContext.createGain();
        waterSub.type = "sine";
        waterSub.frequency.value = 31;
        subGain.gain.value = .035;
        waterSub.connect(subGain).connect(waterBus);
        waterSub.start();
        Object.entries(creatureAudioUrls).forEach(([name, path]) => {
          void fetch(new URL(path, document.baseURI))
            .then((response) => response.arrayBuffer())
            .then((bytes) => audioContext?.decodeAudioData(bytes))
            .then((buffer) => { if (buffer) creatureAudio.set(name, buffer); })
            .catch(() => undefined);
        });
      }
      if (audioContext.state === "suspended") void audioContext.resume();
    }

    function playHeartbeat(strength: number) {
      if (!audioContext || !suitBus) return;
      const start = audioContext.currentTime;
      for (const offset of [0, .115]) {
        const osc = audioContext.createOscillator();
        const gain = audioContext.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(48 - offset * 22, start + offset);
        osc.frequency.exponentialRampToValueAtTime(34, start + offset + .12);
        gain.gain.setValueAtTime(.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(.022 + strength * .052, start + offset + .018);
        gain.gain.exponentialRampToValueAtTime(.0001, start + offset + .16);
        osc.connect(gain).connect(suitBus);
        osc.start(start + offset);
        osc.stop(start + offset + .18);
      }
    }

    function playBreath(strain: number) {
      if (!audioContext || !suitBus) return;
      if (soundAudit) mount.dataset.lastSuitSound = strain > .55 ? "strained-breath" : "breath";
      const duration = 1.25;
      const buffer = createNoiseBuffer(duration);
      if (!buffer) return;
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const t = i / data.length;
        const inhale = Math.sin(Math.min(1, t / .46) * Math.PI) * (t < .46 ? 1 : 0);
        const exhaleT = Math.max(0, (t - .53) / .47);
        const exhale = Math.sin(Math.min(1, exhaleT) * Math.PI) * (t >= .53 ? .82 : 0);
        data[i] *= (inhale + exhale) * (.75 + strain * .65);
      }
      const source = audioContext.createBufferSource();
      const filter = audioContext.createBiquadFilter();
      const gain = audioContext.createGain();
      source.buffer = buffer;
      filter.type = "bandpass";
      filter.frequency.value = 610 + strain * 170;
      filter.Q.value = .62;
      gain.gain.value = .19 + strain * .08;
      source.connect(filter).connect(gain).connect(suitBus);
      source.start();
    }

    function playGasp() {
      if (!audioContext || !suitBus) return;
      if (soundAudit) mount.dataset.lastSuitSound = "gasp";
      const buffer = createNoiseBuffer(.82);
      if (!buffer) return;
      const data = buffer.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        const attack = Math.min(1, i / (data.length * .08));
        const release = Math.max(0, 1 - i / data.length);
        data[i] *= attack * release * 1.8;
      }
      const source = audioContext.createBufferSource();
      const filter = audioContext.createBiquadFilter();
      const gain = audioContext.createGain();
      source.buffer = buffer;
      filter.type = "bandpass";
      filter.frequency.value = 720;
      filter.Q.value = .55;
      gain.gain.setValueAtTime(.48, audioContext.currentTime);
      gain.gain.exponentialRampToValueAtTime(.001, audioContext.currentTime + .82);
      source.connect(filter).connect(gain).connect(suitBus);
      source.start();
    }

    function playFirstSightingSting() {
      if (!audioContext || !eventBus) return;
      if (soundAudit) mount.dataset.lastCreatureCall = "first-sighting-dread";
      const start = audioContext.currentTime;
      const dreadBuffer = createNoiseBuffer(5.8);
      if (dreadBuffer) {
        const source = audioContext.createBufferSource();
        const filter = audioContext.createBiquadFilter();
        const gain = audioContext.createGain();
        source.buffer = dreadBuffer;
        filter.type = "lowpass";
        filter.Q.value = 7.5;
        filter.frequency.setValueAtTime(680, start);
        filter.frequency.exponentialRampToValueAtTime(54, start + 5.5);
        gain.gain.setValueAtTime(.0001, start);
        gain.gain.exponentialRampToValueAtTime(.19, start + .28);
        gain.gain.exponentialRampToValueAtTime(.055, start + 2.7);
        gain.gain.exponentialRampToValueAtTime(.0001, start + 5.8);
        source.connect(filter).connect(gain).connect(eventBus);
        source.start(start);
      }

      for (const [frequency, level] of [[43, .075], [46.5, .052]] as const) {
        const drone = audioContext.createOscillator();
        const droneGain = audioContext.createGain();
        drone.type = "sine";
        drone.frequency.setValueAtTime(frequency, start);
        drone.frequency.exponentialRampToValueAtTime(frequency * .72, start + 8.2);
        droneGain.gain.setValueAtTime(.0001, start);
        droneGain.gain.exponentialRampToValueAtTime(level, start + .7);
        droneGain.gain.setValueAtTime(level, start + 4.8);
        droneGain.gain.exponentialRampToValueAtTime(.0001, start + 8.3);
        drone.connect(droneGain).connect(eventBus);
        drone.start(start);
        drone.stop(start + 8.4);
      }

      const descendingTone = audioContext.createOscillator();
      const descendingGain = audioContext.createGain();
      descendingTone.type = "triangle";
      descendingTone.frequency.setValueAtTime(176, start + .05);
      descendingTone.frequency.exponentialRampToValueAtTime(37, start + 3.4);
      descendingGain.gain.setValueAtTime(.0001, start);
      descendingGain.gain.exponentialRampToValueAtTime(.062, start + .12);
      descendingGain.gain.exponentialRampToValueAtTime(.0001, start + 3.6);
      descendingTone.connect(descendingGain).connect(eventBus);
      descendingTone.start(start + .05);
      descendingTone.stop(start + 3.7);
    }

    type CallMood = "curious" | "hunting";
    type CallTier = "far" | "medium" | "close";
    function callTierForDistance(distance: number): CallTier {
      return distance > 34 ? "far" : distance > 12 ? "medium" : "close";
    }

    function playCreatureClip(name: keyof typeof creatureAudioUrls, tier: CallTier, gainScale = 1) {
      if (!audioContext || !eventBus) return false;
      const buffer = creatureAudio.get(name);
      if (!buffer) return false;
      const source = audioContext.createBufferSource();
      const filter = audioContext.createBiquadFilter();
      const panner = audioContext.createPanner();
      const gain = audioContext.createGain();
      source.buffer = buffer;
      filter.type = "lowpass";
      filter.frequency.value = { far: 1150, medium: 1850, close: 3100 }[tier];
      panner.panningModel = "HRTF";
      panner.distanceModel = "inverse";
      panner.refDistance = 6;
      panner.maxDistance = 230;
      panner.rolloffFactor = .72;
      panner.positionX.value = creature.position.x;
      panner.positionY.value = creature.position.y;
      panner.positionZ.value = creature.position.z;
      gain.gain.value = { far: .62, medium: .82, close: 1 }[tier] * gainScale;
      source.connect(filter).connect(panner).connect(gain).connect(eventBus);
      source.start();
      if (soundAudit) mount.dataset.lastCreatureCall = `${name}-${tier}`;
      return true;
    }

    function playCreatureCall(mood: CallMood, tier: CallTier) {
      const curiousChoices = ["favorite-non-aggro", "favorite-non-aggro", "random-1", "random-2"] as const;
      const huntingChoices = tier === "far"
        ? ["far-aggro-1", "far-aggro-2"] as const
        : ["mid-aggro"] as const;
      const choices = mood === "curious" ? curiousChoices : huntingChoices;
      const name = choices[Math.floor(rand() * choices.length)];
      playCreatureClip(name, tier, mood === "curious" ? .88 : 1);
    }

    function playWaterEntry() {
      if (!audioContext || !eventBus || !suitBus) return;
      const start = audioContext.currentTime;
      const splashBuffer = createNoiseBuffer(1.25);
      if (splashBuffer) {
        const splash = audioContext.createBufferSource();
        const splashFilter = audioContext.createBiquadFilter();
        const splashGain = audioContext.createGain();
        splash.buffer = splashBuffer;
        splashFilter.type = "lowpass";
        splashFilter.frequency.setValueAtTime(2100, start);
        splashFilter.frequency.exponentialRampToValueAtTime(170, start + 1.1);
        splashGain.gain.setValueAtTime(.0001, start);
        splashGain.gain.exponentialRampToValueAtTime(.46, start + .018);
        splashGain.gain.exponentialRampToValueAtTime(.0001, start + 1.2);
        splash.connect(splashFilter).connect(splashGain).connect(eventBus);
        splash.start(start);
      }
      const suitHit = audioContext.createOscillator();
      const suitHitGain = audioContext.createGain();
      suitHit.type = "triangle";
      suitHit.frequency.setValueAtTime(74, start);
      suitHit.frequency.exponentialRampToValueAtTime(27, start + .44);
      suitHitGain.gain.setValueAtTime(.18, start);
      suitHitGain.gain.exponentialRampToValueAtTime(.0001, start + .48);
      suitHit.connect(suitHitGain).connect(suitBus);
      suitHit.start(start);
      suitHit.stop(start + .5);
    }

    function playAttackImpact() {
      if (!audioContext || !eventBus || !suitBus) return;
      if (soundAudit) mount.dataset.lastCreatureCall = "hunting-close-impact";
      const start = audioContext.currentTime;
      if (waterBus) {
        waterBus.gain.cancelScheduledValues(start);
        waterBus.gain.setValueAtTime(Math.max(.0001, waterBus.gain.value), start);
        waterBus.gain.exponentialRampToValueAtTime(.0001, start + .11);
      }

      const surgeBuffer = createNoiseBuffer(1.05);
      if (surgeBuffer) {
        const surge = audioContext.createBufferSource();
        const surgeFilter = audioContext.createBiquadFilter();
        const surgeGain = audioContext.createGain();
        surge.buffer = surgeBuffer;
        surgeFilter.type = "lowpass";
        surgeFilter.frequency.setValueAtTime(190, start);
        surgeFilter.frequency.exponentialRampToValueAtTime(58, start + .8);
        surgeGain.gain.setValueAtTime(.0001, start);
        surgeGain.gain.exponentialRampToValueAtTime(.34, start + .025);
        surgeGain.gain.exponentialRampToValueAtTime(.0001, start + 1.02);
        surge.connect(surgeFilter).connect(surgeGain).connect(eventBus);
        surge.start(start);
      }

      const bodyHit = audioContext.createOscillator();
      const bodyGain = audioContext.createGain();
      bodyHit.type = "triangle";
      bodyHit.frequency.setValueAtTime(46, start);
      bodyHit.frequency.exponentialRampToValueAtTime(19, start + .72);
      bodyGain.gain.setValueAtTime(.0001, start);
      bodyGain.gain.exponentialRampToValueAtTime(.28, start + .018);
      bodyGain.gain.exponentialRampToValueAtTime(.0001, start + .8);
      bodyHit.connect(bodyGain).connect(eventBus);
      bodyHit.start(start);
      bodyHit.stop(start + .82);

      const suitGroan = audioContext.createOscillator();
      const groanGain = audioContext.createGain();
      suitGroan.type = "sawtooth";
      suitGroan.frequency.setValueAtTime(93, start + .08);
      suitGroan.frequency.exponentialRampToValueAtTime(27, start + .92);
      groanGain.gain.setValueAtTime(.0001, start);
      groanGain.gain.exponentialRampToValueAtTime(.11, start + .16);
      groanGain.gain.exponentialRampToValueAtTime(.0001, start + .98);
      suitGroan.connect(groanGain).connect(suitBus);
      suitGroan.start(start + .08);
      suitGroan.stop(start + 1);
    }

    function playInstrumentClick(weight = 1) {
      if (!audioContext || !suitBus) return;
      const start = audioContext.currentTime;
      const click = audioContext.createOscillator();
      const clickGain = audioContext.createGain();
      click.type = "square";
      click.frequency.setValueAtTime(118 * weight, start);
      click.frequency.exponentialRampToValueAtTime(42, start + .07);
      clickGain.gain.setValueAtTime(.07, start);
      clickGain.gain.exponentialRampToValueAtTime(.0001, start + .085);
      click.connect(clickGain).connect(suitBus);
      click.start(start);
      click.stop(start + .09);
    }

    function playSonarPing(distance: number) {
      if (!audioContext || !suitBus || !eventBus) return;
      const start = audioContext.currentTime;
      const ping = audioContext.createOscillator();
      const pingGain = audioContext.createGain();
      ping.type = "sine";
      ping.frequency.setValueAtTime(920, start);
      ping.frequency.exponentialRampToValueAtTime(510, start + .16);
      pingGain.gain.setValueAtTime(.12, start);
      pingGain.gain.exponentialRampToValueAtTime(.0001, start + .21);
      ping.connect(pingGain).connect(suitBus);
      ping.start(start);
      ping.stop(start + .22);

      const echo = audioContext.createOscillator();
      const echoGain = audioContext.createGain();
      const echoPanner = audioContext.createPanner();
      const echoAt = start + THREE.MathUtils.clamp(.28 + distance / 180, .34, 1.05);
      echo.type = "sine";
      echo.frequency.setValueAtTime(420, echoAt);
      echo.frequency.exponentialRampToValueAtTime(180, echoAt + .26);
      echoGain.gain.setValueAtTime(.0001, start);
      echoGain.gain.setValueAtTime(.075, echoAt);
      echoGain.gain.exponentialRampToValueAtTime(.0001, echoAt + .34);
      echoPanner.panningModel = "HRTF";
      echoPanner.distanceModel = "inverse";
      echoPanner.refDistance = 8;
      echoPanner.maxDistance = 230;
      echoPanner.rolloffFactor = .52;
      echoPanner.positionX.value = creature.position.x;
      echoPanner.positionY.value = creature.position.y;
      echoPanner.positionZ.value = creature.position.z;
      echo.connect(echoPanner).connect(echoGain).connect(eventBus);
      echo.start(echoAt);
      echo.stop(echoAt + .36);
    }

    function sendSonarPing(now = performance.now()) {
      if (!running || now < sonarCooldownUntil) return;
      ensureAudio();
      contactDirection.subVectors(creature.position, camera.position);
      const distance = contactDirection.length();
      contactDirection.y = 0;
      contactDirection.normalize();
      camera.getWorldDirection(beamDir);
      beamDir.y = 0;
      beamDir.normalize();
      const bearing = THREE.MathUtils.radToDeg(Math.atan2(
        beamDir.z * contactDirection.x - beamDir.x * contactDirection.z,
        beamDir.x * contactDirection.x + beamDir.z * contactDirection.z,
      ));
      const uncertainty = Math.min(22, 5 + distance * .09);
      setSonarBearing(Math.round(bearing + (rand() - .5) * uncertainty));
      sonarVisibleUntil = now + 2600;
      sonarCooldownUntil = now + 6500;
      aggroInputs.sonar += .045;
      lastKnownPosition.copy(camera.position);
      playSonarPing(distance);
      if (instrumentsAudit) mount.dataset.sonarBearing = bearing.toFixed(0);
    }

    function evidenceInView(maxDistance: number, minDot: number, allowPhotographed = false) {
      camera.getWorldDirection(beamDir);
      let best: EvidenceRecord | null = null;
      let bestDistance = Infinity;
      for (const evidence of evidenceRecords) {
        if (evidence.taken || (!allowPhotographed && photographedEvidence.has(evidence.id))) continue;
        contactDirection.subVectors(evidence.group.position, camera.position);
        const distance = contactDirection.length();
        if (distance > maxDistance || distance >= bestDistance) continue;
        contactDirection.normalize();
        if (beamDir.dot(contactDirection) < minDot) continue;
        best = evidence;
        bestDistance = distance;
      }
      return best;
    }

    function showEvidenceEvent(message: string, duration = 2400) {
      lastEvidenceEvent = message;
      evidenceEventUntil = performance.now() + duration;
      setEvidenceEvent(message);
    }

    function takeEvidence() {
      if (!running || diveComplete) return;
      if (carriedEvidence.length >= 3) {
        showEvidenceEvent("CARRY RACK FULL");
        return;
      }
      const evidence = evidenceInView(3.25, .58);
      if (!evidence) {
        showEvidenceEvent("NO SAMPLE IN REACH", 1200);
        return;
      }
      evidence.taken = true;
      evidence.group.visible = false;
      carriedEvidence.push(evidence);
      setCarryLabels(carriedEvidence.map((item) => item.label));
      showEvidenceEvent(`SECURED — ${evidence.label} · VALUE ${evidence.value}`);
      if (evidence.nearNest) {
        aggroInputs.nearNestTheft += .34;
        lastKnownPosition.copy(camera.position);
        if (instrumentsAudit || evidenceAudit || nestAudit) mount.dataset.nestAggro = "0.34";
      }
      if (evidenceAudit || nestAudit) mount.dataset.carriedEvidence = carriedEvidence.map((item) => item.id).join("|");
    }

    function playAirBoost() {
      if (!audioContext || !suitBus || !waterBus) return;
      const start = audioContext.currentTime;
      const buffer = createNoiseBuffer(.92);
      if (buffer) {
        const rush = audioContext.createBufferSource();
        const filter = audioContext.createBiquadFilter();
        const gain = audioContext.createGain();
        rush.buffer = buffer;
        filter.type = "bandpass";
        filter.frequency.setValueAtTime(210, start);
        filter.frequency.exponentialRampToValueAtTime(620, start + .36);
        gain.gain.setValueAtTime(.0001, start);
        gain.gain.exponentialRampToValueAtTime(.3, start + .025);
        gain.gain.exponentialRampToValueAtTime(.0001, start + .88);
        rush.connect(filter).connect(gain).connect(waterBus);
        rush.start(start);
      }
      const valve = audioContext.createOscillator();
      const valveGain = audioContext.createGain();
      valve.type = "sawtooth";
      valve.frequency.setValueAtTime(86, start);
      valve.frequency.exponentialRampToValueAtTime(34, start + .52);
      valveGain.gain.setValueAtTime(.09, start);
      valveGain.gain.exponentialRampToValueAtTime(.0001, start + .58);
      valve.connect(valveGain).connect(suitBus);
      valve.start(start);
      valve.stop(start + .6);
    }

    function triggerAirBoost(now = performance.now()) {
      if (!running || diveComplete || now < boostCooldownUntil || airValue <= 2) return;
      ensureAudio();
      playAirBoost();
      camera.getWorldDirection(beamDir);
      velocity.addScaledVector(beamDir.normalize(), 9.5);
      airValue *= .27;
      setAir(airValue);
      breathDebtValue = Math.max(breathDebtValue, .58);
      boostCooldownUntil = now + 2400;
      showEvidenceEvent(`EMERGENCY AIR BOOST — ${Math.round(airValue * 2.1)} BAR REMAIN`, 3200);
      if (evidenceAudit) mount.dataset.boostAir = airValue.toFixed(2);
    }

    function unbankedLossText() {
      const count = carriedEvidence.length + photographedEvidence.size;
      return count > 0 ? ` ${count} unbanked evidence record${count === 1 ? " was" : "s were"} lost.` : "";
    }

    function bankDive() {
      if (diveComplete) return;
      diveComplete = true;
      running = false;
      descentActive = false;
      const carriedValue = carriedEvidence.reduce((sum, evidence) => sum + evidence.value, 0);
      const photographedValue = evidenceRecords
        .filter((evidence) => photographedEvidence.has(evidence.id))
        .reduce((sum, evidence) => sum + evidence.value, 0);
      setBankedValue(carriedValue + photographedValue);
      setDivePhase("complete");
      setEvidencePrompt("");
      setEvidenceEvent("");
      document.exitPointerLock?.();
      if (evidenceAudit || returnAudit) mount.dataset.bankedValue = String(carriedValue + photographedValue);
    }

    function fireCamera(now = performance.now()) {
      if (!running || !cameraIsHeld || exposuresLeft <= 0 || now < flashPeakUntil) return;
      ensureAudio();
      playInstrumentClick(1.6);
      exposuresLeft -= 1;
      setExposures(exposuresLeft);
      flashBlindValue = 1;
      flashPeakUntil = now + 135;
      aggroInputs.cameraFlash += .07;
      flashCuriosityUntil = now + 18000;
      lastKnownPosition.copy(camera.position);
      try {
        const preview = renderer.domElement.toDataURL("image/jpeg", .76);
        if (preview && preview !== "data:,") setPhotoPreviews((current) => [...current, preview]);
      } catch {
        // Photo evidence still registers if a privacy-restricted browser blocks canvas export.
      }
      const photographed = evidenceInView(8.4, .91);
      if (photographed) {
        photographedEvidence.add(photographed.id);
        setPhotoCount(photographedEvidence.size);
        showEvidenceEvent(`EXPOSED — ${photographed.label} · VALUE ${photographed.value}`);
        if (evidenceAudit) mount.dataset.photographedEvidence = [...photographedEvidence].join("|");
      }
      if (instrumentsAudit) {
        mount.dataset.exposures = String(exposuresLeft);
        mount.dataset.cameraAggro = "0.07";
        mount.dataset.flashBlind = "full";
      }
    }

    function dropMarker() {
      if (!running || markersLeft <= 0) return;
      ensureAudio();
      playInstrumentClick(.62);
      const group = new THREE.Group();
      const body = new THREE.Mesh(markerBodyGeometry, markerBodyMaterial);
      body.rotation.z = Math.PI / 2;
      const glow = new THREE.Mesh(markerGlowGeometry, markerGlowMaterial);
      glow.position.x = .45;
      const halo = new THREE.Mesh(markerHaloGeometry, markerHaloMaterial);
      halo.position.x = .45;
      group.add(body, glow, halo);
      const light = new THREE.PointLight(0xffbd68, 128, 15, 1.42);
      light.position.x = .45;
      group.add(light);
      camera.getWorldDirection(beamDir);
      group.position.copy(camera.position).addScaledVector(beamDir, 1.25);
      group.position.y -= .3;
      group.rotation.y = yaw + rand() * .7;
      scene.add(group);
      droppedMarkers.push({ group, light, position: group.position });
      markersLeft -= 1;
      setDropLights(markersLeft);
      showEvidenceEvent(`DROP LIGHT DEPLOYED — ${markersLeft} REMAIN`, 1800);
      if (instrumentsAudit) {
        mount.dataset.dropLights = String(markersLeft);
        mount.dataset.dropAggroOwner = "marker";
      }
    }

    function resize() {
      const width = mount.clientWidth;
      const height = mount.clientHeight;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      const pixelRatio = renderer.getPixelRatio();
      const scale = width < 800 ? .68 : .78;
      const targetWidth = Math.max(2, Math.floor(width * pixelRatio * scale));
      const targetHeight = Math.max(2, Math.floor(height * pixelRatio * scale));
      target.setSize(targetWidth, targetHeight);
      postMaterial.uniforms.resolution.value.set(targetWidth, targetHeight);
    }

    function onMouseMove(event: MouseEvent) {
      if (document.pointerLockElement !== renderer.domElement) return;
      yaw -= event.movementX * .00165;
      pitch -= event.movementY * .00155;
      pitch = THREE.MathUtils.clamp(pitch, -1.43, 1.43);
    }
    function requestInputLock() {
      if (document.pointerLockElement === renderer.domElement) return;
      try {
        const request = renderer.domElement.requestPointerLock();
        if (request && typeof request.catch === "function") {
          void request.catch(() => {
            setLocked(false);
            setPauseState(true);
          });
        } else {
          // Older browsers return void even when pointer lock succeeds. Keyboard
          // swimming remains active, so do not leave the dive behind a false pause.
          setLocked(true);
        }
      } catch {
        // Pointer lock is optional for WASD and arrow-key look controls.
        setLocked(true);
      }
    }
    function setPauseState(nextPaused: boolean) {
      if (!sessionStarted || paused === nextPaused) return;
      paused = nextPaused;
      if (paused) {
        keys.clear();
        if (audioContext?.state === "running") void audioContext.suspend();
      } else {
        last = performance.now();
        if (audioContext?.state === "suspended") void audioContext.resume();
      }
    }
    function triggerJump() {
      if (!sessionStarted || !onBoat || descentActive) return;
      camera.getWorldDirection(beamDir);
      const localZ = camera.position.z - BOAT_Z;
      const atBoatEnd = Math.abs(localZ) > 2.35;
      const facingOut = beamDir.z * Math.sign(localZ || -1) > .34;
      if (!atBoatEnd || !facingOut) {
        showEvidenceEvent("DIVE FROM THE BOW OR STERN", 1500);
        return;
      }
      ensureAudio();
      onBoat = false;
      descentActive = true;
      enteredWater = false;
      beamDir.y = 0;
      beamDir.normalize();
      velocity.copy(beamDir).multiplyScalar(2.9);
      velocity.y = 1.15;
      setDivePhase("entry");
    }
    function onKeyDown(event: KeyboardEvent) {
      if (["Space", "ShiftLeft", "ShiftRight", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.code)) {
        event.preventDefault();
      }
      keys.add(event.code);
      if (event.code === "Space" && !event.repeat && onBoat) triggerJump();
      if (event.code === "KeyL" && !event.repeat && (running || onBoat)) {
        mainLampOn = !mainLampOn;
        setLampOn(mainLampOn);
      }
      if (event.code === "KeyF" && !event.repeat && (running || onBoat)) {
        floodlightOn = !floodlightOn;
        floodRig.visible = floodlightOn;
        setFloodOn(floodlightOn);
        if (floodlightOn) {
          cameraIsHeld = false;
          cameraRig.visible = false;
          setCameraHeld(false);
          mapIsHeld = false;
          setMapHeld(false);
          camera.fov = 72;
          camera.updateProjectionMatrix();
        }
        playInstrumentClick(floodlightOn ? 1.12 : .72);
      }
      if (event.code === "KeyQ" && !event.repeat && (running || onBoat)) {
        cameraIsHeld = !cameraIsHeld;
        cameraRig.visible = cameraIsHeld;
        setCameraHeld(cameraIsHeld);
        if (cameraIsHeld) {
          floodlightOn = false;
          floodRig.visible = false;
          setFloodOn(false);
          mapIsHeld = false;
          setMapHeld(false);
        }
        camera.fov = cameraIsHeld ? 58 : 72;
        camera.updateProjectionMatrix();
        playInstrumentClick(cameraIsHeld ? 1.36 : .76);
      }
      if (event.code === "KeyM" && !event.repeat && (running || onBoat)) {
        mapIsHeld = !mapIsHeld;
        setMapHeld(mapIsHeld);
        if (mapIsHeld) {
          cameraIsHeld = false;
          cameraRig.visible = false;
          setCameraHeld(false);
          floodlightOn = false;
          floodRig.visible = false;
          setFloodOn(false);
          camera.fov = 72;
          camera.updateProjectionMatrix();
        }
        playInstrumentClick(.58);
      }
      if (event.code === "ArrowLeft" && !event.repeat) yaw += .2;
      if (event.code === "ArrowRight" && !event.repeat) yaw -= .2;
      if (event.code === "ArrowUp" && !event.repeat) pitch = Math.min(1.3, pitch + .13);
      if (event.code === "ArrowDown" && !event.repeat) pitch = Math.max(-1.3, pitch - .13);
      if (event.code === "KeyW" && !event.repeat && (running || descentActive)) velocity.addScaledVector(forward, .24);
      if (event.code === "KeyE" && !event.repeat) {
        if (returnAvailable) bankDive();
        else fireCamera();
      }
      if (event.code === "KeyR" && !event.repeat) dropMarker();
      if (event.code === "KeyG" && !event.repeat) sendSonarPing();
      if (event.code === "KeyX" && !event.repeat) takeEvidence();
      if (event.code === "KeyB" && !event.repeat) triggerAirBoost();
    }
    function onKeyUp(event: KeyboardEvent) { keys.delete(event.code); }
    function onLockChange() {
      const isLocked = document.pointerLockElement === renderer.domElement;
      setLocked(isLocked);
      setPauseState(!isLocked);
    }
    function onCanvasClick() {
      if (sessionStarted) {
        ensureAudio();
        requestInputLock();
      }
    }
    resumeRef.current = () => {
      ensureAudio();
      requestInputLock();
    };

    restartRef.current = () => {
      const restartNow = performance.now();
      last = restartNow;
      sessionStarted = true;
      paused = false;
      keys.clear();
      running = false;
      onBoat = true;
      descentActive = false;
      enteredWater = false;
      diveComplete = false;
      fatalTriggered = false;
      returnAvailable = false;

      camera.position.set(0, 2.18, BOAT_Z - 2.65);
      camera.rotation.set(0, 0, 0);
      camera.fov = 72;
      camera.updateProjectionMatrix();
      velocity.set(0, 0, 0);
      yaw = 0;
      pitch = -.2;

      airValue = 100;
      breathDebtValue = 0;
      forcedBreathUntil = 0;
      gaspMessageUntil = 0;
      lastBreathEvent = "";
      airGasped = false;
      heartSurgeUntil = 0;
      nextHeartbeat = 0;
      nextBreathAt = restartNow + 650;
      boostCooldownUntil = 0;

      mainLampOn = true;
      floodlightOn = false;
      mapIsHeld = false;
      cameraIsHeld = false;
      exposuresLeft = 6;
      markersLeft = 2;
      floodRig.visible = false;
      cameraRig.visible = false;

      carriedEvidence.length = 0;
      photographedEvidence.clear();
      evidenceRecords.forEach((evidence) => {
        evidence.taken = false;
        evidence.group.visible = true;
      });
      droppedMarkers.forEach((marker) => scene.remove(marker.group));
      droppedMarkers.length = 0;
      nextEvidenceUpdate = 0;
      evidenceEventUntil = 0;
      lastEvidenceEvent = "";
      sonarCooldownUntil = 0;
      sonarVisibleUntil = 0;
      landingSiltUntil = 0;
      wasGrounded = false;

      creature.position.set(104, -20, -44);
      creature.rotation.set(0, 0, 0);
      creature.visible = false;
      creatureMaterial.emissive.setHex(0x000000);
      creatureTarget.set(-4, -16, -24);
      lastKnownPosition.copy(camera.position);
      aggro = creatureAudit ? .9 : 0;
      (Object.keys(aggroInputs) as Array<keyof typeof aggroInputs>).forEach((source) => {
        aggroInputs[source] = 0;
        aggroTotals[source] = 0;
      });
      floodlightTotal = 0;
      droppedLampTotal = 0;
      creatureState = "Present";
      stateEnteredAt = restartNow;
      pendingEscalationAt = 0;
      commitBeganAt = 0;
      nextRoamTargetAt = 0;
      isHidden = false;
      wasHidden = false;
      concealmentFailure = "";
      shyRetreatUntil = 0;
      lastShyRetreatAt = Number.NEGATIVE_INFINITY;
      lastProximityRetreatAt = Number.NEGATIVE_INFINITY;
      creatureSighted = false;
      centralSightBeganAt = 0;
      lastConfirmedVisibleAt = Number.NEGATIVE_INFINITY;
      creatureWasConfirmedVisible = false;
      sightingGraceUntil = 0;
      silhouettePassScheduledAt = 0;
      silhouettePassStartedAt = 0;
      silhouettePassComplete = false;
      flashCuriosityUntil = 0;
      flashBlindValue = 0;
      flashPeakUntil = 0;
      diveStartedAt = Number.POSITIVE_INFINITY;
      nextPresentEventAt = Number.POSITIVE_INFINITY;
      nextCreatureCallAt = Number.POSITIVE_INFINITY;
      scatter.visible = false;
      bubbles.visible = false;
      sedimentMaterial.opacity = 0;

      setStarted(true);
      setLocked(true);
      setAir(100);
      setDepth(0);
      setMapPosition({ x: 50, y: 10 });
      setLampOn(true);
      setFloodOn(false);
      setMapHeld(false);
      setCameraHeld(false);
      setBreathHeld(false);
      setBreathEvent("");
      setFatalCause("");
      setFatalDetail("");
      setExposures(6);
      setDropLights(2);
      setDivePhase("onboat");
      setCarryLabels([]);
      setPhotoCount(0);
      setEvidencePrompt("");
      setEvidenceEvent("");
      setBankedValue(0);
      setPhotoPreviews([]);
      setReviewingPhotos(false);
      setPhotoReviewIndex(0);
      setSonarBearing(null);

      ensureAudio();
      if (audioContext?.state === "suspended") void audioContext.resume();
      requestInputLock();
    };

    startRef.current = () => {
      last = performance.now();
      sessionStarted = true;
      paused = false;
      ensureAudio();
      nextBreathAt = last + 650;
      if (directAudit) {
        if (returnAudit && carriedEvidence.length === 0) {
          const carried = evidenceRecords[0];
          carried.taken = true;
          carried.group.visible = false;
          carriedEvidence.push(carried);
          photographedEvidence.add(evidenceRecords[1].id);
          setCarryLabels([carried.label]);
          setPhotoCount(1);
        }
        running = true;
        diveStartedAt = last - 70000;
        setDivePhase("search");
        nextPresentEventAt = last + (soundAudit ? 5200 : 28000 + rand() * 42000);
      } else {
        running = false;
        onBoat = true;
        descentActive = false;
        enteredWater = false;
        camera.position.set(0, 2.18, BOAT_Z - 2.65);
        velocity.set(0, 0, 0);
        yaw = 0;
        pitch = -.2;
        setDivePhase("onboat");
        nextPresentEventAt = Number.POSITIVE_INFINITY;
      }
      nextCreatureCallAt = last + 9000;
      requestInputLock();
    };

    window.addEventListener("resize", resize);
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    document.addEventListener("pointerlockchange", onLockChange);
    renderer.domElement.addEventListener("click", onCanvasClick);
    resize();

    function animate(now: number) {
      frame = requestAnimationFrame(animate);
      const dt = Math.min((now - last) / 1000, .05);
      last = now;

      if (paused) {
        renderer.setRenderTarget(target);
        renderer.render(scene, camera);
        renderer.setRenderTarget(null);
        renderer.render(postScene, postCamera);
        return;
      }

      const waveTime = now / 1000;
      for (let index = 0; index < surfacePositions.count; index++) {
        const offset = index * 3;
        const x = surfaceBase[offset];
        const y = surfaceBase[offset + 1];
        surfacePositions.setZ(
          index,
          Math.sin(x * .18 + waveTime * 1.08) * .2
            + Math.sin(y * .24 - waveTime * .86) * .14
            + Math.sin((x + y) * .075 + waveTime * .51) * .085,
        );
      }
      surfacePositions.needsUpdate = true;
      if (frame % 5 === 0) surfaceGeometry.computeVertexNormals();
      waterTexture.offset.x = (waveTime * .008) % 1;
      waterTexture.offset.y = (-waveTime * .013) % 1;
      waterHighlightTexture.offset.x = (-waveTime * .011) % 1;
      waterHighlightTexture.offset.y = (waveTime * .017) % 1;
      skyMaterial.uniforms.time.value = waveTime;
      skyDome.position.copy(camera.position);

      if (descentActive) {
        if (enteredWater && keys.has("Space")) velocity.y += 2.8 * dt;
        if (enteredWater && (keys.has("ShiftLeft") || keys.has("ShiftRight"))) velocity.y -= 2.8 * dt;
        camera.position.addScaledVector(velocity, dt);
        velocity.y -= (enteredWater ? 1.1 : 4.6) * dt;
        velocity.x *= Math.exp(-dt * (enteredWater ? 1.7 : .18));
        velocity.z *= Math.exp(-dt * (enteredWater ? 1.7 : .18));
        if (!enteredWater && camera.position.y <= -.18) {
          enteredWater = true;
          scatter.visible = true;
          bubbles.visible = true;
          playWaterEntry();
          flashBlindValue = Math.max(flashBlindValue, .34);
          velocity.y = -2.35;
          mount.dataset.waterEntry = "complete";
        }
        mount.dataset.cameraPosition = camera.position.toArray().map((value) => value.toFixed(2)).join(",");
        if (enteredWater && camera.position.y <= -.72) {
          descentActive = false;
          running = true;
          diveStartedAt = now;
          setDivePhase("search");
          nextPresentEventAt = now + 60000 + rand() * 30000;
          nextCreatureCallAt = now + OPENING_SECLUSION_MS + 9000;
        }
      }

      if (onBoat && !descentActive) {
        forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
        right.set(Math.cos(yaw), 0, -Math.sin(yaw));
        move.set(0, 0, 0);
        if (keys.has("KeyW")) move.add(forward);
        if (keys.has("KeyS")) move.sub(forward);
        if (keys.has("KeyD")) move.add(right);
        if (keys.has("KeyA")) move.sub(right);
        if (move.lengthSq() > 0) move.normalize().multiplyScalar(1.45);
        velocity.lerp(move, 1 - Math.exp(-dt * 8));
        const previousX = camera.position.x;
        const previousZ = camera.position.z;
        camera.position.addScaledVector(velocity, dt);
        camera.position.x = THREE.MathUtils.clamp(camera.position.x, -1.82, 1.82);
        camera.position.z = THREE.MathUtils.clamp(camera.position.z, BOAT_Z - 3.12, BOAT_Z + 3.12);
        const cabinLocalZ = camera.position.z - BOAT_Z;
        if (Math.abs(camera.position.x) < 1.55 && cabinLocalZ > -.02 && cabinLocalZ < 2.4) {
          camera.position.x = previousX;
          camera.position.z = previousZ;
          velocity.multiplyScalar(.18);
        }
        camera.position.y = 2.18 + Math.sin(now * .0014) * .025;
      }

      const waterDepth = Math.max(0, -camera.position.y);
      waterColor.copy(shallowWater).lerp(thermoWater, THREE.MathUtils.smoothstep(waterDepth, 3.5, 12));
      waterColor.lerp(deepWater, THREE.MathUtils.smoothstep(waterDepth, 12, 34));
      const depth01 = THREE.MathUtils.clamp((-camera.position.y - 1) / 25, 0, 1);
      const surfaceBlend = THREE.MathUtils.smoothstep(camera.position.y, -.24, .28);
      skyMaterial.uniforms.visibility.value = surfaceBlend;
      scatter.visible = enteredWater && surfaceBlend < .9;
      bubbles.visible = enteredWater && surfaceBlend < .78;
      const underwaterFogDensity = THREE.MathUtils.lerp(.047, .083, depth01);
      atmosphereColor.copy(waterColor).lerp(stormWater, surfaceBlend);
      scene.background = atmosphereColor;
      (scene.fog as THREE.FogExp2).color.copy(atmosphereColor);
      (scene.fog as THREE.FogExp2).density = THREE.MathUtils.lerp(underwaterFogDensity, .072, surfaceBlend);
      hemi.intensity = THREE.MathUtils.lerp(THREE.MathUtils.lerp(.74, .22, depth01), 1.02, surfaceBlend);
      daylight.intensity = THREE.MathUtils.lerp(0, 1.72, surfaceBlend);
      const targetExposure = THREE.MathUtils.lerp(THREE.MathUtils.lerp(.92, .76, depth01), 1.04, surfaceBlend);
      renderer.toneMappingExposure = THREE.MathUtils.lerp(renderer.toneMappingExposure, targetExposure, 1 - Math.exp(-dt * 1.3));
      const surfaceVisibility = 1 - THREE.MathUtils.smoothstep(-camera.position.y, 2.2, 7.2);
      surfaceMaterial.opacity = THREE.MathUtils.lerp(.42 * surfaceVisibility, .96, surfaceBlend);
      surfaceMaterial.depthWrite = surfaceBlend > .22 || surfaceVisibility > .34;
      waterDetailMaterial.opacity = THREE.MathUtils.lerp(.075 * surfaceVisibility, .22, surfaceBlend);
      const shaftStrength = (1 - THREE.MathUtils.smoothstep(-camera.position.y, 1.8, 5.8)) * (1 - surfaceBlend);
      shaftMaterials.forEach((material, index) => {
        material.opacity = ([.055, .044, .026, .014][index] ?? .012) * shaftStrength;
      });

      let isHoldingBreath = false;
      if (running) {
        isHoldingBreath = (keys.has("KeyC") || auditHold) && now > forcedBreathUntil && airValue > 0;
        if (isHoldingBreath) {
          breathDebtValue = Math.min(1, breathDebtValue + dt * .108);
          airValue -= dt * .055;
        } else {
          airValue -= dt * (.15 + breathDebtValue * .46);
          breathDebtValue = Math.max(0, breathDebtValue - dt * .115);
        }

        if (isHoldingBreath && breathDebtValue >= .995) {
          playGasp();
          forcedBreathUntil = now + 2600;
          gaspMessageUntil = now + 1150;
          breathDebtValue = .92;
          airValue -= 1.4;
          isHoldingBreath = false;
        }

        airValue = Math.max(0, airValue);
        if (airValue <= 0 && !airGasped) {
          playGasp();
          airGasped = true;
          breathDebtValue = 1;
          running = false;
          fatalTriggered = true;
          setAir(0);
          setBreathHeld(false);
          setFatalCause("OUT OF AIR");
          setFatalDetail(`Your tank ran dry.${unbankedLossText()}`);
        }

        const eventText = now < gaspMessageUntil
          ? "INVOLUNTARY GASP"
          : now < forcedBreathUntil
            ? "RECOVERING — AIR LOSS"
            : "";
        if (eventText !== lastBreathEvent) {
          lastBreathEvent = eventText;
          setBreathEvent(eventText);
        }

        const fearHeartbeat = now < heartSurgeUntil;
        if ((breathDebtValue > .14 || fearHeartbeat) && now > nextHeartbeat) {
          playHeartbeat(fearHeartbeat ? 1 : breathDebtValue);
          nextHeartbeat = now + (fearHeartbeat ? 365 : THREE.MathUtils.lerp(1450, 430, breathDebtValue));
        }

        if (now > nextHudUpdate) {
          setAir(airValue);
          setDepth(Math.max(0, -camera.position.y));
          setMapPosition({
            x: THREE.MathUtils.clamp(((camera.position.x + WORLD_LIMIT) / (WORLD_LIMIT * 2)) * 100, 2, 98),
            y: THREE.MathUtils.clamp(((WORLD_LIMIT - camera.position.z) / (WORLD_LIMIT * 2)) * 100, 2, 98),
          });
          setBreathHeld(isHoldingBreath);
          nextHudUpdate = now + 140;
        }
      }

      if ((running || descentActive) && !isHoldingBreath && now > nextBreathAt) {
        playBreath(breathDebtValue);
        nextBreathAt = now + THREE.MathUtils.lerp(4100, 1150, breathDebtValue);
      }

      if (audioContext && waterFilter && waterBus) {
        const waterNow = audioContext.currentTime;
        waterFilter.frequency.setTargetAtTime(THREE.MathUtils.lerp(720, 105, depth01), waterNow, .8);
        waterFilter.Q.setTargetAtTime(THREE.MathUtils.lerp(.8, 3.6, depth01), waterNow, .9);
        const timeToPresentEvent = nextPresentEventAt - now;
        const preEventSilence = running
          && creatureState === "Present"
          && timeToPresentEvent > 0
          && timeToPresentEvent <= 3000;
        const waterLevel = preEventSilence ? .0001 : THREE.MathUtils.lerp(.16, .26, depth01);
        waterBus.gain.setTargetAtTime(waterLevel, waterNow, preEventSilence ? .18 : .65);
        if (soundAudit) mount.dataset.waterBed = preEventSilence ? "silent" : "active";

        if (running && creatureState === "Present" && nextPresentEventAt > 0 && now >= nextPresentEventAt) {
          playCreatureCall("curious", callTierForDistance(creature.position.distanceTo(camera.position)));
          nextPresentEventAt = now + (soundAudit ? 14000 : 42000 + rand() * 52000);
        }
        if (running && creatureState !== "Present" && now > nextCreatureCallAt) {
          playCreatureCall(
            "hunting",
            callTierForDistance(creature.position.distanceTo(camera.position)),
          );
          nextCreatureCallAt = now + (creatureState === "Investigating" ? 8500 + rand() * 4800 : 4200 + rand() * 2800);
        }
      }
      postMaterial.uniforms.breathDebt.value = breathDebtValue;
      if (now >= flashPeakUntil) flashBlindValue = Math.max(0, flashBlindValue - dt * .46);
      postMaterial.uniforms.flashBlind.value = flashBlindValue;
      flashLight.intensity = now < flashPeakUntil ? 520 : 0;
      if (sonarVisibleUntil > 0 && now >= sonarVisibleUntil) {
        sonarVisibleUntil = 0;
        setSonarBearing(null);
      }
      if (instrumentsAudit && flashBlindValue > 0 && now >= flashPeakUntil) {
        mount.dataset.flashBlind = flashBlindValue > .36 ? "afterimage" : "clearing";
      }

      const submergedSway = running ? 1 : 0;
      camera.rotation.set(
        pitch + Math.sin(now * .00043) * .008 * submergedSway,
        yaw + Math.sin(now * .00031) * .006 * submergedSway,
        Math.sin(now * .00037) * .011 * submergedSway,
      );
      const floorY = terrainHeight(camera.position.x, camera.position.z);
      const grounded = camera.position.y <= floorY + 1.85;

      if (running) {
        camera.getWorldDirection(forward);
        forward.y = 0;
        forward.normalize();
        right.crossVectors(forward, WORLD_UP).normalize();
        move.set(0, 0, 0);
        if (keys.has("KeyW")) move.add(forward);
        if (keys.has("KeyS")) move.sub(forward);
        if (keys.has("KeyD")) move.add(right);
        if (keys.has("KeyA")) move.sub(right);
        const rising = keys.has("Space");
        const descending = keys.has("ShiftLeft") || keys.has("ShiftRight");
        if (rising) move.y += 1;
        if (descending) move.y -= 1;
        if (move.lengthSq() > 0) move.normalize();

        const speed = grounded && move.y <= 0 ? 1.7 : 2.55;
        const swimResponse = now < boostCooldownUntil ? .72 : 3.2;
        velocity.lerp(move.multiplyScalar(speed), 1 - Math.exp(-dt * swimResponse));
        const verticalInput = rising || descending;
        const surfaceBobHeight = .19 + Math.sin(now * .00155) * .065 + Math.sin(now * .00067) * .035;
        const atWaterline = camera.position.y > -.46;
        if (!verticalInput && atWaterline && now >= boostCooldownUntil) {
          velocity.y = THREE.MathUtils.lerp(
            velocity.y,
            (surfaceBobHeight - camera.position.y) * 2.35,
            1 - Math.exp(-dt * 2.8),
          );
        } else if (!verticalInput && !grounded && now >= boostCooldownUntil) {
          velocity.y = THREE.MathUtils.lerp(velocity.y, -.44, 1 - Math.exp(-dt * 1.35));
        }
        camera.position.addScaledVector(velocity, dt);
        keepInsideLake(camera.position, 108);
        const nextFloor = terrainHeight(camera.position.x, camera.position.z);
        if (camera.position.y < nextFloor + 1.62) {
          camera.position.y = nextFloor + 1.62;
          velocity.y = Math.max(0, velocity.y);
        }
        camera.position.y = Math.min(surfaceBobHeight + (rising ? .18 : .08), camera.position.y);
        mount.dataset.cameraPosition = camera.position.toArray().map((value) => value.toFixed(2)).join(",");
      } else if (!descentActive) {
        velocity.multiplyScalar(.92);
      }
      if (grounded && !wasGrounded && running) landingSiltUntil = now + 2200;
      wasGrounded = grounded;

      if (running && now > nextEvidenceUpdate) {
        const sample = evidenceInView(3.25, .58);
        const boatDistance = Math.hypot(camera.position.x, camera.position.z - BOAT_Z);
        returnAvailable = boatDistance < 4.6 && camera.position.y > -1.45;
        const prompt = returnAvailable
          ? "E CLIMB ABOARD — END DIVE"
          : sample ? `X TAKE — ${sample.label} · VALUE ${sample.value}` : "";
        setEvidencePrompt(prompt);
        if (evidenceAudit || nestAudit) mount.dataset.evidenceTarget = sample?.id ?? "none";
        nextEvidenceUpdate = now + 180;
      }
      if (lastEvidenceEvent && now > evidenceEventUntil) {
        lastEvidenceEvent = "";
        setEvidenceEvent("");
      }

      if (running) {
      coverDirection.subVectors(camera.position, creature.position);
      const creatureDistance = coverDirection.length();
      cameraToCreature.copy(coverDirection).negate().normalize();
      const openingSeclusionActive = !creatureAudit && now - diveStartedAt < OPENING_SECLUSION_MS;
      creature.visible = !openingSeclusionActive;
      if (creatureAudit) {
        mount.dataset.creatureState = creatureState;
        mount.dataset.creatureDistance = creatureDistance.toFixed(1);
        mount.dataset.creatureAggro = aggro.toFixed(2);
        const bearing = Math.atan2(
          forward.z * cameraToCreature.x - forward.x * cameraToCreature.z,
          forward.x * cameraToCreature.x + forward.z * cameraToCreature.z,
        );
        mount.dataset.creatureBearing = THREE.MathUtils.radToDeg(bearing).toFixed(0);
      }
      const silhouettePassing = silhouettePassStartedAt > 0 && now - silhouettePassStartedAt < 7600;
      isHidden = !floodlightOn && velocity.length() < .13 && (!mainLampOn || creatureDistance > 24);
      head.getWorldPosition(creatureHeadWorld);
      projectedCreature.copy(creatureHeadWorld).project(camera);
      contactDirection.subVectors(creatureHeadWorld, camera.position);
      const creatureSightDistance = contactDirection.length();
      contactDirection.normalize();
      sightRay.set(camera.position, contactDirection);
      sightRay.far = Math.max(0, creatureSightDistance - .7);
      const creatureOccluded = sightRay.intersectObjects(coverMeshes, false).length > 0;
      const centralSightEligible = !openingSeclusionActive
        && creatureSightDistance < (silhouettePassing ? 34 : creatureState === "Investigating" ? 29 : 18)
        && Math.abs(projectedCreature.x) < .19
        && Math.abs(projectedCreature.y) < .21
        && projectedCreature.z > -1 && projectedCreature.z < 1
        && !creatureOccluded
        && (silhouettePassing || mainLampOn || floodlightOn);
      if (centralSightEligible) {
        if (centralSightBeganAt === 0) centralSightBeganAt = now;
      } else {
        centralSightBeganAt = 0;
      }
      const creatureInSight = centralSightEligible && now - centralSightBeganAt >= 480;
      if (creatureInSight) {
        const suddenReentry = !creatureWasConfirmedVisible && now - lastConfirmedVisibleAt > 1800;
        if (!creatureSighted) {
          creatureSighted = true;
          sightingGraceUntil = now + 15000;
          playGasp();
          playFirstSightingSting();
          breathDebtValue = Math.max(breathDebtValue, .34);
          heartSurgeUntil = now + 6800;
          nextBreathAt = now + 700;
        } else if (suddenReentry) {
          heartSurgeUntil = Math.max(heartSurgeUntil, now + 4200);
        }
        if (!creatureWasConfirmedVisible && creatureState !== "Committed" && now - lastShyRetreatAt > 3500) {
          lastShyRetreatAt = now;
          scheduleShyRetreat(now, 13500, 42, floodlightOn ? "seen-retreat-flood" : "seen-retreat");
          if (mainLampOn && !floodlightOn) aggro = Math.max(0, aggro - .14);
        }
        lastConfirmedVisibleAt = now;
      }
      creatureWasConfirmedVisible = creatureInSight;
      if (soundAudit || creatureAudit) {
        mount.dataset.creatureSighted = String(creatureSighted);
        mount.dataset.sightingFocus = centralSightEligible ? (creatureInSight ? "confirmed" : "dwelling") : "outside";
      }
      if (creatureAudit) mount.dataset.creatureHidden = String(isHidden);
      if (isHidden) {
        wasHidden = true;
      } else if (wasHidden) {
        if (floodlightOn) concealmentFailure = "Raising the floodlight exposed you.";
        else if (mainLampOn) concealmentFailure = "Turning the lamp on exposed you.";
        else if (velocity.length() >= .12) concealmentFailure = "Movement exposed you.";
      }

      const creatureCloseEnoughToNotice = creatureDistance < 52;
      const diverLampSignal = 0;
      const floodlightSignal = creatureCloseEnoughToNotice && floodlightOn
        ? dt * (creatureInSight ? .032 : .016)
        : 0;
      const droppedLampSignal = creatureDistance < 34 && droppedMarkers.length > 0 ? dt * .006 : 0;
      aggroInputs.mainLamp = droppedLampSignal;
      aggroInputs.floodLight = floodlightSignal;
      aggroInputs.disturbingSediment = creatureDistance < 38 && grounded && velocity.length() > .38 ? dt * .012 : 0;
      const signal = aggroInputs.mainLamp
        + aggroInputs.floodLight
        + aggroInputs.cameraFlash
        + aggroInputs.disturbingSediment
        + aggroInputs.nearNestTheft
        + aggroInputs.sonar;
      if (!openingSeclusionActive
        && creatureDistance < 18
        && (creatureState !== "Committed" || now - commitBeganAt < 24000)
        && now - lastProximityRetreatAt > 1800) {
        lastProximityRetreatAt = now;
        scheduleShyRetreat(now, 10000, 48, "proximity-retreat");
        if (creatureState !== "Committed") aggro = Math.max(0, aggro - .08);
      }

      const graceActive = now - diveStartedAt < OPENING_SECLUSION_MS;
      const closeLampBlocksDecay = creatureDistance < 24 && (mainLampOn || floodlightOn);
      const decay = signal === 0 && !closeLampBlocksDecay ? dt * (isHidden ? .05 : .018) : 0;
      aggro = THREE.MathUtils.clamp(
        aggro + signal - decay,
        0,
        graceActive ? .69 : 1,
      );
      // The lake eventually answers even a careful diver, but never during the
      // protected opening minute. This begins stalking, not a lethal chase.
      if (!graceActive && creatureState === "Present" && now - diveStartedAt > 82000) {
        aggro = Math.max(aggro, .73);
      }
      floodlightTotal += floodlightSignal;
      droppedLampTotal += droppedLampSignal;
      (Object.keys(aggroInputs) as Array<keyof typeof aggroInputs>).forEach((source) => {
        aggroTotals[source] += aggroInputs[source];
      });
      if (droppedLampSignal > 0 && diverLampSignal === 0 && floodlightSignal === 0 && aggroInputs.cameraFlash === 0) {
        lastKnownPosition.copy(droppedMarkers[droppedMarkers.length - 1].position);
        if (instrumentsAudit) mount.dataset.aggroTarget = "dropped-light";
      } else if (signal > 0 && !isHidden) {
        lastKnownPosition.copy(camera.position);
        if (instrumentsAudit) mount.dataset.aggroTarget = "diver";
      }

      const threshold = creatureState === "Present" ? .72 : .94;
      const commitAllowed = creatureSighted
        && silhouettePassComplete
        && now > sightingGraceUntil
        && now - stateEnteredAt > 20000;
      if (!graceActive && creatureState !== "Committed" && aggro >= threshold && (creatureState === "Present" || commitAllowed)) {
        if (pendingEscalationAt === 0) pendingEscalationAt = now;
        if (now - pendingEscalationAt >= 4000) {
          creatureState = creatureState === "Present" ? "Investigating" : "Committed";
          stateEnteredAt = now;
          pendingEscalationAt = 0;
          if (creatureState === "Investigating") {
            playCreatureClip("aggro-engaged", callTierForDistance(creatureDistance), 1.05);
            if (!silhouettePassComplete) silhouettePassScheduledAt = now + 4200;
            nextCreatureCallAt = now + 10500;
          } else {
            playCreatureCall("hunting", callTierForDistance(creatureDistance));
            nextCreatureCallAt = now + 6500;
            commitBeganAt = now;
          }
        }
      } else if (creatureState !== "Committed") {
        pendingEscalationAt = 0;
      }

      if (creatureState === "Committed" && aggro < .48 && now - stateEnteredAt > 9000) {
        creatureState = "Investigating";
        stateEnteredAt = now;
        playCreatureClip("aggro-engaged", callTierForDistance(creatureDistance), 1.05);
        nextCreatureCallAt = now + 8500;
      } else if (creatureState === "Investigating" && aggro < .18 && now - stateEnteredAt > 16000 && silhouettePassComplete) {
        creatureState = "Present";
        stateEnteredAt = now;
      }

      if (creatureState === "Investigating" && silhouettePassScheduledAt > 0 && silhouettePassStartedAt === 0 && now >= silhouettePassScheduledAt) {
        camera.getWorldDirection(creatureForwardTarget);
        creatureForwardTarget.y = 0;
        creatureForwardTarget.normalize();
        right.crossVectors(creatureForwardTarget, WORLD_UP).normalize();
        passStart.copy(camera.position).addScaledVector(creatureForwardTarget, 17).addScaledVector(right, 15);
        passEnd.copy(camera.position).addScaledVector(creatureForwardTarget, 17).addScaledVector(right, -15);
        passStart.y = Math.max(terrainHeight(passStart.x, passStart.z) + 4.2, camera.position.y - .8);
        passEnd.y = passStart.y + 1.2;
        keepCreaturePointClear(passStart);
        keepCreaturePointClear(passEnd);
        creature.position.copy(passStart);
        silhouettePassStartedAt = now;
      }
      const activeSilhouettePass = silhouettePassStartedAt > 0 && now - silhouettePassStartedAt < 7600;
      let creatureSpeed = .98;
      let desiredDistance = 0;
      if (activeSilhouettePass) {
        const passT = THREE.MathUtils.smoothstep(now - silhouettePassStartedAt, 0, 7600);
        silhouettePoint.lerpVectors(passStart, passEnd, passT);
        moveCreatureSafely(silhouettePoint, 7.8, dt);
        orientCreatureAlongTravel(dt);
        creatureMaterial.emissive.setHex(0x060a06);
      } else if (silhouettePassStartedAt > 0 && !silhouettePassComplete) {
        silhouettePassComplete = true;
        creatureMaterial.emissive.setHex(0x000000);
        nextRoamTargetAt = 0;
      }
      if (!activeSilhouettePass && openingSeclusionActive) {
        if (now > nextRoamTargetAt || creatureDistance < 96 || creature.position.distanceTo(creatureTarget) < 5) {
          creatureRetreatDirection.subVectors(creature.position, camera.position);
          creatureRetreatDirection.y = 0;
          if (creatureRetreatDirection.lengthSq() < .01) creatureRetreatDirection.set(1, 0, 0);
          creatureRetreatDirection.normalize();
          creatureTarget.copy(camera.position).addScaledVector(creatureRetreatDirection, 106);
          keepInsideLake(creatureTarget, 104);
          creatureTarget.y = -11 - rand() * 8;
          keepCreaturePointClear(creatureTarget);
          nextRoamTargetAt = now + 7000 + rand() * 5000;
        }
        creatureSpeed = .98;
      } else if (!activeSilhouettePass && now < shyRetreatUntil) {
        creatureTarget.copy(shyRetreatTarget);
        creatureSpeed = creatureAudit ? 12 : 5.4;
      } else if (!activeSilhouettePass && creatureState === "Present") {
        if (now > nextRoamTargetAt || creature.position.distanceTo(creatureTarget) < 4) {
          if (creatureAudit) {
            creatureTarget.set(0, -17, -18);
          } else if (now < flashCuriosityUntil) {
            creatureTarget.copy(lastKnownPosition);
          } else {
            creatureTarget.set(
              THREE.MathUtils.clamp(creature.position.x + (rand() - .5) * 42, -122, 122),
              -11 - rand() * 8,
              THREE.MathUtils.clamp(creature.position.z + (rand() - .5) * 42, -122, 122),
            );
          }
          nextRoamTargetAt = now + 9000 + rand() * 9000;
        }
        creatureSpeed = creatureAudit ? 16 : .98;
      } else if (!activeSilhouettePass && creatureState === "Investigating") {
        camera.getWorldDirection(creatureForwardTarget);
        creatureForwardTarget.y = 0;
        creatureForwardTarget.normalize();
        right.crossVectors(creatureForwardTarget, WORLD_UP).normalize();
        const orbitPhase = (now - stateEnteredAt) * .00017;
        const orbitRadius = 19 + Math.sin(now * .00031) * 2.6;
        creatureTarget.copy(lastKnownPosition)
          .addScaledVector(creatureForwardTarget, Math.cos(orbitPhase) * orbitRadius)
          .addScaledVector(right, Math.sin(orbitPhase) * orbitRadius);
        creatureTarget.y = camera.position.y + Math.sin(orbitPhase * 1.7) * 2.4;
        desiredDistance = 0;
        creatureSpeed = creatureAudit ? 12 : 2.58;
      } else if (!activeSilhouettePass && creatureState === "Committed") {
        if (!isHidden) lastKnownPosition.copy(camera.position);
        camera.getWorldDirection(creatureForwardTarget);
        creatureForwardTarget.y = 0;
        creatureForwardTarget.normalize();
        right.crossVectors(creatureForwardTarget, WORLD_UP).normalize();
        const committedPhase = (now - stateEnteredAt) * .00023;
        const closeProgress = THREE.MathUtils.clamp((now - commitBeganAt) / 42000, 0, 1);
        const committedRadius = THREE.MathUtils.lerp(16, 2.2, closeProgress);
        creatureTarget.copy(lastKnownPosition)
          .addScaledVector(creatureForwardTarget, Math.cos(committedPhase) * committedRadius)
          .addScaledVector(right, Math.sin(committedPhase) * committedRadius);
        creatureTarget.y = camera.position.y + Math.sin(committedPhase * 1.4) * 1.7;
        creatureSpeed = creatureAudit ? 8.5 : 3.33;
      }

      const travelDistance = creature.position.distanceTo(creatureTarget);
      if (!activeSilhouettePass && travelDistance > desiredDistance + .2) {
        moveCreatureSafely(creatureTarget, creatureSpeed, dt);
        const creatureFloor = terrainHeight(creature.position.x, creature.position.z) + 2.1;
        creature.position.y = THREE.MathUtils.clamp(creature.position.y, creatureFloor, -2.5);
        orientCreatureAlongTravel(dt);
      }
      const physicalClearance = creatureState === "Committed" && now - commitBeganAt > 26000 ? 3.2 : 10;
      const finalCreatureDistance = creature.position.distanceTo(camera.position);
      if (finalCreatureDistance < physicalClearance) {
        creatureRetreatDirection.subVectors(creature.position, camera.position);
        if (creatureRetreatDirection.lengthSq() < .01) creatureRetreatDirection.set(1, .05, 0);
        creatureRetreatDirection.normalize();
        creature.position.addScaledVector(creatureRetreatDirection, physicalClearance - finalCreatureDistance + .12);
        keepCreaturePointClear(creature.position, 4.8);
      }
      creatureRig.update(now / 1000);

      if (creatureState === "Committed" && creature.position.distanceTo(camera.position) < 3.4 && !isHidden && running && !fatalTriggered) {
        let dominantSource: keyof typeof aggroTotals = "mainLamp";
        (Object.keys(aggroTotals) as Array<keyof typeof aggroTotals>).forEach((source) => {
          if (aggroTotals[source] > aggroTotals[dominantSource]) dominantSource = source;
        });
        const deathReasons: Record<keyof typeof aggroTotals, string> = {
          mainLamp: droppedLampTotal > 0 ? "A dropped lamp kept its attention nearby." : "You stayed visible when it was close.",
          floodLight: floodlightTotal > 0 ? "The floodlight kept its attention on you." : "You stayed visible when it was close.",
          cameraFlash: "Repeated camera flashes led it back to you.",
          disturbingSediment: "You churned the lakebed.",
          nearNestTheft: "You took something too close to its nest.",
          sonar: "Repeated sonar pulses gave your position away.",
        };
        playCreatureClip("attack", "close", 1.15);
        playAttackImpact();
        running = false;
        fatalTriggered = true;
        setFatalCause("TAKEN");
        setFatalDetail(`It struck from the murk. ${deathReasons[dominantSource]}${concealmentFailure ? ` ${concealmentFailure}` : ""}${unbankedLossText()}`);
      }

      aggroInputs.cameraFlash = 0;
      aggroInputs.nearNestTheft = 0;
      aggroInputs.sonar = 0;
      sedimentMaterial.opacity = THREE.MathUtils.lerp(
        sedimentMaterial.opacity,
        now < landingSiltUntil ? .72 : grounded && velocity.length() > .38 ? .4 : 0,
        1 - Math.exp(-dt * 3.5),
      );
      sediment.rotation.y += dt * (now < landingSiltUntil ? .34 : .07);
      }

      camera.getWorldDirection(beamDir);
      if (audioContext) {
        const listener = audioContext.listener;
        const audioNow = audioContext.currentTime;
        listener.positionX.setTargetAtTime(camera.position.x, audioNow, .02);
        listener.positionY.setTargetAtTime(camera.position.y, audioNow, .02);
        listener.positionZ.setTargetAtTime(camera.position.z, audioNow, .02);
        listener.forwardX.setTargetAtTime(beamDir.x, audioNow, .02);
        listener.forwardY.setTargetAtTime(beamDir.y, audioNow, .02);
        listener.forwardZ.setTargetAtTime(beamDir.z, audioNow, .02);
        listener.upX.setTargetAtTime(0, audioNow, .02);
        listener.upY.setTargetAtTime(1, audioNow, .02);
        listener.upZ.setTargetAtTime(0, audioNow, .02);
      }
      diverLight.position.copy(camera.position);
      pilotLight.position.copy(camera.position);
      lightTarget.position.copy(camera.position).addScaledVector(beamDir, 4);
      const gearActive = running || onBoat;
      diverLight.intensity = gearActive && mainLampOn ? 190 : 0;
      pilotLight.intensity = gearActive && !mainLampOn ? 26 : 0;
      beamMaterial.opacity = gearActive && mainLampOn ? .072 : 0;
      coreMaterial.opacity = gearActive ? (mainLampOn ? .065 : .018) : 0;
      right.crossVectors(beamDir, WORLD_UP).normalize();
      floodLight.position.copy(camera.position).addScaledVector(right, .42).addScaledVector(WORLD_UP, -.24);
      floodTarget.position.copy(camera.position).addScaledVector(beamDir, 24);
      floodLight.intensity = gearActive && floodlightOn ? 1250 : 0;
      floodBeamMaterial.opacity = gearActive && floodlightOn ? .17 : 0;
      floodRig.position.y = -.43 + Math.sin(now * .0017) * .012;
      cameraRig.position.y = -.5 + Math.sin(now * .00145) * .01;

      const bubbleAttribute = bubbleGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < bubbleCount; i++) {
        let bubbleY = bubbleAttribute.getY(i) + dt * (.42 + (i % 5) * .055);
        if (bubbleY > 3.1) {
          if (isHoldingBreath) {
            bubbleY = 3.1;
          } else {
            bubbleY = -1.65 - rand() * .5;
            bubbleAttribute.setX(i, (rand() - .5) * 1.6);
            bubbleAttribute.setZ(i, -1.2 - rand() * 2.8);
          }
        }
        bubbleAttribute.setY(i, bubbleY);
      }
      bubbleAttribute.needsUpdate = true;
      const scatterAttribute = scatterGeo.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < scatterCount; i++) {
        let particleY = scatterAttribute.getY(i) - velocity.y * dt + dt * .012;
        if (particleY > 7) particleY = -7;
        if (particleY < -7) particleY = 7;
        scatterAttribute.setY(i, particleY);
      }
      scatterAttribute.needsUpdate = true;
      droppedMarkers.forEach((marker, index) => {
        const markerFloor = terrainHeight(marker.position.x, marker.position.z) + .42;
        marker.position.y = Math.max(markerFloor, marker.position.y - dt * .92);
        marker.group.rotation.z += dt * (.38 + index * .08);
        marker.light.intensity = 112 + Math.sin(now * .004 + index) * 18;
      });
      scatter.rotation.set(0, 0, 0);
      scatter.position.set(0, 0, 0);
      shafts.rotation.z = Math.sin(now * .00009) * .007;
      driftingDeadheads.forEach((deadhead, index) => {
        const phase = deadhead.userData.phase as number;
        const drift = deadhead.userData.drift as number;
        deadhead.position.x = (deadhead.userData.baseX as number) + Math.sin(now * .00006 + phase) * (1.7 + index * .16);
        deadhead.position.z = (deadhead.userData.baseZ as number) + Math.cos(now * .000045 + phase) * 1.35;
        deadhead.rotation.y += dt * drift;
        deadhead.rotation.z = Math.sin(now * .00018 + phase) * .08;
      });
      if (lakeAudit === "logs" && driftingDeadheads[0]) {
        mount.dataset.deadheadPosition = driftingDeadheads[0].position.toArray().map((value) => value.toFixed(2)).join(",");
      }

      postMaterial.uniforms.time.value = now / 1000;
      renderer.setRenderTarget(target);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
      renderer.render(postScene, postCamera);
    }
    frame = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", resize);
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("pointerlockchange", onLockChange);
      renderer.domElement.removeEventListener("click", onCanvasClick);
      renderer.dispose();
      target.dispose();
      floorGeo.dispose();
      lakebedTexture.dispose();
      surfaceGeometry.dispose();
      surfaceMaterial.dispose();
      waterTexture.dispose();
      waterHighlightTexture.dispose();
      skyGeometry.dispose();
      skyMaterial.dispose();
      roadStrips.forEach((road) => road.geometry.dispose());
      roadTexture.dispose();
      roadMaterial.dispose();
      bubbleGeo.dispose();
      scatterGeo.dispose();
      sedimentGeo.dispose();
      markerBodyGeometry.dispose();
      markerGlowGeometry.dispose();
      markerBodyMaterial.dispose();
      markerGlowMaterial.dispose();
      pebbleGeometry.dispose();
      pebbleMaterial.dispose();
      shellGeometry.dispose();
      shellMaterial.dispose();
      waterDetailMaterial.dispose();
      moteTexture.dispose();
      postMaterial.dispose();
      if (audioContext) void audioContext.close();
      mount.removeChild(renderer.domElement);
    };
  }, []);

  const begin = useCallback(() => {
    setStarted(true);
    startRef.current();
  }, []);
  const restartDive = useCallback(() => {
    setLocked(true);
    restartRef.current();
  }, []);
  const goHome = useCallback(() => {
    const homeUrl = new URL(".", document.baseURI);
    homeUrl.search = "";
    homeUrl.hash = "";
    window.location.assign(homeUrl.toString());
  }, []);
  const resumeDive = useCallback(() => resumeRef.current(), []);

  return (
    <main className="game-shell" aria-label="MURK underwater survival game">
      <div ref={mountRef} className="game-shell" />
      <div className="helmet-shell" aria-hidden="true" />
      {started && !fatalCause && divePhase !== "complete" && (
        <div className="hud" aria-hidden="true">
          <div className="reticle" />
          {divePhase !== "onboat" && (
            <>
              <div className="vitals-panel">
                <div className="tank-gauge">
                  <span className="gauge-label">TANK</span>
                  <div className="gauge-track"><i style={{ height: `${air}%` }} /></div>
                  <span className="gauge-value">{Math.round(air * 2.1)} BAR</span>
                </div>
                <div className="depth-meter"><span>DEPTH</span><strong>{depth.toFixed(1)}</strong><small>METERS</small></div>
              </div>
              <div className="lamp-stack">
                <div className={`lamp-readout ${lampOn ? "is-on" : "is-off"}`}><span className="lamp-dot" /><span>L</span></div>
                <div className={`lamp-readout ${floodOn ? "is-on" : "is-off"}`}><span className="lamp-dot" /><span>F</span></div>
              </div>
              <div className="tool-pips">
                <div><kbd>R</kbd>{[0, 1].map((index) => <i key={index} className={index < dropLights ? "is-ready" : ""} />)}</div>
                <div><kbd>Q/E</kbd>{[0, 1, 2, 3, 4, 5].map((index) => <i key={index} className={index < exposures ? "is-ready" : ""} />)}</div>
              </div>
              {cameraHeld && (
                <div className="camera-viewfinder">
                  <i className="finder-corner corner-tl" /><i className="finder-corner corner-tr" />
                  <i className="finder-corner corner-bl" /><i className="finder-corner corner-br" />
                  <div className="finder-pips">{[0, 1, 2, 3, 4, 5].map((index) => <i key={index} className={index < exposures ? "is-ready" : ""} />)}</div>
                </div>
              )}
              {sonarBearing !== null && (
                <div className="sonar-indicator" style={{ "--bearing": `${sonarBearing}deg` } as CSSProperties}>
                  <i />
                </div>
              )}
            </>
          )}
          {divePhase === "onboat" && (
            <div className="jump-prompt">
              <strong><kbd>SPACE</kbd> DIVE</strong>
              <span>BOW OR STERN</span>
            </div>
          )}
          {locked && (
            <div className="quick-controls">
              <div><kbd>WASD</kbd><span>MOVE</span></div>
              <div><kbd>SPACE / SHIFT</kbd><span>RISE / DESCEND</span></div>
              <div><kbd>F / L</kbd><span>FLOOD / LAMP</span></div>
              <div><kbd>M</kbd><span>MAP</span></div>
              <div><kbd>Q / E</kbd><span>CAMERA / SHUTTER</span></div>
              <div><kbd>G</kbd><span>SONAR</span></div>
            </div>
          )}
          {mapHeld && (divePhase === "search" || divePhase === "onboat") && (
            <section className="field-map">
              <div className="map-heading"><span>GREENWAKE LAKE</span><b>DEPTH SURVEY</b></div>
              <div className="map-lake">
                <i className="map-contour contour-one" />
                <i className="map-contour contour-two" />
                <i className="map-contour contour-three" />
                <i className="map-contour contour-four" />
                <i className="map-contour contour-five" />
                <span className="contour-label label-05">5m</span><span className="contour-label label-12">12m</span>
                <span className="contour-label label-24">24m</span><span className="contour-label label-40">40m</span>
                <span className="map-card point-boat"><i className="thumb-boat" /><b>ENTRY</b></span>
                <span className="map-card point-forest"><i className="thumb-forest" /><b>FOREST</b></span>
                <span className="map-card point-road"><i className="thumb-road" /><b>ROAD</b></span>
                <span className="map-card point-pillars"><i className="thumb-pillars" /><b>SPIRES</b></span>
                <span className="map-card point-church"><i className="thumb-church" /><b>CHURCH</b></span>
                <span className="map-card point-drop"><i className="thumb-drop" /><b>DROP</b></span>
                <i className="player-position" style={{ left: `${mapPosition.x}%`, top: `${mapPosition.y}%` }} />
              </div>
            </section>
          )}
          {breathHeld && <div className="breath-held">HOLDING BREATH</div>}
          {breathEvent && <div className={`breath-event ${breathEvent.startsWith("INVOLUNTARY") ? "is-gasp" : ""}`}>{breathEvent}</div>}
          {evidencePrompt && <div className="evidence-prompt">{evidencePrompt}</div>}
          {evidenceEvent && <div className="evidence-event">{evidenceEvent}</div>}
        </div>
      )}
      {!started && (
        <section className="start-screen">
          <div className="start-current" aria-hidden="true">
            {Array.from({ length: 14 }, (_, index) => <i key={index} style={{ "--n": index } as CSSProperties} />)}
          </div>
          <div className="start-card">
            <h1 className="start-title">MURK</h1>
            <p className="start-copy"><strong>There’s something in Greenwake Lake.</strong></p>
            <button className="dive-button" onClick={begin}>JUMP IN</button>
          </div>
        </section>
      )}
      {fatalCause && (
        <section className="fatal-screen" aria-live="assertive">
          <p className="fatal-kicker">DIVE TERMINATED</p>
          <h2>{fatalCause}</h2>
          <span>{fatalDetail || "Your tank ran dry."}</span>
          <div className="screen-actions"><button onClick={restartDive}>RESTART</button><button onClick={goHome}>HOME</button></div>
        </section>
      )}
      {divePhase === "complete" && !fatalCause && (
        <section className="complete-screen" aria-live="polite">
          <p className="fatal-kicker">BACK ABOARD · DIVE CLOSED</p>
          <h2>EVIDENCE BANKED</h2>
          <strong>{bankedValue}</strong>
          <span>{carryLabels.length} PHYSICAL · {photoCount} EVIDENCE PHOTOS</span>
          <div className="screen-actions">
            {photoPreviews.length > 0 && <button onClick={() => { setPhotoReviewIndex(0); setReviewingPhotos(true); }}>REVIEW PHOTOS</button>}
            <button onClick={restartDive}>RESTART</button><button onClick={goHome}>HOME</button>
          </div>
        </section>
      )}
      {reviewingPhotos && photoPreviews.length > 0 && (
        <section className="photo-review" aria-label="Dive photographs">
          {/* Canvas-generated local dive photos are not network image assets. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={photoPreviews[photoReviewIndex]} alt={`Dive photograph ${photoReviewIndex + 1}`} />
          <span>{photoReviewIndex + 1} / {photoPreviews.length}</span>
          <div className="screen-actions">
            <button onClick={() => setPhotoReviewIndex((index) => Math.max(0, index - 1))} disabled={photoReviewIndex === 0}>PREVIOUS</button>
            <button onClick={() => setPhotoReviewIndex((index) => Math.min(photoPreviews.length - 1, index + 1))} disabled={photoReviewIndex === photoPreviews.length - 1}>NEXT</button>
            <button onClick={() => setReviewingPhotos(false)}>CLOSE</button>
          </div>
        </section>
      )}
      {started && !locked && !fatalCause && divePhase !== "complete" && (
        <div className="pause-note">
          <strong>PAUSED</strong>
          <div className="screen-actions"><button onClick={resumeDive}>CONTINUE</button><button onClick={restartDive}>RESTART</button><button onClick={goHome}>HOME</button></div>
        </div>
      )}
    </main>
  );
}
