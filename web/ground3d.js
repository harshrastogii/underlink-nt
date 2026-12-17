// "On the ground": a radio chain in 3D on real terrain (West MacDonnell Ranges, NT), at true scale.
// Terrain: SRTM elevation (AWS Terrain Tiles) with Sentinel-2 cloudless 2016 imagery (EOX, CC BY 4.0).
// The towers, links and settlements are illustrative; each hop was chosen in scripts/terrain3d.py to
// have real line of sight over this terrain (60% of the first Fresnel zone clear at 7 GHz, k = 4/3).
import * as THREE from "three";
import { OrbitControls } from "./vendor/three/addons/OrbitControls.js";
import { Sky } from "./vendor/three/addons/Sky.js";
import { mergeGeometries } from "./vendor/three/addons/BufferGeometryUtils.js";

const host = document.getElementById("g3d");
if (host) {
  const start = () => init().catch((e) => { console.error(e); host.querySelector(".g3d-loading").textContent = "The 3D view could not load in this browser."; });
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); start(); } }, { rootMargin: "400px" });
    io.observe(host);
  } else start();
}

async function init() {
  const base = "data/terrain3d/";
  const [meta, hbuf] = await Promise.all([fetch(base + "meta.json").then((r) => r.json()), fetch(base + "height.bin").then((r) => r.arrayBuffer())]);
  const [GX, GY] = meta.grid, WM = meta.width_m, DM = meta.depth_m, LO = meta.elev_min, HI = meta.elev_max;
  const raw = new Uint16Array(hbuf), H = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) H[i] = LO + (raw[i] / 65535) * (HI - LO);
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const small = window.matchMedia("(max-width: 720px)").matches;

  // ---- height lookups (real metres; scene y = elevation - LO) -------------------------------
  const gxOf = (x) => ((x + WM / 2) / WM) * (GX - 1), gyOf = (z) => ((z + DM / 2) / DM) * (GY - 1);
  function elevAt(x, z) {
    const fx = Math.min(GX - 1.001, Math.max(0, gxOf(x))), fy = Math.min(GY - 1.001, Math.max(0, gyOf(z)));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const a = H[y0 * GX + x0], b = H[y0 * GX + x0 + 1], c = H[(y0 + 1) * GX + x0], d = H[(y0 + 1) * GX + x0 + 1];
    return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
  }
  const yAt = (x, z) => elevAt(x, z) - LO;
  // the exact surface of the terrain mesh (PlaneGeometry splits each cell into triangles a-b-d and b-c-d)
  function meshY(x, z) {
    const fx = Math.min(GX - 1.0001, Math.max(0, gxOf(x))), fy = Math.min(GY - 1.0001, Math.max(0, gyOf(z)));
    const ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
    const a = H[iy * GX + ix], d = H[iy * GX + ix + 1], b = H[(iy + 1) * GX + ix], c = H[(iy + 1) * GX + ix + 1];
    const h = u + v <= 1 ? a + (d - a) * u + (b - a) * v : c + (b - c) * (1 - u) + (d - c) * (1 - v);
    return h - LO;
  }

  // ---- renderer, scene, camera -----------------------------------------------------------------
  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true, powerPreference: "high-performance" });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, small ? 1.5 : 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.5;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const stage = host.querySelector(".g3d-stage");
  stage.appendChild(renderer.domElement);
  renderer.domElement.setAttribute("role", "img");
  renderer.domElement.setAttribute("aria-label", "3D view of a radio chain from a fibre-connected site over three hilltop relays to a community, on real terrain in the West MacDonnell Ranges");

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(38, 1, 1, 400000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.dampingFactor = 0.08;
  controls.minDistance = 25; controls.maxDistance = 120000;
  controls.maxPolarAngle = Math.PI * 0.47;
  controls.screenSpacePanning = false;

  // sky, sun, environment light for metal
  const sky = new Sky(); sky.scale.setScalar(450000); scene.add(sky);
  const su = sky.material.uniforms;
  su.turbidity.value = 4.5; su.rayleigh.value = 1.2; su.mieCoefficient.value = 0.004; su.mieDirectionalG.value = 0.82;
  const sun = new THREE.Vector3();
  const sunLight = new THREE.DirectionalLight(0xfff1dc, 3.0);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(small ? 1024 : 2048, small ? 1024 : 2048);
  const sc = sunLight.shadow.camera; sc.left = -260; sc.right = 260; sc.top = 260; sc.bottom = -260; sc.near = 10; sc.far = 4000;
  sunLight.shadow.bias = -0.0004; sunLight.shadow.normalBias = 0.6;
  scene.add(sunLight, sunLight.target);
  const hemi = new THREE.HemisphereLight(0xcfe2ff, 0x8a5a3a, 0.55); scene.add(hemi);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene(); const envSky = new Sky(); envSky.scale.setScalar(1000); envScene.add(envSky);
  let envRT = null;
  scene.fog = new THREE.Fog(0xc9d6e3, 70000, 260000);

  function setSun(elevDeg, azDeg) {
    const phi = THREE.MathUtils.degToRad(90 - elevDeg), theta = THREE.MathUtils.degToRad(azDeg);
    sun.setFromSphericalCoords(1, phi, theta);
    su.sunPosition.value.copy(sun);
    envSky.material.uniforms.sunPosition.value.copy(sun);
    for (const k of ["turbidity", "rayleigh", "mieCoefficient", "mieDirectionalG"]) envSky.material.uniforms[k].value = su[k].value;
    if (envRT) envRT.dispose();
    envRT = pmrem.fromScene(envScene, 0.02); scene.environment = envRT.texture;
    const warm = elevDeg < 18;
    sunLight.color.set(warm ? 0xffc98f : 0xfff1dc); sunLight.intensity = warm ? 2.3 : 3.0;
    scene.fog.color.set(warm ? 0xe2c9b0 : 0xc9d6e3);
  }

  // ---- terrain ---------------------------------------------------------------------------------
  const tgeo = new THREE.PlaneGeometry(WM, DM, GX - 1, GY - 1);
  tgeo.rotateX(-Math.PI / 2);
  const pos = tgeo.attributes.position;
  for (let i = 0; i < pos.count; i++) pos.setY(i, H[i] - LO);
  tgeo.computeVertexNormals();
  const tex = await new THREE.TextureLoader().loadAsync(base + "imagery.jpg");
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  // fine ground detail near the camera (gravel, grass and rock speckle), fading out with distance,
  // because the 15 m imagery alone looks smooth at tower scale
  const detailTex = (() => {
    const N = 512, c = document.createElement("canvas"); c.width = c.height = N; const x = c.getContext("2d");
    const img = x.createImageData(N, N); let s = 3; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < N * N; i++) { const v = 150 + rnd() * 80; img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v; img.data[i * 4 + 3] = 255; }
    x.putImageData(img, 0, 0);
    for (let k = 0; k < 900; k++) { const r = 2 + rnd() * 10, cx = rnd() * N, cy = rnd() * N, v = Math.round(90 + rnd() * 140); x.fillStyle = `rgba(${v},${v},${v},${0.25 + rnd() * 0.35})`; x.beginPath(); x.ellipse(cx, cy, r, r * (0.5 + rnd() * 0.6), rnd() * 3, 0, 6.3); x.fill(); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; return t;
  })();
  const tmat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.97, metalness: 0, envMapIntensity: 0.15 });
  const addDetail = (mat) => { mat.onBeforeCompile = detailShader; return mat; };
  function detailShader(sh) {
    sh.uniforms.detail = { value: detailTex };
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vWPos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nuniform sampler2D detail;\nvarying vec3 vWPos;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        float dd = distance(vWPos, cameraPosition);
        float n = texture2D(detail, vWPos.xz / 7.0).r * 0.55 + texture2D(detail, vWPos.xz / 41.0).r * 0.45;
        float fade = 1.0 - smoothstep(400.0, 3200.0, dd);
        diffuseColor.rgb *= mix(1.0, 0.62 + 0.62 * n, fade);`);
  }
  addDetail(tmat);
  const skirtMat = new THREE.MeshStandardMaterial({ color: 0x7d5d43, roughness: 1, envMapIntensity: 0.1 });
  const terrain = new THREE.Mesh(tgeo, tmat);
  terrain.receiveShadow = true; scene.add(terrain);
  // the land carries on past the block to the horizon (the fog blends it into the sky)
  {
    let edge = Infinity; for (let i = 0; i < GX; i++) edge = Math.min(edge, H[i], H[(GY - 1) * GX + i]); for (let j = 0; j < GY; j++) edge = Math.min(edge, H[j * GX], H[j * GX + GX - 1]);
    const cv = document.createElement("canvas"); cv.width = cv.height = 1; const cx2 = cv.getContext("2d"); cx2.drawImage(tex.image, 0, 0, 1, 1);
    const [ar, ag, ab] = cx2.getImageData(0, 0, 1, 1).data;
    const avg = new THREE.Color().setRGB(Math.min(1, ar / 255 * 1.25), Math.min(1, ag / 255 * 1.25), Math.min(1, ab / 255 * 1.25), THREE.SRGBColorSpace);
    skirtMat.color.copy(avg).multiplyScalar(0.75);
    const pm = new THREE.MeshStandardMaterial({ color: avg, roughness: 1, envMapIntensity: 0.1 });
    pm.onBeforeCompile = (sh) => {
      sh.uniforms.detail = { value: detailTex };
      sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vWPos;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
      sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\nuniform sampler2D detail;\nvarying vec3 vWPos;")
        .replace("#include <map_fragment>", "#include <map_fragment>\nfloat bn = texture2D(detail, vWPos.xz / 9000.0).r * 0.6 + texture2D(detail, vWPos.xz / 2300.0).r * 0.4;\ndiffuseColor.rgb *= 0.55 + 0.8 * bn;");
    };
    const plain = new THREE.Mesh(new THREE.PlaneGeometry(600000, 600000).rotateX(-Math.PI / 2), pm);
    plain.position.y = -60; plain.receiveShadow = true; scene.add(plain);   // below the lowest valley floor
  }
  // skirts: the cut edges of the block, in layered earth
  {
    const edge = (pts) => {
      const g = new THREE.BufferGeometry(), v = [], idx = [];
      pts.forEach(([x, z], i) => { v.push(x, yAt(x, z), z, x, -220, z); if (i) { const a = (i - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } });
      g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3)); g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, skirtMat); m.material.side = THREE.DoubleSide; scene.add(m);
    };
    const n = 220, xs = [...Array(n + 1)].map((_, i) => -WM / 2 + (WM * i) / n), zs = [...Array(n + 1)].map((_, i) => -DM / 2 + (DM * i) / n);
    edge(xs.map((x) => [x, -DM / 2 + 0.5])); edge(xs.map((x) => [x, DM / 2 - 0.5])); edge(zs.map((z) => [-WM / 2 + 0.5, z])); edge(zs.map((z) => [WM / 2 - 0.5, z]));
  }

  // ---- materials -------------------------------------------------------------------------------
  const M = {
    steel: new THREE.MeshStandardMaterial({ color: 0xb4bcc2, metalness: 0.85, roughness: 0.38 }),
    darkSteel: new THREE.MeshStandardMaterial({ color: 0x6f777d, metalness: 0.7, roughness: 0.5 }),
    radome: new THREE.MeshStandardMaterial({ color: 0xf1f1ec, roughness: 0.55, metalness: 0 }),
    shroud: new THREE.MeshStandardMaterial({ color: 0xdfe1df, roughness: 0.4, metalness: 0.25 }),
    panelAnt: new THREE.MeshStandardMaterial({ color: 0xeceeee, roughness: 0.5 }),
    gravel: new THREE.MeshStandardMaterial({ color: 0x9b8f80, roughness: 1 }),
    shelter: new THREE.MeshStandardMaterial({ color: 0xd8d0bd, roughness: 0.8 }),
    roof: new THREE.MeshStandardMaterial({ color: 0xc8ccca, metalness: 0.6, roughness: 0.32 }),
    solar: new THREE.MeshStandardMaterial({ color: 0x1b2840, metalness: 0.35, roughness: 0.18 }),
    frame: new THREE.MeshStandardMaterial({ color: 0xc9ced2, metalness: 0.8, roughness: 0.35 }),
    fence: new THREE.MeshStandardMaterial({ color: 0x9aa1a6, metalness: 0.6, roughness: 0.5, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }),
    door: new THREE.MeshStandardMaterial({ color: 0x8f9a8c, roughness: 0.7 }),
    tank: new THREE.MeshStandardMaterial({ color: 0xa7b0a6, metalness: 0.5, roughness: 0.45 }),
    trunk: new THREE.MeshStandardMaterial({ color: 0xcfc6b6, roughness: 0.9 }),
    leaf: new THREE.MeshStandardMaterial({ color: 0x6a6e4c, roughness: 0.95, flatShading: true }),
    red: new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff2200, emissiveIntensity: 2 }),
  };
  const walls = [0xe7e2d6, 0xdfe3d8, 0xe9dfcc, 0xd9dcd6].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 }));

  // ---- geometry helpers ------------------------------------------------------------------------
  const Y = new THREE.Vector3(0, 1, 0);
  function rod(a, b, r, seg = 6) {
    const d = new THREE.Vector3().subVectors(b, a), len = d.length();
    const g = new THREE.CylinderGeometry(r, r, len, seg, 1, true);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(Y, d.normalize()));
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    return g;
  }
  const box = (w, h, d, x, y, z) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);
  function mesh(geos, mat, shadow = true) {
    const m = new THREE.Mesh(Array.isArray(geos) ? mergeGeometries(geos.map((g) => (g.index ? g.toNonIndexed() : g))) : geos, mat);
    m.castShadow = shadow; m.receiveShadow = true; return m;
  }

  // A square self-supporting lattice tower (galvanised steel) with X-bracing, platform, ladder and lightning rod.
  function lattice(h) {
    const wb = 0.068 * h + 0.6, wt = 0.65, panels = Math.round(h / 3.2), steel = [], dark = [];
    const corner = (t, sx, sz) => { const w = wb + (wt - wb) * t; return new THREE.Vector3(sx * w, t * h, sz * w); };
    const C = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
    C.forEach(([sx, sz]) => steel.push(rod(corner(0, sx, sz), corner(1, sx, sz), 0.085 + 0.0012 * h)));
    for (let p = 0; p < panels; p++) {
      const t0 = p / panels, t1 = (p + 1) / panels;
      for (let f = 0; f < 4; f++) {
        const [ax, az] = C[f], [bx, bz] = C[(f + 1) % 4];
        steel.push(rod(corner(t1, ax, az), corner(t1, bx, bz), 0.045));
        steel.push(rod(corner(t0, ax, az), corner(t1, bx, bz), 0.035), rod(corner(t0, bx, bz), corner(t1, ax, az), 0.035));
      }
    }
    // platform and handrail
    const pw = wt + 0.55;
    dark.push(box(pw * 2, 0.08, pw * 2, 0, h - 1.4, 0));
    C.forEach(([sx, sz], i) => { const [nx, nz] = C[(i + 1) % 4]; steel.push(rod(new THREE.Vector3(sx * pw, h - 0.4, sz * pw), new THREE.Vector3(nx * pw, h - 0.4, nz * pw), 0.03)); steel.push(rod(new THREE.Vector3(sx * pw, h - 1.4, sz * pw), new THREE.Vector3(sx * pw, h - 0.4, sz * pw), 0.03)); });
    // ladder and cable tray on the south face
    for (const dx of [-0.22, 0.22]) dark.push(rod(new THREE.Vector3(dx, 0, wb * 0.98), new THREE.Vector3(dx, h - 1.4, wt * 0.98), 0.025, 4));
    dark.push(rod(new THREE.Vector3(0.55, 0, wb * 0.98), new THREE.Vector3(0.55, h - 1.4, wt * 0.98), 0.06, 4));
    steel.push(rod(new THREE.Vector3(0, h, 0), new THREE.Vector3(0, h + 3.2, 0), 0.03, 5));
    const g = new THREE.Group();
    g.add(mesh(steel, M.steel), mesh(dark, M.darkSteel));
    const light = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), M.red); light.position.y = h + 3.25; g.add(light);
    return g;
  }
  // A shrouded microwave dish (radome front), mounted on a short pipe, facing +Z before rotation.
  function dish(d) {
    const g = new THREE.Group(), r = d / 2;
    const shroud = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.32 * d, 28, 1, true).rotateX(Math.PI / 2), M.shroud);
    const face = new THREE.Mesh(new THREE.CircleGeometry(r, 28).translate(0, 0, 0.16 * d), M.radome);
    const back = new THREE.Mesh(new THREE.SphereGeometry(r * 0.98, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2).scale(1, 1, 0.38).translate(0, 0, -0.16 * d), M.shroud);
    const mount = new THREE.Mesh(box(0.25, 0.25, 0.5, 0, 0, -0.16 * d - 0.35), M.darkSteel);
    for (const m of [shroud, face, back, mount]) { m.castShadow = true; g.add(m); }
    return g;
  }
  // Three sectors of panel antennas for the community's own mobile site.
  function sectors(h) {
    const g = new THREE.Group();
    for (let s = 0; s < 3; s++) {
      const a = (s * 2 * Math.PI) / 3 + 0.3;
      for (const off of [-0.45, 0.45]) {
        const p = new THREE.Mesh(new RoundedPanel(0.32, 1.9, 0.14), M.panelAnt); p.castShadow = true;
        const r = 1.35; p.position.set(Math.sin(a) * r + Math.cos(a) * off, h - 2.6, Math.cos(a) * r - Math.sin(a) * off);
        p.rotation.y = a; g.add(p);
      }
    }
    return g;
  }
  function RoundedPanel(w, h, d) { return new THREE.BoxGeometry(w, h, d, 1, 1, 1); }

  // Site compound: gravel pad, fence, equipment shelter, north-facing solar array, battery cabinet.
  function compound(x, z, kind) {
    const g = new THREE.Group(), y0 = meshY(x, z);
    g.position.set(x, y0, z);
    const gy = (lx, lz) => meshY(x + lx, z + lz) - y0;           // local ground height inside the group
    // gravel pad draped on the ground
    const pad = new THREE.PlaneGeometry(27, 25, 27, 25).rotateX(-Math.PI / 2), pp = pad.attributes.position;
    for (let i = 0; i < pp.count; i++) pp.setY(i, gy(pp.getX(i), pp.getZ(i)) + 0.45);
    pad.computeVertexNormals();
    const padM = new THREE.Mesh(pad, M.gravel); padM.receiveShadow = true; g.add(padM);
    // chain-link fence: each post stands on the ground, one mesh panel per bay
    const posts = [], rails = [], panes = [];
    const fx = 12.5, fz = 11.5, ring = [[-fx, -fz], [fx, -fz], [fx, fz], [-fx, fz]];
    ring.forEach(([ax, az], i) => {
      const [bx, bz] = ring[(i + 1) % 4], len = Math.hypot(bx - ax, bz - az), n = Math.ceil(len / 3);
      let prev = null;
      for (let k = 0; k <= n; k++) {
        const t = k / n, px = ax + (bx - ax) * t, pz = az + (bz - az) * t, base = gy(px, pz);
        posts.push(rod(new THREE.Vector3(px, base - 0.3, pz), new THREE.Vector3(px, base + 2.2, pz), 0.04, 5));
        if (prev) {
          rails.push(rod(new THREE.Vector3(prev[0], prev[2] + 2.15, prev[1]), new THREE.Vector3(px, base + 2.15, pz), 0.03, 4));
          const pane = new THREE.BufferGeometry(); const v = [prev[0], prev[2] + 0.05, prev[1], px, base + 0.05, pz, px, base + 2.15, pz, prev[0], prev[2] + 2.15, prev[1]];
          pane.setAttribute("position", new THREE.Float32BufferAttribute(v, 3)); pane.setIndex([0, 1, 2, 0, 2, 3]); pane.computeVertexNormals(); panes.push(pane);
        }
        prev = [px, pz, base];
      }
    });
    g.add(mesh(posts, M.steel), mesh(rails, M.steel, false), mesh(panes, M.fence, false));
    const plinth = (w, d, lx, lz) => { const top = Math.max(gy(lx - w / 2, lz - d / 2), gy(lx + w / 2, lz - d / 2), gy(lx - w / 2, lz + d / 2), gy(lx + w / 2, lz + d / 2)) + 0.25; return [top, box(w, top + 2.5, d, lx, (top - 2.5) / 2, lz)]; };
    // equipment shelter on a concrete plinth
    const [sy, sp] = plinth(3.6, 2.9, -6.5, 5.5); g.add(mesh(sp, M.gravel));
    const sh = new THREE.Group();
    sh.add(mesh(box(3.2, 2.7, 2.5, 0, 1.35, 0), M.shelter), mesh(box(3.5, 0.12, 2.8, 0, 2.76, 0), M.roof), mesh(box(0.95, 2.05, 0.05, 0.6, 1.05, 1.27), M.door), mesh(box(0.8, 0.55, 0.45, -1.0, 1.9, 1.5), M.frame));
    sh.position.set(-6.5, sy, 5.5); g.add(sh);
    // solar array: two rows of panels tilted 24 degrees toward north (-z), on posts set in the ground
    const panels = [], frames = [];
    for (let row = 0; row < 2; row++) for (let i = 0; i < 6; i++) {
      const px = -9 + i * 1.08, pz = -7.5 + row * 3.4, base = Math.max(gy(px, pz + 0.55), gy(px, pz - 0.55));
      const p = new THREE.BoxGeometry(1.0, 0.04, 1.7); p.rotateX(-0.42); p.translate(px, base + 1.25, pz); panels.push(p);
      frames.push(rod(new THREE.Vector3(px, gy(px, pz + 0.55) - 0.3, pz + 0.55), new THREE.Vector3(px, base + 1.0, pz + 0.55), 0.03, 4), rod(new THREE.Vector3(px, gy(px, pz - 0.55) - 0.3, pz - 0.55), new THREE.Vector3(px, base + 1.55, pz - 0.55), 0.03, 4));
    }
    g.add(mesh(panels, M.solar), mesh(frames, M.frame));
    const [by, bp] = plinth(1.5, 1.0, -2.8, 7.6); g.add(mesh(bp, M.gravel), mesh(box(1.2, 1.5, 0.7, -2.8, by + 0.75, 7.6), M.shelter));   // battery cabinet
    if (kind === "fibre") { const [ey, ep] = plinth(7.6, 5.6, 4.5, 7); g.add(mesh(ep, M.gravel), mesh(box(7, 3.2, 5, 4.5, ey + 1.6, 7), M.shelter), mesh(box(7.6, 0.15, 5.6, 4.5, ey + 3.25, 7), M.roof)); }
    scene.add(g);
    return g;
  }

  // ---- trees: sparse eucalypts and shrubs ------------------------------------------------------
  function trees(cx, cz, radius, n, seed) {
    let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const trunk = new THREE.CylinderGeometry(0.12, 0.22, 4, 5).translate(0, 2, 0);
    const crown = mergeGeometries([new THREE.IcosahedronGeometry(1.8, 0).translate(0, 4.6, 0), new THREE.IcosahedronGeometry(1.3, 0).translate(1.1, 4.0, 0.4), new THREE.IcosahedronGeometry(1.2, 0).translate(-0.9, 4.2, -0.5)]);
    const it = new THREE.InstancedMesh(trunk, M.trunk, n), ic = new THREE.InstancedMesh(crown, M.leaf, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = rnd() * Math.PI * 2, r = Math.sqrt(rnd()) * radius, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r;
      const k = 0.6 + rnd() * 0.9; q.setFromAxisAngle(Y, rnd() * 6.28); sc.set(k, k * (0.8 + rnd() * 0.4), k);
      m.compose(new THREE.Vector3(x, yAt(x, z) - 0.2, z), q, sc); it.setMatrixAt(i, m); ic.setMatrixAt(i, m);
    }
    it.castShadow = ic.castShadow = true; ic.receiveShadow = true; scene.add(it, ic);
  }

  // spinifex tussocks and loose rocks: low, rounded, straw-green, as on Central Australian hills
  function tussocks(cx, cz, radius, n, seed) {
    let s = seed; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const tg = new THREE.IcosahedronGeometry(1, 1).scale(0.7, 0.32, 0.7).translate(0, 0.05, 0);
    const rg = new THREE.DodecahedronGeometry(0.5, 0).scale(1, 0.6, 0.8);
    const tm = new THREE.InstancedMesh(tg, new THREE.MeshStandardMaterial({ color: 0x8f8a62, roughness: 1 }), n);
    const rm = new THREE.InstancedMesh(rg, new THREE.MeshStandardMaterial({ color: 0x8a5a3c, roughness: 0.95 }), Math.floor(n / 3));
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), v = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const a = rnd() * 6.283, r = 14 + Math.sqrt(rnd()) * radius, x = cx + Math.cos(a) * r, z = cz + Math.sin(a) * r, k = 0.5 + rnd() * 1.1;
      q.setFromAxisAngle(Y, rnd() * 6.28); sc.set(k, k * (0.7 + rnd() * 0.6), k); m.compose(v.set(x, yAt(x, z) - 0.1, z), q, sc); tm.setMatrixAt(i, m);
      if (i % 3 === 0) { const k2 = 0.4 + rnd() * 1.4; sc.set(k2, k2, k2); m.compose(v.set(x + 3, yAt(x + 3, z) - 0.15, z), q, sc); rm.setMatrixAt(i / 3, m); }
    }
    tm.receiveShadow = rm.receiveShadow = true; rm.castShadow = true; scene.add(tm, rm);
  }

  // ---- the community: houses on stumps, hip roofs, verandahs, a store, clinic, school and water tank ---
  function settlement(cx, cz) {
    let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    const grp = new THREE.Group();
    const roads = [];
    const lots = [];
    for (let r = -2; r <= 2; r++) for (let c = -3; c <= 3; c++) if (rnd() > 0.18) lots.push([cx + c * 42 + (rnd() - 0.5) * 6, cz + r * 46 + (rnd() - 0.5) * 6]);
    lots.forEach(([x, z], i) => {
      const y = yAt(x, z), w = 11 + rnd() * 3, d = 8 + rnd() * 2, rot = (rnd() - 0.5) * 0.08;
      const hgrp = new THREE.Group(); hgrp.position.set(x, y, z); hgrp.rotation.y = rot;
      const stumps = []; for (const sx of [-1, 0, 1]) for (const sz of [-1, 1]) stumps.push(box(0.2, 0.9, 0.2, sx * (w / 2 - 0.4), 0.45, sz * (d / 2 - 0.4)));
      hgrp.add(mesh(stumps, M.darkSteel), mesh(box(w, 2.8, d, 0, 2.3, 0), walls[i % 4]));
      const roof = new THREE.ConeGeometry(1, 1, 4, 1); roof.rotateY(Math.PI / 4); roof.scale((w + 1.6) / 1.414, 1.9, (d + 1.6) / 1.414); roof.translate(0, 4.65, 0);
      hgrp.add(mesh(roof, M.roof));
      hgrp.add(mesh([box(w, 0.1, 2.4, 0, 3.6, d / 2 + 1.2), ...[-1, 0, 1].map((k) => box(0.12, 2.7, 0.12, k * (w / 2 - 0.3), 2.25, d / 2 + 2.3))], M.frame));
      hgrp.add(mesh(box(1.6, 1.4, 0.06, -w / 4, 2.6, d / 2 + 0.04), M.solar), mesh(box(0.9, 2.0, 0.06, w / 6, 1.9, d / 2 + 0.04), M.door));
      grp.add(hgrp);
    });
    // public buildings and a water tank on a stand
    const big = (x, z, w, d, h, mat) => { const y = yAt(x, z); const b = new THREE.Group(); b.position.set(x, y, z); b.add(mesh(box(w, h, d, 0, h / 2, 0), mat), mesh(box(w + 1.4, 0.18, d + 1.4, 0, h + 0.3, 0), M.roof)); grp.add(b); };
    big(cx - 175, cz + 5, 30, 18, 4.2, walls[1]); big(cx + 170, cz - 10, 24, 16, 4.0, walls[2]); big(cx + 10, cz + 140, 40, 20, 4.4, walls[0]);
    const tx = cx - 60, tz = cz - 150, ty = yAt(tx, tz);
    const tank = new THREE.Group(); tank.position.set(tx, ty, tz);
    tank.add(mesh(new THREE.CylinderGeometry(4, 4, 6, 24).translate(0, 14, 0), M.tank), mesh([0, 1, 2, 3].map((k) => rod(new THREE.Vector3(Math.cos(k * 1.57) * 3.4, 0, Math.sin(k * 1.57) * 3.4), new THREE.Vector3(Math.cos(k * 1.57) * 3.4, 11, Math.sin(k * 1.57) * 3.4), 0.15)), M.steel));
    grp.add(tank);
    scene.add(grp);
    // dirt streets, draped on the ground
    const street = (pts, w) => {
      const v = [], idx = [];
      pts.forEach(([x, z], i) => {
        const [nx, nz] = pts[Math.min(i + 1, pts.length - 1)], [px, pz] = pts[Math.max(i - 1, 0)];
        let dx = nx - px, dz = nz - pz; const L = Math.hypot(dx, dz) || 1; dx /= L; dz /= L;
        for (const s2 of [-1, 1]) { const ex = x + -dz * s2 * w / 2, ez = z + dx * s2 * w / 2; v.push(ex, yAt(ex, ez) + 0.25, ez); }
        if (i) { const a = (i - 1) * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
      });
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(v, 3)); g.setIndex(idx); g.computeVertexNormals();
      const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0xb48a63, roughness: 1 })); m.receiveShadow = true; scene.add(m);
    };
    const line = (x0, z0, x1, z1) => [...Array(41)].map((_, i) => [x0 + ((x1 - x0) * i) / 40, z0 + ((z1 - z0) * i) / 40]);
    for (const r of [-1.5, -0.5, 0.5, 1.5]) street(line(cx - 200, cz + r * 46, cx + 200, cz + r * 46), 9);
    street(line(cx, cz - 190, cx, cz + 190), 10);
    trees(cx, cz, 320, 140, 11);
  }

  // ---- sites, towers and dishes ----------------------------------------------------------------
  const sites = meta.sites.map((s, i) => ({ ...s, id: i }));
  const alt = { ...meta.alt, id: "alt" };
  const all = [...sites, alt];
  const topY = (s) => yAt(s.x, s.z) + s.tower_m;
  const towerGroups = new Map();
  all.forEach((s) => {
    const g = new THREE.Group();
    const lat = lattice(s.tower_m); g.add(lat);
    if (s.kind === "community") g.add(sectors(s.tower_m));
    g.position.set(s.x, meshY(s.x, s.z) - 0.3, s.z);
    g.userData.site = s; scene.add(g); towerGroups.set(s.id, g);
    s.compound = compound(s.x + 14, s.z + 10, s.kind);
    tussocks(s.x, s.z, 200, 650, 31 + (typeof s.id === "number" ? s.id : 9));
  });
  const commSite = sites[4];
  settlement(commSite.x + 620, commSite.z + 140);

  const LINKS = meta.links.map((l) => ({ ...l, a: l.from === "alt" ? alt : sites[l.from], b: l.to === "alt" ? alt : sites[l.to], isAlt: l.from === "alt" || l.to === "alt" }));
  const dishPoint = (s, o, k) => { // where a dish sits on tower s pointing at o (k staggers dishes vertically)
    const dir = new THREE.Vector3(o.x - s.x, 0, o.z - s.z).normalize();
    const w = 0.068 * s.tower_m * 0.16 + 0.9;
    return new THREE.Vector3(s.x + dir.x * w, yAt(s.x, s.z) + s.tower_m - 2.4 - k * 2.2, s.z + dir.z * w);
  };
  const dishCount = new Map();
  LINKS.forEach((l) => {
    for (const [s, o] of [[l.a, l.b], [l.b, l.a]]) {
      const k = dishCount.get(s.id) || 0; dishCount.set(s.id, k + 1);
      const p = dishPoint(s, o, k), target = dishPoint(o, s, 0), d = dish(l.km > 12 ? 1.8 : 1.2);
      d.position.copy(p); d.lookAt(target); scene.add(d);
      (l.dishes ||= []).push(d);
      if (s === l.a) l.pa = p; else l.pb = p;
    }
  });
  // alt tower and its dishes start hidden
  const altParts = [towerGroups.get("alt"), alt.compound, ...LINKS.filter((l) => l.isAlt).flatMap((l) => l.dishes)];

  // ---- links: beams with constant on-screen width, Fresnel zones, moving signal pulses ----------
  const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true);
  const freq = meta.freq_ghz;
  LINKS.forEach((l) => {
    const len = l.pa.distanceTo(l.pb), mid = l.pa.clone().add(l.pb).multiplyScalar(0.5);
    const q = new THREE.Quaternion().setFromUnitVectors(Y, l.pb.clone().sub(l.pa).normalize());
    const mat = new THREE.MeshBasicMaterial({ color: 0x5fb4ff, transparent: true, opacity: 0.9, depthWrite: false, fog: false });
    const beam = new THREE.Mesh(beamGeo, mat); beam.position.copy(mid); beam.quaternion.copy(q); beam.scale.set(1, len, 1); beam.renderOrder = 2; scene.add(beam);
    const r1 = 17.32 * Math.sqrt(((len / 2000) * (len / 2000)) / (freq * (len / 1000)));
    const fz = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 20), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, depthWrite: false, fog: false }));
    fz.position.copy(mid); fz.quaternion.copy(q); fz.scale.set(r1, len / 2, r1); fz.visible = false; scene.add(fz);
    Object.assign(l, { beam, fz, len, r1, mid });
  });
  const glow = (() => { const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d"); const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.25, "rgba(170,220,255,0.9)"); g.addColorStop(1, "rgba(90,170,255,0)"); x.fillStyle = g; x.fillRect(0, 0, 64, 64); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; })();
  const pulseMat = new THREE.SpriteMaterial({ map: glow, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
  LINKS.forEach((l) => { l.pulses = [0, 1, 2].map(() => { const sp = new THREE.Sprite(pulseMat); sp.renderOrder = 3; scene.add(sp); return sp; }); });

  // fibre to the town, as a buried cable route running off the east edge
  {
    const f = sites[0], pts = [];
    for (let i = 0; i <= 60; i++) { const x = f.x + 14 + ((WM / 2 - f.x - 14) * i) / 60, z = f.z + 10 + Math.sin(i / 9) * 40; pts.push(new THREE.Vector3(x, yAt(x, z) + 1.5, z)); }
    const g = new THREE.BufferGeometry().setFromPoints(pts);
    const line = new THREE.Line(g, new THREE.LineDashedMaterial({ color: 0xff7a3d, dashSize: 60, gapSize: 40, fog: false })); line.computeLineDistances(); scene.add(line);
  }

  // ---- close-up ground: Esri World Imagery (about 1 m) around each site, streamed when the camera is near,
  // feathered into the Sentinel-2 base at the edges. Falls back silently to the base imagery offline.
  const [BW, BS, BE, BN] = meta.bbox;
  const lonOf = (x) => BW + ((x + WM / 2) / WM) * (BE - BW), latOf = (z) => BN - ((z + DM / 2) / DM) * (BN - BS);
  const mercY = (lat, n) => ((1 - Math.log(Math.tan((lat * Math.PI) / 180) + 1 / Math.cos((lat * Math.PI) / 180)) / Math.PI) / 2) * n;
  const feather = (() => { const c = document.createElement("canvas"); c.width = c.height = 128; const x = c.getContext("2d"); const g = x.createRadialGradient(64, 64, 34, 64, 64, 64); g.addColorStop(0, "#fff"); g.addColorStop(1, "#000"); x.fillStyle = g; x.fillRect(0, 0, 128, 128); return new THREE.CanvasTexture(c); })();
  const patches = [];
  function patchAt(x, z, size) { patches.push({ x, z, size, state: "idle" }); }
  async function loadPatch(pt) {
    pt.state = "loading";
    const Z = 17, n = 2 ** Z, half = pt.size / 2;
    const fx0 = ((lonOf(pt.x - half) + 180) / 360) * n, fx1 = ((lonOf(pt.x + half) + 180) / 360) * n;
    const fy0 = mercY(latOf(pt.z - half), n), fy1 = mercY(latOf(pt.z + half), n);
    const tx0 = Math.floor(fx0), tx1 = Math.floor(fx1), ty0 = Math.floor(fy0), ty1 = Math.floor(fy1);
    const cw = (tx1 - tx0 + 1) * 256, ch = (ty1 - ty0 + 1) * 256;
    const cv = document.createElement("canvas"); cv.width = cw; cv.height = ch; const ctx = cv.getContext("2d");
    const jobs = [];
    for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) jobs.push(new Promise((res) => {
      const im = new Image(); im.crossOrigin = "anonymous";
      im.onload = () => { ctx.drawImage(im, (tx - tx0) * 256, (ty - ty0) * 256); res(true); }; im.onerror = () => res(false);
      im.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${Z}/${ty}/${tx}`;
    }));
    const ok = (await Promise.all(jobs)).filter(Boolean).length;
    if (ok < jobs.length * 0.8) { pt.state = "failed"; return; }
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    // build the patch on the terrain's own grid (each 60 m cell split 8 x 8, same diagonal), so every patch
    // triangle lies exactly in the plane of a terrain triangle and nothing dips below the ground
    const K = 8, cellW = WM / (GX - 1), cellD = DM / (GY - 1);
    const ix0 = Math.max(0, Math.floor(gxOf(pt.x - half))), ix1 = Math.min(GX - 1, Math.ceil(gxOf(pt.x + half)));
    const iy0 = Math.max(0, Math.floor(gyOf(pt.z - half))), iy1 = Math.min(GY - 1, Math.ceil(gyOf(pt.z + half)));
    const pw = (ix1 - ix0) * cellW, pd = (iy1 - iy0) * cellD, ox = -WM / 2 + ((ix0 + ix1) / 2) * cellW, oz = -DM / 2 + ((iy0 + iy1) / 2) * cellD;
    const g = new THREE.PlaneGeometry(pw, pd, (ix1 - ix0) * K, (iy1 - iy0) * K).rotateX(-Math.PI / 2);
    const P = g.attributes.position, UV = g.attributes.uv;
    for (let i = 0; i < P.count; i++) {
      const x = ox + P.getX(i), z = oz + P.getZ(i); P.setY(i, meshY(x, z) + 0.12);
      const u = (((lonOf(x) + 180) / 360) * n - tx0) / (tx1 - tx0 + 1), v = (mercY(latOf(z), n) - ty0) / (ty1 - ty0 + 1);
      UV.setXY(i, u, 1 - v);
    }
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, addDetail(new THREE.MeshStandardMaterial({ map: t, alphaMap: feather, transparent: true, roughness: 0.97, envMapIntensity: 0.15, depthWrite: false })));
    // the feather mask uses its own UVs, centred on the site
    const uv2 = new Float32Array(P.count * 2); for (let i = 0; i < P.count; i++) { uv2[i * 2] = (ox + P.getX(i) - pt.x) / pt.size + 0.5; uv2[i * 2 + 1] = (oz + P.getZ(i) - pt.z) / pt.size + 0.5; }
    g.setAttribute("uv1", new THREE.BufferAttribute(uv2, 2)); m.material.alphaMap.channel = 1;
    m.position.set(ox, 0, oz); m.receiveShadow = true; m.renderOrder = 1; scene.add(m); pt.mesh = m; pt.state = "ready";
    if (!attribEsri) { attribEsri = true; host.querySelector(".g3d-attr").hidden = false; }
  }
  let attribEsri = false;
  all.forEach((s) => patchAt(s.x + 6, s.z + 4, 700));
  patchAt(commSite.x + 620, commSite.z + 140, 1100);

  // ---- state: what is switched off, is the second path built, which route carries traffic -------
  const state = { off: new Set(), alt: false, fresnel: false, sel: null };
  function edges() { return LINKS.filter((l) => !l.isAlt || state.alt).map((l) => [l.a.id, l.b.id, l]); }
  function route(off) {   // BFS from the fibre site to the community, avoiding switched-off sites
    const adj = new Map(); edges().forEach(([a, b, l]) => { if (off.has(a) || off.has(b)) return; for (const [p, q] of [[a, b], [b, a]]) { if (!adj.has(p)) adj.set(p, []); adj.get(p).push([q, l]); } });
    const prev = new Map([[0, null]]), Q = [0];
    while (Q.length) { const n = Q.shift(); if (n === 4) break; for (const [m, l] of adj.get(n) || []) if (!prev.has(m)) { prev.set(m, [n, l]); Q.push(m); } }
    if (!prev.has(4)) return null;
    const used = []; let n = 4; while (prev.get(n)) { const [p, l] = prev.get(n); used.push({ l, from: p }); n = p; } return used.reverse();
  }
  const singlePath = (id) => !route(new Set([...state.off, id]));

  // ---- labels over each site -------------------------------------------------------------------
  const layer = host.querySelector(".g3d-labels");
  all.forEach((s) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "g3d-tag"; b.dataset.id = s.id;
    b.innerHTML = `<b>${s.label}</b><span></span>`; b.addEventListener("click", () => select(s.id, true));
    layer.appendChild(b); s.tag = b;
  });
  const cableTag = document.createElement("div"); cableTag.className = "g3d-note"; cableTag.textContent = "Fibre cable to town →"; layer.appendChild(cableTag);

  // ---- UI panel --------------------------------------------------------------------------------
  const panel = host.querySelector(".g3d-panel");
  const $ = (sel) => panel.querySelector(sel);
  const status = host.querySelector(".g3d-status");
  function refresh() {
    const r = route(state.off), onRoute = new Set(r ? r.map((u) => u.l) : []);
    altParts.forEach((o) => (o.visible = state.alt));
    LINKS.forEach((l) => {
      const exists = !l.isAlt || state.alt, dead = state.off.has(l.a.id) || state.off.has(l.b.id);
      l.beam.visible = exists; l.fz.visible = exists && (state.fresnel || state.sel === l.a.id || state.sel === l.b.id);
      l.beam.material.color.set(dead ? 0xe4602e : onRoute.has(l) ? 0x5fb4ff : 0x9fb3c8);
      l.beam.material.opacity = dead ? 0.55 : onRoute.has(l) ? 0.95 : 0.45;
      l.live = onRoute.has(l) ? r.find((u) => u.l === l) : null;
      l.pulses.forEach((p) => (p.visible = !!l.live && exists));
    });
    all.forEach((s) => {
      const exists = s.id !== "alt" || state.alt; s.tag.hidden = !exists;
      const off = state.off.has(s.id), sp = s.kind === "relay" && !off && singlePath(s.id);
      s.tag.classList.toggle("is-off", off); s.tag.classList.toggle("is-spof", sp); s.tag.classList.toggle("is-sel", state.sel === s.id);
      s.tag.querySelector("span").textContent = off ? "Switched off" : s.kind === "relay" ? (sp ? "Single-path relay" : "Has a way around") : s.kind === "fibre" ? "Joins the fibre network" : r ? "Connected" : "No mobile service";
    });
    status.classList.toggle("is-down", !r);
    status.querySelector("span").textContent = r ? (state.off.size ? "Community still connected: traffic goes around the switched-off relay" : "Community connected over 4 radio hops") : "Community has no mobile service: a single-path relay is down";
    $("#g3d-alt").setAttribute("aria-pressed", String(state.alt)); $("#g3d-fz").setAttribute("aria-pressed", String(state.fresnel));
    showDetail();
  }

  function showDetail() {
    const box = $(".g3d-detail"), s = all.find((x) => x.id === state.sel);
    if (!s) { box.innerHTML = `<p class="g3d-hint">Select a tower in the view or below to inspect it, see its microwave paths, and switch it off.</p>`; return; }
    const links = LINKS.filter((l) => (l.a === s || l.b === s) && (!l.isAlt || state.alt));
    const rows = links.map((l) => { const o = l.a === s ? l.b : l.a; const cl = l.clearance >= 1 ? `first Fresnel zone fully clear (${l.clearance.toFixed(1)}× its radius)` : `${Math.round(l.clearance * 100)}% of the first Fresnel zone clear`; return `<li><button type="button" class="g3d-link" data-l="${LINKS.indexOf(l)}">${o.label}: ${l.km} km, ${cl}</button></li>`; }).join("");
    const canOff = s.kind === "relay";
    box.innerHTML = `<h4>${s.label}</h4>
      <dl><div><dt>Ground</dt><dd>${Math.round(s.ground)} m above sea level</dd></div><div><dt>Tower</dt><dd>${s.tower_m} m lattice, ${dishCount.get(s.id)} microwave dish${dishCount.get(s.id) > 1 ? "es" : ""}${s.kind === "community" ? ", 3 sectors of mobile antennas" : ""}</dd></div>
      <div><dt>Power</dt><dd>${s.kind === "fibre" ? "Mains, battery backup" : "Solar array and batteries"}</dd></div></dl>
      <p class="g3d-sub">Microwave paths (7 GHz). Pick one for its path profile:</p><ul class="g3d-links">${rows}</ul>
      ${canOff ? `<button type="button" class="btn g3d-off">${state.off.has(s.id) ? "Switch it back on" : "Switch this relay off"}</button>` : ""}
      <canvas class="g3d-profile" width="640" height="220" hidden></canvas><p class="g3d-pcap" hidden></p>`;
    box.querySelectorAll(".g3d-link").forEach((b) => b.addEventListener("click", () => profile(LINKS[+b.dataset.l], s)));
    const ob = box.querySelector(".g3d-off");
    if (ob) ob.addEventListener("click", () => { state.off.has(s.id) ? state.off.delete(s.id) : state.off.add(s.id); refresh(); });
    if (links.length) profile(links[0], s);
  }

  // Path profile: terrain under the path (real metres) with earth bulge, the beam, and the first Fresnel zone.
  function profile(l, from) {
    const cv = panel.querySelector(".g3d-profile"), cap = panel.querySelector(".g3d-pcap"); if (!cv) return;
    cv.hidden = false; cap.hidden = false;
    const A = from === l.a ? l.a : l.b, B = from === l.a ? l.b : l.a, D = Math.hypot(B.x - A.x, B.z - A.z), n = 200, R = 6371000 * (4 / 3);
    const za = elevAt(A.x, A.z) + A.tower_m - 2.4, zb = elevAt(B.x, B.z) + B.tower_m - 2.4;
    const pts = [...Array(n + 1)].map((_, i) => { const t = i / n, d1 = D * t, d2 = D - d1; const g = elevAt(A.x + (B.x - A.x) * t, A.z + (B.z - A.z) * t) + (d1 * d2) / (2 * R); const beam = za + (zb - za) * t; const r = 17.32 * Math.sqrt(((d1 / 1000) * (d2 / 1000)) / (freq * (D / 1000))); return { t, g, beam, r }; });
    const lo = Math.min(...pts.map((p) => p.g)) - 40, hi = Math.max(...pts.map((p) => p.beam + p.r), za, zb) + 40;
    const x = cv.getContext("2d"), W = cv.width, Hh = cv.height, L = 46, Rp = 12, T = 14, Bt = 30;
    const sx = (t) => L + t * (W - L - Rp), sy = (v) => T + (1 - (v - lo) / (hi - lo)) * (Hh - T - Bt);
    x.clearRect(0, 0, W, Hh); x.font = "12px DM Sans, system-ui, sans-serif";
    x.fillStyle = "#f4f6fa"; x.fillRect(L, T, W - L - Rp, Hh - T - Bt);
    x.beginPath(); x.moveTo(sx(0), sy(lo)); pts.forEach((p) => x.lineTo(sx(p.t), sy(p.g))); x.lineTo(sx(1), sy(lo)); x.closePath();
    const grad = x.createLinearGradient(0, T, 0, Hh); grad.addColorStop(0, "#b3784c"); grad.addColorStop(1, "#e7c7a5"); x.fillStyle = grad; x.fill();
    x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo : x.moveTo).call(x, sx(p.t), sy(p.beam + p.r))); for (let i = n; i >= 0; i--) x.lineTo(sx(pts[i].t), sy(pts[i].beam - pts[i].r)); x.closePath(); x.fillStyle = "rgba(30,111,217,0.13)"; x.fill();
    x.setLineDash([5, 4]); x.strokeStyle = "rgba(30,111,217,0.6)"; x.beginPath(); pts.forEach((p, i) => (i ? x.lineTo : x.moveTo).call(x, sx(p.t), sy(p.beam - 0.6 * p.r))); x.stroke(); x.setLineDash([]);
    x.strokeStyle = "#1E6FD9"; x.lineWidth = 2; x.beginPath(); x.moveTo(sx(0), sy(za)); x.lineTo(sx(1), sy(zb)); x.stroke(); x.lineWidth = 1;
    x.strokeStyle = "#16325C"; x.lineWidth = 2.5; for (const [t, z, s] of [[0, za, A], [1, zb, B]]) { x.beginPath(); x.moveTo(sx(t), sy(elevAt(s.x, s.z))); x.lineTo(sx(t), sy(z)); x.stroke(); } x.lineWidth = 1;
    x.fillStyle = "#4F5E70"; x.textAlign = "right"; for (const v of [lo + 40, (lo + hi) / 2, hi - 40]) x.fillText(`${Math.round(v)} m`, L - 6, sy(v) + 4);
    x.textAlign = "left"; x.fillText(A.label, L, Hh - 10); x.textAlign = "right"; x.fillText(`${B.label} · ${(D / 1000).toFixed(1)} km`, W - Rp, Hh - 10);
    const worst = Math.min(...pts.slice(1, -1).map((p) => (p.beam - p.g) / p.r));
    cap.textContent = `Ground under the path with the 4/3 earth bulge (brown), the beam (blue line), the first Fresnel zone (shaded) and its 60% line (dashed). At its tightest point this path keeps ${Math.round(worst * 100)}% of the first Fresnel radius clear; planners usually want at least 60%. Vertical scale exaggerated in this chart only.`;
    state.sel = from.id; state.fresnel || LINKS.forEach((k) => (k.fz.visible = (k === l)));
  }

  // ---- camera moves ----------------------------------------------------------------------------
  let fly = null;
  function flyTo(pos, target, dur = 1.8) {
    if (still) { camera.position.copy(pos); controls.target.copy(target); controls.update(); return; }
    fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: target, start: performance.now(), dur: dur * 1000 };
  }
  function overviewPose() {
    const hfov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect);
    // wide screens look across the chain from the south; tall (phone) screens look along it from the east
    const tall = camera.aspect < 1;
    const d = tall ? (DM / 2) * 1.2 / Math.tan(hfov / 2) + WM * 0.42 : (WM / 2) * 1.1 / Math.tan(hfov / 2) + DM * 0.25;
    const el = THREE.MathUtils.degToRad(tall ? 30 : 23), az = THREE.MathUtils.degToRad(tall ? 84 : 6);
    const target = tall ? new THREE.Vector3(-4000, 250, -800) : new THREE.Vector3(0, 250, -800);
    return { pos: target.clone().add(new THREE.Vector3(Math.sin(az) * Math.cos(el) * d, Math.sin(el) * d, Math.cos(az) * Math.cos(el) * d)), target };
  }
  function overview() { state.sel = null; refresh(); const o = overviewPose(); flyTo(o.pos, o.target, 2.2); }
  function select(id, move) {
    state.sel = id; refresh();
    const s = all.find((x) => x.id === id); if (!s || !move) return;
    const base = yAt(s.x, s.z), target = new THREE.Vector3(s.x, base + s.tower_m * 0.55, s.z);
    const away = new THREE.Vector3(s.x - (s.id === 0 ? sites[1].x : sites[0].x), 0, s.z - (s.id === 0 ? sites[1].z : sites[0].z)).normalize();
    const side = new THREE.Vector3(-away.z, 0, away.x);
    const pos = target.clone().add(away.multiplyScalar(70)).add(side.multiplyScalar(55)).add(new THREE.Vector3(0, 32, 0));
    flyTo(pos, target, 2.0);
  }
  let tour = null;
  function startTour() {
    const ids = [0, 1, 2, 3, 4]; let k = 0; stopTour();
    const step = () => { if (k >= ids.length) { tour = null; overview(); return; } select(ids[k++], true); tour = setTimeout(step, still ? 2600 : 4200); };
    step();
  }
  function stopTour() { if (tour) clearTimeout(tour); tour = null; }

  $("#g3d-over").addEventListener("click", () => { stopTour(); overview(); });
  $("#g3d-tour").addEventListener("click", startTour);
  $("#g3d-alt").addEventListener("click", () => { state.alt = !state.alt; refresh(); if (state.alt) select("alt", true); });
  $("#g3d-fz").addEventListener("click", () => { state.fresnel = !state.fresnel; refresh(); });
  panel.querySelectorAll("[data-sun]").forEach((b) => b.addEventListener("click", () => { panel.querySelectorAll("[data-sun]").forEach((x) => x.setAttribute("aria-checked", String(x === b))); const [e, a] = b.dataset.sun.split(",").map(Number); setSun(e, a); }));
  const list = $(".g3d-sites");
  all.forEach((s) => { const b = document.createElement("button"); b.type = "button"; b.textContent = s.label; b.dataset.id = s.id; b.addEventListener("click", () => { stopTour(); select(s.id, true); }); list.appendChild(b); s.listBtn = b; });

  // picking towers in the view
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  let down = null;
  renderer.domElement.addEventListener("pointerdown", (e) => { down = [e.clientX, e.clientY]; stopTour(); fly = null; });
  renderer.domElement.addEventListener("pointerup", (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
    const r = renderer.domElement.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const hit = ray.intersectObjects([...towerGroups.values()].filter((g) => g.visible), true)[0];
    if (hit) { let o = hit.object; while (o && !o.userData.site) o = o.parent; if (o) select(o.userData.site.id, true); }
  });

  // ---- size, loop -------------------------------------------------------------------------------
  function resize() { const w = stage.clientWidth, h = stage.clientHeight; renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix(); }
  new ResizeObserver(resize).observe(stage); resize();
  setSun(34, 48);
  { const o = overviewPose(); camera.position.copy(o.pos); controls.target.copy(o.target); controls.update(); }
  refresh();
  host.classList.add("is-ready");

  let running = true, last = performance.now(), t = 0;
  new IntersectionObserver(([e]) => { running = e.isIntersecting; if (running) loop(); }).observe(host);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && running) loop(); });
  const tmp = new THREE.Vector3(), seg = new THREE.Vector3();
  let raf = 0;
  function loop() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(function frame(now) {
      if (!running || document.hidden) return;
      const dt = Math.min(0.05, (now - last) / 1000); last = now; t += dt;
      if (fly) {
        const p = Math.min(1, (now - fly.start) / fly.dur), e = p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
        camera.position.lerpVectors(fly.p0, fly.p1, e); controls.target.lerpVectors(fly.t0, fly.t1, e);
        if (p >= 1) fly = null;
      }
      controls.update();
      const cd = camera.position.distanceTo(controls.target);
      scene.fog.near = Math.max(9000, cd * 1.1); scene.fog.far = scene.fog.near + Math.max(60000, cd * 2.2);
      for (const pt of patches) if (pt.state === "idle" && Math.hypot(camera.position.x - pt.x, camera.position.z - pt.z) < 4500 && cd < 3000) loadPatch(pt);
      const ground = yAt(camera.position.x, camera.position.z) + 6;
      if (camera.position.y < ground) camera.position.y = ground;
      // sun shadow follows what the camera looks at
      sunLight.position.copy(controls.target).addScaledVector(sun, 1500); sunLight.target.position.copy(controls.target);
      const camDist = camera.position.distanceTo(controls.target);
      sc.left = sc.bottom = -Math.min(900, Math.max(120, camDist * 1.2)); sc.right = sc.top = -sc.left; sc.updateProjectionMatrix();
      // beams keep about the same on-screen width; pulses travel from fibre toward the community
      LINKS.forEach((l) => {
        if (!l.beam.visible) return;
        seg.subVectors(l.pb, l.pa); const tt = Math.max(0, Math.min(1, tmp.subVectors(camera.position, l.pa).dot(seg) / seg.lengthSq()));
        const d = camera.position.distanceTo(tmp.copy(l.pa).addScaledVector(seg, tt)), w = Math.max(0.12, d * 0.0011);
        l.beam.scale.set(w, l.len, w);
        if (l.live) l.pulses.forEach((sp, i) => {
          const fwd = l.live.from === l.a.id; const u = ((still ? 0.33 * i : t * 0.35 + i / 3) % 1);
          sp.position.lerpVectors(fwd ? l.pa : l.pb, fwd ? l.pb : l.pa, u);
          const dd = camera.position.distanceTo(sp.position); sp.scale.setScalar(Math.max(1.2, dd * 0.012));
        });
      });
      renderer.render(scene, camera);
      // labels
      const r = stage.getBoundingClientRect();
      all.forEach((s) => {
        if (s.tag.hidden) return;
        tmp.set(s.x, topY(s) + 8, s.z).project(camera);
        const vis = tmp.z < 1 && Math.abs(tmp.x) < 1.1 && Math.abs(tmp.y) < 1.1;
        s.tag.style.opacity = vis ? "1" : "0"; s.tag.style.pointerEvents = vis ? "auto" : "none";
        s.tag.style.transform = `translate(${((tmp.x + 1) / 2) * r.width}px, ${((1 - tmp.y) / 2) * r.height}px) translate(-50%, -100%)`;
      });
      tmp.set(WM / 2 - 400, yAt(WM / 2 - 400, sites[0].z), sites[0].z).project(camera);
      cableTag.style.opacity = tmp.z < 1 ? "1" : "0";
      cableTag.style.transform = `translate(${((tmp.x + 1) / 2) * r.width}px, ${((1 - tmp.y) / 2) * r.height}px) translate(-60%, 14px)`;
      raf = requestAnimationFrame(frame);
    });
  }
  loop();
}
