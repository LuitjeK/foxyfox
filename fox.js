import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import * as C from './cannon-es.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const $ = id => document.getElementById(id), D = window.FOX;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer;
const pos = s => Float32Array.from(new Int16Array(bytes(s)), v => v / 20000);
const i8 = s => new T.BufferAttribute(new Int8Array(bytes(s)), 3, true);
const u8 = (s, n) => new T.BufferAttribute(new Uint8Array(bytes(s)), n, true);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// alles vlak boven de vloer krijgt vanzelf wat diepte, en gebakken schaduw telt voor al het licht
T.ShaderChunk.aomap_fragment = `
#ifdef STANDARD
{ float hg = cameraPosition.y + dot( viewMatrix[1].xyz, -vViewPosition ); float gr = mix( .64, 1., smoothstep( -.05, .40, hg ) ); reflectedLight.indirectDiffuse *= gr; reflectedLight.directDiffuse *= mix( 1., gr, .5 ); }
#endif
#ifdef USE_AOMAP
  float ambientOcclusion = mix( 1., texture2D( aoMap, vAoMapUv ).r, aoMapIntensity );
  reflectedLight.indirectDiffuse *= ambientOcclusion; reflectedLight.directDiffuse *= mix( 1., ambientOcclusion, .8 ); reflectedLight.directSpecular *= ambientOcclusion;
#endif`;
const canvas = $('c');
const R = new T.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
R.toneMapping = T.NeutralToneMapping; R.toneMappingExposure = 1.12;
const scene = new T.Scene(); scene.background = new T.Color('#c9bba8'); scene.fog = new T.Fog('#c9bba8', 8, 16);
const cam = new T.PerspectiveCamera(30, 1, .05, 20);

// ---------- Fox: gedeelde uniforms en beweging
const NB = D.bones.length, BM = Array.from({ length: NB }, () => new T.Matrix4()), KEYW = new T.Vector3(-.55, .78, .55).normalize();
const U = { uT: { value: 0 }, uB: { value: BM }, uKey: { value: new T.Vector3(0, -.5, .8) }, uTouch: { value: new T.Vector3(0, 0, -9) }, uStroke: { value: new T.Vector3() }, uPress: { value: 0 }, uEye: { value: new T.Vector3() }, uMess: { value: 0 }, uShut: { value: 0 }, uLicht: { value: new T.Vector3(1, 1, 1) } };
const RIG = `
uniform float uT, uPress; uniform vec3 uKey, uTouch, uStroke, uEye, uLicht;
vec3 rig(vec3 p, mat4 k){ p += normalize(p-vec3(0.,p.y,.44)+1e-4)*.004*sin(uT*2.1)*smoothstep(.30,.42,p.z)*smoothstep(-.3,-.1,p.y); return (k*vec4(p,1.)).xyz; }`;
const SKIN = `uniform mat4 uB[${NB}]; attribute vec4 bi, bw;
mat4 skin(){ return (uB[int(bi.x+.5)]*bw.x+uB[int(bi.y+.5)]*bw.y+uB[int(bi.z+.5)]*bw.z+uB[int(bi.w+.5)]*bw.w)/(bw.x+bw.y+bw.z+bw.w); }`;
const LIGHT = `
vec3 lit(vec3 col, vec3 n, float ao, float sh, float h){
  sh = mix(.42,1.,sh); ao = mix(.25,1.,ao); float d = clamp(dot(n,uKey)*.65+.35,0.,1.);
  vec3 a = mix(vec3(.50,.43,.38), vec3(.86,.88,.92), n.z*.5+.5)*ao;
  return pow(col,vec3(1.12))*(a*.74+vec3(1.32,1.25,1.14)*d*sh)*h*uLicht;
}`;
const TAIL = `
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;

// ---------- vacht in lagen: elke laag is een doorsnede van alle haren
const MAXL = 30;
const bodyPos = pos(D.body.pos), bodyIdx = new T.BufferAttribute(new Uint16Array(bytes(D.body.idx)), 1);
const shell = new T.InstancedBufferGeometry(); shell.setIndex(bodyIdx);
shell.setAttribute('position', new T.BufferAttribute(bodyPos, 3)); shell.setAttribute('normal', i8(D.body.nrm));
shell.setAttribute('comb', i8(D.body.dir)); shell.setAttribute('col', u8(D.body.col, 3)); shell.setAttribute('fur', u8(D.body.fur, 4)); shell.setAttribute('bi', new T.BufferAttribute(new Uint8Array(bytes(D.body.bi)), 4)); shell.setAttribute('bw', u8(D.body.bw, 4));
shell.setAttribute('layer', new T.InstancedBufferAttribute(Float32Array.from({ length: MAXL }, (_, i) => i), 1));
const uLayers = { value: 24 };
const furMat = new T.ShaderMaterial({
  uniforms: { ...U, uLayers },
  vertexShader: `attribute vec3 comb, col; attribute vec4 fur; attribute float layer; uniform float uLayers, uMess;
varying vec3 vRoot, vCol, vN, vV; varying float vH, vAo, vSh, vL; ${RIG} ${SKIN}
void main(){ mat4 sk = skin();
  float h = layer/(uLayers-1.), L = fur.x*.25*1.05, k = uPress*exp(-dot(position-uTouch,position-uTouch)/.010);
  vec3 n = normalize(normal), c = normalize(comb+uStroke*k*1.6+uMess*(1.-k)*1.5*vec3(sin(position.y*61.+position.z*37.),sin(position.z*53.+position.x*71.),sin(position.x*67.+position.y*43.))); float lift = fur.y*(1.-.6*k);
  vec3 a = normalize(n*lift+c*(1.-lift)), b = normalize(c*.95+n*.24*lift+vec3(0.,0.,-.3));
  vec3 p = position+L*(a*(h-.45*h*h)+b*.55*h*h)+n*.0015*h;
  p = rig(p, sk); vec3 nn = normalize(mat3(sk)*n);
  vRoot = position; vCol = col*col; vN = normalize(nn+mat3(sk)*c*.25*h); vH = h; vAo = fur.z; vSh = fur.w; vL = L; vV = uEye-p;
  gl_Position = projectionMatrix*modelViewMatrix*vec4(p,1.);
}`,
  fragmentShader: `precision highp float; varying vec3 vRoot, vCol, vN, vV; varying float vH, vAo, vSh, vL;
${RIG.split('vec3 rig')[0]} ${LIGHT}
uniform float uShut;
vec3 h3(vec3 p){ p = fract(p*vec3(.1031,.1030,.0973)); p += dot(p,p.yxz+33.33); return fract((p.xxy+p.yxx)*p.zyx); }
void main(){
  float tone = 1.;
  if(vH > .001){
    if(vL < .004) discard;
    vec3 q = vRoot*42.; vec3 id = floor(q); vec3 c = (id+.25+.5*h3(id+7.)) /42.;       // plukken: haren trekken naar elkaar toe
    float cl = smoothstep(.02,.07,vL);
    vec3 r = vRoot+(vRoot-c)*vH*vH*.75*cl;
    vec3 s = r*250., ci = floor(s), rnd = h3(ci); vec3 o = fract(s)-(.3+.4*rnd);
    float len = .45+.55*rnd.x; if(vH > len) discard;
    float w = mix(.62,.16,pow(vH/len,.9)); if(dot(o,o) > w*w) discard;
    tone = .78+.44*rnd.y;
  }
  vec3 n = normalize(vN), v = normalize(vV);
  float rim = pow(1.-clamp(dot(n,v),0.,1.),3.);
  vec3 c = lit(vCol*tone, n, vAo, vSh, mix(.40,1.22,pow(vH,.75)));
  c += vCol*rim*.35*vH;
  if(vL < .004) c = lit(mix(vCol, vec3(.27,.265,.26), uShut*step(max(vCol.r,vCol.g),.16)), n, vAo, vSh, .9);
  gl_FragColor = vec4(c,1.); ${TAIL}
}`
});
const fox = new T.Group(); fox.rotation.x = -Math.PI / 2;
const turn = new T.Group(); turn.add(fox); scene.add(turn);
const furMesh = new T.Mesh(shell, furMat); furMesh.frustumCulled = false; fox.add(furMesh);

// ---------- losse lange haren als dunne lintjes
{
  const g = new T.InstancedBufferGeometry(), n = D.hair.n, P = pos(D.hair.pos), K = 5;
  const v = [], idx = []; for (let k = 0; k < K; k++) { v.push(-1, k, 0, 1, k, 0); if (k < K - 1) idx.push(2*k, 2*k+1, 2*k+2, 2*k+1, 2*k+3, 2*k+2); }
  g.setAttribute('position', new T.Float32BufferAttribute(v, 3)); g.setIndex(idx); g.instanceCount = n;
  const ib = new T.InstancedInterleavedBuffer(P, 15); for (let k = 0; k < K; k++) g.setAttribute('p' + k, new T.InterleavedBufferAttribute(ib, 3, k * 3));
  const inst = (s, c, signed) => new T.InstancedBufferAttribute(signed ? new Int8Array(bytes(s)) : new Uint8Array(bytes(s)), c, true);
  g.setAttribute('nrm', inst(D.hair.nrm, 3, true)); g.setAttribute('col', inst(D.hair.col, 3)); g.setAttribute('fur', inst(D.hair.fur, 2)); g.setAttribute('bw', inst(D.hair.bw, 4)); g.setAttribute('bi', new T.InstancedBufferAttribute(new Uint8Array(bytes(D.hair.bi)), 4));
  const m = new T.Mesh(g, new T.ShaderMaterial({
    uniforms: U, side: T.DoubleSide,
    vertexShader: `attribute vec3 p0,p1,p2,p3,p4,nrm,col; attribute vec2 fur; uniform float uMess; varying vec3 vC; ${RIG} ${SKIN} ${LIGHT}
void main(){ mat4 sk = skin(); float k = position.y, t = k/4.;
  vec3 a = k<.5?p0:k<1.5?p1:k<2.5?p2:k<3.5?p3:p4, b = k<.5?p1:k<1.5?p2:k<2.5?p3:p4; if(k>3.5) a = p3;
  vec3 p = k>3.5?p4:a; float q = uPress*exp(-dot(p0-uTouch,p0-uTouch)/.010);
  p += (uStroke*.4-nrm*.25)*q*t*length(p4-p0); p += uMess*.45*t*length(p4-p0)*sin(p0.yzx*vec3(161.,153.,167.)+p0.zxy*97.);
  vec3 w = rig(p, sk), w2 = rig(p+(b-a), sk);
  vec3 s = normalize(cross(w2-w, uEye-w)+1e-6); w += s*position.x*.00105*(1.-t*.85);
  vec3 n = normalize(mat3(sk)*nrm+vec3(1e-4));
  vC = lit(col*col, n, fur.x, fur.y, mix(.55,1.3,t));
  gl_Position = projectionMatrix*modelViewMatrix*vec4(w,1.); }`,
    fragmentShader: `varying vec3 vC; void main(){ gl_FragColor = vec4(vC,1.); ${TAIL} }`
  })); m.frustumCulled = false; fox.add(m);
}

// ---------- hoofd: oren, neus, bek, snorharen, ogen
const head = new T.Group(); head.matrixAutoUpdate = false; fox.add(head);
{
  const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(pos(D.parts.pos), 3)); g.setAttribute('normal', i8(D.parts.nrm)); g.setAttribute('col', u8(D.parts.col, 3));
  g.setIndex(new T.BufferAttribute(new Uint16Array(bytes(D.parts.idx)), 1));
  head.add(new T.Mesh(g, new T.ShaderMaterial({ uniforms: U, side: T.DoubleSide,
    vertexShader: `attribute vec3 col; uniform mat4 uB[${NB}]; varying vec3 vC,vN; void main(){ vC=col*col; vN=mat3(uB[3])*normal; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 vC,vN; ${RIG.split('vec3 rig')[0]} ${LIGHT} void main(){ vec3 n=normalize(vN); gl_FragColor=vec4(lit(vC,n,.85,.75,1.),1.); ${TAIL} }` })));
}
const uLid = { value: 0 }, uGaze = { value: new T.Vector3(0, -1, 0) }, uPupil = { value: .36 };
for (const e of D.eyes) {
  const m = new T.Mesh(new T.SphereGeometry(e.r, 40, 30), new T.ShaderMaterial({ uniforms: { ...U, uLid, uGaze, uPupil, uOut: { value: Math.sign(e.c[0]) } },
    vertexShader: `varying vec3 vL, vO; void main(){ vO=normal; vL=normal; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }`,
    fragmentShader: `varying vec3 vL, vO; uniform float uLid, uPupil, uOut; uniform vec3 uGaze; ${RIG.split('vec3 rig')[0]}
void main(){ vec3 l = normalize(vL), g = normalize(uGaze+vec3(uOut*.08,0.,0.));
  vec3 x = normalize(cross(vec3(0.,0.,1.),g)), y = cross(g,x); vec2 p = vec2(dot(l,x),dot(l,y)); float r = min(acos(clamp(dot(l,g),-1.,1.))/1.75,1.), a = atan(p.y,p.x);
  vec3 c = mix(vec3(.60,.25,.05), vec3(.22,.07,.012), smoothstep(.45,.98,r)); c = mix(c, vec3(.80,.43,.11), .55*smoothstep(-.1,-.7,p.y)*smoothstep(.95,.5,r));
  c *= .85+.25*sin(a*23.+sin(a*7.)*2.)*smoothstep(.3,.6,r);
  if(dot(l,g)>0.) c = mix(c, vec3(.004), smoothstep(uPupil+.03,uPupil,length(p*vec2(1.2,1.))));
  c *= mix(1.,.45,smoothstep(.05,.55,l.z));
  vec3 hl = normalize(vec3(-.36,-.86,.42)); c += smoothstep(.985,.992,dot(l,hl))*.95; c += smoothstep(.80,1.,dot(l,normalize(vec3(.4,-.85,-.3))))*.05;
  float cv = .22*l.x*l.x*uLid; float lid = mix(.95,-.32,uLid)+cv, low = mix(-.95,-.36,uLid)+cv;
  if(l.z > lid || l.z < low){ float e = min(abs(l.z-lid),abs(l.z-low)); float hr = .82+.18*sin(l.x*95.+sin(l.z*31.)*1.7); c = mix(vec3(.03), vec3(.47,.455,.44)*hr*(.75+.35*l.z), smoothstep(.02,.12,e)); }
  gl_FragColor=vec4(c,1.); ${TAIL} }` }));
  m.position.set(...e.c); head.add(m);
}

// ---------- het huis: woonkamer, eettafel en keuken (de bank kijkt naar +z, de tv hangt op +z)
const KS = .31;                       // Fox is een kitten: klein ten opzichte van de kamer
turn.scale.setScalar(KS);
const hemi = new T.HemisphereLight('#fff9f0', '#98897a', 2.7); scene.add(hemi); const sun = new T.DirectionalLight('#fff3e2', 1.5); sun.position.set(2, 3, 1); scene.add(sun);
const tex = (w, h, draw, rx = 1, ry = 1) => { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d')); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 8; t.wrapS = t.wrapT = T.RepeatWrapping; t.repeat.set(rx, ry); return t; };
const std = (color, roughness = .9) => new T.MeshStandardMaterial({ color, roughness });
const add = (geo, mat, x, y, z, parent = scene) => { const m = new T.Mesh(geo, typeof mat === 'string' ? std(mat) : mat); m.position.set(x, y, z); parent.add(m); return m; };
const box = (w, h, d, mat, x, y, z, r = .02, parent = scene) => add(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.1, h / 2.1, d / 2.1)), mat, x, y, z, parent);
const cyl = (a, b, h, mat, x, y, z, parent = scene, n = 40) => add(new T.CylinderGeometry(a, b, h, n), mat, x, y, z, parent);
const ballM = (r, mat, x, y, z, parent = scene) => add(new T.SphereGeometry(r, 20, 14), mat, x, y, z, parent);
const flat = (w, d, x, y, z, mat) => { const m = add(new T.PlaneGeometry(w, d), mat, x, y, z); m.rotation.x = -Math.PI / 2; return m; };
const blob = (w, d, x, z, a) => { const m = flat(w, d, x, .002 + a * .003, z, new T.MeshBasicMaterial({ transparent: true, depthWrite: false, map: tex(128, 128, g => { const r = g.createRadialGradient(64, 64, 4, 64, 64, 64); r.addColorStop(0, `rgba(30,20,16,${a})`); r.addColorStop(.45, `rgba(30,20,16,${a*.7})`); r.addColorStop(1, 'rgba(30,20,16,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); }) })); return m; };
const ribs = (r0, r1, h, mat, x, y, z, parent) => { const g = new T.CylinderGeometry(r0, r1, h, 96, 1, true), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const k = i % 97 % 2 ? 1 : .955; p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } g.computeVertexNormals(); return add(g, mat, x, y, z, parent); };
// OCC: grote meubels die even verdwijnen als ze voor de camera staan
const OCC = [], groep = () => { const g = new T.Group(); scene.add(g); OCC.push({ g, box: null }); return g; };
// SOLID: rechthoeken waar Fox niet doorheen kan maar wel op kan springen (x0, x1, z0, z1, hoogte)
const SOLID = [], solid = (x, z, w, d, h, onder = 0) => SOLID.push([x - w / 2, x + w / 2, z - d / 2, z + d / 2, h, onder]), rondS = (x, z, q, h, onder = 0) => SOLID.push([x - q, x + q, z - q, z + q, h, onder, q]);   // onder: hoogte waar Fox onderdoor kan
// de ruimte is een L: woonkamer plus een smallere keuken
const X0 = -8.6, XK = -2.9, X1 = 3.0, Z0 = -3.5, ZK = -1.7, Z1 = 2.6;
let deurOpen = false;                 // de witte deur: gaat pas open met de sleutel
const isIn = (x, z, m = .2) => (deurOpen && x > -3.75 + m && x < XK + .25 && z > -3.40 + m && z < -2.76 - m) || x > X0 + m && x < X1 - m && z < Z1 - m && z > (x > XK + m ? Z0 : ZK) + m;
const clampIn = (x, z, m) => { x = clamp(x, X0 + m, X1 - m); return [x, clamp(z, (x > XK + m ? Z0 : ZK) + m, Z1 - m)]; };

// ---------- gereedschap voor de kamer: vaste toevalsgetallen, stoffen en zachte vormen
const toeval = s => () => { s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const mst = (map, o = {}) => new T.MeshStandardMaterial({ map, roughness: .9, ...o }), meng = (a, b, t) => a + (b - a) * t, trap = (a, b, x) => { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };
// uv op ware grootte (meters), zodat elke stof overal dezelfde korrel heeft
const maatUV = (g, k = 1) => { if (!g.attributes.normal) g.computeVertexNormals(); const p = g.attributes.position, n = g.attributes.normal, u = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { const x = Math.abs(n.getX(i)), y = Math.abs(n.getY(i)), z = Math.abs(n.getZ(i)); u[i * 2] = (x > y && x > z ? p.getZ(i) : p.getX(i)) * k; u[i * 2 + 1] = (y > x && y > z ? p.getZ(i) : p.getY(i)) * k; } g.setAttribute('uv', new T.BufferAttribute(u, 2)); return g; };
// zacht kussen: doos met ronde randen die een beetje bol staat
function kus(w, h, d, r, mat, x, y, z, parent, bol = 0, vorm = null, k = 1.6, n = 14) {
  const g = new T.BoxGeometry(w, h, d, n, Math.max(4, n * h / w | 0), Math.max(4, n * d / w | 0)), p = g.attributes.position, q = new T.Vector3(), c = new T.Vector3(); r = Math.min(r, w / 2.01, h / 2.01, d / 2.01);
  for (let i = 0; i < p.count; i++) { q.fromBufferAttribute(p, i); const ux = q.x / w * 2, uy = q.y / h * 2, uz = q.z / d * 2; c.set(clamp(q.x, r - w / 2, w / 2 - r), clamp(q.y, r - h / 2, h / 2 - r), clamp(q.z, r - d / 2, d / 2 - r)); q.sub(c); if (q.lengthSq() > 1e-12) q.setLength(r); q.add(c);
    if (bol) { if (Math.abs(uy) > .98) q.y += Math.sign(uy) * bol * (1 - ux * ux) * (1 - uz * uz); if (Math.abs(uz) > .98) q.z += Math.sign(uz) * bol * (1 - ux * ux) * (1 - uy * uy); } if (vorm) vorm(q, ux, uy, uz); p.setXYZ(i, q.x, q.y, q.z); }
  g.computeVertexNormals(); naadloos(g); return add(maatUV(g, k), mat, x, y, z, parent);
}
function naadloos(g) { const p = g.attributes.position, n = g.attributes.normal, m = new Map(); for (let i = 0; i < p.count; i++) { const k = [p.getX(i), p.getY(i), p.getZ(i)].map(v => Math.round(v * 5e3)).join(); const e = m.get(k); if (e) { e[0] += n.getX(i); e[1] += n.getY(i); e[2] += n.getZ(i); e[3].push(i); } else m.set(k, [n.getX(i), n.getY(i), n.getZ(i), [i]]); } for (const [x, y, z, l] of m.values()) { const s = Math.hypot(x, y, z) || 1; for (const i of l) n.setXYZ(i, x / s, y / s, z / s); } }
const buis = (pts, r, mat, parent = scene, n = 24, m = 6) => add(new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(p => new T.Vector3(...p))), n, r, m), mat, 0, 0, 0, parent);
const lathe = (pts, mat, x, y, z, parent = scene, n = 40) => add(new T.LatheGeometry(pts.map(p => new T.Vector2(...p)), n), mat, x, y, z, parent);
// slinger van folie: honderden dunne sprietjes langs een lijn
function slinger(pts, cols, r, n, parent = scene, s = 77, met = .4) { const rn = toeval(s), c = new T.CatmullRomCurve3(pts.map(p => new T.Vector3(...p))), im = new T.InstancedMesh(new T.BoxGeometry(.0022, 1, .0045), new T.MeshStandardMaterial({ roughness: .3, metalness: met }), n), o = new T.Object3D(), k = new T.Color(), up = new T.Vector3(0, 1, 0), d = new T.Vector3(); for (let i = 0; i < n; i++) { const p = c.getPoint(rn()); d.set(rn() - .5, rn() - .5, rn() - .5).normalize(); o.quaternion.setFromUnitVectors(up, d); o.scale.set(1, r * (.7 + rn() * .5), 1); o.position.copy(p).addScaledVector(d, r * .45); o.updateMatrix(); im.setMatrixAt(i, o.matrix); im.setColorAt(i, k.set(cols[rn() * cols.length | 0])); } parent.add(im); return im; }
// ruis op een doek: veel kleine vlekjes over de rand heen, zodat het naadloos herhaalt
const spat = (g, W, H, n, cols, a, b, s, rek = 1) => { const rn = toeval(s); for (let i = 0; i < n; i++) { const x = rn() * W, y = rn() * H, q = a + rn() * (b - a); g.fillStyle = cols[rn() * cols.length | 0]; const h = rn() * 3; for (const X of [x, x - W]) for (const Y of [y, y - H]) { if (X + q * rek < 0 || Y + q * rek < 0) continue; g.beginPath(); g.ellipse(X, Y, q * rek, q, rek > 1 ? 0 : h, 0, 7); g.fill(); } } };
const grijs = (w, h, draw, rx, ry) => { const t = tex(w, h, draw, rx, ry); t.colorSpace = T.NoColorSpace; return t; };

// ---------- vloer: echte visgraat van eiken planken (12 bij 60 cm)
const VT = 1.697, vloerT = hoogte => (hoogte ? grijs : tex)(1536, 1536, g => {
  const S = 1536 / VT, Wp = .12 * S, n = 5, ST = 1536; g.fillStyle = hoogte ? '#000' : '#75634f'; g.fillRect(0, 0, ST, ST); g.translate(ST / 2, ST / 2); g.rotate(Math.PI / 4);
  const plank = (x, y, w, h, z) => { const rn = toeval(z), l = w > h, L_ = l ? w : h, B_ = l ? h : w, t = rn(); g.save(); g.translate(x, y); if (!l) { g.translate(B_, 0); g.rotate(Math.PI / 2); } g.beginPath(); g.rect(1.3, 1.3, L_ - 2.6, B_ - 2.6); g.clip();
    if (hoogte) { g.fillStyle = `rgb(${200 + t * 40 | 0},0,0)`; g.fillStyle = '#c8c8c8'; g.fillRect(0, 0, L_, B_); g.strokeStyle = 'rgba(90,90,90,.35)'; g.lineWidth = 1; for (let i = 0; i < 16; i++) { const q = rn() * B_; g.beginPath(); g.moveTo(0, q); g.bezierCurveTo(L_ * .3, q + rn() * 8 - 4, L_ * .6, q + rn() * 8 - 4, L_, q); g.stroke(); } }
    else { const v = (t - .5) * 26, w_ = (rn() - .5) * 8; g.fillStyle = `rgb(${172 + v + w_ | 0},${152 + v | 0},${130 + v - w_ | 0})`; g.fillRect(0, 0, L_, B_); for (let i = 0; i < 34; i++) { const q = rn() * B_, f = rn(); g.strokeStyle = f < .55 ? `rgba(106,84,62,${.05 + rn() * .11})` : `rgba(226,208,184,${.05 + rn() * .10})`; g.lineWidth = .6 + rn() * 2.6; g.beginPath(); g.moveTo(-4, q); g.bezierCurveTo(L_ * .3, q + rn() * 16 - 8, L_ * .65, q + rn() * 16 - 8, L_ + 4, q + rn() * 6 - 3); g.stroke(); }
      if (rn() < .55) { const kx = L_ * (.15 + rn() * .7), ky = B_ * (.25 + rn() * .5); for (let i = 6; i > 0; i--) { g.strokeStyle = `rgba(92,68,48,${.10 + .05 * (6 - i)})`; g.lineWidth = 1.6; g.beginPath(); g.ellipse(kx, ky, i * 6.5, i * 2.3, 0, 0, 7); g.stroke(); } g.fillStyle = 'rgba(74,52,36,.55)'; g.beginPath(); g.ellipse(kx, ky, 5, 2.6, 0, 0, 7); g.fill(); } }
    g.restore(); };
  for (let s = -3; s < 4; s++) for (let k = -26; k < 27; k++) { let c = ((s % 2) + 2) % 2, kk = k + (s - c) * n; kk = ((kk % 10) + 10) % 10; const z = 1 + kk * 7 + c * 131, x = (k + 2 * n * s) * Wp, y = k * Wp; plank(x, y, n * Wp, Wp, z * 17); plank(x + n * Wp, y + (1 - n) * Wp, Wp, n * Wp, z * 17 + 5003); }
}, 11.6 / VT, 6.1 / VT);
const vloerM = mst(vloerT(false), { roughness: .52, bumpMap: vloerT(true), bumpScale: .55 }); const vloerV = flat(11.6, 6.1, -2.8, -.022, -.45, vloerM);
// kleed met bogen in relief: koord naast koord, met een smalle donkere naad ertussen
const VK = { w: 2.95, d: 2.60, x: -.05, z: .30 };
const kleedT = hoogte => (hoogte ? grijs : tex)(2048, 1805, g => { const S = 2048 / VK.w, X = x => (x - VK.x + VK.w / 2) * S, Y = z => (z - VK.z + VK.d / 2) * S, B0 = hoogte ? '#3a3a3a' : '#82766a';
  const rings = (cx, cz, r0, st) => { g.lineWidth = st * S * .80; for (let r = r0; r < 5.2; r += st) { g.strokeStyle = hoogte ? '#d6d6d6' : ['#c3b6a3', '#bfb29f', '#c7baa8'][Math.round(r / st) % 3]; g.beginPath(); g.arc(X(cx), Y(cz), r * S, 0, 7); g.stroke(); if (hoogte) { g.lineWidth = st * S * .34; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = st * S * .80; } } };
  const vak = (pad, cx, cz, r0) => { g.save(); g.beginPath(); pad(); g.clip(); g.fillStyle = B0; g.fillRect(0, 0, 2048, 1805); rings(cx, cz, r0, .030); g.restore(); };
  vak(() => g.rect(0, 0, 2048, 1805), 1.9, -1.35, .02); vak(() => g.arc(X(-1.75), Y(-1.35), 2.2 * S, 0, 7), -1.75, -1.35, .02); vak(() => g.arc(X(-1.15), Y(1.75), 1.45 * S, 0, 7), -1.15, 1.75, .02); vak(() => g.arc(X(.95), Y(.75), .62 * S, 0, 7), .95, .75, .01); vak(() => { g.moveTo(X(.95), Y(.13)); g.lineTo(2048, Y(.13)); g.lineTo(2048, Y(1.37)); g.lineTo(X(.95), Y(1.37)); g.arc(X(.95), Y(.75), .62 * S, Math.PI / 2, Math.PI * 1.5); }, .95, .75, .01);
  if (!hoogte) { spat(g, 2048, 1805, 9000, ['rgba(255,246,230,.10)', 'rgba(70,58,48,.10)'], 1, 3.4, 5); g.strokeStyle = '#5b5148'; g.lineWidth = 30; g.strokeRect(0, 0, 2048, 1805); } });
const kleedM = mst(kleedT(false), { roughness: 1, bumpMap: kleedT(true), bumpScale: 1.6 }); const kleedV = flat(VK.w, VK.d, VK.x, -.004, VK.z, kleedM); { const r = std('#5b5148', 1); for (const s of [-1, 1]) { box(VK.w + .012, .016, .012, r, VK.x, -.011, VK.z + s * VK.d / 2, .003); box(.012, .016, VK.d, r, VK.x + s * VK.w / 2, -.011, VK.z, .003); } }

// ---------- wanden, plafond en gordijnen
const linnen = tex(256, 256, g => { g.fillStyle = '#c0b29d'; g.fillRect(0, 0, 256, 256); spat(g, 256, 256, 2600, ['rgba(255,246,230,.035)', 'rgba(92,76,60,.03)'], .8, 2.2, 9); }, 4, 2);
const beige = mst(linnen, { roughness: 1 }), zwart = std('#1e1d1f', .6), eik = std('#6a4a3a', .65), steen = std('#d9b7a4', .35), kastje = std('#3d3a36', .7);
const scherven = tex(1536, 1024, g => { const W = 1536, H = 1024, rn = toeval(41); g.fillStyle = '#6a6458'; g.fillRect(0, 0, W, H); const N = 150, P = Array.from({ length: N }, () => [rn() * W, rn() * H]), ruw = [];
  for (let i = 0; i < 520; i++) { const [cx0, cy0] = i < N ? P[i] : [rn() * W, rn() * H], r = 46 + rn() * 74, a0 = rn() * 6.3, m = 4 + (rn() * 3 | 0), toon = rn(), col = toon < .45 ? [78, 73, 63] : toon < .78 ? [114, 107, 92] : [170, 158, 130], h = rn() * 3.14; const vs = Array.from({ length: m }, (_, k) => { const a = a0 + (k + rn() * .5) / m * 6.283, q = r * (.7 + rn() * .4); return [Math.cos(a) * q, Math.sin(a) * q * .85]; });
    for (const X of [cx0, cx0 - W, cx0 + W]) for (const Y of [cy0, cy0 - H, cy0 + H]) { if (X < -130 || Y < -130 || X > W + 130 || Y > H + 130) continue; g.save(); g.translate(X, Y); g.beginPath(); vs.forEach(v => g.lineTo(v[0], v[1])); g.closePath(); g.clip(); g.fillStyle = `rgba(${col},.36)`; g.fillRect(-130, -130, 260, 260); g.rotate(h); const q = toeval(i * 9 + 3); for (let y = -130; y < 130; y += 5) { g.fillStyle = q() < .5 ? `rgba(196,182,146,${q() * .11})` : `rgba(38,34,28,${q() * .13})`; g.fillRect(-130, y, 260, 1.5 + q() * 2.6); } g.restore(); } } }, 8.4 / 2.4, 3 / 1.6);
const schors = tex(1024, 1024, g => { g.fillStyle = '#82766a'; g.fillRect(0, 0, 1024, 1024); const rn = toeval(8); for (let i = 0; i < 5200; i++) { const x = rn() * 1024, y = rn() * 1024, w = 2 + rn() * 7, h = 10 + rn() * 46; g.fillStyle = rn() < .5 ? `rgba(58,49,41,${.06 + rn() * .16})` : `rgba(184,170,150,${.06 + rn() * .17})`; for (const Y of [y, y - 1024]) { g.beginPath(); g.ellipse(x, Y, w / 2, h / 2, (rn() - .5) * .3, 0, 7); g.fill(); } } }, 4, 2);
const wand = (len, x, z, ry, mat, plint = '#1f1d1d') => { const m = add(new T.PlaneGeometry(len, 3), mat, x, 1.48, z); m.rotation.y = ry; const p = add(new T.BoxGeometry(len, .11, .014), std(plint, .5), x + Math.sin(ry) * .008, .035, z + Math.cos(ry) * .008); p.rotation.y = ry; return m; };
wand(5.9, .05, Z0, 0, beige); { const n = scene.children.length; wand(5.7, -5.75, ZK, 0, new T.MeshStandardMaterial({ map: schors, roughness: 1 })); const g = groep(); g.add(...scene.children.slice(n, -1)); } wand(4.3, X0, .45, Math.PI / 2, beige);
const tvMuur = mst(scherven, { roughness: .62 }); const tvV = wand(8.4, -1.2, Z1, Math.PI, tvMuur); wand(6.1, X1, -.45, -Math.PI / 2, beige);
const PH = 2.62; { const p = add(new T.PlaneGeometry(11.6, 6.1), new T.MeshStandardMaterial({ color: '#cfc6b8', roughness: 1, emissive: '#cfc6b8', emissiveIntensity: .30 }), -2.8, PH, -.45); p.rotation.x = Math.PI / 2; }
// gordijn: diepe plooien die onderaan iets uitwaaieren
const gordT = tex(512, 512, g => { g.fillStyle = '#c4b5a1'; g.fillRect(0, 0, 512, 512); const rn = toeval(12); for (let i = 0; i < 1500; i++) { g.fillStyle = rn() < .5 ? `rgba(240,226,204,${rn() * .05})` : `rgba(96,80,66,${rn() * .05})`; if (rn() < .6) g.fillRect(rn() * 512, 0, 1 + rn() * 2, 512); else g.fillRect(0, rn() * 512, 512, 1); } }, 1, 1), gordM = mst(gordT, { roughness: 1, side: T.DoubleSide, vertexColors: true });
const gordijn = (b, h, pl, die, s) => { const rn = toeval(s), n = Math.round(b / pl), fase = Array.from({ length: n + 2 }, () => .7 + rn() * .6), g = new T.PlaneGeometry(b, h, n * 12, 10), p = g.attributes.position, u = g.attributes.uv, kl = new Float32Array(p.count * 3); for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i) / h + .5, q = Math.max(0, x / b + .5) * n, k = Math.floor(q), f = q - k, a = meng(fase[k], fase[k + 1], f), w = Math.sin(q * 6.2832 + .5 * Math.sin(y * 3 + k)), z = die * a * (Math.sign(w) * Math.pow(Math.abs(w), .7)) * meng(1.15, .75, y); p.setZ(i, z); p.setX(i, x + .012 * Math.sin(y * 4 + k * 2.1) * (1 - y)); u.setXY(i, x * 1.6, y * h * .8); const l = meng(.55, 1.08, trap(-1.1, .75, z / die)); kl.set([l, l * .985, l * .965], i * 3); } g.setAttribute('color', new T.BufferAttribute(kl, 3)); g.computeVertexNormals(); return g; };
{ const gm = gordM.clone(); gm.side = T.FrontSide; add(gordijn(4.15, 2.52, .15, .045, 3), gm, X1 - .085, 1.262, -.15).rotation.y = -Math.PI / 2; box(.03, .04, 4.25, zwart, X1 - .085, 2.545, -.15, .008); }

// ---------- bank met kleedje: bruin suede, losse hoofdsteunen, hoge zwarte poten waar Fox onderdoor kruipt
const suedeT = tex(512, 512, g => { g.fillStyle = '#857b73'; g.fillRect(0, 0, 512, 512); spat(g, 512, 512, 420, ['rgba(160,150,140,.035)', 'rgba(74,66,60,.03)'], 14, 60, 21); spat(g, 512, 512, 5200, ['rgba(176,166,154,.09)', 'rgba(60,53,48,.10)'], .8, 2.4, 22); }), suede = mst(suedeT, { roughness: .88, bumpMap: suedeT, bumpScale: .5 });
const bank = groep(), sofa = suede, ZITP = [-1.07, .02, 1.11]; { const naad = std('#453a34', 1);
  for (const [i, x] of ZITP.entries()) { kus(1.085, .30, 1.00, .075, suede, x, .345, -1.955, bank, .014); const r = kus(1.085, .66, .25, .10, suede, x, .76, -2.36, bank, .018, (q, ux, uy, uz) => { if (uz > .6) q.z -= .016 * Math.pow(Math.max(0, Math.cos((q.x + .06) * 6.2832 / .155)), 14) * trap(.98, .8, Math.abs(ux)) * trap(-.95, -.5, uy); }, 1.6, 42); r.rotation.x = -.10; const k = kus(.90, .20, .235, .095, suede, x, 1.13, -2.405, bank, .010); k.rotation.x = -.10; for (const s of [-1, 1]) cyl(.010, .010, .10, zwart, x + s * .25, 1.03, -2.40, bank, 8);
    buis([[x - .50, .462, -1.4545], [x, .468, -1.4425], [x + .50, .462, -1.4545]], .0032, naad, bank, 16, 5); buis([[x - .50, .482, -2.18], [x, .492, -2.20], [x + .50, .482, -2.18]], .004, naad, bank, 16, 5); if (i) box(.006, .26, .78, naad, x - .545, .298, -1.93, .002, bank); }
  for (const s of [-1, 1]) { const x = s > 0 ? 1.80 : -1.76; kus(.29, .52, 1.06, .115, suede, x, .465, -1.94, bank, .012, (q, ux, uy) => { if (uy > 0) q.x += s * .02 * uy; }); buis([[x - s * .10, .24, -1.408], [x - s * .10, .62, -1.408], [x - s * .06, .715, -1.44]], .0032, naad, bank, 16, 5); for (const z of [-2.38, -1.50]) cyl(.030, .022, .21, zwart, x - s * .03, .105, z, bank, 18); } box(3.4, .02, .9, '#17151a', .02, .205, -1.95, .004, bank); }
{ const g = tex(512, 512, g => { g.fillStyle = '#4b483e'; g.fillRect(0, 0, 512, 512); const rn = toeval(4); for (let i = 0; i < 90; i++) { const x = rn() * 512, y = rn() * 512, r = 9 + rn() * 11, a = rn() * 6, n = 6; g.fillStyle = ['#c59f6c', '#d6b27e', '#b38a58'][i % 3]; for (const X of [x, x - 512]) for (const Y of [y, y - 512]) { g.beginPath(); for (let k = 0; k < n; k++) g.lineTo(X + Math.cos(a + k / n * 6.28) * r * (1 + .25 * Math.sin(k * 5 + i)), Y + Math.sin(a + k / n * 6.28) * r * .8); g.fill(); } } }), m = mst(g, { roughness: .6 });
  const sloop = (x, y, z, rx, ry, rz) => { const k = kus(.43, .43, .17, .02, m, x, y, z, bank, 0, (q, ux, uy) => { const f = Math.sqrt(Math.max(0, (1 - ux ** 4) * (1 - uy ** 4))); q.z = Math.sign(q.z) * Math.max(.004, .085 * f); const t = 1 - .06 * (Math.abs(ux) < .9 && Math.abs(uy) > .9 || Math.abs(uy) < .9 && Math.abs(ux) > .9 ? (1 - Math.min(ux * ux, uy * uy)) : 0); q.x *= t; q.y *= t; }, 2.4, 18); k.rotation.set(rx, ry, rz); }; sloop(-1.20, .70, -2.10, -.32, .10, .04); sloop(-1.48, .67, -1.86, -.25, 1.05, -.10); }
let dekenM = null; const REST = { x: -.42, z: -1.84 };      // het kleedje: een dikke fleece met een kuiltje voor Fox
{ const g = new T.PlaneGeometry(1.24, 1.18, 96, 92), p = g.attributes.position, rn = toeval(6), f = Array.from({ length: 7 }, () => [rn() * 6.3, 5 + rn() * 11, rn() * 6.3]); const kr = (x, z) => { let s = 0; for (const [a, k, o] of f) s += 1 - Math.abs(Math.sin((x * Math.cos(a) + z * Math.sin(a)) * k * .8 + o + 1.3 * Math.sin(x * 4 + o) * .6)); return Math.pow(s / 7, 2) * .23 + .035 * Math.pow(Math.abs(Math.sin(x * 13 + z * 5 + 2 * Math.sin(z * 7))), 3); };
  for (let i = 0; i < p.count; i++) { let x = p.getX(i), d = p.getY(i) + .59; x += .05 * Math.sin(d * 5 + 1) + .03 * Math.sin(d * 11); const rand = .06 * Math.sin(x * 9) + .035 * Math.sin(x * 21 + 2), dd = d * (1 + rand), over = Math.max(0, dd - .80), r = Math.hypot(x, d - .42), h = kr(x, d) * trap(.15, .36, r) + .008 * trap(.36, .15, r), rib = .004 * Math.sin(x * 160); p.setXYZ(i, REST.x + x, over ? .512 - over * .95 + h * .25 : .505 + h + rib, over ? -1.43 + h * .55 + rib : -2.22 + dd * .985); }
  g.computeVertexNormals(); const u = g.attributes.uv; for (let i = 0; i < u.count; i++) u.setXY(i, u.getX(i) * 5, u.getY(i) * 5); add(g, dekenM = new T.MeshStandardMaterial({ roughness: 1, side: T.DoubleSide, map: tex(256, 256, g => { g.fillStyle = '#c2b8ab'; g.fillRect(0, 0, 256, 256); spat(g, 256, 256, 3000, ['rgba(255,250,240,.20)', 'rgba(120,106,92,.13)'], 1, 3, 31); }) }), 0, 0, 0, bank); }
SOLID.push([-1.6, 1.64, -2.17, -1.48, .50, .20], [-1.61, 1.65, -2.50, -2.19, 1.09, .20], ...[-1.07, .02, 1.11].map(x => [x - .45, x + .45, -2.52, -2.27, 1.22, 1.0]), [1.64, 1.96, -2.24, -1.43, .74, .20], [-1.92, -1.60, -2.24, -1.43, .74, .20]);
for (const x of [-1.73, 1.77]) for (const z of [-2.38, -1.50]) SOLID.push([x - .03, x + .03, z - .03, z + .03, .20, 0]);
// zwarte bijzettafeltjes met drie poten
for (const [x, z, h, r] of [[-2.08, -1.10, .46, .19], [2.42, -1.98, .50, .20]]) { const g = groep(), m = std('#201e20', .42); lathe([[0, 0], [r * .96, 0], [r, .012], [r * .985, .03], [r * .95, .018], [0, .016]], m, x, h - .02, z, g, 48); for (let i = 0; i < 3; i++) { const a = i * 2.094 + .4, l = cyl(.012, .016, h, m, x + Math.cos(a) * r * .55, h / 2, z + Math.sin(a) * r * .55, g, 12); l.rotation.set(Math.sin(a) * .13, 0, -Math.cos(a) * .13); SOLID.push([x + Math.cos(a) * r * .72 - .02, x + Math.cos(a) * r * .72 + .02, z + Math.sin(a) * r * .72 - .02, z + Math.sin(a) * r * .72 + .02, h - .04, 0]); } rondS(x, z, r, h, h - .04); }

// ---------- oude houten kast uit India: verweerde deuren, blauwe stijlen, planken vol spullen
const oud = groep(), KX = -.15; OCC.at(-1).zacht = true;
const oudhout = tex(512, 1024, g => { const rn = toeval(17); g.fillStyle = '#75604f'; g.fillRect(0, 0, 512, 1024); for (let i = 0; i < 1500; i++) { const f = rn(); g.fillStyle = f < .45 ? `rgba(30,19,14,${.05 + rn() * .20})` : f < .85 ? `rgba(142,108,84,${.04 + rn() * .15})` : `rgba(122,74,58,${.04 + rn() * .10})`; g.fillRect(rn() * 512, rn() * 1024 - 60, 1 + rn() * 3.4, 30 + rn() * 210); } spat(g, 512, 1024, 130, ['rgba(20,13,10,.30)', 'rgba(170,140,112,.12)'], 2, 11, 18); }), hout = mst(oudhout, { roughness: .92, bumpMap: oudhout, bumpScale: 1.2 });
const verf = tex(256, 1024, g => { const rn = toeval(19); g.fillStyle = '#4a6e84'; g.fillRect(0, 0, 256, 1024); for (let i = 0; i < 700; i++) { const f = rn(); g.fillStyle = f < .5 ? `rgba(24,56,84,${rn() * .4})` : f < .82 ? `rgba(98,150,172,${rn() * .3})` : `rgba(74,48,34,${rn() * .75})`; g.fillRect(rn() * 256, rn() * 1024, 2 + rn() * 9, 4 + rn() * 46); } }), blauwM = mst(verf, { roughness: .85, bumpMap: verf, bumpScale: 1 });
{ const plank = (w, h, d, m, x, y, z, k = .9) => { const b = box(w, h, d, m, x, y, z, .008, oud); maatUV(b.geometry, k); return b; }, ijzer = std('#231d1b', .55), spijker = new T.SphereGeometry(.013, 10, 8), sp = [];
  for (const s of [-1, 1]) { const x = KX + s * 1.02; plank(.78, 2.44, .05, hout, x, 1.24, -3.42); plank(.84, .13, .17, hout, x, .055, -3.375); plank(.84, .10, .13, hout, x, 2.47, -3.40); for (const q of [-1, 1]) { plank(.085, 2.3, .035, hout, x + q * .345, 1.26, -3.385); for (let y = .25; y < 2.4; y += .215) sp.push([x + q * .345, y, -3.365]); } for (const y of [.17, .60, 1.05, 1.50, 1.95, 2.36]) { plank(.62, .075, .030, hout, x, y, -3.388); for (const q of [-.2, 0, .2]) sp.push([x + q, y, -3.371]); }
    for (let i = 0; i < 5; i++) plank(.58, .030, .018, hout, x, 1.99 + i * .066, -3.392).rotation.x = .45; for (const y of [1.18, 1.82]) for (const q of [-1, 1]) box(.12, .035, .010, ijzer, x + q * .30, y, -3.364, .003, oud); const r = add(new T.TorusGeometry(.045, .009, 10, 28), ijzer, x, 1.62, -3.345, oud); r.rotation.x = .1; ballM(.018, ijzer, x, 1.668, -3.355, oud);
    const goudk = std('#c8a03e', .5); for (const q of [-1, 1]) buis([[x, 1.585, -3.338], [x + q * .13, 1.44, -3.342], [x + q * .245, 1.31, -3.340]], .0028, goudk, oud, 8, 5); cyl(.009, .009, .54, goudk, x, 1.305, -3.342, oud, 10).rotation.z = Math.PI / 2;
    const bx = KX + s * .55; plank(.15, 2.5, .20, blauwM, bx, 1.24, -3.36); for (const y of [.12, .42, 1.30, 2.12, 2.36]) { plank(.185, .035, .235, blauwM, bx, y, -3.355); plank(.170, .018, .220, blauwM, bx, y + .032, -3.355); } for (const y of [.86, 1.72]) for (let k = 0; k < 6; k++) { const a = add(new T.SphereGeometry(.030, 14, 10), blauwM, bx, y - .17 + k * .068, -3.258, oud); a.scale.set(1.5 - Math.abs(k - 2.5) * .25, .85, .45); } }
  const im = new T.InstancedMesh(spijker, ijzer, sp.length), o = new T.Object3D(); sp.forEach((p, i) => { o.position.set(...p); o.scale.set(1, 1, .6); o.updateMatrix(); im.setMatrixAt(i, o.matrix); }); oud.add(im);
  const donker = mst(oudhout, { color: '#6e5a50', roughness: .95 }); plank(.95, 2.5, .03, donker, KX, 1.24, -3.485); plank(1.30, .16, .25, blauwM, KX, 2.50, -3.355); plank(1.0, .10, .22, hout, KX, 2.38, -3.36); for (const y of [.005, .62, 1.12, 1.62]) plank(.95, .035, .25, hout, KX, y, -3.36);
  // kerstdoeken: linnen met rode bies, een hert en een kerstboom
  const doek = hert => mst(tex(400, 960, g => { const rn = toeval(hert ? 5 : 6), c = (x, y, r, k) => { g.fillStyle = k; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); }; g.fillStyle = '#d2bc97'; g.fillRect(0, 0, 400, 960); spat(g, 400, 960, 900, ['rgba(255,240,214,.14)', 'rgba(140,108,72,.10)'], 1, 7, 50);
    for (let i = 0; i < 60; i++) { g.save(); g.translate(46 + rn() * 308, 40 + rn() * 74); g.rotate(rn() * 6.3); g.fillStyle = ['#3f6a42', '#577f4c', '#2f5236'][i % 3]; g.beginPath(); g.ellipse(0, 0, 21, 6, 0, 0, 7); g.fill(); g.restore(); } for (let i = 0; i < 16; i++) c(50 + rn() * 300, 54 + rn() * 66, 6 + rn() * 5, ['#b5222b', '#d9a441', '#c4313a'][i % 3]); for (const x of [110, 250]) { c(x, 104, 19, '#f3ead8'); c(x, 104, 6, '#d9a441'); }
    for (let i = 0; i < 34; i++) { const L_ = rn() < .5, x = L_ ? 40 + rn() * 34 : 326 + rn() * 34, y = 190 + rn() * 690; g.save(); g.translate(x, y); g.rotate(rn() * 6.3); g.fillStyle = i % 4 ? 'rgba(74,112,72,.75)' : 'rgba(181,34,43,.8)'; g.beginPath(); g.ellipse(0, 0, i % 4 ? 13 : 8, i % 4 ? 4 : 8, 0, 0, 7); g.fill(); g.restore(); }
    if (hert) { const vacht = '#9b7e66', licht_ = '#c9b39a'; g.lineCap = 'round'; g.strokeStyle = '#6d5442'; for (const s of [-1, 1]) { g.lineWidth = 9; g.beginPath(); g.moveTo(236 + s * 10, 372); g.quadraticCurveTo(236 + s * 78, 330, 236 + s * 62, 224); g.stroke(); g.lineWidth = 6; for (const [a, b, d, e] of [[52, 330, 96, 292], [70, 285, 112, 236], [30, 352, 26, 286]]) { g.beginPath(); g.moveTo(236 + s * a, b); g.quadraticCurveTo(236 + s * (a + d) / 2 + 8, (b + e) / 2 + 12, 236 + s * d, e); g.stroke(); } }
      const p = (k, f) => { g.fillStyle = k; g.beginPath(); f(); g.fill(); }; p(vacht, () => { g.moveTo(196, 476); g.bezierCurveTo(150, 480, 98, 500, 92, 560); g.bezierCurveTo(88, 620, 110, 640, 150, 642); g.bezierCurveTo(200, 646, 246, 640, 262, 590); g.bezierCurveTo(276, 540, 270, 470, 262, 432); g.lineTo(212, 424); }); for (const [x, y, dx, b] of [[104, 610, -12, 13], [136, 626, 4, 12], [214, 620, -4, 12], [244, 606, 12, 12]]) p(vacht, () => { g.moveTo(x - b, y - 30); g.lineTo(x + b, y - 30); g.lineTo(x + dx + 5, y + 180); g.lineTo(x + dx - 6, y + 180); }); p(licht_, () => g.ellipse(170, 634, 58, 10, 0, 0, 7)); p(vacht, () => g.ellipse(240, 404, 34, 42, .25, 0, 7)); p(licht_, () => g.ellipse(258, 434, 20, 24, .5, 0, 7)); for (const s of [-1, 1]) p(vacht, () => g.ellipse(238 + s * 46, 380, 23, 10, s * .35, 0, 7)); c(268, 446, 7, '#231815'); c(226, 400, 5, '#1a1210'); c(256, 398, 5, '#1a1210'); for (let i = 0; i < 9; i++) c(206 + i * 8.5, 366 + Math.sin(i * 1.4) * 9, 9, i % 2 ? '#b5222b' : '#cf3a40'); for (const [x, y] of [[176, 232], [298, 224], [142, 294], [332, 238], [158, 262], [318, 290]]) c(x, y, 8, '#b5222b'); }
    else { for (let i = 0; i < 520; i++) { const v = Math.sqrt(rn()), w = (rn() - .5) * 236 * v, y = 250 + v * 430; g.strokeStyle = ['#23472f', '#2f5f3c', '#3f7a4b'][i % 3]; g.lineWidth = 5; g.beginPath(); g.moveTo(200 + w * .8, y - 16); g.lineTo(200 + w * 1.08, y + 14); g.stroke(); } for (let i = 0; i < 30; i++) { const v = Math.sqrt(rn()); c(200 + (rn() - .5) * 210 * v, 262 + v * 410, 8, ['#c4313a', '#d9a441', '#f0e3c8'][i % 3]); } c(200, 240, 15, '#e0b04a'); for (const [x, y, w, h, k] of [[118, 690, 74, 58, '#b5222b'], [198, 676, 88, 74, '#a01d26'], [160, 726, 66, 40, '#e8dcc2'], [256, 724, 52, 40, '#c4313a']]) { g.fillStyle = k; g.fillRect(x, y, w, h); g.fillStyle = k === '#e8dcc2' ? '#b5222b' : '#e8dcc2'; g.fillRect(x + w / 2 - 5, y, 10, h); g.fillRect(x, y + h / 2 - 4, w, 8); } }
    for (let i = 0; i < 26; i++) { g.save(); g.translate(60 + rn() * 280, 858 + rn() * 50); g.rotate(rn() * 6.3); g.fillStyle = ['#3f6a42', '#b5222b', '#577f4c'][i % 3]; g.beginPath(); g.ellipse(0, 0, 16, 5, 0, 0, 7); g.fill(); g.restore(); } g.strokeStyle = '#a3262b'; g.lineWidth = 46; g.strokeRect(0, 0, 400, 960); g.fillStyle = 'rgba(250,236,214,.75)'; for (let y = 16; y < 960; y += 34) for (const x of [11, 389]) { g.beginPath(); g.arc(x, y, 3.4, 0, 7); g.fill(); } }), { roughness: 1, side: T.DoubleSide });
  for (const s of [-1, 1]) { const g = new T.PlaneGeometry(.50, 1.16, 10, 20), p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, .006 * Math.sin(p.getX(i) * 16 + p.getY(i) * 3)); g.computeVertexNormals(); add(g, doek(s < 0), KX + s * 1.02, .725, -3.338, oud); }
  // planken: gouden kaarsen, wolvenkop, plantje; daaronder glazen, lijstjes en boeken
  const kaars = new T.MeshStandardMaterial({ color: '#b99a5c', roughness: .35, metalness: .35 }); for (const [x, h] of [[-.36, .13], [-.27, .17], [.30, .15]]) { cyl(.033, .033, h, kaars, KX + x, 1.64 + h / 2, -3.30, oud, 24); cyl(.026, .026, .004, '#f1dfb4', KX + x, 1.641 + h, -3.30, oud, 20); ballM(.010, new T.MeshBasicMaterial({ color: '#ffd27a' }), KX + x, 1.662 + h, -3.30, oud).scale.y = 1.9; }
  { const w = new T.Group(); w.position.set(KX, 1.80, -3.37); oud.add(w); const m = std('#2e2a2a', .75), m2 = std('#443d3b', .8); add(new T.SphereGeometry(.115, 24, 16), m, 0, .04, 0, w).scale.set(1, 1.05, .62); for (const s of [-1, 1]) { const o = add(new T.ConeGeometry(.045, .13, 5), m, s * .075, .175, 0, w); o.rotation.z = -s * .22; for (let i = 0; i < 9; i++) { const t = add(new T.ConeGeometry(.024, .13, 4), i % 2 ? m : m2, s * (.085 + .014 * (i % 3)), .06 - i * .024, .02, w); t.rotation.set(.3, 0, Math.PI - s * (.55 - i * .05)); } ballM(.010, '#d8a33a', s * .040, .045, .072, w); const b = box(.055, .014, .02, m2, s * .042, .066, .072, .004, w); b.rotation.z = s * .35; } const sn = add(new T.CylinderGeometry(.030, .052, .11, 10), m2, 0, -.012, .095, w); sn.rotation.x = Math.PI / 2 - .15; ballM(.018, '#0f0d0d', 0, .002, .15, w).scale.set(1.2, .8, .7); }
  cyl(.028, .022, .045, '#3f7f74', KX + .19, 1.66, -3.30, oud, 18); for (let i = 0; i < 9; i++) { const l = ballM(.018, '#4f8f6c', KX + .19 + Math.cos(i * 2.4) * .024, 1.70 + i * .004, -3.30 + Math.sin(i * 2.4) * .024, oud); l.scale.set(1, .35, .7); } box(.13, .09, .012, '#e9e4d8', KX + .33, 1.685, -3.255, .003, oud); box(.105, .065, .004, '#7fae93', KX + .33, 1.685, -3.248, .001, oud);
  const teal = new T.MeshStandardMaterial({ color: '#2f7f86', roughness: .15, metalness: .2 }); for (const x of [-.27, -.08]) cyl(.036, .030, .085, teal, KX + x, 1.18, -3.29, oud, 22); for (const [x, w, h, c] of [[-.32, .11, .15, '#e6e0d2'], [-.16, .12, .17, '#f0ede4'], [.18, .15, .21, '#d9d3c4'], [.29, .12, .11, '#d8b23f']]) box(w, h, .010, c, KX + x, 1.14 + h / 2, -3.43, .003, oud).rotation.x = -.12; box(.13, .075, .09, '#d05a86', KX + .29, 1.175, -3.29, .008, oud); for (let i = 0; i < 6; i++) ballM(.020, ['#c9a06b', '#b5222b', '#6d8fa3'][i % 3], KX - .02 + i * .037, 1.157, -3.27 + (i % 2) * .03, oud).scale.y = 1 + i % 3 * .3;
  { const t = tex(512, 80, g => { g.fillStyle = '#1b1719'; g.fillRect(0, 0, 512, 80); g.fillStyle = '#e0559a'; g.font = '900 58px system-ui,sans-serif'; g.textAlign = 'center'; g.fillText('ADVENT', 256, 61); }); box(.48, .075, .20, '#1b1719', KX - .02, .775, -3.33, .005, oud); add(new T.PlaneGeometry(.46, .07), mst(t), KX - .02, .775, -3.2285, oud); for (let i = 0; i < 4; i++) box(.34 - i * .02, .022, .17, ['#d9cfbd', '#5d7f8c', '#8a4b6b', '#e8d9c2'][i], KX - .04 + i * .01, .650 + i * .024, -3.33, .003, oud); box(.30, .12, .14, '#c8bda9', KX - .10, .875, -3.35, .006, oud); }
  for (const [x, c, h] of [[.28, '#c98a3a', .10], [.36, '#7c3b6b', .16], [-.38, '#d0508a', .07]]) lathe([[0, 0], [.03, 0], [.045, h * .4], [.03, h * .8], [.036, h]], std(c, .4), KX + x, .638, -3.29, oud, 24); }
for (const s of [-1, 1]) solid(KX + s * .9625, -3.36, .975, .3, 3); solid(KX, -3.36, .95, .3, 3, .60);

// ---------- hoek met de deur, vitrinekast, folieslinger en witte kruk
{ const v = groep(), rt = tex(512, 512, g => { g.fillStyle = '#54443c'; g.fillRect(0, 0, 512, 512); spat(g, 512, 512, 260, ['rgba(92,48,34,.10)', 'rgba(22,14,13,.09)', 'rgba(120,78,58,.06)'], 14, 80, 60); spat(g, 512, 512, 1500, ['rgba(130,86,66,.13)', 'rgba(14,9,8,.22)'], .8, 3, 61); }), roest = mst(rt, { roughness: .5, metalness: .35 }), glas = new T.MeshStandardMaterial({ color: '#8fa09d', roughness: .06, transparent: true, opacity: .16, depthWrite: false }), bk = (w, h, d, x, y, z, r = .01) => maatUV(box(w, h, d, roest, x, y, z, r, v).geometry, 1.4);
  bk(.42, .82, .97, XK + .22, .50, -2.12); bk(.45, .07, 1.0, XK + .225, .055, -2.12, .02); bk(.45, .035, 1.0, XK + .225, .925, -2.12, .012); bk(.03, 1.15, .95, XK + .02, 1.5, -2.12); bk(.45, .07, 1.0, XK + .225, 2.09, -2.12, .02); for (const z of [-2.58, -2.12, -1.66]) bk(.40, 1.14, .05, XK + .22, 1.49, z); for (const z of [-2.36, -1.88]) bk(.006, .70, .40, XK + .432, .52, z, .003); for (const z of [-2.585, -2.155, -2.085, -1.655]) bk(.03, 1.14, .055, XK + .425, 1.49, z, .008); for (const y of [.975, 2.03]) bk(.03, .06, .94, XK + .425, y, -2.12, .01); for (const z of [-2.17, -2.07]) cyl(.008, .008, .09, '#8b7b62', XK + .452, 1.40, z, v, 10);
  bk(.38, .018, .9, XK + .21, 1.47, -2.12, .004); add(new T.PlaneGeometry(.92, 1.08), glas, XK + .425, 1.48, -2.12, v).rotation.y = Math.PI / 2;
  const wijn = new T.MeshStandardMaterial({ color: '#dfeae8', roughness: .05, transparent: true, opacity: .38, side: T.DoubleSide, depthWrite: false }), kelk = new T.LatheGeometry([[.028, 0], [.004, .006], [.004, .075], [.020, .088], [.036, .12], [.037, .15], [.030, .19]].map(p => new T.Vector2(...p)), 18), im = new T.InstancedMesh(kelk, wijn, 18), o = new T.Object3D(); for (let i = 0; i < 18; i++) { o.position.set(XK + .13 + (i % 2) * .16, i < 9 ? 1.482 : .945, -2.50 + (i % 9) * .092); o.updateMatrix(); im.setMatrixAt(i, o.matrix); } v.add(im); for (let i = 0; i < 3; i++) { lathe([[0, 0], [.036, 0], [.036, .17], [.014, .22], [.014, .28], [0, .28]], std(['#1d2f22', '#2a1a1c', '#1b2738'][i], .15), XK + .26, .945, -2.52 + i * .085, v, 20); cyl(.0368, .0368, .07, '#e6e0d2', XK + .26, 1.04, -2.52 + i * .085, v, 20); }
  slinger([[XK + .05, 2.55, -2.66], [XK + .06, 2.15, -2.67], [XK + .05, 1.75, -2.66], [XK + .06, 1.42, -2.665]], ['#b3202a', '#8f1520', '#d8434b'], .075, 700, v, 71);
  solid(XK + .22, -2.12, .44, .95, 2.1); }
{ const wit = std('#d9d2c5', .5), chr = new T.MeshStandardMaterial({ color: '#b9babd', roughness: .22, metalness: .75 }); lathe([[0, 0], [.165, 0], [.178, .018], [.178, .040], [.165, .055], [0, .062]], wit, -2.45, .438, -2.80, scene, 48); cyl(.022, .022, .36, chr, -2.45, .26, -2.80); cyl(.030, .030, .14, chr, -2.45, .12, -2.80); for (let i = 0; i < 4; i++) { const l = box(.21, .022, .035, chr, -2.45 + Math.cos(i * 1.571 + .5) * .10, .035, -2.80 + Math.sin(i * 1.571 + .5) * .10, .006); l.rotation.set(0, -i * 1.571 - .5, -.12, 'YXZ'); }
  rondS(-2.45, -2.80, .178, .50, .42); rondS(-2.45, -2.80, .10, .42); const k = std('#e2dbce', .6); for (const z of [-3.425, -2.735]) box(.045, 1.86, .06, k, XK + .02, .91, z, .006); box(.045, .06, .75, k, XK + .02, 1.80, -3.08, .006); }
// witte koelunit hoog aan de muur
{ const a = groep(), w = std('#e4e0d7', .4); box(.84, .28, .19, w, 2.05, 2.34, -3.40, .05, a); box(.76, .035, .02, '#b9b5ab', 2.05, 2.235, -3.303, .004, a); }

// ---------- kooi met het knaagdier, op een zwart bewerkt kastje
const CAGE = { x: 2.42, z: -3.08 }, kooi = groep(); kooi.position.set(CAGE.x, .23, CAGE.z); kooi.rotation.y = -Math.PI / 2;
{ const zw = std('#1c1b1c', .5), ct = tex(512, 256, g => { g.fillStyle = '#1b1a1b'; g.fillRect(0, 0, 512, 256); const rn = toeval(33); for (let i = 0; i < 70; i++) { g.save(); g.translate(40 + rn() * 432, 30 + rn() * 196); g.rotate(rn() * 6.3); g.fillStyle = `rgba(196,192,184,${.18 + rn() * .3})`; for (let k = 0; k < 5; k++) { g.rotate(1.257); g.beginPath(); g.ellipse(10, 0, 10, 4, 0, 0, 7); g.fill(); } g.restore(); } g.strokeStyle = 'rgba(190,184,172,.25)'; g.lineWidth = 5; g.strokeRect(16, 16, 480, 224); }), kast = box(.56, .34, .92, zw, 0, .09, 0, .02, kooi), voor = add(new T.PlaneGeometry(.86, .30), mst(ct, { roughness: .6 }), .2815, .09, 0, kooi); voor.rotation.y = Math.PI / 2; add(new T.PlaneGeometry(.50, .30), voor.material, 0, .09, .4615, kooi); { const q = add(new T.PlaneGeometry(.50, .30), voor.material, 0, .09, -.4615, kooi); q.rotation.y = Math.PI; } box(.62, .03, 1.0, zw, 0, .275, 0, .01, kooi); for (const x of [-1, 1]) for (const z of [-1, 1]) lathe([[.018, 0], [.030, .012], [.020, .04], [.034, .09], [.030, .15]], zw, x * .24, -.23, z * .42, kooi, 14); }
kus(.56, .13, .94, .03, std('#4a525a', .55), 0, .35, 0, kooi, 0, (q, ux, uy) => { if (uy < 0) { q.x *= .94; q.z *= .96; } });
{ const w = []; for (let i = 0; i <= 22; i++) for (const s of [-1, 1]) w.push([.004, .32, .004, s * .265, .57, -.44 + i * .04]); for (let i = 0; i <= 13; i++) for (const s of [-1, 1]) w.push([.004, .32, .004, -.265 + i * .0408, .57, s * .44]); for (let i = 0; i <= 22; i++) w.push([.53, .004, .004, 0, .73, -.44 + i * .04]); for (const y of [.42, .50, .58, .66, .73]) { for (const s of [-1, 1]) w.push([.006, .006, .89, s * .265, y, 0], [.53, .006, .006, 0, y, s * .44]); }
  const im = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), std('#e6e6e2', .4), w.length), o = new T.Object3D(); w.forEach(([a, b, c, x, y, z], i) => { o.position.set(x, y, z); o.scale.set(a, b, c); o.updateMatrix(); im.setMatrixAt(i, o.matrix); }); kooi.add(im);
  const rz = std('#d8578c', .9); for (const s of [-1, 1]) { const t = box(.24, .008, .20, rz, 0, .53, -.24 + s * .07, .003, kooi); t.rotation.x = s * 1.0; } const st = tex(128, 128, g => { g.fillStyle = '#c9ab72'; g.fillRect(0, 0, 128, 128); const rn = toeval(3); for (let i = 0; i < 500; i++) { g.strokeStyle = ['#e2cb95', '#a5854e', '#d8bd84'][i % 3]; g.beginPath(); const x = rn() * 128, y = rn() * 128, a = rn() * 6.3; g.moveTo(x, y); g.lineTo(x + Math.cos(a) * 14, y + Math.sin(a) * 14); g.stroke(); } }); box(.50, .012, .88, mst(st), 0, .415, 0, .004, kooi);
  kus(.36, .16, .52, .06, mst(st, { color: '#dfe6d2' }), -.02, .81, .14, kooi, .02, null, 4); kus(.37, .05, .53, .02, std('#24402f', .35), -.02, .875, .14, kooi, .01); for (let i = 0; i < 3; i++) box(.24, .012, .30, ['#7f99a3', '#93abb3', '#6d8791'][i], .02, .742 + i * .013, -.24, .004, kooi).rotation.y = i * .08; lathe([[0, .004], [.05, .004], [.065, .05], [.070, .05], [.055, 0], [0, 0]], std('#d97fa8', .5), .12, .765, -.36, kooi, 24); }
const pig = new T.Group(); pig.position.set(0 + .1, .46, 0 - .1); kooi.add(pig);
{ const o = std('#b9692f'), wh = std('#f4ece0'); let m = add(new T.SphereGeometry(.07, 24, 16), o, 0, 0, 0, pig); m.scale.set(.9, .85, 1.45); m = add(new T.SphereGeometry(.052, 20, 14), wh, 0, .008, .095, pig); m.scale.set(.95, .95, 1.1); for (const s of [-1, 1]) { add(new T.SphereGeometry(.009, 10, 8), '#120c0a', s * .038, .028, .118, pig); m = add(new T.SphereGeometry(.02, 12, 8), o, s * .036, .048, .075, pig); m.scale.y = .6; } add(new T.SphereGeometry(.008, 8, 6), '#c98078', 0, .005, .152, pig); }
solid(CAGE.x, CAGE.z, 1.0, .62, .96); solid(2.28, -3.10, .56, .38, 1.14, .90); rondS(2.78, -2.96, .065, 1.04, .90);

// ---------- tv-wand: zwevend geribbeld notenhouten meubel, tv vlak erboven
const notenT = tex(512, 256, g => { const rn = toeval(23); g.fillStyle = '#7b6353'; g.fillRect(0, 0, 512, 256); for (let i = 0; i < 700; i++) { g.fillStyle = rn() < .5 ? `rgba(38,24,17,${rn() * .24})` : `rgba(158,118,88,${rn() * .2})`; g.fillRect(rn() * 512, rn() * 256 - 40, 1 + rn() * 3, 30 + rn() * 130); } }), noten = mst(notenT, { roughness: .58 });
// staande latjes langs een vloeiende omtrek
function latten(omtrek, h, d, mat, parent, k = 1) { const P = [], N_ = [], U = [], I = [], K_ = []; let s = 0; const n = omtrek.length; for (let i = 0; i <= n; i++) { const [x, z] = omtrek[i % n], [x1, z1] = omtrek[(i + 1) % n], [x0, z0] = omtrek[(i + n - 1) % n]; if (i) s += Math.hypot(x - x0, z - z0); const tx = x1 - x0, tz = z1 - z0, l = Math.hypot(tx, tz) || 1; const uit = Math.max(0, Math.sin(s / d * 6.2832)), f = 1 - .012 + .012 * Math.sqrt(uit), nx = tz / l, nz = -tx / l, sch = Math.cos(s / d * 6.2832) * (uit > 0 ? -.7 : 0); for (const y of [0, h]) { P.push(x + nx * (f - 1), y, z + nz * (f - 1)); N_.push(nx + tx / l * sch, 0, nz + tz / l * sch); U.push(s * 2 + Math.floor(s / d) * .137, y * 1.3); const kl = .22 + .70 * Math.sqrt(uit); K_.push(kl, kl, kl); } if (i < n) { const a = i * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } }
  const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('normal', new T.Float32BufferAttribute(N_, 3)); g.setAttribute('uv', new T.Float32BufferAttribute(U, 2)); g.setAttribute('color', new T.Float32BufferAttribute(K_, 3)); g.setIndex(I); const m = mat.clone(); m.side = T.DoubleSide; m.vertexColors = true; return add(g, m, 0, 0, 0, parent); }
const tvk = groep(); { const B = 2.3, D2 = .42, r = .19, om = [], st = .0032, hoek = (cx_, cz_, a0) => { const n = Math.round(r * Math.PI / 2 / st); for (let i = 0; i < n; i++) { const a = a0 - i / n * Math.PI / 2; om.push([cx_ + Math.cos(a) * r, cz_ + Math.sin(a) * r]); } }, lijn = (x0, z0, x1, z1) => { const n = Math.round(Math.hypot(x1 - x0, z1 - z0) / st); for (let i = 0; i < n; i++) om.push([x0 + (x1 - x0) * i / n, z0 + (z1 - z0) * i / n]); }, w = B / 2 - r, q = D2 / 2 - r;
  lijn(-w, D2 / 2, w, D2 / 2); hoek(w, q, Math.PI / 2); lijn(B / 2, q, B / 2, -q); hoek(w, -q, 0); lijn(w, -D2 / 2, -w, -D2 / 2); hoek(-w, -q, -Math.PI / 2); lijn(-B / 2, -q, -B / 2, q); hoek(-w, q, Math.PI); const l = latten(om, .40, .022, noten, tvk); l.position.set(.55, .195, 2.35);
  const s = new T.Shape(om.filter((_, i) => i % 6 === 0).map(p => new T.Vector2(p[0], p[1]))); for (const [y, h] of [[.190, .010], [.595, .025]]) { const g = new T.ExtrudeGeometry(s, { depth: h, bevelEnabled: false }); g.rotateX(Math.PI / 2); add(g, y > .5 ? std('#201d1f', .35) : zwart, .55, y + h, 2.35, tvk); } for (const x of [-.02, 1.12]) box(.004, .39, .004, '#1d1412', x, .395, 2.139, .001, tvk); for (const x of [-.35, 1.45]) for (const z of [2.24, 2.47]) { cyl(.010, .008, .20, zwart, x, .10, z, tvk, 10); SOLID.push([x - .02, x + .02, z - .02, z + .02, .18, 0]); } box(1.9, .03, .03, zwart, .55, .175, 2.47, .004, tvk);
  box(1.98, 1.135, .045, std('#0d0d0f', .25), .55, 1.31, 2.56, .010, tvk); }
// de tv: drie stilstaande sportbeelden die elkaar elke 40 tellen afwisselen
const TV = { nu: -1, start: Math.random() * 3 | 0, b: (() => {
  const W = 1024, H = 576, beeld = f => tex(W, H, f), pil = (g, x, y, a, l, r, k) => { g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = k; g.beginPath(); g.roundRect(-r, -r, l + r * 2, r * 2, r); g.fill(); g.restore(); }, bol = (g, x, y, r, k) => { g.fillStyle = k; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill(); };
  const publiek = (g, y0, y1, n, s) => { const rn = toeval(s); for (let i = 0; i < n; i++) { const y = y0 + (y1 - y0) * i / n, x = rn() * W, q = 5 + (y - y0) * .035; bol(g, x, y + q * 1.5, q * 1.25, ['#d9a04a', '#d8d2c8', '#c4572f', '#56688e', '#2d3850', '#8c3440', '#e8792c'][rn() * 7 | 0]); bol(g, x, y, q * .72, ['#e0b48f', '#b98863', '#8a5f45', '#d6a27c'][rn() * 4 | 0]); } };
  const kop = (g, naam, t) => { g.font = '700 30px system-ui,sans-serif'; const w = g.measureText(naam).width; g.fillStyle = '#13244f'; g.fillRect(40, 34, w + 32, 46); g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.fillText(naam, 56, 58); if (t) { g.fillStyle = '#f26a21'; const v = g.measureText(t).width; g.fillRect(72 + w, 34, v + 28, 46); g.fillStyle = '#1b0f08'; g.fillText(t, 86 + w, 58); } };
  const schaats = beeld(g => { const rn = toeval(2); g.fillStyle = '#27324c'; g.fillRect(0, 0, W, 170); publiek(g, 6, 150, 520, 3); g.fillStyle = '#dfe6ee'; g.fillRect(0, 168, W, 8); for (let i = 0; i < 9; i++) { g.fillStyle = ['#e8ede8', '#ef7f3a', '#2c4fae', '#efefe9', '#e6563a', '#3568c4'][i % 6]; g.fillRect(i * 126 - 30, 176, 124, 62); g.fillStyle = 'rgba(20,30,60,.45)'; for (let k = 0; k < 4; k++) g.fillRect(i * 126 - 10 + k * 22, 196, 14, 24); } const s = g.createLinearGradient(0, 238, 0, H); s.addColorStop(0, '#bcd2ea'); s.addColorStop(1, '#eef5fc'); g.fillStyle = s; g.fillRect(0, 238, W, H); for (let i = 0; i < 150; i++) { g.strokeStyle = rn() < .5 ? `rgba(255,255,255,${rn() * .6})` : `rgba(96,132,196,${rn() * .25})`; g.lineWidth = 1 + rn() * 3; const x = rn() * W, y = 250 + rn() * 320, l = 60 + rn() * 260; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + l / 2, y - l * .02, x + l, y - l * .07); g.stroke(); } g.strokeStyle = '#2b57b9'; g.lineWidth = 7; g.beginPath(); g.moveTo(0, 330); g.lineTo(W, 268); g.stroke();
    for (const [x, y, k, a, b] of [[600, 350, 1.5, '#e8611a', '#14203c'], [250, 330, .95, '#2f58c0', '#101a33']]) { g.save(); g.translate(x, y); g.scale(k, k); g.fillStyle = 'rgba(70,100,150,.28)'; g.beginPath(); g.ellipse(-10, 122, 130, 9, 0, 0, 7); g.fill(); pil(g, -52, 22, 2.55, 62, 15, b); pil(g, -106, 58, 2.85, 50, 11, b); g.fillStyle = '#c9d0da'; g.fillRect(-190, 80, 62, 5); pil(g, -40, 24, .75, 52, 18, a); pil(g, 0, 62, 1.95, 48, 13, b); g.fillStyle = '#c9d0da'; g.fillRect(-46, 118, 76, 5); pil(g, -46, 14, -.33, 96, 25, a); pil(g, 36, -8, 2.75, 66, 10, a); pil(g, -26, 18, 3.5, 40, 9, a); pil(g, 44, -6, 1.25, 46, 10, a); pil(g, 60, 40, .35, 36, 8, a); bol(g, 76, -38, 19, '#d8a184'); g.fillStyle = b; g.beginPath(); g.ellipse(72, -45, 23, 18, -.35, 0, 7); g.fill(); g.fillStyle = '#1a1a1e'; g.fillRect(80, -42, 17, 7); g.restore(); } kop(g, 'Schaatsen', '1000 m'); });
  const darts = beeld(g => { const s = g.createRadialGradient(400, 290, 60, 400, 290, 760); s.addColorStop(0, '#7b2437'); s.addColorStop(.5, '#3a1430'); s.addColorStop(1, '#120a1c'); g.fillStyle = s; g.fillRect(0, 0, W, H); for (let i = 0; i < 7; i++) { const x = 700 + i * 50; g.fillStyle = `rgba(255,170,90,${.05 + i % 2 * .04})`; g.beginPath(); g.moveTo(x, 0); g.lineTo(x + 40, 0); g.lineTo(x + 180, H); g.lineTo(x - 90, H); g.fill(); }
    const cx = 400, cy_ = 300, R0 = 250; bol(g, cx + 8, cy_ + 12, R0 + 6, 'rgba(0,0,0,.5)'); bol(g, cx, cy_, R0, '#141315'); const n = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5]; const ring = (a, b, k0, k1) => { for (let i = 0; i < 20; i++) { const h = -Math.PI / 2 + (i - .5) * Math.PI / 10; g.fillStyle = i % 2 ? k1 : k0; g.beginPath(); g.arc(cx, cy_, b, h, h + Math.PI / 10); g.arc(cx, cy_, a, h + Math.PI / 10, h, true); g.fill(); } }; ring(18, 200, '#1c1a1b', '#ead9b4'); ring(190, 206, '#c22a2e', '#1f7d46'); ring(114, 129, '#c22a2e', '#1f7d46'); bol(g, cx, cy_, 19, '#1f7d46'); bol(g, cx, cy_, 9, '#c22a2e'); g.strokeStyle = 'rgba(200,204,210,.7)'; g.lineWidth = 1.6; for (const q of [206, 190, 129, 114, 19, 9]) { g.beginPath(); g.arc(cx, cy_, q, 0, 7); g.stroke(); } for (let i = 0; i < 20; i++) { const h = -Math.PI / 2 + (i - .5) * Math.PI / 10; g.beginPath(); g.moveTo(cx + Math.cos(h) * 19, cy_ + Math.sin(h) * 19); g.lineTo(cx + Math.cos(h) * 206, cy_ + Math.sin(h) * 206); g.stroke(); } g.fillStyle = '#f2efe6'; g.font = '700 27px system-ui,sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; n.forEach((v, i) => { const h = -Math.PI / 2 + i * Math.PI / 10; g.fillText(v, cx + Math.cos(h) * 228, cy_ + Math.sin(h) * 228); });
    for (const [x, y] of [[386, 180], [402, 177], [415, 181]]) { g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 5; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 70, y + 92); g.stroke(); g.lineCap = 'round'; g.strokeStyle = '#d9dde2'; g.lineWidth = 3; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 14, y - 12); g.stroke(); g.strokeStyle = '#8f959e'; g.lineWidth = 9; g.beginPath(); g.moveTo(x + 14, y - 12); g.lineTo(x + 40, y - 34); g.stroke(); g.strokeStyle = '#20242b'; g.lineWidth = 5; g.beginPath(); g.moveTo(x + 40, y - 34); g.lineTo(x + 60, y - 51); g.stroke(); g.fillStyle = '#f26a21'; g.beginPath(); g.moveTo(x + 54, y - 46); g.lineTo(x + 66, y - 76); g.lineTo(x + 90, y - 92); g.lineTo(x + 84, y - 62); g.fill(); g.fillStyle = '#ffb37e'; g.beginPath(); g.moveTo(x + 54, y - 46); g.lineTo(x + 84, y - 62); g.lineTo(x + 92, y - 48); g.lineTo(x + 70, y - 38); g.fill(); }
    g.fillStyle = '#f5efe2'; g.beginPath(); g.roundRect(706, 170, 270, 120, 14); g.fill(); g.fillStyle = '#c22a2e'; g.font = '900 104px system-ui,sans-serif'; g.fillText('180', 841, 236); g.fillStyle = 'rgba(10,14,28,.86)'; g.fillRect(700, 420, 284, 104); g.fillStyle = '#fff'; g.font = '700 30px system-ui,sans-serif'; g.textAlign = 'left'; g.fillText('Oranje', 720, 448); g.fillText('Blauw', 720, 498); g.textAlign = 'right'; g.fillText('321', 966, 448); g.fillText('170', 966, 498); g.textAlign = 'left'; kop(g, 'Darten', ''); });
  const voetbal = beeld(g => { const rn = toeval(9); g.fillStyle = '#1c2436'; g.fillRect(0, 0, W, 150); publiek(g, 6, 126, 460, 11); for (let i = 0; i < 8; i++) { g.fillStyle = ['#f26a21', '#f4f1e8', '#2c4fae', '#e2c25a'][i % 4]; g.fillRect(i * 130 - 10, 146, 128, 34); } for (let i = 0; i < 11; i++) { g.fillStyle = i % 2 ? '#3f8a3f' : '#4a9a48'; g.beginPath(); g.moveTo(i * 120 - 160, 180); g.lineTo(i * 120 - 40, 180); g.lineTo(i * 200 - 360, H); g.lineTo(i * 200 - 560, H); g.fill(); } g.strokeStyle = 'rgba(255,255,255,.85)'; g.lineWidth = 5; const lijn = p => { g.beginPath(); p.forEach(q => g.lineTo(...q)); g.stroke(); }; lijn([[0, 216], [W, 216]]); lijn([[560, 216], [500, 330], [W, 330]]); lijn([[690, 216], [668, 262], [W, 262]]); g.beginPath(); g.ellipse(660, 330, 90, 34, 0, .1, 3.05); g.stroke();
    g.strokeStyle = 'rgba(255,255,255,.30)'; g.lineWidth = 1.5; for (let i = 0; i <= 16; i++) { lijn([[770 + i * 12, 100], [764 + i * 12, 214]]); if (i < 9) lijn([[768, 104 + i * 13], [962, 104 + i * 13]]); } g.strokeStyle = '#fff'; g.lineWidth = 8; lijn([[768, 216], [768, 98], [964, 98], [964, 216]]);
    const man = (x, y, k, a, b, sok, l1, l2, hr) => { g.save(); g.translate(x, y); g.scale(k, k); g.fillStyle = 'rgba(10,40,10,.35)'; g.beginPath(); g.ellipse(8, 96, 44, 8, 0, 0, 7); g.fill(); for (const [h, h2] of [l1, l2]) { pil(g, 0, 26, h, 28, 10, b); const kx = Math.cos(h) * 32, ky = 26 + Math.sin(h) * 32; pil(g, kx, ky, h2, 26, 7, sok); pil(g, kx + Math.cos(h2) * 32, ky + Math.sin(h2) * 32, 0, 11, 5, '#15161a'); } pil(g, 0, -18, 1.57, 34, 17, a); pil(g, -14, -26, 2.3, 26, 7, a); pil(g, 14, -26, .7, 26, 7, a); bol(g, -36, 0, 6, hr); bol(g, 38, -4, 6, hr); bol(g, 2, -54, 14, hr); g.fillStyle = '#3a271c'; g.beginPath(); g.arc(2, -57, 14, 3.1, 6.4); g.fill(); g.restore(); };
    man(866, 160, .62, '#e2c93a', '#22252c', '#e2c93a', [1.2, 1.4], [1.95, 1.7], '#c98f6b'); man(300, 250, .85, '#2f58c0', '#f2f2f2', '#2f58c0', [.9, 1.8], [2.2, 2.0], '#8a5f45'); man(640, 262, .85, '#2f58c0', '#f2f2f2', '#2f58c0', [1.2, 1.7], [2.1, 1.9], '#e0b48f'); man(150, 380, 1.15, '#ee6a1c', '#f7f3ea', '#ee6a1c', [1.0, 1.9], [2.2, 2.2], '#b98863'); man(470, 390, 1.45, '#ee6a1c', '#f7f3ea', '#ee6a1c', [.45, .55], [1.95, 1.75], '#e0b48f'); bol(g, 590, 498, 19, '#f7f7f4'); g.fillStyle = '#1b1c20'; for (const [a, q] of [[0, 0], [.3, 13], [1.6, 13], [2.8, 13], [4.1, 13], [5.3, 13]]) { g.beginPath(); g.arc(590 + Math.cos(a) * q, 498 + Math.sin(a) * q, 4.6, 0, 7); g.fill(); } kop(g, 'Voetbal', 'ORA 2 - 1 BLA'); });
  return [schaats, darts, voetbal]; })() };
const tv = add(new T.PlaneGeometry(1.95, 1.097), new T.MeshBasicMaterial({ map: TV.b[0], toneMapped: false }), .55, 1.31, 2.5355, tvk); tv.rotation.y = Math.PI;
solid(.55, 2.35, 2.3, .42, .62, .18); solid(.39, 2.43, .74, .10, .76, .60); solid(.55, 2.56, 1.98, .06, 1.9, .74); rondS(1.62, 2.37, .08, .77, .60); rondS(1.32, 2.37, .06, .73, .60); rondS(1.52, 2.46, .06, 1.10, .60); rondS(-.36, 2.40, .055, .87, .60); solid(-.255, 2.44, .12, .05, .72, .60);
{ const muur = ['#8a5a40', '#a8493c', '#c89a63', '#6d4a3a', '#b06a4a', '#94543c'], geel = new T.MeshBasicMaterial({ color: '#ffcf70' }); for (let i = 0; i < 6; i++) { const x = .10 + i * .115, h = .06 + (i * 7 % 3) * .014; box(.085, h, .055, muur[i], x, .625 + h / 2, 2.42, .004, tvk); const d = add(new T.CylinderGeometry(.012, .056, .045, 4), '#eae6dc', x, .645 + h, 2.42, tvk); d.rotation.y = Math.PI / 4; d.scale.z = .8; for (const q of [-1, 1]) box(.014, .018, .003, geel, x + q * .019, .65, 2.392, .001, tvk); } box(.74, .014, .10, '#dcd6ca', .39, .627, 2.42, .004, tvk);
  for (const [x, r] of [[1.62, .085], [1.32, .062], [1.22, .048]]) { lathe([[.4 * r, 0], [.95 * r, .5 * r], [1.0 * r, r], [.86 * r, 1.55 * r], [.60 * r, 1.8 * r], [.82 * r, 1.5 * r], [.92 * r, r], [.85 * r, .55 * r], [0, .16 * r]], new T.MeshStandardMaterial({ color: '#1d1917', roughness: .4, metalness: .3, side: T.DoubleSide }), x, .622, 2.37, tvk, 32); lathe([[.80 * r, .56 * r], [.875 * r, r], [.78 * r, 1.45 * r]], new T.MeshStandardMaterial({ color: '#d59a4a', roughness: .3, metalness: .6, side: T.DoubleSide }), x, .624, 2.37, tvk, 32); ballM(r * .22, new T.MeshBasicMaterial({ color: '#ffc566' }), x, .624 + r * .6, 2.37, tvk); }
  { const x = 1.52; lathe([[0, 0], [.032, 0], [.045, .05], [.022, .12], [.028, .15]], std('#7a5a48', .5), x, .62, 2.46, tvk, 24); const im = new T.InstancedMesh(new T.SphereGeometry(.014, 8, 6), std('#c08a66', 1), 60), o = new T.Object3D(), rn = toeval(14); for (let i = 0; i < 60; i++) { const s = i % 7, t = .55 + (i / 7 | 0) / 8 * .45, a = s * .9, l = .34 * t; o.position.set(x + Math.cos(a) * l * .28, .76 + l * .95, 2.46 + Math.min(.05, Math.sin(a) * l * .18)); o.scale.set(.8, 1.7, .8); o.updateMatrix(); im.setMatrixAt(i, o.matrix); } tvk.add(im); for (let s = 0; s < 7; s++) { const a = s * .9; buis([[x, .74, 2.46], [x + Math.cos(a) * .05, .92, 2.46], [x + Math.cos(a) * .095, 1.09, 2.46 + Math.min(.05, Math.sin(a) * .06)]], .0015, '#a37a58', tvk, 6, 4); } }
  for (const [x, h] of [[1.43, .24], [1.455, .10], [-.46, .15]]) { cyl(.008, .009, h, '#e9e2d2', x, .62 + h / 2, 2.44, tvk, 12); cyl(.024, .026, .012, '#b08a4a', x, .626, 2.44, tvk, 16); } box(.42, .05, .07, '#151416', .78, .646, 2.38, .012, tvk); ballM(.026, std('#c23038', .3), .93, .646, 2.30, tvk); for (let i = 0; i < 3; i++) box(.075, .085 + i * .012, .003, ['#efe9dc', '#c65a4a', '#dfe8ea'][i], .0 - i * .07, .665, 2.40, .001, tvk).rotation.set(-.15, .2, 0);
  for (const [y, z] of [[.675, 0], [.745, 1], [.815, 0]]) { const t = add(new T.TorusGeometry(.042, .014, 12, 28), std('#1b1a1b', .7), -.36, y, 2.40, tvk); t.rotation.y = z * 1.4; } for (const [x, h] of [[-.22, .07], [-.29, .055]]) { box(.05, h, .045, '#ece8df', x, .622 + h / 2, 2.44, .004, tvk); const d = add(new T.ConeGeometry(.036, .03, 4), '#ece8df', x, .637 + h, 2.44, tvk); d.rotation.y = Math.PI / 4; box(.012, .016, .002, geel, x, .65, 2.4165, .001, tvk); } for (let i = 0; i < 3; i++) add(new T.ConeGeometry(.026 - i * .006, .035, 12), '#3e5b45', -.50, .645 + i * .024, 2.38, tvk); }
// krabpaal van sisaltouw
{ kus(.32, .035, .32, .014, mst(tex(128, 128, g => { g.fillStyle = '#d3cabb'; g.fillRect(0, 0, 128, 128); spat(g, 128, 128, 1400, ['rgba(255,255,250,.25)', 'rgba(130,116,98,.18)'], .8, 2, 66); })), 1.95, .010, 1.72, scene, 0, null, 6); const n = 46, pts = Array.from({ length: n * 14 + 1 }, (_, i) => { const a = i / 14 * 6.2832; return new T.Vector3(Math.cos(a) * .050, i / 14 * .0126, Math.sin(a) * .050); }); add(new T.TubeGeometry(new T.CatmullRomCurve3(pts), n * 14, .0072, 5), mst(tex(64, 64, g => { g.fillStyle = '#cbb894'; g.fillRect(0, 0, 64, 64); g.strokeStyle = 'rgba(120,96,62,.5)'; for (let i = -64; i < 64; i += 6) { g.beginPath(); g.moveTo(i, 0); g.lineTo(i + 64, 64); g.stroke(); } }, 420, 1), { roughness: 1 }), 1.95, .032, 1.72); cyl(.047, .047, .58, '#a8946e', 1.95, .32, 1.72); lathe([[0, 0], [.062, 0], [.068, .010], [.066, .036], [.055, .046], [0, .050]], '#ddd5c6', 1.95, .608, 1.72); buis([[1.99, .62, 1.70], [2.028, .55, 1.70], [2.03, .40, 1.70]], .0022, '#8d7a5c', scene, 10, 5); ballM(.028, std('#e3dccf', 1), 2.03, .375, 1.70); solid(1.95, 1.72, .16, .16, .66); }
// de grote eland met muts, trui en bronzen laarzen
{ const e = groep(); e.position.set(2.34, 0, 2.02); e.rotation.y = -2.45; const vilt = (c, s) => mst(tex(128, 128, g => { g.fillStyle = c; g.fillRect(0, 0, 128, 128); spat(g, 128, 128, 1500, ['rgba(255,244,226,.13)', 'rgba(40,30,22,.13)'], .7, 2, s); }, 3, 3), { roughness: 1 }), bruin = vilt('#a08a74', 71), broek = vilt('#8d7964', 72), wit = mst(tex(128, 128, g => { g.fillStyle = '#ddd4c5'; g.fillRect(0, 0, 128, 128); g.strokeStyle = 'rgba(134,118,100,.35)'; for (let y = 0; y < 128; y += 8) for (let x = 0; x < 128; x += 8) { g.beginPath(); g.moveTo(x, y + 6); g.lineTo(x + 4, y + 2); g.lineTo(x + 8, y + 6); g.stroke(); } }, 4, 3), { roughness: 1 }), laars = new T.MeshStandardMaterial({ color: '#7a5434', roughness: .38, metalness: .35 }), gewei = std('#6e4f38', .9);
  for (const s of [-1, 1]) { lathe([[0, 0], [.050, 0], [.058, .02], [.052, .06], [.042, .13], [.050, .155], [0, .16]], laars, s * .062, 0, 0, e, 24); const n = ballM(.052, laars, s * .066, .034, .055, e); n.scale.set(.95, .72, 1.35); const b = add(new T.TorusGeometry(.046, .016, 10, 24), wit, s * .062, .155, 0, e); b.rotation.x = Math.PI / 2; lathe([[.040, 0], [.046, .10], [.060, .24], [.074, .34]], broek, s * .058, .15, 0, e, 22); }
  lathe([[0, 0], [.11, .01], [.128, .07], [.118, .15]], broek, 0, .43, 0, e, 28); lathe([[.120, 0], [.132, .05], [.122, .16], [.085, .27], [.052, .31]], wit, 0, .56, 0, e, 30); const rm = add(new T.TorusGeometry(.122, .012, 8, 36), '#4c3a2c', 0, .575, 0, e); rm.rotation.x = Math.PI / 2;
  for (const s of [-1, 1]) { const a = buis([[s * .085, .82, 0], [s * .150, .72, .02], [s * .165, .60, .045]], .032, wit, e, 14, 12); ballM(.036, bruin, s * .166, .572, .05, e).scale.set(.9, 1.25, .8); } const sj = add(new T.TorusGeometry(.062, .024, 10, 28), std('#8b7f70', 1), 0, .875, .005, e); sj.rotation.x = Math.PI / 2; box(.05, .24, .016, '#8b7f70', .035, .76, .118, .006, e).rotation.x = -.10;
  ballM(.088, bruin, 0, .965, .01, e).scale.set(.95, 1.08, .95); const sn = ballM(.078, bruin, 0, .925, .105, e); sn.scale.set(1, .86, 1.25); for (const s of [-1, 1]) { ballM(.010, '#171313', s * .040, 1.000, .088, e); ballM(.0055, '#4a372b', s * .024, .945, .200, e); const o = ballM(.040, bruin, s * .112, .985, -.01, e); o.scale.set(1.35, .5, .35); o.rotation.z = s * .5; buis([[s * .055, 1.04, -.01], [s * .13, 1.075, -.015], [s * .175, 1.15, 0]], .012, gewei, e, 10, 8); buis([[s * .13, 1.075, -.015], [s * .195, 1.085, .01]], .010, gewei, e, 6, 8); }
  const mt_ = [[0, 1.02, 0], [0, 1.12, -.005], [.02, 1.22, -.02], [.075, 1.27, -.03], [.135, 1.235, -.03]].map(p => new T.Vector3(...p)), cv = new T.CatmullRomCurve3(mt_), fr = cv.computeFrenetFrames(22), P = [], I = []; for (let i = 0; i <= 22; i++) { const p = cv.getPoint(i / 22), r = .086 * (1 - i / 22 * .86); for (let k = 0; k <= 18; k++) { const a = k / 18 * 6.2832, q = p.clone().addScaledVector(fr.normals[i], Math.cos(a) * r).addScaledVector(fr.binormals[i], Math.sin(a) * r); P.push(q.x, q.y, q.z); if (i < 22 && k < 18) { const v = i * 19 + k; I.push(v, v + 1, v + 19, v + 1, v + 20, v + 19); } } } const hg = new T.BufferGeometry(); hg.setAttribute('position', new T.Float32BufferAttribute(P, 3)); hg.setIndex(I); hg.computeVertexNormals(); maatUV(hg, 6); const hm = broek.clone(); hm.side = T.DoubleSide; add(hg, hm, 0, 0, 0, e); const rnd = add(new T.TorusGeometry(.086, .020, 10, 30), wit, 0, 1.03, 0, e); rnd.rotation.x = Math.PI / 2; ballM(.030, wit, .150, 1.215, -.03, e); rondS(2.34, 2.02, .16, 1.1); }
// ficus in een bronzen pot, met zilveren folie om de stam en een warm lampje erachter
{ const p = groep(), px = 2.62, pz = 2.24, rn = toeval(27), brons = new T.MeshStandardMaterial({ color: '#6a5137', roughness: .34, metalness: .55, side: T.DoubleSide }); lathe([[0, 0], [.150, 0], [.172, .03], [.190, .40], [.196, .44], [.182, .44], [.176, .40], [0, .39]], brons, px, 0, pz, p, 48); cyl(.175, .175, .01, '#2a201a', px, .40, pz, p, 30); const stam = std('#4a382a', 1); for (let k = 0; k < 3; k++) buis(Array.from({ length: 9 }, (_, i) => [px + Math.cos(i * 1.1 + k * 2.09) * .022, .38 + i * .17, pz + Math.sin(i * 1.1 + k * 2.09) * .022]), .013, stam, p, 40, 7);
  const blad = new T.PlaneGeometry(.072, .15, 2, 4), bp = blad.attributes.position; for (let i = 0; i < bp.count; i++) { const v = bp.getY(i) / .15 + .5, u = bp.getX(i) / .036; const w = Math.sin(Math.PI * Math.pow(Math.max(0, v), .8)) * 1.05; bp.setXYZ(i, u * .036 * Math.max(.03, w), bp.getY(i) + .075, Math.abs(u) * .012 - .03 * v * v); } blad.computeVertexNormals(); const N = 420, im = new T.InstancedMesh(blad, new T.MeshStandardMaterial({ roughness: .42, side: T.DoubleSide }), N), o = new T.Object3D(), c = new T.Color(); const takken = Array.from({ length: 30 }, (_, i) => { const a = i * 2.4, h = .92 + 1.25 * i / 30, r = .16 + .24 * Math.sin(Math.PI * clamp((h - .75) / 1.6, 0, 1)); const e = [px + Math.cos(a) * r, h + .16 + rn() * .08, pz + Math.sin(a) * r]; e[0] = Math.min(2.80, e[0]); e[2] = Math.min(2.46, e[2]); buis([[px, h, pz], [(px + e[0]) / 2, h + .11, (pz + e[2]) / 2], e], .0045, stam, p, 6, 5); return [h, e]; });
  for (let i = 0; i < N; i++) { const [h, e] = takken[i % 30], t = .35 + .65 * rn(), a = rn() * 6.283; o.position.set(meng(px, e[0], t), h + .13 * t + (rn() - .5) * .06, meng(pz, e[2], t)); o.rotation.set(1.1 + rn() * 1.0, a, 0, 'YXZ'); o.scale.setScalar(.75 + rn() * .5); o.updateMatrix(); im.setMatrixAt(i, o.matrix); im.setColorAt(i, c.setHSL(.30 + rn() * .05, .30 + rn() * .12, .12 + rn() * .11)); } p.add(im); slinger(Array.from({ length: 12 }, (_, i) => [px + Math.cos(i * 1.7) * .05, .50 + i * .115, pz + Math.sin(i * 1.7) * .05]), ['#c9c3b2', '#a89a72', '#e6e2d6'], .055, 520, p, 28, .6); rondS(px, pz, .19, 3); }
// doorzichtige ton met kerstspullen bij het gordijn
{ const t = groep(), x = 2.66, z = 1.50, rn = toeval(52); add(new T.CylinderGeometry(.155, .155, .37, 40, 1, true), new T.MeshStandardMaterial({ color: '#dfe6e6', roughness: .08, transparent: true, opacity: .20, side: T.DoubleSide, depthWrite: false }), x, .185, z, t); for (const y of [.006, .364]) { const r = add(new T.TorusGeometry(.155, .005, 8, 48), std('#cfd6d6', .2), x, y, z, t); r.rotation.x = Math.PI / 2; } const kl = ['#b3202a', '#d8434b', '#8f1520', '#e9e4d8', '#b8963e'].map(c => std(c, .25)); for (let i = 0; i < 46; i++) { const a = rn() * 6.3, r = .115 * Math.sqrt(rn()), q = .022 + rn() * .017; ballM(q, kl[i % 5], x + Math.cos(a) * r, q + (i / 46) * .22, z + Math.sin(a) * r, t); } slinger([[x - .08, .10, z + .08], [x + .09, .16, z], [x - .05, .24, z - .08], [x + .05, .29, z + .06], [x - .06, .31, z - .02]], ['#2f5a3b', '#b3202a', '#c9c3b2'], .07, 500, t, 53); rondS(x, z, .155, .38); }

// ---------- ronde salontafel
const TAB = { x: 0, z: .35, r: .56, h: .44 }, saltaf = groep(), rond_ = (r, n) => Array.from({ length: n }, (_, i) => [Math.cos(-i / n * 6.28318) * r, Math.sin(-i / n * 6.28318) * r]);
const blad_ = tex(1024, 1024, g => { g.fillStyle = '#29282c'; g.fillRect(0, 0, 1024, 1024); spat(g, 1024, 1024, 260, ['rgba(70,70,78,.10)', 'rgba(14,13,15,.14)'], 12, 90, 80); spat(g, 1024, 1024, 2600, ['rgba(120,120,128,.07)', 'rgba(8,8,10,.12)'], 1, 4, 81); const rn = toeval(82); for (let i = 0; i < 9; i++) { g.strokeStyle = `rgba(128,130,140,${.05 + rn() * .08})`; g.lineWidth = 3 + rn() * 4; g.beginPath(); g.ellipse(200 + rn() * 620, 200 + rn() * 620, 34 + rn() * 26, 24 + rn() * 20, rn() * 3, 0, 5 + rn() * 1.3); g.stroke(); } });
const zwartblad = mst(blad_, { roughness: .36 }), rondBlad = (r, h, x, y, z, p) => { const g = new T.LatheGeometry([[0, -h], [r - .012, -h], [r, -h + .010], [r, -.006], [r - .006, 0], [0, 0]].map(q => new T.Vector2(...q)), 96), P = g.attributes.position, u = g.attributes.uv; for (let i = 0; i < P.count; i++) u.setXY(i, P.getX(i) / r / 2 + .5, P.getZ(i) / r / 2 + .5); g.computeVertexNormals(); return add(g, zwartblad, x, y, z, p); };
// kegelvoet van staande latjes
const kegelvoet = (r0, r1, h, x, y, z, p) => { const g = latten(rond_(1, 960), 1, 6.28318 / 64, noten, p), P = g.geometry.attributes.position; for (let i = 0; i < P.count; i++) { const v = P.getY(i), r = meng(r1, r0, v), l = Math.hypot(P.getX(i), P.getZ(i)); P.setXYZ(i, P.getX(i) / l * r * (1 - (1 - l) * 3.2), v * h, P.getZ(i) / l * r * (1 - (1 - l) * 3.2)); } g.position.set(x, y, z); return g; };
rondBlad(TAB.r, .032, TAB.x, TAB.h, TAB.z, saltaf); kegelvoet(.23, .335, .42, TAB.x, -.012, TAB.z, saltaf); rondS(TAB.x, TAB.z, TAB.r, TAB.h, .40); rondS(TAB.x, TAB.z, .31, .40);
// draadlamp boven de salontafel
{ const l = groep(), m = std('#1b1a1a', .5), x = .15, z = .25; cyl(.05, .05, .025, m, x, PH - .012, z, l, 24); cyl(.004, .004, .22, m, x, PH - .13, z, l, 6); cyl(.022, .022, .06, m, x, PH - .26, z, l, 16); for (const [r, y] of [[.05, -.25], [.20, -.33], [.20, -.36], [.09, -.43]]) { const t = add(new T.TorusGeometry(r, .003, 6, 48), m, x, PH + y, z, l); t.rotation.x = Math.PI / 2; } for (let i = 0; i < 12; i++) { const a = i / 12 * 6.283, c = Math.cos(a), s = Math.sin(a); buis([[x + c * .05, PH - .25, z + s * .05], [x + c * .20, PH - .33, z + s * .20], [x + c * .20, PH - .36, z + s * .20], [x + c * .09, PH - .43, z + s * .09]], .002, m, l, 8, 4); } ballM(.035, new T.MeshBasicMaterial({ color: '#ffe6bd' }), x, PH - .325, z, l); }

// ---------- eettafel met kuipstoelen en grote hanglamp
const EET = { x: -4.0, z: .95, h: .80 }, eet = groep();
rondBlad(.78, .038, EET.x, EET.h, EET.z, eet); kegelvoet(.27, .37, .77, EET.x, -.012, EET.z, eet); rondS(EET.x, EET.z, .78, EET.h, .74); rondS(EET.x, EET.z, .34, .74);
for (let i = 0; i < 4; i++) cyl(.17, .17, .005, std('#38342f', .7), EET.x + Math.cos(i * 1.57 + .8) * .48, EET.h + .002, EET.z + Math.sin(i * 1.57 + .8) * .48, eet, 48);
{ const mk = std('#9fb0a3', .8), x = EET.x + .1, z = EET.z + .28, y = EET.h; for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) { box(.34, .016, .006, mk, x, y + .02 + i * .030, z + s * .115, .002, eet); box(.006, .016, .23, mk, x + s * .17, y + .02 + i * .030, z, .002, eet); } } box(.34, .008, .23, mk, x, y + .006, z, .002, eet); for (let i = 0; i < 6; i++) { const q = box(.15, .20, .002, ['#e8e3d6', '#c8d6da', '#e5b9a2', '#f0ece2', '#a9c0b4', '#ddd3c0'][i], x - .12 + i * .045, y + .13, z - .02 + (i % 3) * .03, .001, eet); q.rotation.set((i - 2) * .06, .3 * (i % 2) + .2, (i - 3) * .07); } }
const boucT = tex(256, 256, g => { g.fillStyle = '#55524b'; g.fillRect(0, 0, 256, 256); const rn = toeval(91); for (let i = 0; i < 2600; i++) { const x = rn() * 256, y = rn() * 256; g.strokeStyle = rn() < .5 ? `rgba(142,136,122,${.15 + rn() * .25})` : `rgba(24,22,20,${.15 + rn() * .3})`; g.lineWidth = 1.2; g.beginPath(); g.arc(x, y, 1.4 + rn() * 2.4, rn() * 6, rn() * 6 + 3); g.stroke(); } }, 1, 1), bouc = mst(boucT, { roughness: 1, bumpMap: boucT, bumpScale: 1.4, side: T.DoubleSide });
const kuip = (() => { const n = 44, m = 14, P = [], I = []; for (let i = 0; i <= n; i++) { const t = i / n * 2 - 1, a = t * 2.05, rx = .245, rz = .235, top = meng(.93, .665, trap(.42, .80, Math.abs(t))), di = .030 * Math.sqrt(Math.max(.05, 1 - Math.pow(Math.abs(t), 12))), uit = .02; for (let k = 0; k < m; k++) { const b = k / m * 6.2832, h = .5 + .5 * Math.cos(b), y = meng(.40, top, Math.pow(h, .55)), o = Math.sin(b) * di * Math.min(1, 4 * Math.min(h + .06, 1.06 - h)), q = 1 + (y - .40) * .22 * (1 - Math.abs(t) * .6); P.push(Math.sin(a) * (rx + o) * q, y, -Math.cos(a) * (rz + o) * q + (Math.abs(a) > 1.57 ? .03 : 0)); } } for (let i = 0; i < n; i++) for (let k = 0; k < m; k++) { const a = i * m + k, b = i * m + (k + 1) % m; I.push(a, b, a + m, b, b + m, a + m); } const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setIndex(I); g.computeVertexNormals(); return maatUV(g, 5); })();
for (const a of [.75, 2.35, 3.95, 5.5]) { const g = groep(), x = EET.x + Math.cos(a) * 1.0, z = EET.z + Math.sin(a) * 1.0; g.position.set(x, 0, z); g.rotation.y = -a - Math.PI / 2; add(kuip, bouc, 0, 0, 0, g); kus(.45, .13, .46, .055, bouc, 0, .435, .015, g, .012, null, 5); box(.26, .02, .26, zwart, 0, .368, 0, .005, g); for (const s of [-1, 1]) for (const t of [-1, 1]) { const l = cyl(.014, .008, .40, zwart, s * .155, .185, t * .155, g, 10); l.rotation.set(-t * .20, 0, s * .20); } rondS(x, z, .235, .50, .37); for (const q of [-1.1, -.55, 0, .55, 1.1]) { const lx = Math.sin(q) * .26, lz = -Math.cos(q) * .25, c = Math.cos(g.rotation.y), n = Math.sin(g.rotation.y); rondS(x + lx * c + lz * n, z - lx * n + lz * c, .05, Math.abs(q) > 1 ? .80 : .92, .42); } for (const s of [-1, 1]) for (const t of [-1, 1]) { const c = Math.cos(g.rotation.y), n = Math.sin(g.rotation.y), lx = s * .175, lz = t * .175; rondS(x + lx * c + lz * n, z - lx * n + lz * c, .016, .37); } }
{ const l = groep(), kt = tex(512, 256, g => { g.fillStyle = '#6d5f4c'; g.fillRect(0, 0, 512, 256); spat(g, 512, 256, 160, ['rgba(140,120,88,.16)', 'rgba(40,32,24,.20)'], 5, 34, 95); g.fillStyle = 'rgba(22,18,14,.55)'; for (let y = 0; y < 256; y += 8) for (let x = (y / 8 % 2) * 4; x < 512; x += 8) { g.beginPath(); g.arc(x, y, 1.7, 0, 7); g.fill(); } }, 3, 1), m = new T.MeshStandardMaterial({ map: kt, roughness: .5, metalness: .45, side: T.DoubleSide }), bin = new T.MeshStandardMaterial({ color: '#b98f5a', roughness: .6, emissive: '#ffb765', emissiveIntensity: .35, side: T.BackSide }), pr = [[.03, .64], [.075, .62], [.082, .50], [.13, .485], [.22, .44], [.30, .35], [.355, .22], [.385, .06], [.40, 0]]; lathe(pr, m, EET.x, 1.56, EET.z, l, 64); lathe(pr.slice(3).map(([a, b]) => [a - .006, b]), bin, EET.x, 1.56, EET.z, l, 48); const rr = add(new T.TorusGeometry(.40, .008, 8, 64), m, EET.x, 1.56, EET.z, l); rr.rotation.x = Math.PI / 2; for (let i = 0; i < 9; i++) { const t = add(new T.TorusGeometry(.020, .005, 6, 14), zwart, EET.x, 2.225 + i * .032, EET.z, l); t.scale.y = 1.3; t.rotation.y = i % 2 * 1.57; } lathe([[0, 0], [.09, .01], [.10, .05], [0, .06]], m, EET.x, PH - .06, EET.z, l, 32); ballM(.055, new T.MeshBasicMaterial({ color: '#ffe2ab' }), EET.x, 1.86, EET.z, l); }
{ const s = groep(), x = -2.72, z = 2.32; for (const a of [-1, 1]) for (const b of [-1, 1]) box(.018, 1.3, .018, zwart, x + a * .15, .65, z + b * .13, .003, s); for (const y of [.02, 1.3]) { for (const b of [-1, 1]) box(.32, .018, .018, zwart, x, y, z + b * .13, .003, s); for (const a of [-1, 1]) box(.018, .018, .28, zwart, x + a * .15, y, z, .003, s); } const gl = new T.MeshStandardMaterial({ color: '#ffe9c4', roughness: .05, transparent: true, opacity: .30, emissive: '#ffb860', emissiveIntensity: .6, depthWrite: false }); for (const [dx, y] of [[-.05, 1.0], [.05, .62]]) { cyl(.004, .004, 1.26 - y, zwart, x + dx, (1.34 + y) / 2, z, s, 5); cyl(.018, .018, .05, zwart, x + dx, y + .075, z, s, 14); const b = ballM(.055, gl, x + dx, y, z, s); b.scale.y = 1.15; buis([[x + dx - .015, y + .04, z], [x + dx - .012, y - .02, z], [x + dx, y + .02, z], [x + dx + .012, y - .02, z], [x + dx + .015, y + .04, z]], .0025, new T.MeshBasicMaterial({ color: '#ffdf9e' }), s, 24, 5); }
  slinger([[x + .15, .10, z - .13], [x + .17, .50, z - .14], [x + .13, .90, z - .15], [x + .10, 1.28, z - .14], [x - .10, 1.33, z - .14], [x - .16, 1.0, z - .15], [x - .14, .70, z - .14]], ['#2f5a3b', '#2f5a3b', '#b3202a', '#437a50'], .075, 900, s, 97, .15); solid(x, z, .34, .30, 1.4); }

// ---------- keuken: eiland, zwarte kastenwand, voerplek, manden en kattenbak
const EIL = { x: -6.5, z: -.1, h: .92 }, eil = groep();
{ box(1.7, .86, .82, kastje, -6.8, .43, EIL.z, .01, eil); for (const x of [-.4, .4]) box(.012, .8, .01, '#171513', EIL.x + x, .43, EIL.z + .412, .002, eil); box(2.3, .03, .01, '#171513', EIL.x, .81, EIL.z + .412, .002, eil);
  box(2.4, .05, .95, new T.MeshStandardMaterial({ roughness: .3, map: tex(512, 256, g => { g.fillStyle = '#dcc0ae'; g.fillRect(0, 0, 512, 256); for (let i = 0; i < 90; i++) { g.fillStyle = i % 3 ? 'rgba(168,104,82,.13)' : 'rgba(245,230,218,.35)'; g.beginPath(); g.ellipse((i * 131) % 512, (i * 67) % 256, 14 + i % 40, 5 + i % 13, i, 0, 7); g.fill(); } }) }), EIL.x, EIL.h - .02, EIL.z, .01, eil);
  box(.66, .008, .46, std('#101012', .2), EIL.x + .72, EIL.h + .008, EIL.z + .08, .003, eil); box(.5, .008, .4, std('#151515', .6), EIL.x - .75, EIL.h + .008, EIL.z + .12, .003, eil); const k = add(new T.TorusGeometry(.12, .017, 10, 24, Math.PI), zwart, EIL.x - .75, EIL.h + .34, EIL.z - .16, eil); k.rotation.y = Math.PI / 2; cyl(.018, .018, .34, zwart, EIL.x - .75, EIL.h + .17, EIL.z - .28, eil, 12);
  box(.17, .16, .11, '#7b4a2f', EIL.x + .28, EIL.h + .08, EIL.z - .28, .01, eil); for (let i = 0; i < 5; i++) cyl(.009, .009, .09, zwart, EIL.x + .22 + i * .03, EIL.h + .20, EIL.z - .28, eil, 8);
   for (const x of [-6.2, -5.65]) { const s = groep(); cyl(.17, .15, .08, std('#7c6753', 1), x, .62, -.82, s, 28); const r = add(new T.CylinderGeometry(.18, .17, .2, 28, 1, true, Math.PI * .5, Math.PI), new T.MeshStandardMaterial({ color: '#7c6753', roughness: 1, side: T.DoubleSide }), x, .74, -.82, s); r.rotation.y = Math.PI / 2; for (let i = 0; i < 4; i++) { const l = cyl(.010, .010, .6, '#8a7a68', x + Math.cos(i * 1.57 + .78) * .13, .29, -.82 + Math.sin(i * 1.57 + .78) * .13, s, 8); } solid(x, -.82, .26, .26, .66); } }
{ const k = groep(); box(3.3, 2.7, .95, std('#232021', .6), -6.95, 1.33, 2.12, .01, k); for (let i = 0; i < 5; i++) box(.008, 2.5, .01, '#0f0e0e', -8.3 + i * .62, 1.3, 1.642, .002, k); box(1.2, .5, .04, new T.MeshStandardMaterial({ color: '#dcc0ae', roughness: .35 }), -6.2, 1.2, 1.63, .005, k); box(1.2, .03, .1, steen, -6.2, .93, 1.62, .005, k); cyl(.04, .032, .07, '#c8643a', -6.0, .98, 1.60, k, 18); box(.24, .24, .06, '#0f0f10', -6.4, 1.07, 1.60, .01, k); solid(-6.95, 2.12, 3.3, .95, 3); }
{ const d = new T.MeshStandardMaterial({ color: '#17181a', roughness: .15 }); box(1.15, 2.2, .03, d, -3.75, 1.08, ZK + .02, .004); for (const x of [-4.3, -3.75, -3.2]) box(.04, 2.2, .05, zwart, x, 1.08, ZK + .03, .004); box(1.15, .04, .05, zwart, -3.75, 2.18, ZK + .03, .004); }
const BOWL = { x: -6.6, z: -1.22 };
{ const s = new T.Shape(); s.absarc(-.09, 0, .11, Math.PI / 2, Math.PI * 1.5); s.absarc(.09, 0, .11, -Math.PI / 2, Math.PI / 2); for (const [x, z] of [[BOWL.x, BOWL.z], [-7.25, -1.42]]) { const m = add(new T.ShapeGeometry(s, 20), std('#cfc6b0', 1), x, -.012, z); m.rotation.x = -Math.PI / 2; } }
cyl(.060, .057, .034, std('#8d8a86', .5), BOWL.x, .010, BOWL.z); cyl(.052, .052, .010, std('#cfcac2', .5), BOWL.x, .024, BOWL.z); cyl(.072, .068, .036, std('#8fa7b0', .3), -7.25, .010, -1.42); cyl(.064, .064, .004, std('#c5dbe2', .05), -7.25, .028, -1.42);
const food = new T.Group(); food.position.set(BOWL.x, .029, BOWL.z); food.scale.setScalar(.56); scene.add(food); const kib = new T.Group(); food.add(kib); for (let i = 0; i < 26; i++) { const a = i * 2.4, r = .015 * Math.sqrt(i); add(new T.SphereGeometry(.012, 8, 6), i % 3 ? '#8d5732' : '#6d3f24', Math.cos(a) * r, .006, Math.sin(a) * r, kib); }
const MAND = { x: -5.0, z: -1.32 }, KUSSEN = { x: -2.50, z: -.22 };
{ const riet = std('#a67c4c', 1); for (let i = 0; i < 5; i++) { const t = add(new T.TorusGeometry(.27 + i * .008, .022, 8, 40), riet, MAND.x, .02 + i * .036, MAND.z); t.rotation.x = Math.PI / 2; } const ruit = new T.MeshStandardMaterial({ roughness: 1, side: T.DoubleSide, map: tex(256, 256, g => { g.fillStyle = '#3b4442'; g.fillRect(0, 0, 256, 256); for (let i = 0; i < 4; i++) { g.fillStyle = 'rgba(15,18,18,.55)'; g.fillRect(i * 64, 0, 26, 256); g.fillRect(0, i * 64, 256, 26); g.fillStyle = 'rgba(180,186,176,.35)'; g.fillRect(i * 64 + 40, 0, 4, 256); g.fillRect(0, i * 64 + 40, 256, 4); } }) }); const g = new T.PlaneGeometry(.78, .70, 40, 36), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getY(i), r = Math.hypot(x, z), y = r < .22 ? .045 : r < .30 ? .045 + (r - .22) * 1.9 : Math.max(.012, .197 - (r - .30) * 1.9); p.setXYZ(i, MAND.x + x + .05, y + .012 * Math.sin(x * 25 + z * 17), MAND.z + z * .9 + .03); } g.computeVertexNormals(); add(g, ruit, 0, 0, 0);
  const gr = std('#6b6a6e', 1); box(.62, .06, .56, gr, KUSSEN.x, .02, KUSSEN.z, .03); for (const [w, d, x, z] of [[.66, .15, 0, -.25], [.66, .15, 0, .25], [.15, .6, -.27, 0], [.15, .6, .27, 0]]) box(w, .16, d, gr, KUSSEN.x + x, .07, KUSSEN.z + z, .07); ballM(.05, new T.MeshStandardMaterial({ color: '#6fa58a', roughness: 1 }), KUSSEN.x + .55, .035, KUSSEN.z + .28); }
{ const b = groep(), g = std('#7b736c', .6); box(.44, .20, .56, g, -8.15, .10, -1.30, .05, b); box(.42, .26, .54, std('#5a534e', .6), -8.15, .31, -1.30, .09, b); box(.03, .20, .28, '#1b1817', -7.93, .27, -1.30, .012, b); solid(-8.15, -1.30, .44, .56, .44); box(.36, .78, .32, new T.MeshStandardMaterial({ color: '#a9a8a6', roughness: .35, metalness: .5 }), -7.62, .39, -1.50, .03, b); box(.37, .06, .33, zwart, -7.62, .79, -1.50, .02, b); solid(-7.62, -1.50, .36, .32, .82); }
const shade = blob(.62 * KS, 1.25 * KS, 0, 0, .62), shade2 = blob(1.1 * KS, 1.7 * KS, 0, 0, .28);
// paars balletje met koord en viltblaadjes
const ball = new T.Group(), spin = new T.Group(), BR = .032, HOME = new T.Vector3(1.0, BR, 1.35), bv = new T.Vector2(); ball.add(spin); scene.add(ball); ball.position.copy(HOME); spin.scale.setScalar(BR / .075);
add(new T.SphereGeometry(.075, 32, 24), std('#5a3396', .8), 0, 0, 0, spin);
for (const a of [.4, 1.3]) { const l = add(new T.SphereGeometry(.05, 16, 10), '#1f7a50', -Math.cos(a) * .1, -.055, Math.sin(a) * .08, spin); l.scale.set(1, .1, .5); l.rotation.y = a; }
add(new T.TubeGeometry(new T.CatmullRomCurve3([[0, .07, 0], [-.06, .1, -.03], [-.15, 0, -.05], [-.27, -.066, .02], [-.4, -.066, -.04]].map(p => new T.Vector3(...p))), 30, .006, 6), std('#f26a21', .7), 0, 0, 0, spin);
const bs = blob(.18, .17, HOME.x, HOME.z, .55);
const ring = add(new T.RingGeometry(.06, .08, 40), new T.MeshBasicMaterial({ color: '#4b2a86', transparent: true, depthWrite: false }), 0, .006, 0); ring.rotation.x = -Math.PI / 2; ring.visible = false;
const brush = new T.Group(); scene.add(brush); brush.scale.setScalar(.6); brush.visible = false; box(.085, .022, .05, '#d98a4e', 0, .035, 0, .01, brush); box(.09, .018, .02, '#d98a4e', .08, .037, 0, .008, brush); box(.075, .02, .042, '#f3e8d6', 0, .016, 0, .004, brush);

// ---------- dingen om om te gooien en speeltjes om te vinden
const THINGS = [];
const thing = (name, x, y, z, r, h, build) => { const g = new T.Group(), b = new T.Group(); b.position.y = -h / 2; g.add(b); build(b); g.position.set(x, y + h / 2, z); scene.add(g); THINGS.push({ name, g, r, h, home: [x, y + h / 2, z], v: new T.Vector3(), spin: 0, ax: new T.Vector3(1, 0, 0), ang: 0, down: false, live: false }); };
thing('het kerstpotje', TAB.x + .05, TAB.h, TAB.z - .20, .08, .20, b => { cyl(.09, .08, .03, '#d8cdb8', 0, .015, 0, b); ballM(.085, new T.MeshStandardMaterial({ color: '#cfe0df', roughness: .05, transparent: true, opacity: .35 }), 0, .11, 0, b); add(new T.ConeGeometry(.035, .09, 10), '#2f5a3b', .01, .11, 0, b); box(.03, .03, .03, '#a8493c', -.035, .07, .02, .004, b); });
thing('de houten potjes', TAB.x - .30, TAB.h, TAB.z + .08, .08, .09, b => { for (const [x, z] of [[0, 0], [.085, .02], [.03, .08]]) { const p = ballM(.046, '#a3744d', x, .042, z, b); p.scale.y = .9; cyl(.026, .03, .008, '#5a3a24', x, .083, z, b, 20); } });
thing('de onderzetters', TAB.x + .30, TAB.h, TAB.z + .12, .06, .07, b => { for (let i = 0; i < 6; i++) box(.095, .010, .095, i % 2 ? '#cbbca6' : '#a99a86', 0, .006 + i * .011, 0, .003, b).rotation.y = i * .12; });
const pop = (muts, trui) => b => { for (const s of [-1, 1]) { cyl(.022, .026, .07, '#8f8c88', s * .035, .035, 0, b, 12); cyl(.016, .02, .11, trui, s * .085, .15, 0, b, 10).rotation.z = s * .7; } ballM(.07, trui, 0, .13, 0, b).scale.y = 1.1; ballM(.058, '#f1ece2', 0, .235, 0, b); add(new T.ConeGeometry(.012, .04, 8), '#e08a3a', 0, .235, .07, b).rotation.x = Math.PI / 2; for (const s of [-1, 1]) ballM(.006, zwart, s * .02, .25, .052, b); const m = add(new T.SphereGeometry(.06, 18, 10, 0, 6.3, 0, 1.5), muts, 0, .255, 0, b); m.scale.y = 1.2; ballM(.018, '#f1ece2', 0, .335, 0, b); const d = add(new T.TorusGeometry(.05, .014, 8, 20), '#d8d2c6', 0, .19, 0, b); d.rotation.x = Math.PI / 2; };
thing('de sneeuwpop', .15, 0, 1.92, .10, .34, pop('#8a8886', '#b9b2a8')); thing('de kabouter', .62, 0, 1.94, .10, .34, pop('#a3262b', '#7f7a74')); for (const t of THINGS.slice(-2)) t.g.children[0].rotation.y = Math.PI;
thing('de theepot', -.12, .628, 2.30, .06, .12, b => { ballM(.055, std('#f0ece4', .3), 0, .055, 0, b); ballM(.014, std('#f0ece4', .3), 0, .115, 0, b); const h = add(new T.TorusGeometry(.03, .008, 8, 18), std('#f0ece4', .3), -.06, .06, 0, b); h.scale.x = .8; });
thing('de afstandsbediening', 1.80, .74, -1.62, .06, .03, b => { box(.05, .022, .16, '#ecebe8', 0, .012, 0, .008, b); ballM(.007, '#e0452f', 0, .024, -.06, b); });
thing('de oranje rol', -2.45, .50, -2.80, .07, .30, b => { cyl(.06, .06, .30, '#e9922a', 0, .15, 0, b); for (let i = 0; i < 6; i++) cyl(.064, .064, .035, '#f0a03a', 0, .03 + i * .049, 0, b); });
thing('de mok', EET.x - .30, EET.h, EET.z - .26, .06, .10, b => { cyl(.042, .036, .10, std('#e8764a', .4), 0, .05, 0, b); cyl(.036, .036, .004, '#4a2c1c', 0, .097, 0, b); const t = add(new T.TorusGeometry(.028, .008, 8, 20), std('#e8764a', .4), .05, .05, 0, b); t.scale.x = .9; });
thing('het kleine kerstboompje', EIL.x - .98, EIL.h + .005, EIL.z - .25, .09, .34, b => { cyl(.05, .04, .08, '#b08a5c', 0, .04, 0, b); for (let i = 0; i < 4; i++) add(new T.ConeGeometry(.10 - i * .02, .11, 14), '#2f5a42', 0, .12 + i * .06, 0, b); for (let i = 0; i < 9; i++) ballM(.013, ['#e07a35', '#1f7a50', '#c9ccce'][i % 3], Math.cos(i * 2.4) * (.085 - i * .007), .11 + i * .022, Math.sin(i * 2.4) * (.085 - i * .007), b); });
thing('de pan', EIL.x - .25, EIL.h + .005, EIL.z + .2, .10, .12, b => { cyl(.10, .10, .12, new T.MeshStandardMaterial({ color: '#c4c4c2', roughness: .25, metalness: .6 }), 0, .06, 0, b); cyl(.09, .09, .004, '#4a4846', 0, .121, 0, b); for (const s of [-1, 1]) box(.05, .02, .06, zwart, s * .12, .09, 0, .008, b); });
// kerstboom: takken als dunne kegeltjes, lampjes, en losse ballen die Fox eruit kan slaan
const TREE = { x: -1.55, z: 2.0, wob: 0, wv: 0, g: new T.Group() }; TREE.g.position.set(TREE.x, 0, TREE.z); scene.add(TREE.g); OCC.push({ g: TREE.g, box: null, tree: true }); rondS(TREE.x, TREE.z, .13, 3); blob(1.3, 1.3, TREE.x, TREE.z, .5);
const lampjes = new T.InstancedMesh(new T.SphereGeometry(.0105, 8, 6), new T.MeshBasicMaterial({ color: '#fff' }), 230);
{ const rn = toeval(61), rad = y => .56 * Math.pow(clamp(1 - (y - .30) / 1.85, 0, 1), .92), o = new T.Object3D(), c = new T.Color(), up = new T.Vector3(0, 1, 0), d = new T.Vector3();
  // een takje: twee gekruiste vlakken met naalden
  const naald = tex(256, 256, g => { const r = toeval(62); g.clearRect(0, 0, 256, 256); const spriet = (x0, y0, x1, y1, L_, n) => { g.strokeStyle = '#4a3a2a'; g.lineWidth = 4; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); const a = Math.atan2(y1 - y0, x1 - x0); for (let i = 0; i < n; i++) { const t = i / n, x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t; for (const s of [-1, 1]) { const b = a + s * (.55 + r() * .45), l = L_ * (.7 + r() * .4) * (1 - t * .25); g.strokeStyle = `hsl(${130 + r() * 26},${10 + r() * 10}%,${20 + r() * 22}%)`; g.lineWidth = 2.1 + r() * 1.2; g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.cos(b) * l, y + Math.sin(b) * l); g.stroke(); } } }; spriet(128, 252, 128, 26, 38, 60); for (const [y, s, l] of [[200, 1, 92], [186, -1, 96], [150, 1, 82], [132, -1, 80], [100, 1, 60], [84, -1, 54]]) spriet(128, y, 128 + s * l * .78, y - l * .72, 27, 30); }); naald.wrapS = naald.wrapT = T.ClampToEdgeWrapping;
  const a1 = new T.PlaneGeometry(1, 1, 1, 3); a1.translate(0, .5, 0); { const p = a1.attributes.position; for (let i = 0; i < p.count; i++) { const v = p.getY(i); p.setZ(i, -.16 * v * v); } a1.computeVertexNormals(); } const a2 = a1.clone().rotateY(1.75), g = new T.BufferGeometry(), sam = n => { const x = a1.attributes[n], y = a2.attributes[n], f = new Float32Array(x.array.length * 2); f.set(x.array); f.set(y.array, x.array.length); return new T.BufferAttribute(f, x.itemSize); }; for (const n of ['position', 'normal', 'uv']) g.setAttribute(n, sam(n)); const ix = [...a1.index.array]; g.setIndex([...ix, ...ix.map(i => i + a1.attributes.position.count)]);
  const N = 980, im = new T.InstancedMesh(g, new T.MeshStandardMaterial({ map: naald, alphaTest: .42, side: T.DoubleSide, roughness: .85 }), N), q2 = new T.Quaternion(); im.vlak = true;
  for (let i = 0; i < N; i++) { const u = (i + .5) / N, q = 1 - Math.sqrt(1 - u), y = .34 + 1.78 * q, a = i * 2.39996, laag = i % 4, r = rad(y), t = laag === 0 ? .42 : laag === 1 ? .66 : .86 + rn() * .10, s = meng(.30, .15, q) * (.85 + rn() * .35); d.set(Math.cos(a), -.10 + q * .5 + (rn() - .5) * .3, Math.sin(a)).normalize(); o.position.set(Math.cos(a) * r * t * .72, y + .05, Math.sin(a) * r * t * .72); o.quaternion.setFromUnitVectors(up, d); q2.setFromAxisAngle(up, rn() * 6.3); o.quaternion.multiply(q2); o.scale.setScalar(s); o.updateMatrix(); im.setMatrixAt(i, o.matrix); const l = laag === 0 ? .28 : laag === 1 ? .48 : .72 + rn() * .34; im.setColorAt(i, c.setRGB(l * .94, l, l * .90)); }
  TREE.g.add(im); cyl(.024, .034, 1.9, '#4f3a2a', 0, 1.02, 0, TREE.g, 12); const kern = add(new T.ConeGeometry(.24, 1.5, 14), std('#1a2a1f', 1), 0, 1.16, 0, TREE.g);
  for (let i = 0; i < 4; i++) { const a = i * 1.571 + .5, x = Math.cos(a), z = Math.sin(a); buis([[x * .02, .13, z * .02], [x * .10, .10, z * .10], [x * .24, .012, z * .24], [x * .27, .010, z * .27]], .0085, zwart, TREE.g, 14, 8); } cyl(.036, .036, .16, zwart, 0, .13, 0, TREE.g, 16);
  const at = (y, a, k = 1) => [Math.cos(a) * rad(y) * k, y, Math.sin(a) * rad(y) * k]; o.quaternion.identity(); o.scale.setScalar(1);
  for (let i = 0; i < 230; i++) { const y = .38 + 1.72 * (1 - Math.sqrt(1 - (i + .5) / 230)); o.position.set(...at(y, i * 2.39996 + .8, .98 + .16 * rn())); o.updateMatrix(); lampjes.setMatrixAt(i, o.matrix); lampjes.setColorAt(i, c.set('#ffd98a')); } TREE.g.add(lampjes);
  const kl = ['#a81f29', '#8f1a22', '#bd3138', '#a5262c'].map((k, i) => new T.MeshStandardMaterial({ color: k, roughness: i % 2 ? .22 : .5, metalness: .15 })); for (let i = 0; i < 44; i++) { const y = .74 + 1.28 * (1 - Math.sqrt(1 - (i + .5) / 44)), r = .022 + rn() * .020; add(new T.SphereGeometry(r, 18, 14), kl[i % 4], ...at(y, i * 2.39996 + .3, 1.10), TREE.g).position.y -= .03; }
  const rood = mst(tex(64, 64, g => { g.fillStyle = '#a8202a'; g.fillRect(0, 0, 64, 64); spat(g, 64, 64, 300, ['rgba(255,150,140,.25)', 'rgba(70,6,12,.3)'], .7, 1.8, 63); }, 2, 2), { roughness: .55, side: T.DoubleSide }), lint = (pts, b) => { const cv = new T.CatmullRomCurve3(pts.map(p => new T.Vector3(...p))), P = [], I = [], U_ = []; for (let i = 0; i <= 24; i++) { const p = cv.getPoint(i / 24), w = b * (.55 + .45 * Math.sin(Math.PI * clamp(i / 24 * 1.1, 0, 1))); for (const s of [-1, 1]) { P.push(p.x, p.y + s * w * .5, p.z - .008 * s); U_.push(i / 6, s); } if (i < 24) { const a = i * 2; I.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); } } const g = new T.BufferGeometry(); g.setAttribute('position', new T.Float32BufferAttribute(P, 3)); g.setAttribute('uv', new T.Float32BufferAttribute(U_, 2)); g.setIndex(I); g.computeVertexNormals(); add(g, rood, 0, 0, 0, TREE.g); };
  for (const s of [-1, 1]) { lint([[0, 2.03, -.13], [s * .07, 2.09, -.17], [s * .165, 2.10, -.13], [s * .17, 2.00, -.11], [s * .07, 1.985, -.15], [0, 2.03, -.13]], .062); const e = new T.PlaneGeometry(.075, .32, 1, 8), p = e.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, .012 * Math.sin(p.getY(i) * 26)); e.computeVertexNormals(); const m = add(e, rood, s * .085, 1.86, -.215, TREE.g); m.rotation.set(.30, 0, s * .28); } ballM(.032, rood, 0, 2.03, -.145, TREE.g); add(new T.ConeGeometry(.03, .16, 8), '#26402f', 0, 2.16, 0, TREE.g); }
[[.30, 265, '#b3262e'], [.40, 235, '#8f1d24'], [.47, 300, '#c43a35'], [.56, 215, '#b3262e'], [.62, 280, '#8f1d24'], [.70, 250, '#b3262e']].forEach(([y, a, col]) => { a *= Math.PI / 180; const k = .53 * (1 - (y - .22) / 1.95) + .03; thing('een kerstbal', TREE.x + Math.cos(a) * k, y - .045, TREE.z + Math.sin(a) * k, .045, .09, b => { add(new T.SphereGeometry(.045, 24, 18), std(col, .2), 0, .045, 0, b); cyl(.010, .010, .014, '#c9a24a', 0, .094, 0, b, 10); }); THINGS.at(-1).orn = true; });
const SPOTS = [[-.6, -2.85], [2.3, 1.0], [-2.2, 2.3], [-5.1, 2.1], [-8.2, .5], [-5.05, .3], [-2.3, -3.15], [-7.7, .95], [2.15, -2.55]], MICE = [];
for (let i = 0; i < 3; i++) { const g = new T.Group(); scene.add(g); const c = ['#d94f7a', '#3aa0a8', '#e8a531'][i]; const m = add(new T.SphereGeometry(.045, 18, 12), c, 0, .04, 0, g); m.scale.set(.8, .8, 1.3); for (const s of [-1, 1]) add(new T.SphereGeometry(.018, 10, 8), c, s * .027, .078, .03, g); add(new T.TubeGeometry(new T.CatmullRomCurve3([[0, .03, -.05], [.03, .02, -.1], [-.01, .02, -.16]].map(p => new T.Vector3(...p))), 12, .005, 5), c, 0, 0, 0, g); MICE.push({ g, found: false }); }

// ---------- geheime plekken: doos, gordijn, oude kast, keukenkastje en de bezemkast achter de witte deur
const doos = groep(); OCC.at(-1).zacht = true;
const DOOS = { x: 2.46, z: -.75 }, GORD = { x: 2.78, z: .55 }, KEUK = { x: -5.65, z: -.08 }, BEZEM = { x: -3.35, z: -3.08 };
{ const k = std('#b98a58', 1), r = std('#a4774a', 1), t = std('#d8c49a', .7); box(.48, .015, .48, r, DOOS.x, .008, DOOS.z, .004, doos); box(.48, .015, .48, k, DOOS.x, .41, DOOS.z, .004, doos); for (const s of [-1, 1]) box(.48, .40, .015, k, DOOS.x, .21, DOOS.z + s * .235, .004, doos); box(.015, .40, .48, r, DOOS.x + .235, .21, DOOS.z, .004, doos); box(.485, .004, .06, t, DOOS.x, .419, DOOS.z, .001, doos);
  for (const s of [-1, 1]) { const f = box(.20, .39, .012, k, DOOS.x - .30, .21, DOOS.z + s * .30, .004, doos); f.rotation.y = s * .75; } const b = box(.20, .012, .46, k, DOOS.x - .32, .36, DOOS.z, .004, doos); b.rotation.z = .55;
  solid(DOOS.x, DOOS.z, .48, .48, .42, .39); solid(DOOS.x + .235, DOOS.z, .03, .48, .39); for (const s of [-1, 1]) solid(DOOS.x, DOOS.z + s * .235, .48, .03, .39); }
const gord = groep(); OCC.at(-1).zacht = true;
add(gordijn(1.25, 2.50, .14, .042, 8), gordM, 2.60, 1.262, GORD.z, gord).rotation.y = -Math.PI / 2;
// keukenkastje in het eiland
{ const w = std('#4a4640', .8); box(.03, .84, .82, kastje, -5.365, .43, EIL.z, .006, eil); box(.58, .84, .03, w, -5.65, .43, -.495, .006, eil); box(.58, .02, .80, w, -5.65, .005, EIL.z, .004, eil); const d = new T.Group(); d.position.set(-5.365, .42, .315); d.rotation.y = -1.85; eil.add(d); box(.56, .78, .02, kastje, -.28, 0, 0, .006, d); box(.014, .16, .02, '#b9a071', -.50, .16, .02, .005, d); }
SOLID.push([-7.7, -5.93, -.575, .375, EIL.h, 0], [-5.93, -5.30, -.575, .375, EIL.h, .85], [-5.38, -5.30, -.575, .34, .85, 0], [-5.93, -5.30, -.575, -.48, .85, 0]);
// bezemkast
const bez = new T.Group(); scene.add(bez);       // elke muur apart, zodat alleen de muur voor de camera wegvalt
{ const m = new T.MeshStandardMaterial({ color: '#b3a48f', roughness: 1, side: T.DoubleSide }), v = (w, h, x, y, z, ry) => { const q = add(new T.PlaneGeometry(w, h), m, x, y, z, groep()); q.rotation.y = ry; return q; };
  v(1.0, 3, -3.4, 1.48, -3.47, 0); v(1.0, 3, -3.4, 1.48, -2.70, 0); v(.80, 3, -3.80, 1.48, -3.08, Math.PI / 2); v(1.07, 3, XK, 1.48, -2.235, Math.PI / 2); v(.10, 3, XK, 1.48, -3.45, Math.PI / 2); v(.64, 1.24, XK, 2.36, -3.08, Math.PI / 2);
  flat(.92, .78, -3.35, -.008, -3.08, std('#a98d6c', 1)); box(.30, .03, .70, '#6d4a30', -3.63, .75, -3.08, .008, bez); box(.30, .03, .70, '#6d4a30', -3.63, 1.15, -3.08, .008, bez);
  ['#8a4b6b', '#3d6f7a', '#c4473a'].forEach((c, i) => cyl(.05, .05, .13, c, -3.63, .83, -3.28 + i * .17, bez, 16)); cyl(.012, .012, 1.25, '#b98a58', -3.10, .70, -3.40, bez, 8).rotation.x = -.06; add(new T.ConeGeometry(.10, .22, 12), '#d8b45e', -3.10, .11, -3.36, bez); cyl(.11, .09, .20, '#5d7f8c', -3.62, .10, -2.84, bez, 24);
  ballM(.035, new T.MeshBasicMaterial({ color: '#ffd98a' }), -3.4, 1.55, -3.08, bez); }
const deur = new T.Group(); deur.position.set(XK + .02, .85, -3.39); scene.add(deur); box(.03, 1.75, .62, '#ded6c8', 0, 0, .31, .008, deur); ballM(.02, '#c9a04a', .03, -.03, .55, deur); box(.004, .05, .03, '#6b5a3a', .017, -.10, .55, .001, deur);
let deurA = 0;

// schatten
const goud = new T.MeshStandardMaterial({ color: '#f0b429', roughness: .3, metalness: .35, emissive: '#7a4a00', emissiveIntensity: .5 });
const PLEK = [
  { naam: 'in de kartonnen doos', ...DOOS, r: .20, wat: 'een gouden belletje', hint: 'iets van karton bij het raam', in: () => F.y < .1 && F.x > 2.25 && F.x < 2.72 && Math.abs(F.z - DOOS.z) < .22, maak: g => { ballM(.035, goud, 0, 0, 0, g); add(new T.TorusGeometry(.014, .004, 8, 16), goud, 0, .043, 0, g); ballM(.008, '#3a2410', 0, -.026, .02, g); } },
  { naam: 'achter het gordijn', ...GORD, r: .17, wat: 'een pauwenveer', hint: 'er beweegt iets achter de stof', in: () => F.y < .1 && F.x > 2.66 && Math.abs(F.z - GORD.z) < .60, maak: g => { const a = add(new T.SphereGeometry(.03, 16, 12), std('#1f8a78', .5), 0, .03, 0, g); a.scale.set(1, 1.7, .25); const b = add(new T.SphereGeometry(.017, 14, 10), std('#3a49b8', .4), 0, .045, .006, g); b.scale.z = .3; cyl(.003, .003, .10, '#d8c49a', 0, -.05, 0, g, 6); } },
  { naam: 'in de oude kast', x: KX, z: -3.34, r: .20, wat: 'een oude sleutel', hint: 'achter de bank staat een kast met een open vak', in: () => F.y < .1 && F.z < -3.17 && Math.abs(F.x - KX) < .42, maak: g => { add(new T.TorusGeometry(.022, .006, 8, 20), goud, 0, .035, 0, g); cyl(.005, .005, .07, goud, 0, -.02, 0, g, 8); box(.024, .008, .008, goud, .012, -.045, 0, .002, g); box(.018, .008, .008, goud, .010, -.028, 0, .002, g); } },
  { naam: 'in het keukenkastje', ...KEUK, r: .22, wat: 'een zilveren visje', hint: 'in de keuken staat een kastje op een kier', in: () => F.y < .1 && F.x > -5.92 && F.x < -5.38 && F.z > -.48 && F.z < .30, maak: g => { const z = new T.MeshStandardMaterial({ color: '#c9d6de', roughness: .25, metalness: .3 }), a = add(new T.SphereGeometry(.03, 18, 12), z, 0, 0, 0, g); a.scale.set(1.5, .8, .45); const s = add(new T.ConeGeometry(.024, .035, 4), z, -.055, 0, 0, g); s.rotation.z = -Math.PI / 2; s.scale.z = .4; ballM(.005, '#1a1a1a', .028, .008, .011, g); } },
  { naam: 'in de bezemkast', ...BEZEM, r: .26, wat: 'een kristallen muis', hint: 'een oude sleutel past op de witte deur', in: () => F.x < XK - .12 && F.z < -2.6, maak: g => { const k = new T.MeshStandardMaterial({ color: '#a9d8f0', roughness: .05, emissive: '#2a6f95', emissiveIntensity: .5 }), a = add(new T.IcosahedronGeometry(.034, 0), k, 0, 0, 0, g); a.scale.z = 1.5; for (const s of [-1, 1]) add(new T.IcosahedronGeometry(.013, 0), k, s * .02, .03, .03, g); cyl(.003, .001, .08, k, 0, 0, -.08, g, 6).rotation.x = Math.PI / 2; } },
];
const glansT = tex(64, 64, g => { const r = g.createRadialGradient(32, 32, 2, 32, 32, 32); r.addColorStop(0, 'rgba(255,214,120,.95)'); r.addColorStop(.4, 'rgba(255,190,80,.35)'); r.addColorStop(1, 'rgba(255,180,60,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); });
for (const p of PLEK) { p.g = new T.Group(); p.maak(p.g); p.g.position.set(p.x, .10, p.z); p.g.scale.setScalar(1.25); scene.add(p.g); p.s = new T.Group(); p.s.position.set(p.x, .06, p.z); scene.add(p.s); { const c = std('#e0703a', .8), a = add(new T.SphereGeometry(.022, 14, 10), c, 0, 0, 0, p.s); a.scale.set(1.4, .8, .7); add(new T.ConeGeometry(.018, .028, 4), c, -.038, 0, 0, p.s).rotation.z = -Math.PI / 2; }
  p.l = add(new T.PlaneGeometry(.26, .26), new T.MeshBasicMaterial({ map: glansT, transparent: true, depthWrite: false, blending: T.AdditiveBlending }), p.x, .10, p.z); }

// ---------- natuurkunde: spullen wiebelen, rollen, botsen en breken
const wereld = new C.World({ gravity: new C.Vec3(0, -9, 0), allowSleep: true }); wereld.solver.iterations = 9; wereld.broadphase = new C.SAPBroadphase(wereld);
const mVast = new C.Material('vast'), mDing = new C.Material('ding'), mBal = new C.Material('bal');
for (const [a, b, f, r] of [[mVast, mDing, .45, .12], [mDing, mDing, .35, .15], [mVast, mBal, .35, .55], [mDing, mBal, .3, .4], [mBal, mBal, .2, .6]]) wereld.addContactMaterial(new C.ContactMaterial(a, b, { friction: f, restitution: r }));
let blokje;
{ const vast = (vorm, x, y, z) => { const b = new C.Body({ mass: 0, material: mVast, collisionFilterGroup: 1, collisionFilterMask: 12 }); b.addShape(vorm); b.position.set(x, y, z); wereld.addBody(b); return b; }, blok = (x0, x1, y0, y1, z0, z1) => vast(new C.Box(new C.Vec3((x1 - x0) / 2, (y1 - y0) / 2, (z1 - z0) / 2)), (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  blokje = blok; blok(X0 - 1, X1 + 1, -1, 0, Z0 - 1, Z1 + 1); blok(X1, X1 + 1, 0, 3, Z0 - 1, Z1 + 1); blok(X0 - 1, X0, 0, 3, Z0 - 1, Z1 + 1); blok(X0 - 1, X1 + 1, 0, 3, Z1, Z1 + 1); blok(XK, X1 + 1, 0, 3, Z0 - 1, Z0); blok(X0 - 1, XK, 0, 3, Z0 - 1, ZK);
  const rond = b => [TAB, EET].some(o => Math.abs((b[0] + b[1]) / 2 - o.x) < .01 && Math.abs((b[2] + b[3]) / 2 - o.z) < .01); for (const b of SOLID) if (!rond(b)) blok(b[0], b[1], b[5] || 0, b[4], b[2], b[3]);
  vast(new C.Cylinder(.56, .56, .04, 24), TAB.x, TAB.h - .02, TAB.z); vast(new C.Cylinder(.24, .34, .40, 14), TAB.x, .20, TAB.z); vast(new C.Cylinder(.78, .78, .04, 28), EET.x, EET.h - .02, EET.z); vast(new C.Cylinder(.27, .36, .76, 14), EET.x, .38, EET.z); }
const VORM = { 'de afstandsbediening': [.05, .022, .16, .12], 'de onderzetters': [.095, .066, .095, .2], 'de houten potjes': [.15, .085, .14, .25], 'de sneeuwpop': [.095, .34, .09, .35], 'de kabouter': [.095, .34, .09, .35] }, BREEKT = { 'de theepot': '#f0ece4', 'de mok': '#e8764a', 'het kerstpotje': '#cfe0df' };
for (const t of THINGS) {
  const v = VORM[t.name], b = t.b = new C.Body({ mass: t.orn ? .04 : v ? v[3] : .25, material: t.orn ? mBal : mDing, collisionFilterGroup: 4, collisionFilterMask: 15, linearDamping: .12, angularDamping: t.orn ? .35 : .25, sleepSpeedLimit: .06, sleepTimeLimit: .5 });
  b.addShape(t.orn ? new C.Sphere(.045) : v ? new C.Box(new C.Vec3(v[0] / 2, t.h / 2, v[2] / 2)) : new C.Cylinder(t.r * .8, t.r * .8, t.h, 12)); wereld.addBody(b);
  b.addEventListener('collide', e => { if (e.body.collisionFilterGroup === 2) return; const k = Math.abs(e.contact.getImpactVelocityAlongNormal()); if (k > .5) t.klap = Math.max(t.klap || 0, k); });
}
const bb = new C.Body({ mass: .06, material: mBal, collisionFilterGroup: 4, collisionFilterMask: 15, linearDamping: .62, angularDamping: .3, allowSleep: false }); bb.addShape(new C.Sphere(BR)); bb.position.copy(HOME); wereld.addBody(bb);
const lijfjes = [.09, -.08].map(o => { const b = new C.Body({ mass: 0, type: C.Body.KINEMATIC, material: mBal, collisionFilterGroup: 2, collisionFilterMask: 4, allowSleep: false }); b.addShape(new C.Sphere(.062)); b.o = o; b.position.set(0, -5, 0); wereld.addBody(b); return b; });
const SCH = [];
function breek(t) {
  t.stuk = true; t.g.visible = false; t.b.collisionFilterMask = 0; t.b.type = C.Body.STATIC; t.b.velocity.setZero(); t.b.angularVelocity.setZero(); const mat = new T.MeshStandardMaterial({ color: BREEKT[t.name], roughness: .35, side: T.DoubleSide }), p = t.g.position;
  for (let i = 0; i < 9; i++) { const a = i * .7 + Math.random() * .4, s = .016 + Math.random() * .018, g = add(new T.CylinderGeometry(s, s * .7, .006, 3 + i % 3), mat, p.x, p.y, p.z), b = new C.Body({ mass: .01, material: mDing, collisionFilterGroup: 8, collisionFilterMask: 1, linearDamping: .25, angularDamping: .3, sleepSpeedLimit: .12, sleepTimeLimit: .3 }); b.addShape(new C.Box(new C.Vec3(s * .8, .004, s * .8))); b.position.set(p.x + Math.cos(a) * .025, p.y + .015 + i * .004, p.z + Math.sin(a) * .025); b.velocity.set(Math.cos(a) * (.4 + Math.random() * .7), .5 + Math.random() * .9, Math.sin(a) * (.4 + Math.random() * .7)); b.angularVelocity.set(Math.random() * 16 - 8, Math.random() * 10 - 5, Math.random() * 16 - 8); wereld.addBody(b); SCH.push({ g, b }); }
  bump(.9); rinkel();
}
const veeg = () => { for (const s of SCH) { scene.remove(s.g); s.g.geometry.dispose(); s.g.material.dispose(); wereld.removeBody(s.b); } SCH.length = 0; };
const los = t => { if (t.live || t.down) return; t.live = true; t.tijd = 0; t.b.type = C.Body.DYNAMIC; t.b.mass = .04; t.b.updateMassProperties(); t.b.wakeUp(); TREE.wv += 1.1; };
const PIJP = new T.Vector3(), OMH = new T.Vector3();
// waar gaat het pootje naartoe? Het dichtstbijzijnde ding voor zijn neus
const BANKR = { x: 0, y: .15, z: -1.0 };
function zoekDoel() {
  if (role !== 'fox' || F.klim || AL.s === 3 || ZUIG.mee || kast) return null; let best = null, bs = 9; const s = Math.sin(F.h), c = Math.cos(F.h);
  const kijk_ = (k, x, y, z, r, extra, t) => { const dx = x - F.x, dz = z - F.z, d = Math.hypot(dx, dz), v = d - r; if (v > .34) return; const a = Math.atan2(dx * -c + dz * s, dx * s + dz * c), h = Math.abs(a); if (h > (d < .2 ? 2.2 : 1.35)) return; const w = Math.max(0, v) + h * .16 + extra; if (w < bs) { bs = w; best = { k, x, y, z, r, d, a, t }; } };
  for (const t of THINGS) { if (t.stuk || (t.orn && t.down)) continue; const p = t.g.position; if (F.y > p.y + t.h * .5 + (t.orn ? .18 : .05) || F.y + (t.orn ? .40 : .34) < p.y - t.h * .5) continue; kijk_('ding', p.x, p.y + t.h * .5, p.z, t.r, t.down ? .12 : 0, t); }
  if (F.y < .1) { const b = ball.position; if (b.y < .3) kijk_('bal', b.x, b.y + BR, b.z, BR, -.02); if (B.muis && MUIS.om <= 0) kijk_('muis', MUIS.x, .05, MUIS.z, .03, 0); kijk_('zuig', ZUIG.x, .10, ZUIG.z, ZR, .04); kijk_('paal', PAAL.x, .32, PAAL.z, .08, .06); if (F.x > -1.95 && F.x < 2 && F.z < -.95 && F.z > -1.45) kijk_('krab', F.x + s * .12, .17, BANKR.z - .42, .12, .10); }
  return best;
}
const duwbaar = q => q && (q.k === 'bal' || q.k === 'ding' && !q.t.orn);
// tikken raakt precies het ding waar het pootje naar wijst; vegen (F.slag) veegt alles weg wat voor hem ligt
function tik_() {
  const q = F.doel, t = q?.t; if (q?.k !== 'ding') return; const p = t.g.position, dx = p.x - F.x, dz = p.z - F.z, d = Math.hypot(dx, dz) || 1; if (d - t.r > .27) return;
  if (t.orn) los(t); const b = t.b, v = t.orn ? 1.2 : t.h > .3 ? 3.3 : 1.35, x = dx / d * .9 - Math.cos(F.h) * F.poot * .3, z = dz / d * .9 + Math.sin(F.h) * F.poot * .3; b.wakeUp(); b.applyImpulse(new C.Vec3(x * v * b.mass, (t.orn ? .5 : .55) * b.mass, z * v * b.mass), new C.Vec3(0, t.orn ? .01 : t.h * .42, 0)); bump(.3);
}
function veegWeg() {
  const { x, z } = F.slag, s = Math.sin(F.h), c = Math.cos(F.h);
  for (const t of THINGS) { if (t.stuk) continue; const p = t.g.position, dx = p.x - F.x, dz = p.z - F.z, d = Math.hypot(dx, dz); if (d > t.r + .34 || (d > .14 && (dx * s + dz * c) / d < -.1) || F.y > p.y + t.h * .5 + (t.orn ? .18 : .05) || F.y + (t.orn ? .40 : .34) < p.y - t.h * .5) continue;
    if (t.orn) los(t); const b = t.b, v = t.orn ? 1.9 : t.h > .3 ? 3.4 : 2.3; b.wakeUp(); b.applyImpulse(new C.Vec3(x * v * b.mass, .85 * b.mass, z * v * b.mass), new C.Vec3(0, t.orn ? .01 : t.h * .42, 0)); bump(.5); }
}
// vasthouden: het ding rustig vooruit schuiven, Fox schuifelt mee
function duwStap(dt) {
  const q = F.duwt; if (!q) return false; const p = q.k === 'bal' ? ball.position : q.t.g.position, dx = p.x - F.x, dz = p.z - F.z, d = Math.hypot(dx, dz) || 1, s = Math.sin(F.h), c = Math.cos(F.h);
  if (!F.mep || F.klim || !F.on || q.t?.stuk || d - q.r > .34 || (dx * s + dz * c) / d < .2 || p.y + q.t?.h * .5 < F.y - .02 || (q.k === 'bal' && p.y > F.y + .2)) { F.duwt = null; F.mep = false; return false; }
  let x = dx / d * .6 + s * .4, z = dz / d * .6 + c * .4; const l = Math.hypot(x, z) || 1, v = d - q.r < .25 ? .34 : .12; x = x / l * v; z = z / l * v; if (q.k === 'bal') bv.set(x, z); else { const b = q.t.b; b.wakeUp(); b.velocity.x = x; b.velocity.z = z; b.angularVelocity.scale(.8, b.angularVelocity); } F.hoekD = Math.atan2(dx, dz); F.dD = d - q.r; return true;
}
// een klein pootje boven het ding dat hij gaat raken
const doelP = new T.Sprite(new T.SpriteMaterial({ map: tex(64, 64, g => { g.fillStyle = '#fff'; for (const [x, y, a, b] of [[32, 42, 13, 11], [13, 27, 6, 8], [26, 16, 6, 8], [41, 16, 6, 8], [53, 28, 6, 8]]) { g.beginPath(); g.ellipse(x, y, a, b, 0, 0, 7); g.fill(); } }), transparent: true, opacity: 0, depthTest: false, depthWrite: false })); doelP.renderOrder = 5; doelP.visible = false; scene.add(doelP);
function doelStap(dt) {
  const m = doelP.material, ok = role === 'fox' && F.on && !F.richt && F.jump < 0 && !kast && AL.s !== 3 && F.lie < .1; if ((doelP.t = (doelP.t || 0) - dt) < 0) { doelP.t = .09; doelP.q = ok ? zoekDoel() : null; } const q = ok && F.bat <= 0 && !F.duwt ? doelP.q : null;
  m.opacity += ((q ? .55 : 0) - m.opacity) * (1 - Math.exp(-dt * 12)); doelP.visible = m.opacity > .03; if (!q) return; v1.set(q.x, q.y + .055, q.z); if (m.opacity < .12) doelP.position.copy(v1); else doelP.position.lerp(v1, 1 - Math.exp(-dt * 18)); doelP.scale.setScalar(.030 * clamp(v1.distanceTo(cam.position) * 1.1, .5, 1.8));
}
const veiligStap = (x, z) => { if (!free(x, z)) return false; const ox = F.x, oz = F.z; F.x = x; F.z = z; const g = ground(); F.x = ox; F.z = oz; return g > F.y - .03; };
function mep() {
  const s = Math.sin(F.h), c = Math.cos(F.h), hx = F.x + s * .15, hz = F.z + c * .15, dx = s * .85 - c * F.poot * .45, dz = c * .85 + s * F.poot * .45;
  for (const t of THINGS) { if (t.stuk) continue; const p = t.g.position; if (Math.hypot(p.x - hx, p.z - hz) > t.r + .14 || F.y > p.y + t.h * .5 + (t.orn ? .18 : .05) || F.y + (t.orn ? .40 : .34) < p.y - t.h * .5) continue;
    if (t.orn) los(t); const b = t.b, v = t.orn ? 1.2 : t.h > .3 ? 2.6 : 1.35; b.wakeUp(); b.applyImpulse(new C.Vec3(dx * v * b.mass, (t.orn ? .5 : .55) * b.mass, dz * v * b.mass), new C.Vec3(0, t.orn ? .01 : t.h * .42, 0)); bump(.3); }
}
function fysica(dt) {
  const fox = role === 'fox', s = Math.sin(F.h), c = Math.cos(F.h), op = F.klim ? .13 : .075;
  for (const b of lijfjes) { const k = F.klim ? 0 : b.o, x = F.x + s * k, y = fox && AL.s !== 3 ? F.y + op : -5, z = F.z + c * k, d = Math.hypot(x - b.position.x, y - b.position.y, z - b.position.z); if (d > .3) { b.position.set(x, y, z); b.velocity.setZero(); } else b.velocity.set((x - b.position.x) / dt, (y - b.position.y) / dt, (z - b.position.z) / dt); }
  const bp = ball.position; bb.position.copy(bp); bb.velocity.set(bv.x, bb.velocity.y + bb.op, bv.y); bb.op = 0;
  wereld.step(1 / 60, dt, 4);
  bp.copy(bb.position); bv.set(bb.velocity.x, bb.velocity.z); spin.quaternion.copy(bb.quaternion); const vb = bv.length(); if (vb > 3) bv.multiplyScalar(3 / vb); if (vb < .02 && bp.y < BR + .01) bv.set(0, 0);
  if (!isIn(bp.x, bp.z, .02) || bp.y < -.1 || (bp.y > .12 && vb < .04 && Math.abs(bb.velocity.y) < .05 && (bb.vast = (bb.vast || 0) + dt) > 1.5)) { [bp.x, bp.z] = near(bp.x, bp.z); bp.y = BR; bv.set(0, 0); bb.velocity.setZero(); bb.vast = 0; }
  for (const s of SCH) if (s.b.sleepState !== 2) { s.g.position.copy(s.b.position); s.g.quaternion.copy(s.b.quaternion); }
  for (const t of THINGS) { const b = t.b, p = t.g.position; if (t.stuk) continue;
    if (t.orn && !t.live && !t.down) { if (fox && ((F.v > .25 && Math.hypot(p.x - F.x - s * .1, p.z - F.z - c * .1) < .12 && Math.abs(p.y - F.y - .12) < .16) || (F.klim?.k === 'boom' && Math.hypot(p.x - F.x, p.y - F.y - .15, p.z - F.z) < .20))) { los(t); const a = Math.atan2(p.x - TREE.x, p.z - TREE.z); b.velocity.set(Math.sin(a) * .7, .3, Math.cos(a) * .7); } continue; }
    if (b.sleepState === 2 && !(t.scheef > 0 && !t.down)) continue; p.copy(b.position); t.g.quaternion.copy(b.quaternion);
    if (p.y < -.3 || !isIn(p.x, p.z, -.05)) { const q = clampIn(p.x, p.z, .15); b.position.set(q[0], .3, q[1]); b.velocity.setZero(); }
    const k = t.klap || 0; t.klap = 0; if (k > .8) bump(Math.min(.8, k * .16));
    if (!fox) continue;
    if (k > 1.9 && BREEKT[t.name] && p.y < t.home[1] - .15) { breek(t); ev('stuk', t.name); lawaai(.12); }
    const recht = t.orn ? 1 : OMH.set(0, 1, 0).applyQuaternion(t.g.quaternion).y; t.scheef = recht < .93 ? (t.scheef || 0) + dt : 0;
    if (t.orn ? !t.down && (t.tijd += dt) > .35 && (k > .3 || t.tijd > 1.5) : !t.down && (t.stuk || p.y < t.home[1] - .12 || recht < .6 || t.scheef > 1.2)) {
      t.down = true; t.live = false;
      if (t.orn) { G.tree++; lawaai(.16); ev('boom', t.name); say(G.tree === NB_ ? 'De boom is leeg geplukt' : ['Fox! De kerstboom!', 'Daar rolt een kerstbal', 'Niet in de boom, Fox!'][G.tree % 3]); } else { G.knock++; lawaai(.30); ev('om', t.name); const i = G.knock % 4; say(t.stuk ? 'Rinkeldekinkel! Weg is ' + t.name : i === 1 ? OOPS[1] + t.name : OOPS[i]); } G.opr = 3;
    } }
  if (G.opr > 0 && (G.opr -= dt) <= 0) opraap();
}
bb.op = 0;

// ---------- toestand
const F = { x: 1.35, z: .55, h: 1.15, v: 0, y: 0, vy: 0, on: true, ph: 0, sit: 0, wantSit: false, idle: 0, goal: null, chase: 0, bat: 0, poot: 1, klim: null, klimT: 0, tilt: 0, jump: -1, kruip: 0, dut: 0, mik: null, vlucht: null, stage: 0, bend: 0, lie: 0, land: 0, eat: 0, act: '', actT: 0, stuck: 0 };
let role = 'zorg', brushing = false, dark = 0;
const NEED = { honger: .55, vacht: .45, energie: .7, plezier: .6 }, DECAY = { honger: .045, vacht: .02, energie: .03, plezier: .05 };   // per minuut
const SAVE = 'fox-kitten-1';
try { const o = JSON.parse(localStorage.getItem(SAVE)); if (o) { const m = Math.max(0, (Date.now() - o.t) / 60000); for (const k in NEED) if (Number.isFinite(o.n[k])) NEED[k] = Math.max(Math.min(o.n[k], .22), o.n[k] - DECAY[k] * m * .25); } } catch {}
const save = () => { try { localStorage.setItem(SAVE, JSON.stringify({ t: Date.now(), n: NEED })); } catch {} };
const low = () => Object.entries(NEED).filter(([, v]) => v < .22).map(([k]) => k), sick = () => Object.values(NEED).filter(v => v < .1).length >= 2;

// ---------- berichten
let sayT = 0; const say = (t, s = 2.6) => { $('say').textContent = t; $('say').classList.add('on'); sayT = s; };
const CRY = { honger: 'Fox heeft honger', vacht: 'Fox zit vol klitten', energie: 'Fox is moe', plezier: 'Fox verveelt zich' };
function mood() { if (F.act === 'slaap' && F.lie > .5) return 'Fox slaapt'; if (sick()) return 'Fox voelt zich niet lekker'; const l = low(); if (l.length) return CRY[l[0]] + ' en is chagrijnig'; const m = Object.values(NEED).reduce((a, b) => a + b) / 4; return m > .75 ? 'Fox is dolblij' : m > .5 ? 'Fox is tevreden' : 'Fox wil wel wat aandacht'; }

// ---------- opdrachten
const stopAll = () => { F.goal = null; F.chase = 0; F.bat = 0; F.str = null; F.kolder = 0; F.duwt = F.slag = F.doel = F.buf = F.pak = F.prooi = F.balk = null; F.act = ''; F.actT = 0; F.wantSit = false; F.idle = 0; F.stuck = 0; };
const goTo = (x, z) => { stopAll(); F.goal = near(x, z); };
const jump = () => { if (F.kruip > .4) return; if (F.klim) return laatLos(true); if (F.on && F.jump < 0) { F.prooi = null; if (role === 'fox' && !F.balk && (F.loer > .35 || (F.v > .3 && !F.mik && !klimbaar(F.h)))) { const q = prooi(F.h, 1.3, F.loer > .35 ? .9 : .3), b = prooiBoog(q); if (b) { F.prooi = q.k; F.mik = b; } } F.jump = 0; F.wantSit = false; F.idle = 0; if (F.act) stopAll(); } };
const chase = () => { stopAll(); const a = Math.random() * 6.28, s = 1.3 + Math.random() * .4; bv.set(Math.sin(a) * s, Math.cos(a) * s); if (Math.hypot(ball.position.x - F.x, ball.position.z - F.z) > 3) { const p = near(F.x + Math.sin(F.h) * .6, F.z + Math.cos(F.h) * .6); ball.position.set(p[0], BR, p[1]); } F.chase = 3; };
const feed = () => { if (NEED.honger > .95) return say('Fox zit vol'); goTo(BOWL.x - .18, BOWL.z); F.act = 'eet'; };
const sleep = () => { if (F.act === 'slaap') { stopAll(); return; } if (NEED.energie > .95) return say('Fox is klaarwakker'); const up = F.y > .4 && F.z < -1.4 && F.x > -2; if (!up && (F.x < -3 || Math.random() < .25)) { const b = Math.hypot(F.x - MAND.x, F.z - MAND.z) < Math.hypot(F.x - KUSSEN.x, F.z - KUSSEN.z) ? MAND : KUSSEN; goTo(b.x, b.z); F.act = 'slaap'; F.stage = 2; F.bed = b; return; } F.bed = REST; goTo(REST.x, up ? REST.z : -1.12); F.act = 'slaap'; F.stage = up ? 2 : 0; };
const setBrush = b => { if (b && LAMP.aan) zetLamp(false); brushing = b; $('borstel').setAttribute('aria-pressed', b); if (b) { stopAll(); say('Veeg over zijn vacht'); } else brush.visible = false; };
const paw = () => { if (F.klim) return; if (F.bat < .45) { if (F.bat > 0) F.poot = -F.poot; F.doel = zoekDoel(); if (F.doel && !F.slag && Math.abs(F.doel.a) > .35) F.poot = F.doel.a > 0 ? 1 : -1; F.bat = 1; F.wantSit = false; F.idle = 0; if (role === 'fox' && F.y < .1 && F.z < -1.05 && F.z > -1.45 && F.x > -1.95 && F.x < 2 && (!F.doel || F.doel.k === 'krab')) { ev('krab'); lawaai(.07); bump(.3); if (!SAYING()) say('Krab, krab, krab'); } } };
// de knop Poot: tikken, vasthouden is duwen, vegen is meppen in die richting
const PK = { id: null, x: 0, y: 0, t: 0 };
const pootAan = (id, x, y) => { PK.id = id; PK.x = x; PK.y = y; F.mep = true; F.mepT = 0; paw(); };
const pootMee = (x, y) => { const dx = x - PK.x, dy = y - PK.y, l = Math.hypot(dx, dy); if (l < 24) return; PK.x = x; PK.y = y; veegMep(dx / l, -dy / l); };
const pootUit = () => { PK.id = null; F.mep = false; };
const veegMep = (o, v) => { if (role !== 'fox' || F.klim || AL.s === 3) return; v = Math.max(v, .2); const l = Math.hypot(o, v), s = Math.sin(cy), c = Math.cos(cy); F.slag = { x: (-c * o + s * v) / l, z: (s * o + c * v) / l }; F.duwt = null; F.mep = false; if (Math.abs(o) > .25) F.poot = o > 0 ? 1 : -1; if (F.bat < .6) { const p = F.poot; F.bat = 0; paw(); F.poot = p; } };

// ---------- kattenkwaad
const G = { tree: 0, knock: 0, mice: 0 }, SAYING = () => sayT > 1.2;
const NB_ = THINGS.filter(t => t.orn).length;
const terug = t => { t.g.position.set(...t.home); t.g.quaternion.identity(); t.g.visible = true; t.down = t.live = t.stuk = false; t.klap = t.scheef = 0; const b = t.b; b.type = t.orn ? C.Body.STATIC : C.Body.DYNAMIC; b.collisionFilterMask = 15; b.position.set(...t.home); b.quaternion.set(0, 0, 0, 1); b.velocity.setZero(); b.angularVelocity.setZero(); b.sleep(); };
function newRound() {
  Object.assign(G, { tree: 0, knock: 0, mice: 0, opr: 0 }); veeg(); THINGS.forEach(terug);
  const s = [...SPOTS].sort(() => Math.random() - .5); MICE.forEach((m, i) => { m.found = false; m.g.visible = role === 'fox'; m.g.position.set(s[i][0], 0, s[i][1]); m.g.rotation.y = Math.random() * 6; });
}
// alles al om, maar nog een missie te doen? Dan zet iemand het weer recht
function opraap() { if (klaarDag()) return; for (const orn of [true, false]) { const l = THINGS.filter(t => !!t.orn === orn); if (l.every(t => t.down)) { l.forEach(terug); if (!orn) veeg(); if (orn) G.tree = 0; else G.knock = 0; say(orn ? 'De boom is weer versierd' : 'Alles staat weer netjes recht'); } } }

// ---------- missies: elke dag een makkelijke, een gewone en een lastige
const zit = () => F.on && !F.klim && F.sit > .6, bij = (o, d) => Math.hypot(F.x - o.x, F.z - o.z) < d;
const opBank = () => F.on && !F.klim && F.y > .45 && F.z < -1.4 && F.x > -2, opTv = () => F.on && !F.klim && F.y > .58 && F.z > 2.05 && Math.abs(F.x - .55) < 1.2, opEil = () => F.on && !F.klim && F.y > .88 && Math.abs(F.x - EIL.x) < 1.3 && Math.abs(F.z - EIL.z) < .6;
const omMet = naam => (m, e, n) => e === 'om' && n === naam ? 1 : 0, tel = soort => (m, e) => e === soort ? 1 : 0;
const MAKKELIJK = [
  { t: 'Sla 3 ballen uit de kerstboom', n: 3, ev: tel('boom') },
  { t: 'Zit 3 tellen op het kleedje op de bank', n: 3, hou: () => opBank() && zit() && bij(REST, .55) },
  { t: 'Vind de 3 speelgoedmuisjes', n: 3, ev: tel('muis') },
  { t: 'Staar 5 tellen naar het knaagdier', n: 5, hou: () => zit() && Math.hypot(F.x - CAGE.x, F.z - CAGE.z - .5) < .75 },
  { t: 'Mep 5 keer tegen het paarse balletje', n: 5, ev: tel('bal') },
  { t: 'Ren 8 tellen wild in het rond', n: 8, hou: () => F.v > .6, zak: .5 },
], GEWOON = [
  { t: 'Gooi 4 dingen om', n: 4, ev: tel('om') },
  { t: 'Gooi de theepot van het tv-meubel', n: 1, ev: omMet('de theepot') },
  { t: 'Zit 3 tellen midden op de eettafel', n: 3, hou: () => zit() && F.y > .75 && bij(EET, .8) },
  { t: 'Krab 5 keer aan de voorkant van de bank', n: 5, ev: tel('krab') },
  { t: 'Gooi de mok van de eettafel', n: 1, ev: omMet('de mok') },
  { t: 'Gooi de sneeuwpop en de kabouter om', n: 2, ev: (m, e, n) => e === 'om' && (n === 'de sneeuwpop' || n === 'de kabouter') && !m.wie.includes(n) ? (m.wie.push(n), 1) : 0 },
  { t: 'Gooi de pan van het keukeneiland', n: 1, ev: omMet('de pan') },
], LASTIG = [
  { t: 'Verstop je 2 keer op tijd', n: 2, ev: tel('veilig') },
  { t: 'Gooi 3 dingen om binnen 15 tellen', n: 3, ev: (m, e) => { if (e !== 'om') return 0; m.wie.push(G.klok); m.wie = m.wie.filter(k => G.klok - k < 15); return m.wie.length - m.p; }, tik: m => { m.wie = m.wie.filter(k => G.klok - k < 15); m.p = m.wie.length; } },
  { t: 'Zit 4 tellen voor de tv in beeld', n: 4, hou: () => opTv() && zit() },
  { t: 'Sla alle 6 ballen uit de boom', n: 6, ev: tel('boom') },
  { t: 'Sta op de bank, het tv-meubel en het keukeneiland', n: 3, tik: m => { for (const [k, f] of [['b', opBank], ['t', opTv], ['e', opEil]]) if (!m.wie.includes(k) && f()) { m.wie.push(k); m.p++; } } },
];
const NIEUW = [
  { t: 'Klim boven op de krabpaal', n: 1, ev: tel('paal') },
  { t: 'Laat iets breekbaars vallen', n: 1, ev: tel('stuk') },
  { t: 'Hang 5 tellen in het gordijn', n: 5, hou: () => F.klim && (F.klim.k === 'los' || F.klim.k === 'vast') && F.y > .3 },
  { t: 'Klim tot in de piek van de kerstboom', n: 1, ev: tel('piek') },
], ZUIGM = [
  { t: 'Rij 8 tellen mee op de stofzuiger', n: 8, hou: () => ZUIG.mee && ZUIG.v > .08, zak: .1 },
  { t: 'Tik de stofzuiger 2 keer uit', n: 2, ev: tel('zuiguit') },
  { t: 'Spring 2 keer over de rijdende stofzuiger', n: 2, ev: tel('over') },
  { t: 'Rij op de stofzuiger naar het keukeneiland', n: 1, tik: m => { if (ZUIG.mee && ZUIG.v > .05 && ZUIG.x < -5) m.p = 1; } },
], POT = [[...MAKKELIJK, NIEUW[0], ZUIGM[0]], [...GEWOON, NIEUW[1], NIEUW[2], ZUIGM[1], ZUIGM[2]], [...LASTIG, NIEUW[3], ZUIGM[3]]];
// elke avond een extra missie, alleen zolang het donker is
const NACHTM = [
  { t: 'Vang 5 dansende lichtjes', n: 5, ev: tel('lichtje') },
  { t: 'Zit 5 tellen in het maanlicht bij het raam', n: 5, hou: () => zit() && F.y < .1 && bij(MAAN, .48) },
  { t: 'Sluip 10 tellen heel zachtjes rond', n: 10, hou: () => F.on && !F.klim && F.y < .1 && F.v > .06 && F.v < .45 && !ZUIG.mee, zak: .2 },
  { t: 'Zit 5 tellen bij de verlichte kerstboom', n: 5, hou: () => zit() && F.y < .1 && bij(TREE, .95) },
  { t: 'Rij 10 tellen op de stofzuiger in het donker', n: 10, hou: () => ZUIG.mee && ZUIG.v > .08, zak: .1 },
], alle = () => M.nm && nacht() ? [...M.l, M.nm] : M.l;
const zetNacht = o => { M.nm = { soort: NACHTM[M.dag % 5], dag: M.dag, nacht: true, p: +o?.p || 0, s: 2, klaar: !!o?.klaar, wie: [] }; };
const RANG = [[0, 'Braaf katje'], [12, 'Rakker'], [35, 'Boefje'], [70, 'Meesterdief'], [130, 'Schrik van de kerstboom'], [220, 'Baas van het huis']];
const M = { dag: -1, ronde: 0, tot: 0, l: [], schat: [], snoep: -1 }, MSAVE = 'fox-missies-1'; G.klok = 0;
const vandaag = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 6e4) / 864e5), rang = () => RANG.filter(r => M.tot >= r[0]).at(-1)[1], klaarDag = () => M.l.length > 0 && M.l.every(m => m.klaar);
const kies = (dag, ronde) => { const d = dag + ronde * 11; if (dag > 20815) { const h = d % 7, e = (d * 3 + (d / 7 | 0) + 6) % 8; return [POT[0][h === 3 && e === 0 ? 1 : e], POT[1][(d * 4 + (d / 11 | 0) + 5) % 11], POT[2][h]]; } const e = d % 6, h = d % 5, x = LASTIG[h].t.startsWith('Sla') && e === 0 ? 1 : e; return [MAKKELIJK[x], GEWOON[(d * 3) % 7], LASTIG[h]]; };
const bewaar = () => { try { localStorage.setItem(MSAVE, JSON.stringify({ dag: M.dag, ronde: M.ronde, tot: M.tot, schat: M.schat, snoep: M.snoep, nm: M.nm && { dag: M.nm.dag, p: M.nm.p, klaar: M.nm.klaar }, l: M.l.map(m => ({ p: m.p, s: m.s, klaar: m.klaar, wie: m.soort.tik && m.soort.ev ? [] : m.wie })) })); } catch {} };
function zet(dag, ronde, oud) { M.dag = dag; M.ronde = ronde; M.l = kies(dag, ronde).map((soort, i) => { const o = oud?.[i]; return { soort, p: o && !(soort.tik && soort.ev && !o.klaar) ? +o.p || 0 : 0, s: o ? clamp(o.s | 0, 1, 3) : ronde ? 1 : 3, klaar: !!o?.klaar, wie: Array.isArray(o?.wie) ? o.wie : [] }; }); }
function laadDag() {
  const nu = vandaag();
  if (M.dag < 0) { let o = null; try { o = JSON.parse(localStorage.getItem(MSAVE)); } catch {} if (o) { M.tot = Math.max(0, o.tot | 0); M.schat = Array.isArray(o.schat) ? [...new Set(o.schat)].filter(i => PLEK[i]) : []; M.snoep = o.snoep ?? -1; if (M.schat.includes(4)) { deurOpen = true; deurA = 1; } } if (o && o.dag === nu && Array.isArray(o.l)) zet(nu, o.ronde | 0, o.l); else zet(nu, 0); if (o?.nm?.dag === nu) zetNacht(o.nm); }
  else if (M.dag !== nu) { zet(nu, 0); if (role === 'fox') say('Er zijn nieuwe missies!'); }
  lijst();
}
let openT = 0; const klap = (o, t = 0) => { if (o && t && (innerHeight < 480 || innerWidth < 350)) o = false; openT = t; $('mis').classList.toggle('dicht', !o); $('mkop').setAttribute('aria-expanded', o); };
function lijst() {
  $('mkop').innerHTML = ''; const a = document.createElement('span'); a.textContent = (M.ronde ? 'Bonus ' : 'Missies ') + M.l.filter(m => m.klaar).length + '/' + M.l.length; $('mkop').append(a);
  $('doel').replaceChildren(...alle().map(m => { const li = document.createElement('li'), t = document.createElement('span'), e = document.createElement('em'), u = document.createElement('u'), max = m.nacht ? 2 : M.ronde ? 1 : 3; t.textContent = (m.nacht ? 'Nacht: ' : '') + m.soort.t + (m.soort.n > 1 && !m.klaar ? ` (${Math.min(m.soort.n, Math.floor(m.p))}\u00a0van\u00a0${m.soort.n})` : ''); u.textContent = '★'.repeat(m.s); e.append(u, '★'.repeat(max - m.s)); e.setAttribute('aria-label', m.s + ' van ' + max + ' sterren'); li.append(t, e); if (m.klaar) li.className = 'klaar'; return li; }));
  if (!nacht()) { const li = document.createElement('li'); li.className = 'later'; li.textContent = M.nm?.dag === M.dag && M.nm.klaar ? 'Nachtmissie gelukt!' : 'Nachtmissie: als het donker is'; $('doel').append(li); }
  const vol = PLEK.findIndex((p, i) => !M.schat.includes(i)); $('schat').textContent = vol < 0 ? `Alle ${PLEK.length} schatten gevonden! ` + (M.snoep === M.dag ? 'Morgen ligt er weer een visje.' : 'Er ligt ergens een visje.') : `Schatten ${M.schat.length}/${PLEK.length}. Hint: ${PLEK[vol].hint}.`;
  nieuwVrij(); $('bonus').hidden = !klaarDag(); $('lawbox').hidden = klaarDag();
}
function vooruit(m, d) {
  if (m.klaar || !d) return; const voor = Math.floor(m.p); m.p = Math.max(0, m.p + d);
  if (m.p >= m.soort.n) { m.p = m.soort.n; m.klaar = true; M.tot += m.s; joy = 1; meow(1.25); say(`Missie gelukt! ${m.s === 1 ? '1 ster' : m.s + ' sterren'} erbij`, 3); lijst(); bewaar(); if (!m.nacht && klaarDag()) G.feest = 1.6; }
  else if (Math.floor(m.p) !== voor) { lijst(); bewaar(); if (d > 0) say(`${m.soort.t}: ${Math.floor(m.p)} van ${m.soort.n}`, 1.8); }
}
const ev = (soort, naam) => { if (role === 'fox') for (const m of alle()) if (!m.klaar && m.soort.ev) vooruit(m, m.soort.ev(m, soort, naam)); };
const bonus = () => { zet(vandaag(), M.dag === vandaag() ? M.ronde + 1 : 0); newRound(); alarmUit(); lijst(); bewaar(); klap(true, 5); };
function feest() {
  const max = M.l.length * (M.ronde ? 1 : 3), s = M.l.reduce((a, m) => a + m.s, 0), v = RANG.find(r => r[0] > M.tot); $('kst').textContent = '★'.repeat(s) + '☆'.repeat(max - s);
  $('kt').textContent = M.ronde ? 'Bonusronde klaar!' : s === max ? 'Niemand heeft iets gezien!' : 'Wat een boef!';
  $('ktx').textContent = `Je hebt nu ${M.tot} sterren en bent ${rang()}.` + (v ? ` Nog ${v[0] - M.tot} tot ${v[1]}.` : '') + (n => n ? ` Bij ${n.st} sterren krijg je: ${n.naam.toLowerCase()}.` : '')(SPUL.find(s => !vrij(s))) + ' Morgen staan er drie nieuwe missies klaar.'; $('klaar').hidden = false;
}

// ---------- beloningen: wat Fox draagt en waar hij mee speelt
const BSAVE = 'fox-beloning-1', B = { hals: '', kop: '', bal: false, tunnel: false, lamp: false, muis: false, gezien: 0 };
try { const o = JSON.parse(localStorage.getItem(BSAVE)); if (o) for (const k in B) if (typeof o[k] === typeof B[k]) B[k] = o[k]; } catch {}
const bewaarB = () => { try { localStorage.setItem(BSAVE, JSON.stringify(B)); } catch {} };
const mt = (c, r = .6, m = 0) => new T.MeshStandardMaterial({ color: c, roughness: r, metalness: m, side: T.DoubleSide }), goudM = () => { const m = mt('#f2b632', .28, .35); m.emissive.set('#6b4300'); m.emissiveIntensity = .5; return m; };
const band = (g, m, R = .128, h = .034, y = 0) => { const t = add(new T.TorusGeometry(R, .013, 10, 56), m, 0, y, 0, g); t.rotation.x = Math.PI / 2; t.scale.z = h / .026; return t; };
const strik = (g, m, x, y, z, k = 1) => { for (const s of [-1, 1]) { const l = add(new T.ConeGeometry(.038 * k, .075 * k, 20, 1), m, x + s * .036 * k, y, z, g); l.rotation.z = s * Math.PI / 2; l.scale.z = .55; } const q = add(new T.SphereGeometry(.017 * k, 16, 12), m, x, y, z + .008, g); q.scale.z = .8; };
const ster = (R, d) => { const s = new T.Shape(); for (let i = 0; i < 10; i++) { const a = i * Math.PI / 5, r = i % 2 ? R * .46 : R; s[i ? 'lineTo' : 'moveTo'](Math.sin(a) * r, Math.cos(a) * r); } return new T.ExtrudeGeometry(s, { depth: d, bevelEnabled: true, bevelSize: .003, bevelThickness: .003, bevelSegments: 2 }); };
const regenboog = tex(256, 128, g => ['#e23b3b', '#f28a2e', '#f5cf3a', '#46a85a', '#3a7fd0', '#7a46b8'].forEach((c, i) => { g.fillStyle = c; g.fillRect(0, i * 21.4, 256, 22); }));
const SPUL = [
  { id: 'bel', soort: 'hals', naam: 'Belletje', st: 3, maak: g => { band(g, mt('#c8262e', .55)); const b = goudM(); add(new T.SphereGeometry(.027, 22, 16), b, 0, -.030, .142, g); band(g, b, .027, .006).position.set(0, -.030, .142); add(new T.SphereGeometry(.006, 10, 8), mt('#3a2410'), 0, -.046, .162, g); } },
  { id: 'muts', soort: 'kop', naam: 'Kerstmuts', st: 6, maak: g => { const r = mt('#c1272d', .95), w = mt('#f7f2ea', 1); const c = new T.CatmullRomCurve3([[0, 0, 0], [0, .07, -.01], [.02, .125, -.025], [.065, .135, -.035], [.095, .095, -.035]].map(p => new T.Vector3(...p))), N = 26, P = [], I = []; for (let i = 0; i <= N; i++) { const t = i / N, p = c.getPoint(t), d = c.getTangent(t), a = new T.Vector3(0, 0, 1), b = d.clone().cross(a).normalize(), R = .078 * (1 - t * .86); for (let k = 0; k <= 20; k++) { const q = k / 20 * Math.PI * 2; P.push(p.x + (b.x * Math.cos(q)) * R, p.y + b.y * Math.cos(q) * R, p.z + b.z * Math.cos(q) * R + Math.sin(q) * R); if (i < N && k < 20) { const v = i * 21 + k; I.push(v, v + 1, v + 21, v + 1, v + 22, v + 21); } } } const u = new T.BufferGeometry(); u.setAttribute('position', new T.Float32BufferAttribute(P, 3)); u.setIndex(I); u.computeVertexNormals(); add(u, r, 0, 0, 0, g); const z = add(new T.TorusGeometry(.078, .020, 12, 36), w, 0, .004, 0, g); z.rotation.x = Math.PI / 2; add(new T.SphereGeometry(.025, 18, 14), w, .098, .080, -.035, g); } },
  { id: 'strik', soort: 'hals', naam: 'Strikje', st: 10, maak: g => { const m = mt('#5a2fa0', .6); band(g, m, .128, .022); strik(g, m, 0, -.006, .150, 1.25); } },
  { id: 'bal', soort: 'bal', naam: 'Regenboogbal', st: 15, maak: g => { add(new T.SphereGeometry(.075, 32, 24), new T.MeshStandardMaterial({ map: regenboog, roughness: .45, emissive: '#ffffff', emissiveMap: regenboog, emissiveIntensity: .25 }), 0, 0, 0, g); } },
  { id: 'tunnel', soort: 'tunnel', naam: 'Speeltunnel', st: 20, maak: g => tunnelVorm(g) },
  { id: 'sjaal', soort: 'hals', naam: 'Wintersjaal', st: 26, maak: g => { const m = new T.MeshStandardMaterial({ roughness: 1, map: tex(256, 32, c => { for (let i = 0; i < 16; i++) { c.fillStyle = i % 2 ? '#f3ead9' : '#2f7a4f'; c.fillRect(i * 16, 0, 16, 32); } }, 2, 1) }); const t = add(new T.TorusGeometry(.128, .027, 14, 60), m, 0, -.004, 0, g); t.rotation.x = Math.PI / 2; for (const [x, l, r] of [[.030, .13, .10], [.072, .10, .32]]) { const b = box(.044, l, .014, m, x, -.02 - l / 2, .196 - x * .18, .006, g); b.rotation.set(-.62, 0, r); } } },
  { id: 'lamp', soort: 'lamp', naam: 'Jaaglampje', st: 33, maak: g => { const a = cyl(.022, .022, .16, mt('#2f3440', .4, .3), 0, 0, 0, g, 24); a.rotation.z = -.7; const b = cyl(.026, .022, .03, mt('#b9bec8', .3, .5), .060, .072, 0, g, 24); b.rotation.z = -.7; add(new T.SphereGeometry(.020, 16, 12), new T.MeshBasicMaterial({ color: '#ff3b30' }), .072, .086, 0, g); } },
  { id: 'gewei', soort: 'kop', naam: 'Rendiergewei', st: 42, maak: g => { const m = mt('#b07a48', .9); const b = add(new T.TorusGeometry(.082, .008, 8, 40, Math.PI), mt('#c1272d', .7), 0, -.055, 0, g); b.scale.y = .92; for (const s of [-1, 1]) { const t = (p, r) => add(new T.TubeGeometry(new T.CatmullRomCurve3(p.map(q => new T.Vector3(q[0] * s, q[1], q[2]))), 16, r, 8), m, 0, 0, 0, g); t([[.034, .012, 0], [.052, .06, -.004], [.085, .10, 0], [.092, .155, .004]], .0085); t([[.060, .072, 0], [.040, .10, .008], [.040, .125, .010]], .0065); t([[.084, .10, 0], [.112, .118, .006], [.122, .142, .008]], .0065); } } },
  { id: 'muis', soort: 'muis', naam: 'Opwindmuis', st: 52, maak: g => muisVorm(g) },
  { id: 'ster', soort: 'hals', naam: 'Gouden ster', st: 65, maak: g => { band(g, mt('#1f2f6b', .5), .128, .030); const m = goudM(); for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6 + .26; add(new T.SphereGeometry(.0065, 10, 8), m, Math.sin(a) * .143, 0, Math.cos(a) * .143, g); } add(ster(.040, .008), m, 0, -.040, .143, g).rotation.x = -.15; } },
  { id: 'kroon', soort: 'kop', naam: 'Kroontje', st: 80, maak: g => { const m = goudM(), N = 60, P = [], I = []; for (let i = 0; i <= N; i++) { const a = i / N * Math.PI * 2, p = Math.abs(((i / N * 6) % 1) - .5) * 2, h = .030 + .045 * p; P.push(Math.sin(a) * .060, 0, Math.cos(a) * .060, Math.sin(a) * .070, h, Math.cos(a) * .070); if (i < N) I.push(i * 2, i * 2 + 2, i * 2 + 1, i * 2 + 1, i * 2 + 2, i * 2 + 3); } const u = new T.BufferGeometry(); u.setAttribute('position', new T.Float32BufferAttribute(P, 3)); u.setIndex(I); u.computeVertexNormals(); add(u, m, 0, 0, 0, g); const t = add(new T.TorusGeometry(.061, .006, 8, 40), m, 0, .002, 0, g); t.rotation.x = Math.PI / 2; ['#d3263c', '#2f7fd0', '#2fa060'].forEach((c, i) => [0, 1].forEach(q => { const a = (i + q * 3) * Math.PI / 3; add(new T.SphereGeometry(.0075, 12, 8), mt(c, .15), Math.sin(a) * .066, .020, Math.cos(a) * .066, g); add(new T.SphereGeometry(.0075, 12, 8), m, Math.sin(a) * .071, .079, Math.cos(a) * .071, g); })); } },
];
const vrij = s => M.tot >= s.st, spul = id => SPUL.find(s => s.id === id);

// plek op het lijf: om de nek en tussen de oren
const nek = new T.Group(), kopG = new T.Group(); nek.matrixAutoUpdate = false; fox.add(nek);
const nekP = new T.Group(); nekP.position.set(0, -.216, .556); nekP.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(new T.Vector3(1, 0, 0), new T.Vector3(0, -.636, .772), new T.Vector3(0, -.772, -.636))); nek.add(nekP);
kopG.position.set(0, -.325, .918); kopG.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(new T.Vector3(1, 0, 0), new T.Vector3(0, .10, .995), new T.Vector3(0, -.995, .10))); kopG.scale.setScalar(1.38); head.add(kopG);

// speeltunnel
const TUN = { x: .9, z: -.85 }, tunG = groep(); OCC.at(-1).zacht = true; tunG.position.set(TUN.x, 0, TUN.z); OCC.at(-1).box = new T.Box3(new T.Vector3(TUN.x - .5, 0, TUN.z - .3), new T.Vector3(TUN.x + .5, .62, TUN.z + .3)); let tunnelIn = null;
function tunnelVorm(g) { const st = tex(256, 64, c => { for (let i = 0; i < 8; i++) { c.fillStyle = i % 2 ? '#f2e6cf' : '#2c8c8a'; c.fillRect(i * 32, 0, 32, 64); } }); const u = new T.CylinderGeometry(.17, .17, .80, 40, 40, true), p = u.attributes.position; for (let i = 0; i < p.count; i++) { const k = 1 + .035 * Math.cos(p.getY(i) * 47); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } const uv = u.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getY(i), uv.getX(i)); u.computeVertexNormals(); const m = add(u, new T.MeshStandardMaterial({ map: st, roughness: .8, side: T.DoubleSide }), 0, .165, 0, g); m.rotation.z = Math.PI / 2; for (const s of [-1, 1]) { const t = add(new T.TorusGeometry(.172, .010, 8, 40), '#e0703a', s * .40, .167, 0, g); t.rotation.y = Math.PI / 2; } }
tunnelVorm(tunG);
function zetTunnel(aan) {
  tunG.visible = aan; OCC.find(o => o.g === tunG).uit = !aan;
  if (aan && !tunnelIn) { const { x, z } = TUN; tunnelIn = { s: [[x - .40, x + .40, z - .17, z + .17, .335, .29], [x - .40, x + .40, z - .18, z - .155, .30, 0], [x - .40, x + .40, z + .155, z + .18, .30, 0]] }; SOLID.push(...tunnelIn.s); tunnelIn.b = tunnelIn.s.map(b => blokje(b[0], b[1], b[5], b[4], b[2], b[3])); wayP = null; if (role === 'zorg' && !walk(F.x, F.z)) [F.x, F.z] = near(F.x, F.z); }
  if (!aan && tunnelIn) { for (const s of tunnelIn.s) SOLID.splice(SOLID.indexOf(s), 1); for (const b of tunnelIn.b) wereld.removeBody(b); tunnelIn = null; wayP = null; }
}

// opwindmuis
function muisVorm(g) { const m = mt('#7d8fa3', .45, .15), r = mt('#e8879a', .7); const a = add(new T.SphereGeometry(.045, 22, 16), m, 0, .036, 0, g); a.scale.set(.80, .78, 1.35); for (const s of [-1, 1]) { const o = add(new T.SphereGeometry(.018, 14, 10), r, s * .026, .070, .024, g); o.scale.z = .4; add(new T.SphereGeometry(.005, 8, 6), '#111111', s * .014, .046, .056, g); const w = cyl(.014, .014, .008, '#2a2a2e', s * .034, .014, 0, g, 16); w.rotation.z = Math.PI / 2; } add(new T.SphereGeometry(.006, 8, 6), r, 0, .038, .062, g); add(new T.TubeGeometry(new T.CatmullRomCurve3([[0, .034, -.055], [.02, .05, -.09], [-.015, .06, -.13]].map(p => new T.Vector3(...p))), 12, .004, 6), r, 0, 0, 0, g); const k = new T.Group(); k.name = 'sleutel'; k.position.set(0, .078, -.012); g.add(k); cyl(.004, .004, .03, goudM(), 0, 0, 0, k, 8); for (const s of [-1, 1]) { const o = add(new T.TorusGeometry(.012, .004, 8, 18), goudM(), s * .013, .022, 0, k); o.scale.y = .8; } }
const MUIS = { g: new T.Group(), x: 1.6, z: .9, h: 0, v: 0, t: 1, ga: true, om: 0, jacht: 0, wacht: 6 }; scene.add(MUIS.g); muisVorm(MUIS.g);
function muisStap(dt) {
  const m = MUIS, g = m.g; g.visible = B.muis; if (!B.muis) return; const d = Math.hypot(F.x - m.x, F.z - m.z);
  if (m.om > 0) { m.om -= dt; m.v = 0; g.rotation.set(0, m.h, Math.PI * clamp(m.om * 3, 0, 1)); g.position.y = .07 * clamp(m.om * 3, 0, 1); }
  else { if ((m.t -= dt) < 0) { m.ga = !m.ga; m.t = m.ga ? 1.2 + Math.random() * 2.5 : .5 + Math.random() * 1.2; m.dh = (Math.random() - .5) * 2.4; } const bang = role === 'fox' && d < (F.loer > .4 ? .33 : .75) && F.y < .15 && F.vlucht?.prooi !== 'muis'; const doel = bang ? .72 : m.ga ? .34 : 0; m.v += (doel - m.v) * (1 - Math.exp(-dt * 6)); if (bang) { const a = Math.atan2(m.x - F.x, m.z - F.z); m.h += clamp(Math.atan2(Math.sin(a - m.h), Math.cos(a - m.h)) * 5, -5, 5) * dt; } else m.h += (m.dh || 0) * dt;
    const nx = m.x + Math.sin(m.h) * m.v * dt, nz = m.z + Math.cos(m.h) * m.v * dt; if (walk(nx, nz, 0)) { m.x = nx; m.z = nz; } else { m.h += (m.kant ??= Math.random() < .5 ? -1 : 1) * 4.5 * dt; m.v *= .8; if (!walk(m.x, m.z, 0)) [m.x, m.z] = near(m.x, m.z); if (Math.random() < dt) m.kant = null; } g.rotation.set(0, m.h, 0); g.position.y = Math.abs(Math.sin(G.klok * 24)) * .003 * m.v; }
  g.position.x = m.x; g.position.z = m.z; g.getObjectByName('sleutel').rotation.y += m.v * dt * 16;
}
const muisRaak = () => { if (!B.muis || MUIS.om > 0 || F.y > .12) return; const dx = MUIS.x - F.x, dz = MUIS.z - F.z; if (Math.hypot(dx, dz) < .36 && dx * Math.sin(F.h) + dz * Math.cos(F.h) > 0) { MUIS.om = 2; MUIS.h += 1.5; bump(.3); meow(2.2); if (role === 'fox') { lawaai(.04); say('Piep! De opwindmuis ligt op zijn rug', 2); } else NEED.plezier = Math.min(1, NEED.plezier + .08); } };

// jaaglampje: rode stip op de vloer waar Fox achteraan gaat
const LAMP = { aan: false, t: 0, x: 0, z: 0, n: 0, dot: flat(.075, .075, 0, .010, 0, new T.MeshBasicMaterial({ transparent: true, depthWrite: false, map: tex(64, 64, g => { const r = g.createRadialGradient(32, 32, 1, 32, 32, 32); r.addColorStop(0, 'rgba(255,190,180,1)'); r.addColorStop(.12, 'rgba(255,40,30,1)'); r.addColorStop(.45, 'rgba(255,20,10,.85)'); r.addColorStop(1, 'rgba(255,0,0,0)'); g.fillStyle = r; g.fillRect(0, 0, 64, 64); }) })) }; LAMP.dot.visible = false;
const zetLamp = v => { LAMP.aan = v; LAMP.t = 0; $('lamp').setAttribute('aria-pressed', v); if (v) { setBrush(false); stopAll(); say('Veeg over de vloer, dan jaagt Fox op de stip'); } };
const schijn = e => { aim(e); const p = ray.ray.intersectPlane(floor, new T.Vector3()); if (p) { const q = near(...clampIn(p.x, p.z, .14)); LAMP.x = Math.hypot(q[0] - p.x, q[1] - p.z) < .3 ? p.x : q[0]; LAMP.z = LAMP.x === p.x ? p.z : q[1]; [LAMP.x, LAMP.z] = clampIn(LAMP.x, LAMP.z, .08); LAMP.t = 2.2; } };

// ---------- zachte schaduw bakken: de hele kamer uit 60 richtingen op vloer en muren geprojecteerd
const BAK = [], LOS = [];
function bak(O, U_, V_, w, h, pw, mats, top = 2.4) {       // O: hoek van het vlak, U_ en V_: richtingen in het vlak
  const ph = Math.round(pw * h / w), opt = { depthBuffer: false, generateMipmaps: false }, A = new T.WebGLRenderTarget(pw, ph, opt), B_ = new T.WebGLRenderTarget(pw, ph, { depthBuffer: false, generateMipmaps: true, minFilter: T.LinearMipmapLinearFilter }), N = new T.Vector3().crossVectors(U_, V_).normalize(), n = 60, k = new T.Camera(), zw = new T.MeshBasicMaterial({ color: '#000', side: T.DoubleSide, toneMapped: false }), weg = [], ac_ = R.autoClear, bg = scene.background, fog = scene.fog;
  scene.traverse(o => { if (o.visible && (o === turn || o.userData.los || o.isSprite || (o.isMesh && (o.material.transparent || o.material.isMeshBasicMaterial && o.material.blending === T.AdditiveBlending || (o.geometry.type === 'PlaneGeometry' && o.geometry.parameters?.width > 2.4 && !o.isInstancedMesh))))) { weg.push(o); o.visible = false; } });
  scene.background = null; scene.fog = null; scene.overrideMaterial = zw; R.autoClear = false; k.matrixAutoUpdate = false; k.matrixWorldAutoUpdate = false; k.matrixWorldInverse.identity();
  const qs = new T.Scene(), qc = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1), qm = new T.MeshBasicMaterial({ map: A.texture, transparent: true, opacity: 1 / n * 1.02, blending: T.CustomBlending, blendSrc: T.SrcAlphaFactor, blendDst: T.OneFactor, toneMapped: false, depthTest: false }); qs.add(new T.Mesh(new T.PlaneGeometry(2, 2), qm)); R.setRenderTarget(B_); R.setClearColor('#000', 1); R.clear();
  for (let i = 0; i < n; i++) { const r = Math.sqrt((i + .5) / n) * .93, a = i * 2.39996, t = r / Math.sqrt(1 - r * r), a1 = Math.cos(a) * t, b1 = Math.sin(a) * t, rij = (v, d, s, o) => [v.x * s, v.y * s, v.z * s, (-O.dot(v)) * s + o];
    const u = U_.clone().addScaledVector(N, -a1), v = V_.clone().addScaledVector(N, -b1), X = rij(u, 0, 2 / w, -1), Y = rij(v, 0, 2 / h, -1), Z = rij(N, 0, 2 / top, -1.012); k.projectionMatrix.set(...X, ...Y, ...Z, 0, 0, 0, 1); k.projectionMatrixInverse.copy(k.projectionMatrix).invert();
    R.setRenderTarget(A); R.setClearColor('#fff', 1); R.clear(); R.render(scene, k); R.setRenderTarget(B_); R.render(qs, qc); }
  R.setRenderTarget(null); scene.overrideMaterial = null; scene.background = bg; scene.fog = fog; R.autoClear = ac_; for (const o of weg) o.visible = true; A.dispose(); zw.dispose(); qm.dispose(); BAK.push(B_);
  B_.texture.channel = 1; B_.texture.anisotropy = 4; const q = new T.Vector3(); for (const [mesh, m] of mats) { const p = mesh.geometry.attributes.position, u = new Float32Array(p.count * 2); for (let i = 0; i < p.count; i++) { q.fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld).sub(O); u[i * 2] = q.dot(U_) / w; u[i * 2 + 1] = q.dot(V_) / h; } mesh.geometry.setAttribute('uv1', new T.BufferAttribute(u, 2)); m.aoMap = B_.texture; m.aoMapIntensity = .92; m.needsUpdate = true; }
}
function bakAlles() { const v = (x, y, z) => new T.Vector3(x, y, z); scene.updateMatrixWorld(true); bak(v(X0, 0, 2.6), v(1, 0, 0), v(0, 0, -1), 11.6, 6.1, 1536, [[vloerV, vloerM], [kleedV, kleedM]]); bak(v(3, -.02, Z1), v(-1, 0, 0), v(0, 1, 0), 8.4, 3, 768, [[tvV, tvMuur]], 1.6); }

// ---------- robotstofzuiger: rijdt zelf rond, Fox kan meerijden, sturen en hem uitzetten
const ZH = .095, ZR = .17, DOK = { x: -1.92, z: -3.02, h: 0 }, ZUIG = { g: new T.Group(), x: DOK.x, z: DOK.z, h: DOK.h, v: 0, s: 'dok', t: 14, doel: null, mee: false, schrik: 0, over: false }, ZB = [0, 0, 0, 0, ZH, 0]; scene.add(ZUIG.g);
{ const g = ZUIG.g, romp = std('#33343a', .45), dek = std('#232327', .28); cyl(ZR, ZR, .062, romp, 0, .046, 0, g, 48); cyl(ZR - .012, ZR - .004, .014, dek, 0, .084, 0, g, 48); cyl(.040, .044, .010, romp, 0, .092, -.045, g, 28);
  const bumper = add(new T.TorusGeometry(ZR, .012, 8, 40, Math.PI), std('#4a4b52', .4), 0, .046, 0, g); bumper.rotation.set(Math.PI / 2, 0, 0); ZUIG.led = new T.MeshBasicMaterial({ color: '#57d38c' }); cyl(.017, .017, .006, ZUIG.led, 0, .095, .070, g, 20); for (const s of [-1, 1]) ballM(.010, '#17181b', s * .038, .090, .118, g);
  ZUIG.borstels = [-1, 1].map(s => { const b = new T.Group(); b.position.set(s * .115, .012, .115); g.add(b); for (let i = 0; i < 3; i++) { const h = box(.085, .004, .007, '#c9bfae', 0, 0, 0, .001, b); h.rotation.y = i * 1.047; } return b; }); ZUIG.sch = blob(.46, .46, DOK.x, DOK.z, .55);
  const d = new T.Group(); scene.add(d); d.position.set(DOK.x, 0, DOK.z - .24); box(.22, .36, .17, romp, 0, .18, -.02, .025, d); box(.20, .010, .15, std('#4a4b52', .3), 0, .362, -.02, .004, d); box(.34, .010, .46, std('#141416', .8), 0, -.004, .24, .004, d); box(.05, .008, .004, new T.MeshBasicMaterial({ color: '#dfe9ff' }), 0, .28, .067, .001, d); SOLID.push([DOK.x - .11, DOK.x + .11, DOK.z - .36, DOK.z - .17, .36, 0]); }
const ZUIT = [[BOWL.x, BOWL.z, .12], [MAND.x, MAND.z, .34], [KUSSEN.x, KUSSEN.z, .32]];
const zvrij = (x, z) => isIn(x, z, ZR) && !ZUIT.some(o => Math.hypot(x - o[0], z - o[1]) < o[2] + ZR - .01) && !SOLID.some(b => b !== ZB && (b[5] || 0) < (ZUIG.mee ? ZH + HOOG : ZH + .02) && inside(b, x, z, ZR));
const zetZB = () => { ZB[0] = ZUIG.x - .135; ZB[1] = ZUIG.x + .135; ZB[2] = ZUIG.z - .135; ZB[3] = ZUIG.z + .135; }; zetZB(); SOLID.push(ZB); 
const zlijf = new C.Body({ mass: 0, type: C.Body.KINEMATIC, material: mVast, collisionFilterGroup: 2, collisionFilterMask: 4, allowSleep: false }); zlijf.addShape(new C.Cylinder(ZR, ZR, ZH, 16)); zlijf.position.set(DOK.x, ZH / 2, DOK.z); wereld.addBody(zlijf);
function zveld() {      // afstand tot de laadplek, voor de weg terug
  const f = new Float32Array(NX * NZ).fill(1e9), i0 = Math.floor((DOK.x - X0) / CEL), j0 = Math.floor((DOK.z - Z0) / CEL), rij = [i0 + NX * j0]; f[rij[0]] = 0;
  for (let k = 0; k < rij.length; k++) { const n = rij[k], i = n % NX, j = n / NX | 0; for (const [a, b] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const u = i + a, v = j + b, m = u + NX * v; if (u < 0 || v < 0 || u >= NX || v >= NZ || f[m] < 1e9 || !zvrij(cx(u), cz(v))) continue; f[m] = f[n] + 1; rij.push(m); } } return f;
}
function zterug() { const Z = ZUIG; if (Math.hypot(Z.x - DOK.x, Z.z - DOK.z) < .28) return [DOK.x, DOK.z]; const f = Z.veld ??= zveld(), i = Math.floor((Z.x - X0) / CEL), j = Math.floor((Z.z - Z0) / CEL); let best = null, bd = 1e9; for (let a = -2; a < 3; a++) for (let b = -2; b < 3; b++) { const u = i + a, v = j + b; if ((!a && !b) || u < 0 || v < 0 || u >= NX || v >= NZ) continue; const q = f[u + NX * v]; if (q < bd && zvrij((cx(u) + Z.x) / 2, (cz(v) + Z.z) / 2)) { bd = q; best = [cx(u), cz(v)]; } } return best || [DOK.x, DOK.z]; }
const zrijdt = () => ZUIG.s === 'rij' || ZUIG.s === 'terug';
const zpiep = (...n) => { if (!on || !ac) return; n.forEach((f, i) => { const t = ac.currentTime + i * .11, o = ac.createOscillator(), g = ac.createGain(); o.type = 'square'; o.frequency.value = f; g.gain.setValueAtTime(.035, t); g.gain.exponentialRampToValueAtTime(.0005, t + .10); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .11); }); };
function zknop() { const Z = ZUIG; if (zrijdt()) { Z.s = 'uit'; Z.t = role === 'fox' ? 18 : 45; zpiep(880, 440); if (role === 'fox') ev('zuiguit'); say('Bliep. De stofzuiger staat uit', 2.4); } else { Z.s = 'rij'; Z.t = 60; Z.doel = null; zpiep(520, 780, 1040); say('Bliep! De stofzuiger gaat rijden', 2.4); lawaai(.08); } }
const zuigTik = () => { if (role !== 'fox' || AL.s === 3) return; const dx = ZUIG.x - F.x, dz = ZUIG.z - F.z, d = Math.hypot(dx, dz); if (ZUIG.mee || (F.y < .08 && d < .38 && (dx * Math.sin(F.h) + dz * Math.cos(F.h)) / d > .4)) zknop(); };
function zuigStap(dt) {
  const Z = ZUIG, fox_ = role === 'fox', wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), dF = () => Math.hypot(F.x - Z.x, F.z - Z.z), was = Z.mee;
  Z.mee = fox_ && F.on && !F.klim && AL.s !== 3 && Math.abs(F.y - ZH) < .012 && inside(ZB, F.x, F.z, .03); if (kast) dt = 0;
  if (Z.mee && !was && zrijdt()) { F.wantSit = true; F.v = 0; joy = .6; if ((Z.zei = (Z.zei || 0) + 1) < 4) say('Fox rijdt mee! Sturen doe je met je linkerduim', 3.2); }
  if (!F.on && F.y > ZH + .01 && zrijdt() && dF() < .20) Z.over = true; if (F.on && Z.over) { Z.over = false; if (!Z.mee) ev('over'); }
  if (fox_ && !F.on && !F.klim && F.vy < 0 && F.y > ZH && dF() < .36 && Math.hypot(stick.x, stick.y) < .3 && !keys.u && !keys.d && !keys.l && !keys.r) { const k = 1 - Math.exp(-dt * 8); F.x += (Z.x - F.x) * k; F.z += (Z.z - F.z) * k; F.v *= 1 - k; }   // duim los: netjes erop landen
  Z.schrik = Math.max(0, Z.schrik - dt); if (!(Z.mee && Z.s === 'rij')) Z.t -= dt;
  if (Z.t <= 0) { if (Z.s === 'dok') { Z.s = 'rij'; Z.t = fox_ ? 60 : 40; Z.doel = null; zpiep(520, 780, 1040); if (!fox_) say('De stofzuiger gaat rijden. Tik erop om hem te stoppen', 3); } else if (Z.s === 'rij' || Z.s === 'uit') { Z.s = 'terug'; Z.t = 90; Z.veld = null; } else { Z.x = DOK.x; Z.z = DOK.z; Z.h = DOK.h; Z.s = 'dok'; Z.t = 25; } }
  let v = 0, dh = 0; const x0 = Z.x, z0 = Z.z;
  if (zrijdt()) {
    const n = Z.mee && F.jump < 0 && AL.s !== 3 ? Math.min(1, Math.hypot(stick.x + (keys.r || 0) - (keys.l || 0), stick.y + (keys.d || 0) - (keys.u || 0))) : 0; let doel = Z.doel; v = .30;
    if (Z.s === 'terug') { const w = zterug(); if (dF() > .001 && Math.hypot(DOK.x - Z.x, DOK.z - Z.z) < .02) { Z.s = 'dok'; Z.t = fox_ ? 25 : 90; Z.v = v = 0; zpiep(660, 990); } else doel = Math.atan2(w[0] - Z.x, w[1] - Z.z); if (Math.hypot(DOK.x - Z.x, DOK.z - Z.z) < .28) v = Math.min(.3, Math.hypot(DOK.x - Z.x, DOK.z - Z.z) * 1.4 + .02); }
    if (n > .15 && Z.s === 'rij') { doel = cy - Math.atan2(stick.x + (keys.r || 0) - (keys.l || 0), -(stick.y + (keys.d || 0) - (keys.u || 0))); v = .22 + .42 * n; Z.doel = null; }
    if (doel !== null) { const d = wrap(doel - Z.h); dh = clamp(d * 6, -2.6, 2.6) * dt; v *= n > .15 ? clamp(1.2 - Math.abs(d) * .6, .15, 1) : Math.abs(d) < .30 ? 1 : 0; if (Math.abs(d) < .03 && Z.s === 'rij') Z.doel = null; }
    Z.v += (v - Z.v) * (1 - Math.exp(-dt * 7)); Z.h += dh; const nx = Z.x + Math.sin(Z.h) * Z.v * dt, nz = Z.z + Math.cos(Z.h) * Z.v * dt, d1 = Math.hypot(F.x - nx, F.z - nz), tegen = !Z.mee && F.y < .1 && d1 < ZR + .12 && d1 < dF();
    if (tegen && fox_ && F.sit < .4 && F.on && !AL.s && Z.schrik <= 0 && Z.v > .1) { Z.schrik = 3; const a = Math.atan2(F.x - Z.x, F.z - Z.z); F.vy = 2.3; F.on = false; F.duw = [Math.sin(a) * 1.1, Math.cos(a) * 1.1]; LIJF.u = 0; F.wantSit = false; meow(1.6); bump(.3); lawaai(.05); say(['Woesj! Fox schrikt zich een hoedje', 'Aan de kant, Fox!', 'Pfff! Stom ding'][(Z.n = (Z.n || 0) + 1) % 3], 2.2); }
    if (!tegen && zvrij(nx, nz)) { Z.x = nx; Z.z = nz; Z.klem = 0; }
    else if (Z.s === 'terug' && !tegen) { Z.klem = (Z.klem || 0) + dt; if (zvrij(nx, Z.z)) Z.x = nx; else if (zvrij(Z.x, nz)) Z.z = nz; if (Z.klem > 3) { Z.klem = 0; Z.s = 'rij'; Z.t = 4; Z.doel = null; } }
    else if (n > .15 && !tegen && (zvrij(nx, Z.z) || zvrij(Z.x, nz))) { if (zvrij(nx, Z.z)) Z.x = nx; else Z.z = nz; }
    else { if (Z.v > .22) bump(.25); Z.v = 0; if (n <= .15 && Z.doel === null || tegen) { const k = Math.random() < .5 ? -1 : 1; Z.doel = Z.h + Math.PI; for (let i = 0; i < 9; i++) { const a = Z.h + k * (1.0 + i * .5), q = .35; if (zvrij(Z.x + Math.sin(a) * q, Z.z + Math.cos(a) * q) && !(tegen && Math.hypot(F.x - Z.x - Math.sin(a) * q, F.z - Z.z - Math.cos(a) * q) < .32)) { Z.doel = a + (Math.random() - .5) * .3; break; } } } if (!zvrij(Z.x, Z.z)) { const f = near(Z.x, Z.z); if (zvrij(f[0], f[1])) [Z.x, Z.z] = f; else if (!Z.mee) { Z.x = DOK.x; Z.z = DOK.z; Z.h = DOK.h; Z.s = 'dok'; Z.t = 20; } } }
    if (!fox_ && Z.schrik <= 0 && dF() < .62 && F.y < .1 && F.on && !F.act && !pet) { Z.schrik = 4; const a = Math.atan2(F.x - Z.x, F.z - Z.z), p = near(...clampIn(F.x + Math.sin(a) * 1.1, F.z + Math.cos(a) * 1.1, .2)); goTo(p[0], p[1]); F.vy = 2; F.on = false; LIJF.u = 0; meow(1.5); if (!SAYING()) say('Fox vindt de stofzuiger maar niks', 2.4); }
    for (let i = SCH.length - 1; i >= 0; i--) { const s = SCH[i]; if (s.b.position.y < .1 && Math.hypot(s.b.position.x - Z.x, s.b.position.z - Z.z) < ZR) { scene.remove(s.g); s.g.geometry.dispose(); wereld.removeBody(s.b); SCH.splice(i, 1); bump(.2); if (!SAYING()) say('Slurp! Scherven opgezogen', 1.8); } }
  } else Z.v = 0;
  if (Z.mee) { const dx = F.x - x0, dz = F.z - z0, c = Math.cos(dh), s = Math.sin(dh), k = F.jump < 0 && zrijdt() ? Math.exp(-dt * 3) : 1; F.x = Z.x + (dx * c + dz * s) * k; F.z = Z.z + (dz * c - dx * s) * k; F.h += dh; if (F.jump < 0 && zrijdt()) F.h += wrap(Z.h - F.h) * (1 - Math.exp(-dt * 2)); }
  zetZB(); const g = Z.g; g.position.set(Z.x, zrijdt() ? Math.sin(G.klok * 60) * .0006 : 0, Z.z); g.rotation.y = Z.h; Z.sch.position.x = Z.x; Z.sch.position.z = Z.z; if (zrijdt()) { Z.borstels[0].rotation.y += dt * 14; Z.borstels[1].rotation.y -= dt * 14; } Z.led.color.set(Z.s === 'uit' ? '#ff5a45' : Z.s === 'dok' ? '#57d38c' : '#59b7ff');
  if (dt > 0) { const b = zlijf, dx = Z.x - b.position.x, dz = Z.z - b.position.z; if (Math.hypot(dx, dz) > .3) { b.position.set(Z.x, ZH / 2, Z.z); b.velocity.setZero(); } else b.velocity.set(dx / dt, 0, dz / dt); }
  if (ac && on && !Z.gn) { const o = ac.createOscillator(), o2 = ac.createOscillator(), f = ac.createBiquadFilter(); o.type = 'sawtooth'; o.frequency.value = 118; o2.type = 'triangle'; o2.frequency.value = 237; f.type = 'lowpass'; f.frequency.value = 520; Z.gn = ac.createGain(); Z.gn.gain.value = 0; o.connect(f); o2.connect(f); f.connect(Z.gn).connect(ac.destination); o.start(); o2.start(); }
  if (Z.gn) Z.gn.gain.setTargetAtTime(on && zrijdt() && !kast ? .05 / (1 + dF() * 1.6) : 0, ac.currentTime, .12);
}

// ---------- dag en nacht: het licht in huis volgt de klok van het toestel
const DAG = { n: 0, doel: 0, vast: null, t: 0, lampen: new T.Group(), gloed: [] }; scene.add(DAG.lampen); DAG.lampen.visible = false;
const donkerte = (d = new Date()) => { const dn = (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(d.getFullYear(), 0, 1)) / 864e5, dec = -.409 * Math.cos((dn + 10) / 365 * 2 * Math.PI), uur = d.getHours() + d.getMinutes() / 60, noen = 12 - d.getTimezoneOffset() / 60 - .35, half = Math.acos(clamp(-Math.tan(.911) * Math.tan(dec), -1, 1)) * 12 / Math.PI, a = Math.abs(((uur - noen + 36) % 24) - 12), k = clamp((a - half + .35) / 1.0, 0, 1); return k * k * (3 - 2 * k); };
const nacht = () => DAG.n > .5, MAAN = { x: 2.02, z: .55 };
{ const L = (c, i, d, x, y, z) => { const l = new T.PointLight(c, 0, d, 1.6); l.position.set(x, y, z); l.i = i; DAG.lampen.add(l); return l; }; DAG.l = [L('#ffc680', 3.4, 5, EET.x, 1.70, EET.z), L('#ffb45e', 1.7, 3.6, TREE.x + .1, 1.0, TREE.z - .75), L('#ffbe78', 1.7, 4, KX + .3, 1.6, -2.7)];
  const S = (x, y, z, r, k) => { const m = new T.Sprite(new T.SpriteMaterial({ map: glansT, transparent: true, depthWrite: false, blending: T.AdditiveBlending })); m.position.set(x, y, z); m.scale.setScalar(r); m.k = k; DAG.lampen.add(m); DAG.gloed.push(m); };
  S(EET.x, 1.78, EET.z, .9, .6); S(TREE.x, 1.1, TREE.z - .3, 2.2, .30); S(-2.77, 1.0, 2.25, .5, .5); S(-2.67, .62, 2.25, .5, .5); for (const [x, y] of [[-.34, 1.80], [-.27, 1.84], [.30, 1.82]]) S(KX + x, y, -3.20, .32, .6);
  const plas = (x, z, r, c, k) => { const m = flat(r * 2, r * 2, x, .013, z, new T.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, map: tex(128, 128, g => { const q = g.createRadialGradient(64, 64, 4, 64, 64, 64); q.addColorStop(0, `rgba(${c},.55)`); q.addColorStop(1, `rgba(${c},0)`); g.fillStyle = q; g.fillRect(0, 0, 128, 128); }) })); m.k = k; DAG.lampen.add(m); DAG.gloed.push(m); };
  plas(EET.x, EET.z, 1.5, '255,190,110', .55); plas(TREE.x, TREE.z, 1.2, '255,176,90', .55);
  const m = flat(1.0, 1.15, MAAN.x, .014, MAAN.z, new T.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, map: tex(256, 256, g => { g.filter = 'blur(5px)'; g.fillStyle = 'rgba(150,185,255,.62)'; for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) { g.beginPath(); g.moveTo(26 + a * 104, 30 + b * 104 + a * 10); g.lineTo(116 + a * 104, 38 + b * 104 + a * 10); g.lineTo(116 + a * 104, 124 + b * 104); g.lineTo(26 + a * 104, 118 + b * 104); g.fill(); } }) })); m.k = .8; DAG.lampen.add(m); DAG.gloed.push(m); }
const LKL = { h0: new T.Color('#f6f6fb'), h1: new T.Color('#a5aedb'), g0: new T.Color('#a59d98'), g1: new T.Color('#5a5058'), s0: new T.Color('#fff3e2'), s1: new T.Color('#9fb8ff'), sw: new T.Color('#ff9d55'), b0: new T.Color('#c9bba8'), b1: new T.Color('#2b2a3a') };
// dansende lichtjes: alleen in het donker, om te vangen
const DANS = Array.from({ length: 5 }, (_, i) => { const m = new T.Sprite(new T.SpriteMaterial({ map: glansT, transparent: true, depthWrite: false, blending: T.AdditiveBlending })); m.visible = false; m.scale.setScalar(.20); scene.add(m); return { m, x: 0, z: 0, f: i * 1.7, ok: false }; });
const dansPlek = d => { for (let i = 0; i < 40; i++) { const x = -5 + Math.random() * 7.6, z = -1.2 + Math.random() * 3.5; if (walk(x, z, 0) && Math.hypot(x - F.x, z - F.z) > 1.1) { d.x = x; d.z = z; d.ok = true; return; } } };
function dagStap(dt) {
  if ((DAG.t -= dt) <= 0) { DAG.t = 5; const d = DAG.vast ?? donkerte(); if (DAG.begin === undefined) { DAG.begin = 1; DAG.n = d; } DAG.doel = d; }
  const D_ = DAG; D_.n += clamp(D_.doel - D_.n, -dt * .25, dt * .25); const n = D_.n, w = 4 * n * (1 - n);
  if (n !== D_.oud) { D_.oud = n; hemi.intensity = lerp(3.0, 1.8, n); hemi.color.lerpColors(LKL.h0, LKL.h1, n); hemi.groundColor.lerpColors(LKL.g0, LKL.g1, n); sun.intensity = lerp(1.5, .40, n); sun.color.lerpColors(LKL.s0, LKL.s1, n).lerp(LKL.sw, w * .7); sun.position.set(lerp(2, 3, n), lerp(3, 2.2, n), 1); scene.background.lerpColors(LKL.b0, LKL.b1, n); scene.fog.color.copy(scene.background); D_.lampen.visible = n > .03; document.body.classList.toggle('nacht', n > .4); for (const l of D_.l) l.intensity = l.i * n; for (const g of D_.gloed) g.material.opacity = g.k * n; }
  let r = lerp(1, .42, n) + w * .06, g = lerp(1, .47, n), b = lerp(1, .66, n) - w * .05; for (const l of D_.l) { const k = n * l.i * .30 / (1 + ((l.position.x - F.x) ** 2 + (l.position.z - F.z) ** 2 + (l.position.y - F.y) ** 2) * .9); r += k; g += k * .72; b += k * .38; } U.uLicht.value.set(r, g, b);
  const zie = role === 'fox' && nacht() && AL.s === 0; for (const d of DANS) { d.m.visible = zie; if (!zie) continue; if (!d.ok) dansPlek(d); const t = calm ? 0 : G.klok; d.m.position.set(d.x + Math.sin(t * .7 + d.f) * .16, .17 + .06 * Math.sin(t * 1.6 + d.f * 2), d.z + Math.cos(t * .55 + d.f) * .16); d.m.material.opacity = .75 + .25 * Math.sin(t * 4 + d.f); if (F.y < .35 && Math.hypot(d.m.position.x - F.x - Math.sin(F.h) * .08, d.m.position.z - F.z - Math.cos(F.h) * .08) < .17) { dansPlek(d); joy = .6; klingel(); if (!SAYING()) say('Hap! Lichtje gevangen', 1.4); ev('lichtje'); } }
}

function kleed() {
  for (const [k, p] of [['hals', nekP], ['kop', kopG]]) { const s = spul(B[k]); if (p.id_ === (s?.id || '')) continue; p.id_ = s?.id || ''; p.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); }); p.clear(); s?.maak(p); }
  const s = spin.children; if (!spin.gewoon) spin.gewoon = s[0].material; if (B.bal && !spin.bont) spin.bont = new T.MeshStandardMaterial({ map: regenboog, roughness: .45, emissive: '#ffffff', emissiveMap: regenboog, emissiveIntensity: .25 }); s[0].material = B.bal ? spin.bont : spin.gewoon; for (const c of s.slice(1)) c.visible = !B.bal;
  zetTunnel(B.tunnel); $('lamp').hidden = !B.lamp; if (!B.lamp && LAMP.aan) zetLamp(false);
}
let kast = false, plaatjes = false;
function plaatje(s, c) {        // elk ding een echt 3D-plaatje, met dezelfde tekenaar gemaakt
  const sc = new T.Scene(), g = new T.Group(), k = new T.PerspectiveCamera(26, 1, .01, 10); sc.background = new T.Color('#eadfce'); sc.add(g, new T.HemisphereLight('#fff9f0', '#98897a', 2.6)); const l = new T.DirectionalLight('#fff3e2', 1.8); l.position.set(1, 2, 2); sc.add(l); s.maak(g); const b = new T.Box3().setFromObject(g), m = b.getCenter(new T.Vector3()), r = b.getSize(new T.Vector3()).length() / 2; const kant = s.soort === 'tunnel' || s.soort === 'muis' ? [.9, .55, 1] : [.12, .30, 1]; k.position.set(...kant).normalize().multiplyScalar(r / Math.sin(.21)).add(m); k.lookAt(m); R.render(sc, k); c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height); g.traverse(o => { o.geometry?.dispose(); o.material?.dispose?.(); });
}
function kastLijst() {
  $('kst2').textContent = M.tot + ' ★'; const vak = $('spullen');
  if (!vak.children.length) for (const s of SPUL) { const b = document.createElement('button'), c = document.createElement('canvas'), n = document.createElement('span'), t = document.createElement('small'); c.width = c.height = 144; b.append(c, n, t); n.textContent = s.naam; b.onclick = () => { if (!vrij(s)) { b.classList.remove('schud'); void b.offsetWidth; b.classList.add('schud'); return; } if (s.soort === 'hals' || s.soort === 'kop') { B[s.soort] = B[s.soort] === s.id ? '' : s.id; if (B[s.soort]) { joy = 1; meow(1.2); } } else B[s.soort] = !B[s.soort]; kleed(); bewaarB(); kastLijst(); }; vak.append(b); s.b = b; }
  for (const s of SPUL) { const aan = s.soort === 'hals' || s.soort === 'kop' ? B[s.soort] === s.id : B[s.soort]; s.b.classList.toggle('dichtslot', !vrij(s)); s.b.setAttribute('aria-pressed', aan); s.b.lastChild.textContent = !vrij(s) ? `nog ${s.st - M.tot} ★` : aan ? (s.soort === 'hals' || s.soort === 'kop' ? 'Draagt Fox' : 'Staat aan') : s.st > B.gezien ? 'Nieuw!' : 'Pak'; }
}
function openKast(o) {
  if (o && AL.s) return; if (o && F.klim) laatLos(false); kast = o; $('kast').hidden = !o; document.body.classList.toggle('kastopen', o); stick.id = kijk.id = null; stick.x = stick.y = 0; F.houd = F.mep = false; PK.id = null; pts.clear(); mode = ''; pet = 0; if (role) showStick();
  if (o) { G.vrij = null; $('klaar').hidden = true; if (LAMP.aan) zetLamp(false); kastLijst(); if (!plaatjes) { plaatjes = true; const e = R.toneMappingExposure; R.toneMappingExposure = 1.1; R.setPixelRatio(1); R.setSize(144, 144, false); for (const s of SPUL) plaatje(s, s.b.firstChild); R.toneMappingExposure = e; size(); skip = 20; } $('dicht').focus({ preventScroll: true }); }
  else { B.gezien = M.tot; bewaarB(); stip(); if (role === 'fox') cy = F.h; }
}
const stip = () => { $('sterren').textContent = M.tot + ' ★'; $('sterren').setAttribute('aria-label', `Beloningen, ${M.tot} sterren`); $('sterren').classList.toggle('nieuw', SPUL.some(s => vrij(s) && s.st > B.gezien)); };
let totV = -1; const nieuwVrij = () => { if (totV >= 0) { const s = SPUL.filter(s => s.st > totV && s.st <= M.tot).at(-1); if (s) G.vrij = [3.2, `Vrijgespeeld: ${s.naam.toLowerCase()}! Tik op ${M.tot} ★`]; } totV = M.tot; stip(); };

// ---------- lawaai, voetstappen en verstoppen
const AL = { law: 0, s: 0, t: 0, stap: 0 };      // s: 0 stil, 1 er komt iemand aan, 2 er kijkt iemand rond, 3 betrapt
const HIDE = [
  ...PLEK.map((p, i) => ({ naam: p.naam, x: p.x, z: p.z, r: p.r, in: () => M.schat.includes(i) && p.in(), mag: () => M.schat.includes(i) })),
  { naam: 'onder de eettafel', x: EET.x, z: EET.z, r: .62, in: () => F.y < .1 && bij(EET, .62) },
  { naam: 'achter de kerstboom', x: TREE.x, z: TREE.z, r: .55, in: () => (F.y < .1 || F.klim?.k === 'boom') && bij(TREE, .55) },
  { naam: 'achter de bank', x: -.2, z: -2.82, r: .30, in: () => F.y < .1 && F.z < -2.5 && F.x > -1.95 && F.x < 1.7 },
  { naam: 'in de speeltunnel', x: TUN.x, z: TUN.z, r: .24, in: () => B.tunnel && F.y < .1 && Math.abs(F.x - TUN.x) < .40 && Math.abs(F.z - TUN.z) < .15, mag: () => B.tunnel },
  { naam: 'in de mand', x: MAND.x, z: MAND.z, r: .33, in: () => F.y < .1 && bij(MAND, .30) },
  { naam: 'onder de bank', x: 0, z: -1.92, r: .34, in: () => F.y < .1 && F.z > -2.36 && F.z < -1.56 && Math.abs(F.x) < 1.7 },
];
const verstopt = () => HIDE.find(h => h.in()), plekken = HIDE.map(h => { const m = add(new T.RingGeometry(h.r * .90, h.r, 48), new T.MeshBasicMaterial({ color: '#ffb02e', transparent: true, depthWrite: false }), h.x, .012, h.z); m.rotation.x = -Math.PI / 2; m.visible = false; return m; });
const pijl = (() => { const s = new T.Shape(); s.moveTo(0, .085); s.lineTo(.07, -.045); s.lineTo(0, -.012); s.lineTo(-.07, -.045); s.closePath(); const m = add(new T.ShapeGeometry(s), new T.MeshBasicMaterial({ color: '#f0541e', side: T.DoubleSide }), 0, 0, 0); m.rotation.order = 'YXZ'; m.visible = false; return m; })();
const gang = flat(3.4, 2.6, -1.9, .014, -2.5, new T.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, blending: T.AdditiveBlending, map: tex(128, 128, g => { const r = g.createRadialGradient(40, 40, 4, 64, 64, 64); r.addColorStop(0, 'rgba(255,190,96,.8)'); r.addColorStop(1, 'rgba(255,170,70,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); }) }));
let licht = 1;
const lawaai = v => { if (role !== 'fox' || AL.s === 3 || klaarDag()) return; if (AL.s === 2) return betrapt(); if (AL.s === 0) AL.law = Math.min(1, AL.law + v * (zrijdt() && Math.hypot(ZUIG.x - F.x, ZUIG.z - F.z) < 2 ? .5 : 1)); };
function alarmUit() { AL.law = AL.s = AL.t = 0; $('alarm').hidden = true; $('rand').classList.remove('on'); $('zwart').classList.remove('on'); for (const p of plekken) p.visible = false; pijl.visible = false; }
function betrapt() { AL.s = 3; AL.t = 2.6; AL.weg = false; const [a, b] = $('zwart').children; a.textContent = 'Betrapt!'; b.textContent = klaarDag() ? 'Hup, in je mandje.' : M.ronde ? 'Hup, in je mandje. Alles wordt weer rechtgezet.' : 'Hup, in je mandje. De missies die nog open staan leveren een ster minder op.'; $('zwart').classList.add('on'); $('alarm').hidden = true; $('rand').classList.remove('on'); meow(.8); stick.x = stick.y = 0; }
function geheim(dt) {
  deurA += ((deurOpen ? 1 : 0) - deurA) * (1 - Math.exp(-dt * 3)); deur.rotation.y = deurA * 1.5;
  const snoepOp = M.dag % PLEK.length;
  PLEK.forEach((p, i) => { const nieuw = !M.schat.includes(i), snoep = !nieuw && i === snoepOp && M.snoep !== M.dag, zie = role === 'fox' && (i < 4 || deurOpen); p.g.visible = zie && nieuw; p.s.visible = zie && snoep; p.l.visible = zie && (nieuw || snoep);
    if (!p.l.visible) return; const t = calm ? 0 : G.klok; p.g.rotation.y = p.s.rotation.y = t * 1.6; p.g.position.y = .10 + Math.sin(t * 2.4) * .012; p.l.quaternion.copy(cam.quaternion); p.l.material.opacity = .75 + .25 * Math.sin(t * 3);
    if (AL.s === 3 || !p.in()) return; const n = nieuw ? 2 : 1; M.tot += n; joy = 1; meow(1.3);
    if (nieuw) { M.schat.push(i); if (i === snoepOp) M.snoep = M.dag; say(i === 2 ? 'Een oude sleutel! Waar zou die op passen?' : M.schat.length === PLEK.length ? `Je vond ${p.wat}. Dat waren alle schatten!` : `Je vond ${p.wat}! 2 sterren erbij`, 4); } else { M.snoep = M.dag; say('Een visje! 1 ster erbij', 3); }
    lijst(); bewaar(); });
  if (!deurOpen && F.y < .1 && Math.hypot(F.x - XK - .1, F.z + 3.08) < .42) { if (M.schat.includes(2)) { deurOpen = true; say('Klik! De sleutel past', 3); bump(.5); wayP = null; } else if (!SAYING()) say('De deur zit op slot', 1.6); }
}
function missies(dt) {
  if (kast) return;
  geheim(dt);
  if (openT > 0 && (openT -= dt) <= 0) klap(false);
  if (nacht() && M.nm?.dag !== M.dag) { zetNacht(); lijst(); bewaar(); if (!SAYING()) say('Het is donker. Er is een nachtmissie bij!', 3); } else if (M.nzie !== nacht()) { M.nzie = nacht(); lijst(); }
  if (AL.s !== 3) for (const m of alle()) { if (m.klaar) continue; if (m.soort.hou) { if (m.soort.hou()) vooruit(m, dt); else if (m.p > 0) vooruit(m, -Math.min(m.p, dt * (m.soort.zak || .5))); } else if (m.soort.tik) { const v = m.p; m.soort.tik(m); const n = m.p; m.p = v; vooruit(m, n - v); } }
  if (G.feest > 0 && (G.feest -= dt) <= 0) feest();
  if (AL.s === 0) { AL.law = Math.max(0, AL.law - dt * .022); if (AL.law >= .97) { AL.s = 1; AL.t = 9; klap(false); AL.stap = 0; $('alarm').hidden = false; $('alarm').className = 'fox'; $('rand').classList.add('on'); } else return; }
  AL.t -= dt; const h = verstopt();
  if (AL.s === 3) { if (!AL.weg && AL.t < 1.9) { AL.weg = true; Object.assign(F, { x: MAND.x + .55, z: MAND.z + .35, y: 0, vy: 0, v: 0, h: .6, on: true, klim: null, tilt: 0, jump: -1, bat: 0, wantSit: true }); cy = .6; cam.position.set(F.x - .5, .8, clampIn(F.x - .5, F.z - .9, .15)[1]); camT.set(F.x, .2, F.z); newRound(); for (const m of M.l) if (!m.klaar) m.s = Math.max(1, m.s - 1); lijst(); bewaar(); for (const p of plekken) p.visible = false; pijl.visible = false; } if (AL.t <= 0) alarmUit(); return; }
  if ((AL.stap -= dt) < 0) { AL.stap = .52; bump(AL.s === 1 ? 1.0 - AL.t * .08 : .9); }
  plekken.forEach((p, i) => { p.visible = !HIDE[i].mag || HIDE[i].mag(); p.material.opacity = calm ? .8 : .55 + .35 * Math.sin(G.klok * 6); });
  if (h) pijl.visible = false; else { let b = null, bd = 1e9; for (const k of HIDE) { if (k.mag && !k.mag()) continue; const d = Math.hypot(k.x - F.x, k.z - F.z); if (d < bd && !(F.y > .1 && d < .85)) { bd = d; b = k; } } const w = bd < 1 ? [b.x, b.z] : way(b.x, b.z, dt), a = Math.atan2(w[0] - F.x, w[1] - F.z); pijl.visible = true; pijl.position.set(F.x + Math.sin(a) * .36, F.y + .03, F.z + Math.cos(a) * .36); pijl.rotation.set(-Math.PI / 2, a + Math.PI, 0); }
  const T_ = AL.s === 1 ? (h ? `Goed, je zit ${h.naam}. Blijf stil zitten!` : `Voetstappen! Verstop je: nog ${Math.max(1, Math.ceil(AL.t))}`) : 'Ssst, er kijkt iemand rond…'; if ($('alarm').textContent !== T_) $('alarm').textContent = T_; $('alarm').classList.toggle('veilig', !!h);
  if (AL.s === 1 && (AL.t <= 0 || (h && F.v < .05 && AL.t < 6.5))) { AL.s = 2; AL.t = 2.6; if (!h) betrapt(); }
  else if (AL.s === 2) { if (!h || (F.v > .35 && AL.t < 2.1)) betrapt(); else if (AL.t <= 0) { alarmUit(); say('Niemand gezien. Goed verstopt!', 3); ev('veilig'); } }
}
const OOPS = ['Fox! Wat doe je nou?', 'Oeps, daar gaat ', 'Fox, foei!', 'Wie heeft dat gedaan?'];
function things(dt) {
  G.klok += dt; muisStap(dt); if (G.vrij && (G.vrij[0] -= dt) <= 0) { say(G.vrij[1], 4); G.vrij = null; } if (B.hals === 'bel' && F.v > .3 && F.on && (G.bel = (G.bel || 0) - dt) < 0) { G.bel = .42; klingel(); }
  const hx = F.x + Math.sin(F.h) * .16, hz = F.z + Math.cos(F.h) * .16;
  fysica(dt);
  if (role !== 'fox') return;
  for (const m of MICE) { if (m.found) continue; m.g.position.y = Math.abs(Math.sin(performance.now() * .003)) * .015; if (F.y < .1 && Math.min(Math.hypot(m.g.position.x - hx, m.g.position.z - hz), Math.hypot(m.g.position.x - F.x, m.g.position.z - F.z)) < .22) { m.found = true; m.g.visible = false; G.mice++; ev('muis'); meow(1.3); say(G.mice === 3 ? 'Alle muisjes gevonden!' : 'Muisje gevonden!'); } }
  missies(dt);
}

// ---------- kattenstreken: kopjes geven, rollen, nagels scherpen en de kolder in zijn kop
const magStreek = k => role === 'fox' && F.on && !F.klim && !F.vlucht && !F.balk && !F.pak && F.jump < 0 && !kast && AL.s !== 3 && !ZUIG.mee && !F.richt && (k === 'scherp' || F.kruip < .4);
function vlakbij() {      // het dichtstbijzijnde meubel waar hij zijn kop tegenaan kan wrijven
  let best = null, bd = .30; for (const b of SOLID) { if (b === ZB || b[4] < F.y + .13 || (b[5] || 0) > F.y + .205 || inside(b, F.x, F.z, 0)) continue; let x, z; if (b[6]) { const mx = (b[0] + b[1]) / 2, mz = (b[2] + b[3]) / 2, l = Math.hypot(F.x - mx, F.z - mz) || 1; x = mx + (F.x - mx) / l * b[6]; z = mz + (F.z - mz) / l * b[6]; } else { x = clamp(F.x, b[0], b[1]); z = clamp(F.z, b[2], b[3]); } const d = Math.hypot(x - F.x, z - F.z); if (d < bd) { bd = d; best = { x, z, d }; } }
  return best;
}
const streekAan = k => { if (F.str || !magStreek(k)) return false; if (k === 'kop' && !vlakbij()) return false; F.str = { k, t: 0, tik: 0 }; F.wantSit = false; F.idle = 0; F.loer = 0; if (k !== 'scherp') mrrr(); return true; };
const streekUit = () => { const q = F.str; if (!q) return; F.str = null; if (q.k !== 'kop' && q.t > 2 && !(F.kolderW > 0) && magStreek()) { F.kolder = 6; F.kolderW = 22; meow(1.5); say('Fox krijgt de kolder in zijn kop! Rennen!', 2.6); } };
// geeft terug: [gezicht, snelheid] of null
function streekStap(dt, n) {
  F.kolder = Math.max(0, (F.kolder || 0) - dt); F.kolderW = Math.max(0, (F.kolderW || 0) - dt); const q = F.str, e = (a, b, k) => a + (b - a) * (1 - Math.exp(-k * dt)); let uit = null;
  if (q && (!magStreek(q.k) || n > (q.k === 'kop' ? .6 : .35))) streekUit(); const S = F.str; let kop = 0;
  if (S) { S.t += dt; F.idle = 0; F.wantSit = false;
    if (S.k === 'kop') { const v = vlakbij(); if (!v) { uit = [F.h, 0]; if (S.t > .6) F.str = null; } else { const a = Math.atan2(v.x - F.x, v.z - F.z), l = Math.atan2(Math.sin(F.h - a), Math.cos(F.h - a)); S.z ??= l >= 0 ? 1 : -1; const naar = clamp((v.d - .068) * 9, -.5, 1.2); uit = [a + S.z * (Math.PI / 2 - naar), .13 + .05 * Math.sin(S.t * 3.2)]; if (v.d < .13) kop = -S.z; } joy = Math.max(joy, .75); AL.law = Math.max(0, AL.law - dt * .06); if (v && v.d < .13 && (S.tik -= dt) < 0) { S.tik = .5; ruis(.02, 'lowpass', 500, .28); } }
    else if (S.k === 'rol') { uit = [null, 0]; joy = Math.max(joy, .7); AL.law = Math.max(0, AL.law - dt * .04); if ((S.tik -= dt) < 0) { S.tik = .55; ruis(.035, 'lowpass', 420, .3); if (F.y < .03) stof(F.x, F.y, F.z, 2, .14, .18); } }
    else { const paal = S.wat === 'paal', tx = paal ? PAAL.x : F.x, tz = paal ? PAAL.z : -1.48, a = paal ? Math.atan2(tx - F.x, tz - F.z) : Math.PI, d = paal ? Math.hypot(tx - F.x, tz - F.z) - .06 : F.z + 1.48, w = clamp(d - (paal ? .125 : .155), -.3 * dt, .5 * dt); const nx = F.x + Math.sin(a) * w, nz = F.z + Math.cos(a) * w; if (free(nx, nz)) { F.x = nx; F.z = nz; } uit = [a, 0]; if (S.t > .25 && (S.tik -= dt) < 0) { S.tik = .30; kras(paal ? .8 : 1); S.n = (S.n || 0) + 1; if (!paal) { lawaai(.03); if (S.n % 2 === 0) ev('krab'); } else { joy = Math.max(joy, .5); if (S.n === 3) say('Fox scherpt zijn nagels. Braaf, op de krabpaal!', 2.4); } } } }
  F.kopA = e(F.kopA || 0, kop, 7); F.rolA = e(F.rolA || 0, F.str?.k === 'rol' ? 1 : 0, 6); F.schA = e(F.schA || 0, F.str?.k === 'scherp' && F.str.t > .1 ? 1 : 0, 9); return uit;
}

// ---------- de kamer reageert: stof buigt om Fox heen, kussens veren in, de boom ritselt en de cavia let op
const uFox = { value: new T.Vector3(0, -9, 0) }, uWaai = { value: 0 }, uTijd = { value: 0 };
const stofBuigt = (m, soort) => { m.onBeforeCompile = sh => { Object.assign(sh.uniforms, { uFox, uWaai, uTijd }); sh.vertexShader = 'uniform vec3 uFox; uniform float uWaai, uTijd;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n{ vec3 wp = (modelMatrix * vec4(transformed, 1.)).xyz;' + (soort === 'gordijn' ? 'vec2 r = wp.yz - uFox.yz - vec2(.12, 0.); float q = exp(-dot(r, r) * 15.) * smoothstep(.36, .10, abs(wp.x - uFox.x)), los_ = clamp(1. - wp.y / 2.5, 0., 1.); float b = (uFox.x < wp.x ? 1. : -1.) * .055 * q + (uWaai * .05 * sin(wp.z * 5. + uTijd * 4.) + .004 * sin(wp.z * 2.3 + uTijd * .8)) * los_; transformed += (vec4(b, 0., 0., 0.) * modelMatrix).xyz; }' : 'vec2 r = wp.xz - uFox.xz; float q = exp(-dot(r, r) * 60.) * smoothstep(.12, .03, abs(wp.y - uFox.y)); transformed -= (vec4(0., .016 * q, 0., 0.) * modelMatrix).xyz; }')); }; m.customProgramCacheKey = () => 'buigt-' + soort; m.needsUpdate = true; };
const wiek = () => { if (!on || !ac) return; for (let i = 0; i < 3; i++) { const t = ac.currentTime + i * .17, o = ac.createOscillator(), g = ac.createGain(); o.type = 'triangle'; o.frequency.setValueAtTime(900, t); o.frequency.exponentialRampToValueAtTime(2300, t + .12); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.045, t + .03); g.gain.linearRampToValueAtTime(0, t + .14); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .15); } };
const CAV = { x: .10, z: .08, h: 1.4, tx: .10, tz: .08, t: 2, bang: 0, v: 0 };
function cavia(dt, now) {
  const c = CAV, e = (a, b, k) => a + (b - a) * (1 - Math.exp(-k * dt)), fx = F.x - CAGE.x, fz = F.z - CAGE.z, d = Math.hypot(fx, fz), kat = role === 'fox' && AL.s !== 3; c.bang = Math.max(0, c.bang - dt);
  if (kat && (d < .62 && F.y > .7 || d < .95 && F.miauwT > 0) && c.bang < 1) { if (c.bang <= 0) wiek(); c.bang = 4; } let sp = .10, kijk_ = null;
  if (c.bang > 0) { sp = .75; if (Math.abs(c.z + .24) > .04 && !c.in) { c.tx = .17; c.tz = -.24; if (Math.hypot(c.x - .17, c.z + .24) < .03) c.in = true; } else { c.in = true; c.tx = -.01; c.tz = -.24; } }
  else { if (c.in) { c.tx = .17; c.tz = -.24; if (c.x > .15) c.in = false; } else if (kat && d < 1.35 && F.y < .7) { c.tx = c.x; c.tz = c.z; kijk_ = Math.atan2(fx, fz) + Math.PI / 2; } else if ((c.t -= dt) < 0) { c.t = 2.5 + Math.random() * 5; c.tx = -.14 + Math.random() * .28; c.tz = -.04 + Math.random() * .38; } }
  const dx = c.tx - c.x, dz = c.tz - c.z, l = Math.hypot(dx, dz), a = kijk_ ?? (l > .015 ? Math.atan2(dx, dz) : c.h), dh = Math.atan2(Math.sin(a - c.h), Math.cos(a - c.h)); c.h += clamp(dh * 6, -7, 7) * dt; c.v = e(c.v, l > .015 && Math.abs(dh) < .9 ? sp : 0, 9); const st = Math.min(l, c.v * dt); if (l > .001) { c.x += dx / l * st; c.z += dz / l * st; }
  pig.position.set(c.x, .46 + Math.abs(Math.sin(now * (c.v > .02 ? 16 : 5))) * (c.v > .02 ? .006 : .002), c.z); pig.rotation.y = c.h;
}
function kamerLeeft(dt, now) {
  uFox.value.set(F.x, F.y, F.z); uTijd.value = now; F.miauwT = Math.max(0, (F.miauwT || 0) - dt); const raakt = role === 'fox' && F.x > 2.3 && F.z > -2.3 && F.z < 1.9 && F.v > .15 || F.klim?.k === 'los' || F.klim?.k === 'vast'; uWaai.value += ((raakt ? Math.min(1, .35 + F.v) : 0) - uWaai.value) * (1 - Math.exp(-dt * (raakt ? 5 : 1.3)));
  cavia(dt, now); if (role === 'fox' && F.v > .25 && F.y < .8 && !F.klim) { const d = Math.hypot(F.x - TREE.x, F.z - TREE.z); if (d < .60) { TREE.wv += F.v * 3.2 * dt * Math.sin(now * 9); if ((TREE.rit = (TREE.rit || 0) - dt) < 0) { TREE.rit = .17; ruis(.03 + .03 * F.v, 'highpass', 3000, .16); } } }
  zweef.visible = !calm && DAG.n < .5; if (zweef.visible) { zweef.material.opacity = .5 * (1 - DAG.n * 2); for (let i = 0; i < ZWN; i++) { const k = i * 3; zwP[k] += Math.sin(now * .31 + i * 1.7) * .012 * dt; zwP[k + 1] += (Math.sin(now * .23 + i) * .014 - .004) * dt; zwP[k + 2] += Math.cos(now * .27 + i * 2.3) * .012 * dt; if (zwP[k + 1] < .05) zwP[k + 1] = 1.45; } zwG.attributes.position.needsUpdate = true; }
}

// ---------- uit zichzelf een kat: Fox kijkt naar wat boeiend is, kijkt de bocht in, wast zich en rekt zich uit
const NG = { t: 0, q: null, gl: 0, glT: 2, doe: null, dT: 0, straks: 5, zat: 0, y: 0, p: 0, tik: 0 }, ngv = new T.Vector3();
function nieuwsgierig(dt) {
  const n = NG, e = (a, b, k) => a + (b - a) * (1 - Math.exp(-k * dt)), stil = F.v < .06 && F.on && !F.klim && !F.richt && !F.str && !F.slag && !F.pak && F.bat <= 0 && !(F.druk > .05) && F.jump < 0 && !kast && !ZUIG.mee && AL.s === 0 && !(F.loer > .2) && F.lie < .15 && !(F.kruip > .3);
  if ((n.t -= dt) < 0) { n.t = .3; let best = null, bs = .25; const bij = (x, y, z, w, r) => { const dx = x - F.x, dz = z - F.z, d = Math.hypot(dx, dz); if (d > r || d < .12) return; const a = Math.atan2(Math.sin(Math.atan2(dx, dz) - F.h), Math.cos(Math.atan2(dx, dz) - F.h)); if (Math.abs(a) > 1.35) return; const sc = w * (1 - d / r) * (1 - Math.abs(a) / 2) * (n.q && n.q.x === x ? 1.25 : 1); if (sc > bs) { bs = sc; best = { x, y, z }; } };
    bij(ball.position.x, ball.position.y, ball.position.z, 1.1 + Math.min(2, bv.length() * 3), 1.5); if (B.muis) bij(MUIS.x, .03, MUIS.z, 1.6, 1.6); bij(CAGE.x - CAV.z, .72, CAGE.z + CAV.x, 1.3, 1.6); for (const t of THINGS) if (t.g.visible && (t.live || !t.down)) { t.g.getWorldPosition(ngv); if (Math.abs(ngv.y - F.y) < .9) bij(ngv.x, ngv.y, ngv.z, t.live ? 1.8 : .75, 1.0); } n.q = best; }
  let y = 0, p = 0; if (n.q) { const dx = n.q.x - F.x, dz = n.q.z - F.z; y = Math.atan2(Math.sin(Math.atan2(dx, dz) - F.h), Math.cos(Math.atan2(dx, dz) - F.h)) * (F.v > .5 ? .35 : .8); p = clamp(-Math.atan2(n.q.y - F.y - .17, Math.hypot(dx, dz)), -.45, .35) * (F.v > .5 ? .3 : .75); }
  else if (stil) { if ((n.glT -= dt) < 0) { n.glT = 1.4 + Math.random() * 3; n.gl = Math.random() < .35 ? 0 : (Math.random() - .5) * 1.7; n.glp = (Math.random() - .6) * .3; } y = n.gl; p = n.glp || 0; }
  if (F.v > .1) y = clamp(y + clamp((F.bend || 0) * 1.2, -.45, .45), -.9, .9);
  if (!stil) { n.doe = null; if (n.zat > 7 && F.v > .06) n.zat = 0; n.straks = 4 + Math.random() * 3; n.stilT = 0; } else { n.stilT += dt; n.zat = F.sit > .6 ? n.zat + dt : n.zat; if (!n.doe && n.stilT > n.straks) { n.doe = F.sit > .6 ? 'was' : 'rek'; n.dT = 0; if (n.doe === 'was') F.poot = Math.random() < .5 ? 1 : -1; } }
  if (n.doe) { n.dT += dt; y = 0; p = 0; if (n.doe === 'was') { const ph = n.dT % 2.6, veeg = ph > 1.6; n.veeg = e(n.veeg || 0, veeg ? 1 : 0, 9); y = F.poot * (.14 + .22 * n.veeg); p = .40 + (veeg ? .10 * Math.sin((ph - 1.6) * 6.28) : .09 * Math.sin(n.dT * 13)); if ((n.tik -= dt) < 0) { n.tik = .48; if (!veeg) ruis(.012, 'bandpass', 2600, .10); } } else p = -.30; if (n.dT > (n.doe === 'was' ? 7.8 : 1.9)) { n.straks = n.stilT + (n.doe === 'was' ? 9 : 14) + Math.random() * 6; n.doe = null; } }
  F.wasA = e(F.wasA || 0, n.doe === 'was' ? 1 : 0, stil ? 5 : 14); F.rekA = e(F.rekA || 0, n.doe === 'rek' ? Math.sin(clamp(n.dT / 1.9, 0, 1) * Math.PI) : 0, stil ? 8 : 14); n.y = y; n.p = p;
}

// ---------- tips: een korte zin op het moment dat je er iets aan hebt, elk hooguit twee keer
const TIPS = { mik: 'Houd Spring vast om te mikken', duw: 'Houd Poot vast om te duwen, veeg om te meppen', krab: 'Houd Poot vast om nagels te scherpen', kop: 'Houd Miauw vast voor een kopje', sluip: 'Stuur zachtjes om te sluipen, dan Spring', klim: 'Houd Spring vast en kies waar je landt', rol: 'Houd Zit vast om te rollen' }; let tipT = 6, tipS = {}; try { tipS = JSON.parse(localStorage.getItem('fox-tips') || '{}') || {}; } catch {}
const tip = k => { if (tipT > 0 || SAYING() || (tipS[k] || 0) > 1) return; tipS[k] = (tipS[k] || 0) + 1; tipT = 14; try { localStorage.setItem('fox-tips', JSON.stringify(tipS)); } catch {} say(TIPS[k], 3.4); };
function tipStap(dt) { tipT = Math.max(0, tipT - dt); if (tipT > 0 || AL.s || kast || F.str || F.richt || !F.on) return; if (F.klim) { if (F.klim.k !== 'rand' && F.y > .5) tip('klim'); return; } if (F.v > .5) return; const q = doelP.q; if (q?.k === 'krab' || q?.k === 'paal') tip('krab'); else if (q?.k === 'ding' && !q.t.orn) tip('duw'); else if (F.loerQ && F.sit < .1 && F.loerQ.k !== 'zuig') tip('sluip'); else if (F.mik && F.v < .1 && F.idle > 1) tip('mik'); else if (F.sit > .9 && F.idle > 2) tip('rol'); else if (F.idle > 1.5 && vlakbij()) tip('kop'); }

// ---------- rol wisselen
const CAMB = [[REST.x - .66, REST.x + .66, -1.48, -1.38, .58, .10], [-1.62, -.98, -2.24, -1.72, .92, .48]];      // zachte dingen waar alleen de camera omheen moet
let cy = 0, blik = false, blikWas = null; try { blik = localStorage.getItem('fox-blik') === '1'; } catch {}
const zetBlik = v => { blik = v; $('blik').textContent = v ? 'Achter Fox' : 'Zijn ogen'; $('blik').setAttribute('aria-pressed', v); try { localStorage.setItem('fox-blik', v ? '1' : '0'); } catch {} }; $('blik').onclick = () => { zetBlik(!blik); kijk.el = .16; }; zetBlik(blik);
// de voorpootjes die je ziet als je door zijn ogen kijkt
const pootG = new T.Group(); scene.add(cam); cam.add(pootG); pootG.visible = false; { const v = mst(tex(64, 128, g => { g.fillStyle = '#c9c6c2'; g.fillRect(0, 0, 64, 128); for (let i = 0; i < 1500; i++) { const y = Math.random() * 128; g.fillStyle = Math.sin(y * .33) > .45 ? 'rgba(78,74,74,.30)' : 'rgba(250,249,246,.30)'; g.fillRect(Math.random() * 64, y, 1, 3 + Math.random() * 4); } }), { roughness: 1 }), w = std('#e6e2dc', 1); for (const s of [-1, 1]) { const p = new T.Group(); p.s = s; const a = add(new T.CylinderGeometry(.0125, .017, .11, 20), v, 0, 0, .055, p); a.rotation.x = Math.PI / 2; add(new T.SphereGeometry(.0175, 20, 14), w, 0, 0, -.004, p).scale.set(1.08, .80, 1.15); for (let i = 0; i < 4; i++) ballM(.0068, w, (i - 1.5) * .0088, -.002, -.021 + Math.abs(i - 1.5) * .003, p).scale.z = 1.2; pootG.add(p); } }
function pootjes(aan, dt, now) { pootG.visible = aan; if (!aan) return; const b = Math.max(F.bat > 0 ? Math.sin((1 - F.bat) * Math.PI) : 0, F.druk || 0), veeg = F.bat > 0 ? lerp(-1, 1, sm(clamp((.72 - F.bat) / .34, 0, 1))) : 0, lu = F.on ? 0 : 1; pootG.lu = (pootG.lu || 0) + (lu - (pootG.lu || 0)) * (1 - Math.exp(-dt * 14)); for (const p of pootG.children) { const m = p.s === F.poot ? b : 0, l = pootG.lu, go = F.on ? clamp(F.v * 2, 0, 1) : 0, st = Math.sin(F.ph * 6.2832 + (p.s > 0 ? 0 : Math.PI)); p.position.set(p.s * lerp(.042, .030, l) - p.s * veeg * m * .055, -.125 + m * .085 + l * .060 + go * Math.max(0, st) * .012, -.085 - m * .055 - l * .030 - go * st * .020); p.rotation.set(.75 - m * .55 - l * .45, p.s * veeg * m * .5, 0); } }
function setRole(r) {
  role = r; document.body.dataset.rol = r; $('rz').setAttribute('aria-pressed', r === 'zorg'); $('rf').setAttribute('aria-pressed', r === 'fox'); stopAll(); setBrush(false); $('klaar').hidden = true; if (kast) openKast(false); if (LAMP.aan) zetLamp(false); F.houd = F.mep = false; PK.id = null; F.klim = null; F.tilt = 0; stick.id = kijk.id = null; stick.x = stick.y = 0; kijk.el = r === 'fox' ? .20 : .38; kijk.rust = 9; F.vlucht = F.mik = F.richt = null; F.raak = false; kijk.terug = null; F.zak = 0; document.body.classList.remove('richt'); mikR.uit = false; F.dut = 0; blikWas = r === 'fox' ? true : blikWas; pts.clear(); showStick(); look = 0;
  if (F.y > .1) { F.x = 1.35; F.z = .55; F.y = 0; F.on = true; } cy = F.h; cam.fov = r === 'fox' ? 64 : 30; cam.updateProjectionMatrix(); if (r === 'zorg' && !walk(F.x, F.z)) [F.x, F.z] = near(F.x, F.z); alarmUit(); laadDag(); newRound(); klap(true, 5);
  $('hint').textContent = r === 'fox' ? 'Links loop je, rechts kijk je rond. Houd een knop eens langer vast.' : 'Tik op de vloer, dan loopt Fox erheen. Aai hem over zijn vacht.'; $('hint').style.opacity = 1;
}

// ---------- aanraken
const ray = new T.Raycaster(), ptr = new T.Vector2(), pts = new Map(), floor = new T.Plane(new T.Vector3(0, 1, 0), 0), stick = { id: null, x: 0, y: 0, ox: 0, oy: 0 }, keys = {};
let mode = '', orbit = 0, torbit = 0, pitch = .08, tp = .08, zoom = 1, pinch = 0, pet = 0, joy = 0, look = 0, last = null, lookAt = new T.Vector2(), moved = 0, tapAt = 0, ringT = 0;
const aim = e => { ptr.set(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2); ray.setFromCamera(ptr, cam); };
const L = D.legs, CAPS = [[0, [0,.34,.42], [0,.16,.43], .16], [1, [0,.10,.43], [0,-.13,.45], .17], [2, [0,-.17,.52], [0,-.28,.64], .13], [3, [0,-.36,.80], [0,-.44,.72], .16], [3, [.13,-.36,.90], [.17,-.36,1.0], .07], [3, [-.13,-.36,.90], [-.17,-.36,1.0], .07],
  ...['FL','FR'].flatMap((l, k) => [0,1].map(i => [4 + k*3 + i, L[l][i], L[l][i+1], .065])), ...['HL','HR'].flatMap((l, k) => [0,1].map(i => [10 + k*4 + i, L[l][i], L[l][i+1], .08])), ...[0,1,2,3,4].map(i => [18 + i, D.tailJ[i], D.tailJ[i+1], .09])];
const hitW = new T.Vector3();
const onFox = () => {
  let best = null, bd = 1e9; const o = fox.worldToLocal(ray.ray.origin.clone()), d = fox.worldToLocal(ray.ray.origin.clone().add(ray.ray.direction)).sub(o).normalize(), c = new T.Vector3();
  for (const [b, p, q, rad] of CAPS) for (let i = 0; i <= 3; i++) {
    c.set(p[0] + (q[0]-p[0]) * i/3, p[1] + (q[1]-p[1]) * i/3, p[2] + (q[2]-p[2]) * i/3).applyMatrix4(BM[b]).sub(o); const t = c.dot(d), m2 = c.lengthSq() - t * t;
    if (m2 < rad * rad) { const h = t - Math.sqrt(rad * rad - m2); if (h < bd) { bd = h; best = o.clone().addScaledVector(d, h); hitW.copy(best); best.applyMatrix4(BM[b].clone().invert()); } }
  } if (best) fox.localToWorld(hitW); return best;
};
const showStick = () => { const s = $('stick'), r = stick.id === null; s.hidden = role !== 'fox'; s.classList.toggle('rust', r); s.style.left = (r ? 84 : stick.ox) + 'px'; s.style.top = (r ? innerHeight - 162 : stick.oy) + 'px'; s.firstElementChild.style.transform = `translate(${stick.x * 38}px,${stick.y * 38}px)`; };
const kijk = { d: .9, oy: .2, id: null, x: 0, y: 0, el: .38, rust: 9 };      // rechterduim: vrij rondkijken
canvas.addEventListener('pointerdown', e => {
  canvas.setPointerCapture(e.pointerId); $('hint').style.opacity = 0;
  if (role === 'fox') { if (e.clientX > innerWidth / 2 || stick.id !== null) { if (kijk.id === null) Object.assign(kijk, { id: e.pointerId, x: e.clientX, y: e.clientY }); } else { Object.assign(stick, { id: e.pointerId, x: 0, y: 0, ox: e.clientX, oy: e.clientY }); showStick(); } return; }
  pts.set(e.pointerId, [e.clientX, e.clientY]); if (pts.size > 1) { mode = 'zoom'; pinch = 0; return; }
  if (LAMP.aan) { mode = 'lamp'; schijn(e); return; }
  aim(e); moved = 0; tapAt = performance.now(); if (!brushing && ray.ray.distanceToPoint(ball.position) < .07) { mode = 'ball'; return; }
  last = onFox(); mode = last ? 'pet' : 'look'; if (last) { U.uTouch.value.copy(last); if (F.v < .1 && F.act !== 'slaap' && F.act !== 'eet') F.goal = null; }
});
canvas.addEventListener('pointermove', e => {
  if (role === 'fox' && e.pointerId === kijk.id) { cy -= (e.clientX - kijk.x) * .0145; kijk.el = clamp(kijk.el + (e.clientY - kijk.y) * .0095 * (blik ? .8 : 1), blik ? -.75 : -.10, 1.25); kijk.x = e.clientX; kijk.y = e.clientY; kijk.rust = 0; return; }
  if (role === 'fox') { if (e.pointerId === stick.id) { let x = (e.clientX - stick.ox) / 48, y = (e.clientY - stick.oy) / 48; const n = Math.hypot(x, y); if (n > 1) { x /= n; y /= n; } stick.x = x; stick.y = y; showStick(); } return; }
  lookAt.set(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2); if (e.pointerType === 'mouse') look = 1;
  const p = pts.get(e.pointerId); if (!p) return; const dx = e.clientX - p[0], dy = e.clientY - p[1]; pts.set(e.pointerId, [e.clientX, e.clientY]); moved += Math.hypot(dx, dy);
  if (mode === 'lamp') { schijn(e); return; }
  if (mode === 'zoom' && pts.size > 1) { const [a, b] = [...pts.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) zoom = clamp(zoom * d / pinch, .7, 2.2); pinch = d; }
  if (mode === 'look' && moved > 9) { torbit = clamp(torbit - dx * .007, -1.15, 1.15); tp = clamp(tp + dy * .004, -.02, .6); }
  if (mode === 'pet') { aim(e); const h = onFox(); if (h) { const d = h.clone().sub(last), m = d.length(); if (m > .004) { U.uStroke.value.lerp(d.normalize(), .35); joy = Math.min(1, joy + .03); NEED.plezier = Math.min(1, NEED.plezier + .0012); if (brushing) NEED.vacht = Math.min(1, NEED.vacht + Math.min(m, .15) * .12); }
    pet = 1; F.idle = 0; if (F.act !== 'slaap' && F.act !== 'eet') { F.goal = null; F.chase = 0; } U.uTouch.value.lerp(h, .6); last = h; if (brushing) { brush.visible = true; brush.position.copy(hitW); brush.lookAt(cam.position); brush.rotateX(Math.PI / 2); } } else { pet = 0; brush.visible = false; } }
});
const up = e => {
  if (e.pointerId === kijk.id) { kijk.id = null; return; }
  if (e.pointerId === stick.id) { stick.id = null; stick.x = stick.y = 0; showStick(); return; }
  if (!pts.delete(e.pointerId) || pts.size) return; brush.visible = false;
  if (e.type === 'pointerup' && moved < 10 && performance.now() - tapAt < 600) {
    if (mode === 'ball') chase(); if (mode === 'pet') { joy = Math.min(1, joy + .15); if (F.act === 'slaap' && F.lie > .8) stopAll(); }
    if (mode === 'look' && !brushing && (aim(e), ray.ray.distanceToPoint(ZUIG.g.position) < ZR)) zknop(); else if (mode === 'look' && !brushing) { aim(e); const p = ray.ray.intersectPlane(floor, new T.Vector3()); if (p && isIn(p.x, p.z, .02)) { if (sick()) say('Fox heeft even geen zin'); else { goTo(p.x, p.z); ring.position.set(F.goal[0], .006, F.goal[1]); ringT = 1; } } }
  } mode = ''; pet = 0;
};
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('wheel', e => { e.preventDefault(); zoom = clamp(zoom * Math.exp(-e.deltaY * .001), .7, 2.2); }, { passive: false });
const KEYS = { ArrowLeft: 'l', a: 'l', ArrowRight: 'r', d: 'r', ArrowUp: 'u', w: 'u', ArrowDown: 'd', s: 'd' };
addEventListener('keydown', e => { if (e.target.closest?.('button')) return; const k = KEYS[e.key]; if (k) { keys[k] = 1; if (role === 'zorg') { if (k === 'l') torbit = clamp(torbit - .2, -1.15, 1.15); if (k === 'r') torbit = clamp(torbit + .2, -1.15, 1.15); } } if (e.key === ' ') { e.preventDefault(); if (!e.repeat) { if (role === 'fox') richtAan('k', 0, 0); else jump(); } } if (e.key === 'e' && !e.repeat) role === 'fox' ? pootAan('k', 0, 0) : paw(); });
addEventListener('keyup', e => { const k = KEYS[e.key]; if (k) keys[k] = 0; if (e.key === ' ' && F.buf?.id === 'k') F.buf.los = true; if (e.key === ' ' && F.richt?.id === 'k') richtUit(); if (e.key === 'e' && PK.id === 'k') pootUit(); }); addEventListener('blur', () => { for (const k in keys) keys[k] = 0; });
$('eten').onclick = () => { setBrush(false); feed(); }; $('borstel').onclick = () => setBrush(!brushing); $('ball').onclick = () => { setBrush(false); sick() ? say('Fox heeft even geen zin') : chase(); }; $('slaap').onclick = () => { setBrush(false); sleep(); };
for (const [id, fn, lang] of [['zit', () => { F.wantSit = !F.wantSit; F.idle = 0; }, 'rol'], ['miauw', () => miauw(), 'kop']]) { const h = $(id), u = { id: null, k: 0 }, klaar_ = tik => { if (u.id === null) return; u.id = null; clearTimeout(u.k); if (F.str?.k === lang) streekUit(); else if (tik && !u.l) fn(); }; h.addEventListener('pointerdown', e => { e.preventDefault(); if (u.id !== null) return; u.id = e.pointerId; u.l = false; try { h.setPointerCapture(e.pointerId); } catch {} u.k = setTimeout(() => { if (u.id !== null) { u.l = streekAan(lang); if (!u.l && lang === 'kop') { u.l = true; mrrr(); joy = Math.max(joy, .6); } } }, 280); }); h.addEventListener('pointerup', e => { if (e.pointerId === u.id) klaar_(true); }); h.addEventListener('pointercancel', e => { if (e.pointerId === u.id) klaar_(false); }); addEventListener('blur', () => klaar_(false)); $(id).addEventListener('click', e => { if (e.detail === 0) fn(); }); }
{ const h = $('hop'); h.addEventListener('pointerdown', e => { e.preventDefault(); try { h.setPointerCapture(e.pointerId); } catch {} richtAan(e.pointerId, e.clientX, e.clientY); }); h.addEventListener('pointermove', e => { if (F.buf?.id === e.pointerId) { F.buf.x = e.clientX; F.buf.y = e.clientY; } if (F.richt?.id === e.pointerId) richtMee(e.clientX, e.clientY); }); h.addEventListener('pointerup', e => { if (F.buf?.id === e.pointerId) F.buf.los = true; if (F.richt?.id === e.pointerId) richtUit(); }); h.addEventListener('pointercancel', e => { if (F.buf?.id === e.pointerId) F.buf = null; if (F.richt?.id === e.pointerId) richtUit(false); }); h.addEventListener('click', e => { if (e.detail === 0) jump(); }); addEventListener('blur', () => richtUit(false)); }
const miauw = () => { if (!on) $('snd').click(); else meow(.9 + Math.random() * .4); joy = Math.max(joy, .3); F.miauw = 1; F.miauwT = .4; if (F.dut > 2.5) F.wantSit = false; }; { const h = $('poot'); h.addEventListener('pointerdown', e => { e.preventDefault(); if (PK.id !== null) return; try { h.setPointerCapture(e.pointerId); } catch {} pootAan(e.pointerId, e.clientX, e.clientY); }); h.addEventListener('pointermove', e => { if (e.pointerId === PK.id) pootMee(e.clientX, e.clientY); }); for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) h.addEventListener(n, e => { if (e.pointerId === PK.id) pootUit(); }); h.addEventListener('click', e => { if (e.detail === 0) paw(); }); } addEventListener('blur', () => { F.houd = F.mep = false; PK.id = null; });
$('sterren').onclick = () => openKast(!kast); $('dicht').onclick = () => openKast(false); $('lamp').onclick = () => zetLamp(!LAMP.aan);
$('rz').onclick = () => setRole('zorg'); $('rf').onclick = () => setRole('fox'); $('weer').onclick = $('bonus').onclick = () => { $('klaar').hidden = true; bonus(); }; $('mkop').onclick = () => klap($('mis').classList.contains('dicht')); $('vrij').onclick = () => { $('klaar').hidden = true; };

// ---------- geluid
let gain = null, on = false, ac = null;
const klingel = () => { if (!on || !ac) return; const t = ac.currentTime, o = ac.createOscillator(), g = ac.createGain(); o.type = 'sine'; o.frequency.value = 3100 + Math.random() * 500; g.gain.setValueAtTime(.03, t); g.gain.exponentialRampToValueAtTime(.0005, t + .16); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .18); };
// zachte ruisjes: pootstapjes, plofjes, krabben en glijden, allemaal uit een stukje ruis
let RB = null; const ruis = (v, soort, freq, duur, q = .7, eind = 0, na = 0) => { if (!on || !ac || v < .002) return; if (!RB) { RB = ac.createBuffer(1, ac.sampleRate, ac.sampleRate); const d = RB.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const t = ac.currentTime + na, n = ac.createBufferSource(), f = ac.createBiquadFilter(), g = ac.createGain(); n.buffer = RB; f.type = soort; f.Q.value = q; f.frequency.setValueAtTime(freq, t); if (eind) f.frequency.exponentialRampToValueAtTime(eind, t + duur); g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(v, t + Math.min(.012, duur * .2)); g.gain.exponentialRampToValueAtTime(.0002, t + duur); n.connect(f).connect(g).connect(ac.destination); n.start(t, Math.random() * .7, duur + .02); };
const ondergrond = () => F.y < .03 ? (Math.abs(F.x - VK.x) < VK.w / 2 && Math.abs(F.z - VK.z) < VK.d / 2 ? 'kleed' : 'hout') : F.z < -1.4 && F.z > -2.55 && Math.abs(F.x) < 1.98 || F.y < .2 ? 'zacht' : 'tafel';
const stapje = k => { const o = ondergrond(); if (o === 'hout' || o === 'tafel') { ruis(.020 + .055 * k, 'bandpass', (o === 'tafel' ? 900 : 700) + Math.random() * 250, .055, 1.1); if (k > .25) ruis(.012 + .016 * k, 'highpass', 4200, .018); } else ruis(.018 + .045 * k, 'lowpass', 340 + Math.random() * 80, .075); };
const plof = v => { const k = clamp(v / 3.4, 0, 1), o = ondergrond(), h = o === 'hout' || o === 'tafel'; if (k < .12) return; ruis(.10 + .34 * k, 'lowpass', h ? 420 : 230, .13 + .08 * k, .8, 90); if (h) ruis(.05 * k, 'bandpass', 1500, .04, 1); };
const kras = (hard = 1) => { ruis(.085 * hard, 'bandpass', 2100 + Math.random() * 700, .13, 1.6, 1300); ruis(.05 * hard, 'highpass', 3800, .10); };
const mrrr = () => { if (!on || !ac) return; const t = ac.currentTime, o = ac.createOscillator(), l = ac.createOscillator(), lg = ac.createGain(), g = ac.createGain(), f = ac.createBiquadFilter(); o.type = 'sawtooth'; o.frequency.setValueAtTime(330, t); o.frequency.linearRampToValueAtTime(520, t + .32); l.frequency.value = 27; lg.gain.value = .06; f.type = 'bandpass'; f.frequency.value = 1000; f.Q.value = 1.5; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.10, t + .06); g.gain.linearRampToValueAtTime(0, t + .38); l.connect(lg).connect(g.gain); o.connect(f).connect(g).connect(ac.destination); o.start(t); l.start(t); o.stop(t + .4); l.stop(t + .4); };
// ---------- stofwolkjes: een wolk van puntjes, een tekenopdracht
const STN = 48, stofG = new T.BufferGeometry(), stofP = new Float32Array(STN * 3).fill(-9), stofC = new Float32Array(STN * 4), stofL = Array.from({ length: STN }, () => ({ t: 0, d: 1, vx: 0, vy: 0, vz: 0, a: 0 })); let stofI = 0;
stofG.setAttribute('position', new T.BufferAttribute(stofP, 3)); stofG.setAttribute('color', new T.BufferAttribute(stofC, 4));
const stofM = new T.Points(stofG, new T.PointsMaterial({ size: .075, map: tex(64, 64, g => { const q = g.createRadialGradient(32, 32, 1, 32, 32, 31); q.addColorStop(0, 'rgba(255,255,255,.75)'); q.addColorStop(.5, 'rgba(255,255,255,.28)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = q; g.fillRect(0, 0, 64, 64); }), vertexColors: true, transparent: true, depthWrite: false })); stofM.frustumCulled = false; stofM.visible = false; scene.add(stofM);
const stof = (x, y, z, n, v = .25, a = .3) => { if (calm) return; for (let i = 0; i < n; i++) { const k = stofI = (stofI + 1) % STN, l = stofL[k], h = Math.random() * 6.283, w = v * (.5 + Math.random() * .7); l.t = l.d = .35 + Math.random() * .3; l.vx = Math.sin(h) * w; l.vz = Math.cos(h) * w; l.vy = .06 + Math.random() * .12; l.a = a * (.7 + Math.random() * .5); stofP[k * 3] = x + Math.sin(h) * .03; stofP[k * 3 + 1] = y + .015 + Math.random() * .02; stofP[k * 3 + 2] = z + Math.cos(h) * .03; stofC[k * 4] = .84; stofC[k * 4 + 1] = .77; stofC[k * 4 + 2] = .67; } };
function stofStap(dt) { let leeft = false; for (let k = 0; k < STN; k++) { const l = stofL[k]; if (l.t <= 0) { stofC[k * 4 + 3] = 0; continue; } leeft = true; l.t -= dt; const r_ = Math.exp(-dt * 4); l.vx *= r_; l.vz *= r_; l.vy *= r_; stofP[k * 3] += l.vx * dt; stofP[k * 3 + 1] += l.vy * dt; stofP[k * 3 + 2] += l.vz * dt; const u = clamp(l.t / l.d, 0, 1); stofC[k * 4 + 3] = l.a * u * Math.min(1, (1 - u) * 6 + .2); } stofM.visible = leeft; if (leeft) { stofG.attributes.position.needsUpdate = true; stofG.attributes.color.needsUpdate = true; } }
// elke poot die neerkomt hoor je, en bij hard rennen en glijden stuift het even
function gevoel(dt) {
  stofStap(dt); if (role !== 'fox' || AL.s === 3) return; const s = Math.sin(F.h), c = Math.cos(F.h), run = F.v > .75;
  if (F.on && F.v > .05 && !F.klim) { const n = run ? 2 : 4, k = Math.floor(F.ph * n); if (k !== F.stapK) { F.stapK = k; stapje(clamp((F.v - .12) / 1.1, 0, 1) * (F.loer > .4 || F.sluip > .5 ? .25 : 1)); if (F.kolder > 0 && F.y < .03 && run) stof(F.x - s * .10, F.y, F.z - c * .10, 2, .18, .30); } }
  const gl = Math.max(Math.abs(F.glij || 0), F.slip || 0) * (Math.hypot(F.gx || 0, F.gz || 0) > .25 ? 1 : 0); F.gleed = Math.max(0, (F.gleed || 0) - dt); if (F.on && gl > .34 && F.gleed <= 0) { F.gleed = .16; ruis(.03 + .05 * gl, 'bandpass', 1300, .16, .9, 700); stof(F.x - s * .06, F.y, F.z - c * .06, 3, .16, .28); }
}
const rinkel = () => { if (!on || !ac) return; for (let i = 0; i < 6; i++) { const t = ac.currentTime + i * .035 + Math.random() * .03, o = ac.createOscillator(), g = ac.createGain(); o.type = 'triangle'; o.frequency.value = 1900 + Math.random() * 2600; g.gain.setValueAtTime(.09, t); g.gain.exponentialRampToValueAtTime(.0008, t + .22); o.connect(g).connect(ac.destination); o.start(t); o.stop(t + .25); } };
const bump = v => { if (!on || !ac) return; const n = ac.createBufferSource(), len = ac.sampleRate * .16 | 0, b = ac.createBuffer(1, len, ac.sampleRate), d = b.getChannelData(0); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / len * 7) * v; n.buffer = b; const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 1100; n.connect(f).connect(ac.destination); n.start(); };
const meow = (p = 1) => { if (!on || !ac) return; const t = ac.currentTime, o = ac.createOscillator(), f = ac.createBiquadFilter(), g = ac.createGain(); o.type = 'sawtooth'; o.frequency.setValueAtTime(560 * p, t); o.frequency.linearRampToValueAtTime(820 * p, t + .14); o.frequency.linearRampToValueAtTime(520 * p, t + .5); f.type = 'bandpass'; f.Q.value = 3; f.frequency.setValueAtTime(900, t); f.frequency.linearRampToValueAtTime(2100, t + .16); f.frequency.linearRampToValueAtTime(800, t + .5); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.22, t + .07); g.gain.linearRampToValueAtTime(0, t + .52); o.connect(f).connect(g).connect(ac.destination); o.start(t); o.stop(t + .55); };
$('snd').onclick = () => {
  on = !on; $('snd').setAttribute('aria-pressed', on); try { localStorage.setItem('fox-geluid', on ? '1' : '0'); } catch {} $('snd').textContent = on ? 'Geluid uit' : 'Geluid aan';
  if (!ac) { try {
    ac = new AudioContext(); const len = ac.sampleRate * 2, b = ac.createBuffer(1, len, ac.sampleRate), d = b.getChannelData(0); let q = 0;
    for (let i = 0; i < len; i++) { q = q * .94 + (Math.random() * 2 - 1) * .06; const t = i / ac.sampleRate; d[i] = q * Math.pow(.5 + .5 * Math.sin(t * 2 * Math.PI * 25), 3) * (.65 + .35 * Math.sin(t * Math.PI)) * 6; }
    const s = ac.createBufferSource(); s.buffer = b; s.loop = true; const f = ac.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; gain = ac.createGain(); gain.gain.value = 0; s.connect(f).connect(gain).connect(ac.destination); s.start();
  } catch { ac = null; } } else ac.resume(); if (on) meow();
};

{ let aan = false; try { aan = localStorage.getItem('fox-geluid') === '1'; } catch {} if (aan) { const f = e => { removeEventListener('pointerup', f); if (!on && !e.target.closest?.('#snd')) $('snd').onclick(); }; addEventListener('pointerup', f); } }      // geluid stond de vorige keer aan

// ---------- beeldlus, met vacht die zich aanpast aan het toestel
let W = 0, H = 0, dpr = Math.min(devicePixelRatio || 1, 2);
const size = () => { W = innerWidth; H = innerHeight; R.setPixelRatio(dpr); R.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); }; addEventListener('resize', size); size();
const V0 = 3.5, GR = 9; let cross = false;
let kwal = 0, vast_ = false, vorigF = 0, hy = 0, hp = 0, lid = 0, nextBlink = 2, blink = 0, prev = 0, acc = 0, cnt = 0, skip = 20;
const V = (a = [0,0,0]) => new T.Vector3(...a), qt = (x = 0, y = 0, z = 0) => new T.Quaternion().setFromEuler(new T.Euler(x, y, z, 'ZXY'));
const ONE = V([1,1,1]), tmpM = new T.Matrix4(), lerp = (a, b, t) => a + (b - a) * t, sm = t => t * t * (3 - 2 * t), camT = V([0, .45, 0]);
const JR = Object.fromEntries(Object.entries(D.joints).map(([k, v]) => [k, V(v)]));
const LR = Object.fromEntries(Object.entries(D.legs).map(([k, v]) => [k, v.map(p => V(p))])), TR = D.tailJ.map(p => V(p));
const setB = (i, joint, q, rest) => { BM[i].compose(joint, q, ONE).multiply(tmpM.makeTranslation(-rest.x, -rest.y, -rest.z)); };
const aimQ = (a, b, p, q) => new T.Quaternion().setFromUnitVectors(b.clone().sub(a).normalize(), q.clone().sub(p).normalize());
function ik(a, t, l1, l2, bend) {       // twee botten: waar komt de knie of elleboog?
  const d = t.clone().sub(a); let n = d.length(); const max = (l1 + l2) * .995; if (n > max) { d.multiplyScalar(max / n); n = max; } n = Math.max(n, Math.abs(l1 - l2) + .01); d.normalize();
  const x = (l1*l1 - l2*l2 + n*n) / (2*n), h = Math.sqrt(Math.max(0, l1*l1 - x*x)), b = bend.clone().addScaledVector(d, -bend.dot(d)).normalize();
  return [a.clone().addScaledVector(d, x).addScaledVector(b, h), a.clone().addScaledVector(d, n)];
}
const LIJF = { q: 0, qv: 0, n: 0, nv: 0, lucht: 0, luchtA: 0, u: 0, hurk: 0, leun: 0, duw: 0, v: 0, tijd: 0 }, ST = Array.from({ length: 5 }, () => ({ y: 0, yv: 0, p: 0, pv: 0 }));   // veren voor lijf en staart
const drie = (a, b, c, u) => u < .5 ? lerp(a, b, sm(u * 2)) : lerp(b, c, sm(u * 2 - 1));
function lijf(dt, tr) {
  const L = LIJF, e = (a, b, k) => a + (b - a) * (1 - Math.exp(-k * dt)), klem = F.jump >= 0 || !!F.richt?.a;
  for (let i = 0; i < 3; i++) { const d = dt / 3; L.qv += (-260 * L.q - 21 * L.qv) * d; L.q = clamp(L.q + L.qv * d, -.03, .15); L.nv += (-190 * L.n - 17 * L.nv) * d; L.n = clamp(L.n + L.nv * d, -.25, .42); }
  L.tijd = klem ? L.tijd + dt : 0; L.hurk = e(L.hurk, klem ? 1 : 0, klem ? 16 : 24); L.lucht = e(L.lucht, F.on ? 0 : 1, F.on ? 30 : 20); L.luchtA = e(L.luchtA, F.on ? 0 : 1, F.on ? 11 : 24);
  const h = F.y - ground(), dal = !F.on && F.vy < 0 && h < -F.vy * .20 + .04, doel = F.on ? L.u : F.vy > 0 ? .5 * clamp((V0 - F.vy) / V0, 0, 1) : dal ? 1 : .5 + clamp(-F.vy / V0, 0, 1) * .15; L.u = F.on ? L.u : e(L.u, doel, F.vy > 0 ? 30 : 16);
  L.leun = e(L.leun, clamp(tr * F.v * .19 + (F.glij || 0) * .25, -.30, .30), 9); L.duw = e(L.duw, clamp((F.v - L.v) / Math.max(dt, .004) * .05, -.16, .16), 7); L.v = F.v;
}
const landen = v => { if (role === 'fox') { plof(v); if (v > 1.5 && F.y < 1.3) stof(F.x, Math.max(0, ground()), F.z, Math.round(3 + v * 1.6), .30, .26); } const k = clamp(v / 3.5, .15, 1.15); LIJF.qv += k * 2.7; LIJF.nv += k * 4.2; };
function pose(now, dt) {
  const l = sm(F.lie), ea = sm(F.eat), s = Math.max(sm(F.sit), l), vs = F.v / KS, run = clamp((vs - 1.1) / .7, 0, 1), gal = clamp((vs - 2.75) / .8, 0, 1), go = clamp(vs / .25, 0, 1) * (1 - s);      // stap, dan draf (schuin tegenover elkaar), dan galop (vier tellen)
  const freq = Math.min(4.7, 1.35 + vs * .9), duty = lerp(lerp(.62, .48, run), .36, gal), A = vs * duty / (2 * freq); F.ph = (F.ph + dt * freq * (F.v > .02)) % 1;
  const L = LIJF, lu = L.lucht, la = L.luchtA, u = L.u, hk = L.hurk, hoog = F.on && F.y > .1 ? 1 : 0, S_ = Math.sin(F.ph * 2 * Math.PI), galop = Math.cos(F.ph * 2 * Math.PI) * gal * go;
  const wieb = (F.jump >= 0 || F.richt?.a) && F.v < .2 ? clamp((L.tijd - .10) * 9, 0, 1) : 0, wt = F.richt || F.raak ? Math.sin(L.tijd * 5.5) * wieb * .07 : Math.sin(L.tijd * 19) * wieb * .55, rust = (1 - go) * (1 - lu) * (1 - hk), bal = (F.bal || 0) * (1 - s), kr = Math.max(F.kruip, (F.sluip || 0) * .42, (F.loer || 0) * .85, bal * .18, (F.glijA || 0) * .5) * (1 - s);
  const br = Math.sin(now * 2.1), bob = lerp(Math.sin(F.ph * 4 * Math.PI) * .010, Math.sin(F.ph * 2 * Math.PI - .6) * .020, gal) * go, roll = S_ * .035 * go * (1 - run * .6) + L.leun + (F.wieg || 0) * bal;
  const bt = F.bat > 0 ? 1 - F.bat : .7, batT = Math.max(F.bat > 0 ? Math.sin(bt * Math.PI) : 0, F.druk > .02 && role === 'fox' ? F.druk * .9 : 0), veegT = F.bat > 0 ? lerp(-1, 1, sm(clamp((bt - .28) / .34, 0, 1))) * batT : 0;      // optillen, uithalen, terug
  const airP = drie(-.62, -.06, .40, u) * lu, rek = Math.sin(clamp(u * 1.15, 0, 1) * Math.PI) * lu;      // rek: lang uitgestrekt op het hoogste punt
  // bekken en borst: kont omhoog en wiebelen voor de sprong, rug bol en hol in galop, inveren bij het landen
  const P = V([S_ * .010 * go + wt * .034 + Math.sin(now * .55) * .008 * rust, lerp(.30, .20, s) - galop * .012 - hk * .015, lerp(.42, .165, s) + bob - hk * .105 - L.q * .75 - ea * .02 - kr * .13]);
  const pa = lerp(lerp(0, -.66, s), .02, l) + airP * .85 + hk * .10 - L.n * .25 + ea * .20 - galop * .24 - L.duw, Qp = qt(pa, roll + wt * .05, -F.bend * .25 + wt * .15 + S_ * .06 * go);
  const kb = (F.schA || 0) * (1 - s), rolP = F.rolA || 0, kopZ = F.kopA || 0, trek = Math.sin(now * 10.5); if (kb > .01) { P.y = lerp(P.y, .17, kb); P.z = lerp(P.z, .35, kb); Qp.slerp(qt(-.72, trek * .05, 0), kb); } if (rolP > .01) { P.z = lerp(P.z, .30, rolP); P.x += Math.sin(now * 3.4) * .02 * rolP; }
  const rk = (F.rekA || 0) * (1 - s), wa = (F.wasA || 0) * sm(clamp(s * 1.4 - .4, 0, 1)); if (rk > .01) { P.y += .03 * rk; P.z -= .015 * rk; Qp.multiply(qt(.46 * rk)); }
  const lang = 1 + rek * .10 - galop * .055 - hk * .05 - L.q * .25;
  const C = JR.chest.clone().sub(JR.pel).multiplyScalar(lang).applyQuaternion(Qp).add(P), ca = lerp(lerp(0, -.86, s), -.04, l) + ea * .34 + airP + hk * .06 + L.n * .55 + galop * .17 - L.duw * .7, Qc = qt(ca, -roll * .5 + L.leun * 1.3, F.bend * .35 - wt * .05 - S_ * .05 * go);
  if (kb > .01) Qc.slerp(qt(-.98, -trek * .07, trek * .05), kb); if (rolP > .01) Qc.multiply(qt(0, Math.sin(now * 3.4) * .30 * rolP, Math.sin(now * 2.6) * .22 * rolP)); if (Math.abs(kopZ) > .01) Qc.multiply(qt(0, kopZ * .16, -kopZ * .05));
  if (rk > .01) Qc.multiply(qt(.20 * rk)); C.x -= F.poot * .022 * batT; C.z += .018 * batT + br * .003 * (1 - go) - hk * .028 - L.n * .07 - kr * .055;
  setB(0, P, Qp, JR.pel); setB(1, C, Qc, JR.chest);
  // nek en hoofd blijven rustig
  const N = JR.neck.clone().sub(JR.chest).applyQuaternion(Qc).add(C), Qn = qt(lerp(run * .18, .12, s) + airP * .3 - hk * .10 + hp * .4 + ea * 1.05 + l * .86 + kr * .62, 0, F.bend * .5 + hy * .5);
  const H = JR.head.clone().sub(JR.neck).applyQuaternion(Qn).add(N), Qh = qt(hp + kr * .10 - hk * .10 * wieb + airP * .15 + ea * (.95 + .05 * Math.sin(now * 9)) + l * .22, .12 * Math.sin(now * .9) * joy + hy * .08 + F.poot * .10 * batT, F.bend * .6 + hy - F.poot * veegT * .16);
  if (Math.abs(kopZ) > .01) { const w = .75 + .25 * Math.sin(now * 4.2); Qh.multiply(qt(-.10 * Math.abs(kopZ) * w, kopZ * .55 * w, -kopZ * .22 * w)); } if (kb > .01) Qh.multiply(qt(.62 * kb)); if (rolP > .01) Qh.multiply(qt(-.25 * rolP, Math.sin(now * 3.4 - .6) * .25 * rolP, Math.sin(now * 2.6) * .3 * rolP));
  setB(2, N, Qn, JR.neck); setB(3, H, Qh, JR.head);
  // poten
  const off = (o) => { const t = (F.ph + o) % 1; if (t < duty) return [-A + 2 * A * t / duty, 0]; const k = (t - duty) / (1 - duty); return [A - 2 * A * sm(k), Math.sin(Math.PI * k)]; };
  const O = { HL: 0, FL: lerp(.25, .5, run), HR: lerp(.5, .24, gal), FR: lerp(lerp(.75, 1, run), .74, gal) }; let bi = 4;
  for (const n of ['FL', 'FR']) {
    const R = LR[n], sd = Math.sign(R[0].x), a = R[0].clone().sub(JR.chest).applyQuaternion(Qc).add(C), [oy, oz] = off(O[n]), t = R[2].clone();
    t.y += oy - run * .02 - (F.glijA || 0) * .09 * (1 - go * .6); t.z += oz * (.045 + .035 * run) * go; t.y = lerp(t.y, a.y - .02, s); t.x *= lerp(1, .8, s) * lerp(1, .45, bal); if (l) t.lerp(V([sd * .085, a.y - .20, .05]), l); if (ea) t.y -= .05 * ea;
    if (hk) t.y -= .03 * hk; if (lu > .01) t.lerp(V([t.x * .85, a.y - drie(.10, .30, .15, u), a.z - drie(.17, .13, .33, u)]), lu);
    let curl = oz * .8 * go - l * .1 + drie(1.0, .35, -.15, u) * lu; if (batT && (sd === F.poot || F.pak)) { t.z += .24 * batT; t.y -= .19 * batT; t.x -= sd * veegT * .13 - sd * .03 * batT; curl = lerp(.9, -.5, sm(clamp((bt - .2) / .4, 0, 1))) * batT; }
    if (rk > .01) { t.y -= .15 * rk; curl -= .25 * rk; } if (wa > .01 && sd === F.poot) { const v = NG.veeg || 0; t.lerp(V([sd * lerp(.012, .080, v), -lerp(.178, .125, v), lerp(-.038, .035 + .045 * Math.sin(now * 6.3), v)]).applyQuaternion(Qh).add(H), wa); curl = lerp(curl, lerp(1.0, .5, v), wa); }
    if (kb > .01) { const q = Math.sin(now * 10.5 + (sd > 0 ? 0 : Math.PI)); t.lerp(V([sd * .055, a.y - .19 - .02 * q, a.z + .11 + .075 * q]), kb); curl = lerp(curl, -.7 - .3 * q, kb); } if (rolP > .01) { const q = Math.sin(now * 6 + sd * 1.3); t.lerp(V([sd * (.08 + .02 * q), a.y - .10 - .03 * q, a.z - .17]), rolP); curl = lerp(curl, 1.1 + .3 * q, rolP); }
    const [e, w] = ik(a, t, R[0].distanceTo(R[1]), R[1].distanceTo(R[2]), V([sd * .15, 1, .1]));
    setB(bi++, a, aimQ(R[0], R[1], a, e), R[0]); setB(bi++, e, aimQ(R[1], R[2], e, w), R[1]); setB(bi++, w, qt(curl), R[2]);
  }
  for (const n of ['HL', 'HR']) {
    const R = LR[n], sd = Math.sign(R[0].x), a = R[0].clone().sub(JR.pel).applyQuaternion(Qp).add(P), [oy, oz] = off(O[n]), t = R[2].clone();
    t.y += oy; t.z += oz * (.05 + .035 * run) * go; t.x *= lerp(1, .45, bal); t.lerp(V([sd * .150, P.y + .035, .052]), s);
    if (wieb) t.z += Math.max(0, wt * sd) * .014; if (la > .01) t.lerp(V([t.x * .9, a.y + drie(.24, .27, -.10, u), a.z - drie(.27, .13, .20, u)]), la);
    if (rolP > .01) { const q = Math.sin(now * 5.2 - sd * 1.6); t.lerp(V([sd * (.10 + .02 * q), a.y + .03 + .04 * q, a.z - .19]), rolP); }
    const [k, w] = ik(a, t, R[0].distanceTo(R[1]), R[1].distanceTo(R[2]), V([sd * lerp(.15, .55, s), -1, lerp(0, .5, s)]));
    const mt = oz * .55 * go + drie(.9, 1.1, -.25, u) * la, rest = R[3].clone().sub(R[2]), dir = rest.clone().normalize().applyQuaternion(qt(mt)).lerp(V([sd * .12, -1, -.05]).normalize(), s).normalize();
    const f = w.clone().addScaledVector(dir, rest.length());
    setB(bi++, a, aimQ(R[0], R[1], a, k), R[0]); setB(bi++, k, aimQ(R[1], R[2], k, w), R[1]); setB(bi++, w, aimQ(R[2], R[3], w, f), R[2]); setB(bi++, f, qt(mt * .8, 0, sd * .15 * s), R[3]);
  }
  // staart
  let j = TR[0].clone().sub(JR.pel).applyQuaternion(Qp).add(P); const wild = F.chase || cross || F.kolder > 0, wag = wild ? .30 : l > .5 ? .04 : wieb && !F.richt ? .22 : .16, up = go * .25 * (1 - kr) + hoog * .16 - hk * .30 - kr * .30, draai = (F.h - (pose.h ?? F.h)) / Math.max(dt, .004); pose.h = F.h; const zwaai = clamp(Math.atan2(Math.sin(draai * dt), Math.cos(draai * dt)) / Math.max(dt, .004), -7, 7) - (F.wieg || 0) * 38 * bal + (F.loer || 0) * 1.6 * Math.sin(now * 7);
  for (let i = 0; i < 5; i++) {
    const w = Math.sin(now * (wild || wieb && !F.richt ? 3.4 : 1.6) - i * .75) * wag * (.35 + i * .3) + hoog * go * Math.sin(now * 4.2 - i * .5) * .10 * (1 + i * .4) - wt * .10 * i;
    const ty = w - F.bend * .5 - s * (.25 + i * .30) - l * .18 - L.leun * (.5 + i * .35) + (role === 'fox' ? .10 + i * .07 : 0) * (1 - s) * (1 - kr), tp = lerp(up * (1 - i * .1), [-.10, -.28, -.62, -.95, -1.15][i], s) - airP * .35 + (F.on ? 0 : clamp(-F.vy * .10, -.35, .40)) * (.6 + i * .15) - galop * .10 * (1 - i * .4) + L.q * 1.6 - F.tilt * .28;
    const t = ST[i], K = 210 - i * 32, dm = 17 - i * 1.7; for (let n = 0; n < 3; n++) { const d = dt / 3; t.yv += ((ty - t.y) * K - t.yv * dm - zwaai * (5 + i * 4)) * d; t.y += t.yv * d; t.pv += ((tp - t.p) * K - t.pv * dm) * d; t.p += t.pv * d; } t.y = clamp(t.y, -2.4, 1.6);
    const q = qt(t.p, 0, t.y); setB(18 + i, j, q, TR[i]); j = TR[i + 1].clone().sub(TR[i]).applyQuaternion(q).add(j);
  }
}

// ---------- lopen, botsen, springen
const inside = (b, x, z, m) => b[6] ? (x - (b[0] + b[1]) / 2) ** 2 + (z - (b[2] + b[3]) / 2) ** 2 < (b[6] + m) ** 2 : x > b[0] - m && x < b[1] + m && z > b[2] - m && z < b[3] + m;
const HOOG = .24, LAAG = .165, eronder = b => b[5] && F.y + LAAG < b[5];
const dak = (x, z) => { let h = 9; for (const b of SOLID) if (b[5] && b[5] > F.y + .02 && inside(b, x, z, .02)) h = Math.min(h, b[5] - F.y); return h; };      // hoeveel ruimte is er boven Fox?
const stap = b => b === ZB || role === 'zorg' ? .09 : .14, dwars = b => b[4] > F.y + stap(b) && !eronder(b);      // een kat stapt zo over een randje heen
const free = (x, z) => isIn(x, z, .08) && !SOLID.some(b => dwars(b) && ((inside(b, x, z, 0) && !inside(b, F.x, F.z, 0)) || (inside(b, x, z, .05) && !inside(b, F.x, F.z, .05))));
const heuvel = (x, z) => { if (role === 'zorg') return 0; if (F.y < .3) { const a = Math.max(Math.abs(x - KUSSEN.x) - .20, Math.abs(z - KUSSEN.z) - .18); if (a < .13) return a < 0 ? .05 : .05 + .095 * Math.sin(Math.min(1, a / .06) * 1.57); const m = Math.hypot(x - MAND.x, z - MAND.z); if (m < .33) return m < .22 ? .045 : .045 + (m - .22) * 1.3; } else if (F.y > .45 && F.y < .66 && Math.abs(x - REST.x) < .60 && z > -2.12 && z < -1.46) return .505 + .04 * clamp((Math.hypot(x - REST.x, z - REST.z) - .22) / .12, 0, 1); return 0; };
// neus en achterwerk botsen ook: een kat is buigzaam, dus zijn lijf schuift vanzelf opzij
function lijfBots(dt) {
  const s = Math.sin(F.h), c = Math.cos(F.h); let fx = 0, fz = 0;
  for (const [d, m] of [[.165, .028], [-.09, .035]]) for (let k = 0; k < 2; k++) { const x = F.x + s * d, z = F.z + c * d; let px = 0, pz = 0;
    if (!(x < XK + .3 && z < -2.5)) { const lo = (x > XK + m ? Z0 : ZK) + m; if (x > X1 - m) px = X1 - m - x; else if (x < X0 + m) px = X0 + m - x; if (z > Z1 - m) pz = Z1 - m - z; else if (z < lo && lo - z < .3) pz = lo - z; }
    for (const b of SOLID) { if (b === ZB || !dwars(b) || !inside(b, x, z, m) || inside(b, F.x, F.z, 0)) continue; if (b[6]) { const ax = x - (b[0] + b[1]) / 2, az = z - (b[2] + b[3]) / 2, l = Math.hypot(ax, az) || 1, q = b[6] + m - l; px += ax / l * q; pz += az / l * q; } else { const u = [[b[0] - m - x, 0], [b[1] + m - x, 0], [0, b[2] - m - z], [0, b[3] + m - z]].reduce((a, e) => Math.abs(e[0] + e[1]) < Math.abs(a[0] + a[1]) ? e : a); px += u[0]; pz += u[1]; } }
    const l = Math.hypot(px, pz); if (l < 1e-4) break; const mx = Math.max(.012, F.v * dt * 1.3), q = Math.min(1, mx / l); px *= q; pz *= q; const vrij = F.y > .1 ? veiligStap : free; if (vrij(F.x + px, F.z)) { F.x += px; fx += px; } if (vrij(F.x, F.z + pz)) { F.z += pz; fz += pz; } }
  const terug_ = -(fx * s + fz * c) / dt; if (terug_ > 0) F.v = Math.max(0, F.v - terug_ * .8);
}
const ground = () => SOLID.reduce((g, b) => b[4] <= F.y + stap(b) && inside(b, F.x, F.z, .02) ? Math.max(g, b[4]) : g, heuvel(F.x, F.z));
// Fox zoekt zijn weg om de meubels heen (A* op een raster)
const CEL = .15, NX = Math.ceil((X1 - X0) / CEL), NZ = Math.ceil((Z1 - Z0) / CEL), cx = i => X0 + (i + .5) * CEL, cz = j => Z0 + (j + .5) * CEL;
const walk = (x, z, y = F.y) => isIn(x, z, .13) && !SOLID.some(b => b[4] > y + .09 && inside(b, x, z, .10));
function near(x, z) { if (walk(x, z)) return [x, z]; let best = [F.x, F.z], bd = 1e9; for (let i = 0; i < NX; i++) for (let j = 0; j < NZ; j++) { const d = (cx(i) - x) ** 2 + (cz(j) - z) ** 2; if (d < bd && walk(cx(i), cz(j), 0)) { bd = d; best = [cx(i), cz(j)]; } } return best; }
const zicht = (ax, az, bx, bz) => { const n = Math.ceil(Math.hypot(bx - ax, bz - az) / .07); for (let i = 1; i < n; i++) if (!walk(ax + (bx - ax) * i / n, az + (bz - az) * i / n)) return false; return true; };
let wayT = 0, wayP = null, wayK = '';
function way(tx, tz, dt) {
  const key = tx.toFixed(1) + tz.toFixed(1); wayT -= dt; if (wayP && wayT > 0 && wayK === key) return wayP; wayT = .25; wayK = key; if (zicht(F.x, F.z, tx, tz)) return wayP = [tx, tz];
  const id = (x, z) => clamp(Math.floor((x - X0) / CEL), 0, NX - 1) + NX * clamp(Math.floor((z - Z0) / CEL), 0, NZ - 1), s = id(F.x, F.z), g = id(tx, tz), gi = g % NX, gj = g / NX | 0, D_ = new Float32Array(NX * NZ).fill(1e9), P_ = new Int32Array(NX * NZ).fill(-1), dicht = new Uint8Array(NX * NZ), open = [s]; D_[s] = 0; let eind = s, eh = 1e9;
  while (open.length) { let bi = 0, bf = 1e9; for (let k = 0; k < open.length; k++) { const n = open[k], f = D_[n] + Math.hypot(n % NX - gi, (n / NX | 0) - gj); if (f < bf) { bf = f; bi = k; } } const n = open.splice(bi, 1)[0]; if (dicht[n]) continue; dicht[n] = 1; const i = n % NX, j = n / NX | 0, h = Math.hypot(i - gi, j - gj); if (h < eh) { eh = h; eind = n; } if (n === g) break;
    for (let a = -1; a < 2; a++) for (let b = -1; b < 2; b++) { const u = i + a, v = j + b, m = u + NX * v; if ((!a && !b) || u < 0 || v < 0 || u >= NX || v >= NZ || dicht[m] || !walk(cx(u), cz(v))) continue; const d = D_[n] + Math.hypot(a, b); if (d < D_[m]) { D_[m] = d; P_[m] = n; open.push(m); } } }
  const pad = []; for (let n = eind; n !== s && n >= 0; n = P_[n]) pad.push([cx(n % NX), cz(n / NX | 0)]); for (const p of pad) if (zicht(F.x, F.z, p[0], p[1])) return wayP = p; return wayP = pad.at(-1) || [tx, tz];
}
// ---------- klimmen en optrekken
const PAAL = { x: 1.95, z: 1.72 }, rB = y => Math.max(.05, .53 * (1 - (Math.max(y, .22) - .22) / 1.95) * .82);
function grijp() {       // springt Fox ergens tegenaan waar zijn nageltjes in kunnen?
  const s = Math.sin(F.h), c = Math.cos(F.h), y = F.y + .1, om = (o, r) => { const dx = o.x - F.x, dz = o.z - F.z, d = Math.hypot(dx, dz) || 1; return d < r && (dx * s + dz * c) / d > .55; };
  if (om(TREE, rB(y) + .20) && F.y < 1.5) return 'boom'; if (om(PAAL, .27) && F.y < .5) return 'paal';
  if (s > .55 && F.y < 2.2) { if (F.x > 2.32 && F.x < 2.58 && F.z > GORD.z - .56 && F.z < GORD.z + .56) return 'los'; if (F.x > 2.62 && F.z > -2.3 && F.z < 1.8) return 'vast'; } return '';
}
function rand() {        // net niet hoog genoeg gesprongen: aan de rand hangen en optrekken
  const s = Math.sin(F.h), c = Math.cos(F.h), px = F.x + s * .25, pz = F.z + c * .25; if (!isIn(px, pz, .11)) return null; let best = null;
  for (const b of SOLID) { const dy = b[4] - F.y; if (b !== ZB && dy > .09 && dy < .42 && b[4] < 1.6 && inside(b, F.x + s * .17, F.z + c * .17, 0) && !inside(b, F.x, F.z, 0) && inside(b, px, pz, 0) && !SOLID.some(q => q[4] > b[4] + .09 && !(q[5] && b[4] + HOOG < q[5]) && inside(q, px, pz, .05)) && (!best || b[4] > best.T)) best = { T: b[4] }; }
  return best && { k: 'rand', t: 0, x0: F.x + s * .03, z0: F.z + c * .03, y0: F.y, T: best.T, px, pz };
}
// Fox landt altijd waar je naartoe kijkt: zoek een plek om op te springen en reken de boog precies uit
const NIET = [[2.34, 2.02], [-2.72, 2.32], [2.66, 1.50], [DOK.x, DOK.z - .265], [PAAL.x, PAAL.z]].map(([x, z]) => [x, z]), mikR = add(new T.RingGeometry(.037, .0425, 48), new T.MeshBasicMaterial({ color: '#ffb02e', transparent: true, opacity: .62, depthWrite: false, depthTest: false }), 0, 0, 0), mikV = new T.Vector3(); mikR.renderOrder = 5; mikR.visible = false;
const boog = (x, z, T_) => { const dy = T_ - F.y, d = Math.hypot(x - F.x, z - F.z), tm = d / 2.05, v0 = Math.sqrt(2 * GR * (Math.max(0, dy) + .10 + d * .07)), vy = (v0 + Math.sqrt(v0 * v0 - 2 * GR * dy)) / GR < tm ? dy / tm + GR * tm / 2 : v0, t = (vy + Math.sqrt(vy * vy - 2 * GR * dy)) / GR; return { x0: F.x, z0: F.z, y0: F.y, x, z, T: T_, vy, t, u: 0, v: d / t }; };
const boogVrij = b => { for (let i = 1; i < 14; i++) { const k = i / 14, t = k * b.t, x = lerp(b.x0, b.x, k), z = lerp(b.z0, b.z, k), y = b.y0 + b.vy * t - GR * t * t / 2; if (!isIn(x, z, b.m || .08)) return false; for (const q of SOLID) if (q !== ZB && !(F.klim && inside(q, b.x0, b.z0, .02)) && q[4] > y + .03 && (q[5] || 0) < y + .20 && inside(q, x, z, .02) && !(inside(q, b.x0, b.z0, .08) && q[4] <= b.y0 + .09)) return false; } return true; };
const krap = (q, x, z) => SOLID.some(b => b !== q && b !== ZB && b[4] > q[4] + .14 && (b[5] || 0) < q[4] + LAAG && inside(b, x, z, .045));
// Spring ingedrukt houden: met dezelfde duim opzij draaien en verder of dichterbij mikken, loslaten is springen
function richten(p) {
  let best = null, bs = 9; { const s = Math.sin(cy), c = Math.cos(cy), ax = F.x + s * p, az = F.z + c * p, q = F.klim ? null : prooi(cy, 1.4, .5); if (q && Math.hypot(q.x - ax, q.z - az) < .24) { const b = prooiBoog(q); if (b) return b; }
    for (const b of BALK) { if (b === F.balk) continue; const x = clamp(ax, b.lo, b.hi), z = b.c, dx = x - F.x, dz = z - F.z, d = Math.hypot(dx, dz), v = Math.abs(Math.atan2(dx * -c + dz * s, dx * s + dz * c)), T_ = b.tv ? 1.9 : Math.abs(x) > 1.5 ? 1.09 : 1.22, w0 = Math.abs(d - p) + v * .7 + .03, dy = T_ - F.y; if (v > .4 || d < .2 || d > 1.5 || dy > .97 || dy < -1.35 || w0 >= bs || !b.tv && F.klim?.k !== 'boom' && dy > .9) continue; const g = boog(x, z, T_); g.m = .03; if (boogVrij(g)) { best = g; bs = w0; } } }
  for (const da of [0, .09, -.09, .18, -.18, .28, -.28]) { const s = Math.sin(cy + da), c = Math.cos(cy + da);
    for (let d = .20; d < 1.30; d += .05) { const w0 = Math.abs(d - p) + Math.abs(da) * .7; if (w0 >= bs) continue; const x = F.x + s * d, z = F.z + c * d; if (!isIn(x, z, .11)) break; let q = null; for (const b of SOLID) if (b !== ZB && inside(b, x, z, 0) && (!q || b[4] > q[4])) q = b;
      if (!q) { if (d < .28 || SOLID.some(b => b !== ZB && inside(b, x, z, .07)) || F.y > 1.35) continue; if (w0 + .13 < bs) { const b = boog(x, z, 0); if (boogVrij(b)) { best = b; bs = w0 + .13; } } continue; }
      const T_ = q[4], dy = T_ - F.y, k = q[6] ? inside(q, x, z, -Math.min(.05, q[6] - .01)) : x > q[0] + Math.min(.05, (q[1] - q[0]) / 2 - .01) && x < q[1] - Math.min(.05, (q[1] - q[0]) / 2 - .01) && z > q[2] + Math.min(.05, (q[3] - q[2]) / 2 - .01) && z < q[3] - Math.min(.05, (q[3] - q[2]) / 2 - .01);
      if (!k || T_ > 1.6 || dy > .97 || dy < -1.35 || (q[1] - q[0]) * (q[3] - q[2]) < .02 || krap(q, x, z) || NIET.some(n => Math.abs((q[0] + q[1]) / 2 - n[0]) < .04 && Math.abs((q[2] + q[3]) / 2 - n[1]) < .04)) continue; const b = boog(x, z, T_); if (boogVrij(b)) { best = b; bs = w0; } } }
  return best;
}
// balanceren: over de rugleuning van de bank en boven op de tv
const BALK = [{ as: 'x', c: -2.395, lo: -1.50, hi: 1.54, y0: 1.05, y1: 1.26, r: [-1.61, 1.65, -2.52, -2.19] }, { as: 'x', c: 2.555, lo: -.38, hi: 1.48, y0: 1.86, y1: 1.94, r: [-.46, 1.56, 2.46, 2.63], tv: true }];
const balkHier = () => F.on && !F.klim && !F.vlucht && BALK.find(b => F.y > b.y0 && F.y < b.y1 && F.x > b.r[0] && F.x < b.r[1] && F.z > b.r[2] && F.z < b.r[3]) || null;
function hopAf(h) {      // netjes van de balk af springen, die kant op
  const s = Math.sin(h), c = Math.cos(h); for (const d of [.30, .38, .46, .55, .64]) { const x = F.x + s * d, z = F.z + c * d; if (!isIn(x, z, .11)) continue; let q = null; for (const b of SOLID) if (b !== ZB && inside(b, x, z, 0) && (!q || b[4] > q[4])) q = b; const T_ = q ? q[4] : 0; if (T_ > F.y - .12 || SOLID.some(b => b !== q && b[4] > T_ + .14 && (b[5] || 0) < T_ + LAAG && inside(b, x, z, .05))) continue;
    const b = boog(x, z, T_); b.m = .03; if (!boogVrij(b)) continue; F.vlucht = b; F.on = false; F.h = h; F.balk = null; F.jump = -1; LIJF.u = 0; return true; } return false;
}
// de prooi: het balletje, de muis, een dansend lichtje of de stofzuiger
function prooi(h, ver = 1.3, hoek = .9, alleen = null) {
  if (role !== 'fox' || AL.s === 3 || ZUIG.mee || kast) return null; let best = null, bs = 9;
  const k_ = (k, x, z, vx, vz, T_, extra) => { if (alleen && k !== alleen) return; const dx = x - F.x, dz = z - F.z, d = Math.hypot(dx, dz), a = Math.atan2(dx, dz), v = Math.abs(Math.atan2(Math.sin(a - h), Math.cos(a - h))); if (d > ver || d < .24 || v > hoek) return; const w = d + v * .6 + extra; if (w < bs) { bs = w; best = { k, x, z, vx, vz, T: T_, d, a }; } };
  if (F.y < 1.2) { if (ball.position.y < .2 && !F.pak) k_('bal', ball.position.x, ball.position.z, bv.x, bv.y, 0, 0); if (B.muis && MUIS.om <= 0) k_('muis', MUIS.x, MUIS.z, Math.sin(MUIS.h) * MUIS.v, Math.cos(MUIS.h) * MUIS.v, 0, -.1); for (const d of DANS) if (d.m.visible) k_('licht', d.m.position.x, d.m.position.z, 0, 0, 0, -.1); k_('zuig', ZUIG.x, ZUIG.z, 0, 0, ZH, .3); }
  return best;
}
function prooiBoog(q) { if (!q) return null; const t = .35, px = q.x + q.vx * t * .8, pz = q.z + q.vz * t * .8, a = Math.atan2(px - F.x, pz - F.z), k = q.k === 'zuig' ? 0 : .13, x = px - Math.sin(a) * k, z = pz - Math.cos(a) * k; if (!isIn(x, z, .11) || Math.hypot(x - F.x, z - F.z) < .10 || SOLID.some(b => b !== ZB && !eronder(b) && inside(b, x, z, .05))) return null; const b = boog(x, z, q.T); if (!boogVrij(b)) return null; b.prooi = q.k; return b; }
function vang(k) {
  joy = Math.max(joy, .5); if (k === 'bal') { const dx = ball.position.x - F.x, dz = ball.position.z - F.z; if (Math.hypot(dx, dz) < .42) { F.h = Math.atan2(dx, dz); F.pak = { t: .9 }; bump(.35); if ((F.gev = (F.gev || 0) + 1) < 5) say(['Hebbes!', 'Bovenop de bal!', 'Gevangen!'][F.gev % 3], 1.4); } }
  else if (k === 'muis') { F.h = Math.atan2(MUIS.x - F.x, MUIS.z - F.z); muisRaak(); }
}
function pakStap(dt, n) {      // even vasthouden onder beide pootjes, dan schiet hij weg
  const p = F.pak; if (!p) return; const s = Math.sin(F.h), c = Math.cos(F.h), b = ball.position, x = F.x + s * .185, z = F.z + c * .185; if (!F.on || F.klim || Math.hypot(b.x - F.x, b.z - F.z) > .5) { F.pak = null; return; }
  p.t -= dt; if (p.t > 0 && !(n > .5 && p.t < .6)) { bv.set((x - b.x) * 12, (z - b.z) * 12); return; }
  F.pak = null; bv.set(s * 1.5, c * 1.5); bb.op = .7; ev('bal'); lawaai(.02); bump(.2);
}
const kanRichten = () => role === 'fox' && F.on && (!F.klim || F.klim.k !== 'rand') && F.kruip <= .4 && !kast && AL.s !== 3 && !ZUIG.mee && F.jump < 0;
function richtAan(id, x, y) { if (role === 'fox' && !F.on && !F.klim && !kast && AL.s !== 3) { F.buf = { id, x, y, t: 0, los: false }; return; } if (!kanRichten()) return jump(); F.wantSit = false; F.idle = 0; F.richt = { id, x, y, t: 0, p: .55, weg: 0, a: false, el: kijk.el }; if (F.klim) return; const j = F.loer > .35 && prooi(cy, 1.3, .7), q = j ? prooiBoog(j) : mikken(cy); if (q) F.richt.p = Math.hypot(q.x - F.x, q.z - F.z); }
function richtMee(x, y) { const m = F.richt; if (!m) return; const dx = x - m.x, dy = y - m.y; m.x = x; m.y = y; m.weg += Math.hypot(dx, dy); if (!m.a && m.weg < 8) return; m.a = true; cy -= dx * (.0115 + Math.min(.006, Math.abs(dx) * .0005)); m.p = clamp(m.p - dy * (dy > 0 ? .0165 : .0100), 0, 1.25); kijk.rust = 0; }
function richtUit(spring = true) { const m = F.richt; if (!m) return; F.richt = null; if (m.a) kijk.terug = m.el; const K = F.klim; if (K && m.om) { if (spring && m.p >= .03 && F.mik) { const b = boog(F.mik.x, F.mik.z, F.mik.T); b.m = .03; F.klim = null; F.klimT = .6; F.on = false; F.vlucht = b; F.h = Math.atan2(b.x - F.x, b.z - F.z); cy = F.h; LIJF.u = 0; if (K.k === 'boom') TREE.wv += 1.6; return; } cy = F.h; F.mik = null; return; } if (!spring) return; if (!m.a) return jump(); if (m.p < .03 || !kanRichten()) return; if (F.mik) { F.jump = 0; F.raak = true; F.prooi = F.mik.prooi || null; } else jump(); }
// Spring alvast indrukken in de lucht: Fox springt vloeiend door zodra hij landt
function bufStap(dt) { const b = F.buf; if (!b) return; b.t += dt; if (F.klim) { F.buf = null; return; } if (!F.on) return; F.buf = null; if (!b.los) return richtAan(b.id, b.x, b.y); if (b.t > .55 || F.kruip > .4 || ZUIG.mee) return; const x = stick.x + (keys.r || 0) - (keys.l || 0), y = stick.y + (keys.d || 0) - (keys.u || 0); F.mik = mikken(Math.hypot(x, y) > .15 ? cy - Math.atan2(x, -y) : cy); F.jump = 0; F.raak = !!F.mik; F.stil_ = F.raak; }
const STIP = new T.InstancedMesh(new T.SphereGeometry(.0042, 8, 6), new T.MeshBasicMaterial({ color: '#ffcf85', transparent: true, opacity: .26, depthTest: false, depthWrite: false }), 9); STIP.frustumCulled = false; STIP.renderOrder = 5; STIP.visible = false; scene.add(STIP); const stipM = new T.Matrix4();
function mikken(hoek) {
  let best = null, bs = 9;
  for (const da of [0, .16, -.16, .32, -.32, .5, -.5]) { const s = Math.sin(hoek + da), c = Math.cos(hoek + da);
    for (let d = .20; d < 1.16; d += .06) { const x = F.x + s * d, z = F.z + c * d; if (!isIn(x, z, .12)) break; let q = null; for (const b of SOLID) if (b !== ZB && inside(b, x, z, 0) && (!q || b[4] > q[4])) q = b; if (!q) continue;
      const T_ = q[4], dy = T_ - F.y, rx = Math.min(.07, (q[1] - q[0]) / 2 - .01), rz = Math.min(.07, (q[3] - q[2]) / 2 - .01); if (T_ > 1.6 || dy > .96 || dy < -.9 || Math.abs(dy) < .10 || !inside(q, x, z, 0) || x < q[0] + rx || x > q[1] - rx || z < q[2] + rz || z > q[3] - rz || q[6] && !inside(q, x, z, -Math.min(.06, q[6] - .01)) || krap(q, x, z)) continue; if ((q[1] - q[0]) * (q[3] - q[2]) < .02 || NIET.some(n => Math.abs((q[0] + q[1]) / 2 - n[0]) < .04 && Math.abs((q[2] + q[3]) / 2 - n[1]) < .04)) continue;
      const w = Math.abs(da) * .9 + Math.abs(d - .5) * .7 + (dy < 0 ? .35 : 0); if (w >= bs) continue; const b = boog(x, z, T_); if (boogVrij(b)) { best = b; bs = w; } } }
  return best;
}
const klimbaar = h => { const s = Math.sin(h), c = Math.cos(h), om = (o, r) => { const dx = o.x - F.x, dz = o.z - F.z, d = Math.hypot(dx, dz) || 1; return d < r && (dx * s + dz * c) / d > .8; }; return om(TREE, 1.05) || (om(PAAL, .8) && F.y < .5) || (s > .7 && F.x > 1.9 && F.z > -1.3 && F.z < 1.4 && F.y < .3); };
function mikStap(dt, hoek) {
  const m_ = F.richt; if (m_ && !kanRichten()) { F.richt = null; if (m_.a) kijk.terug = m_.el; }
  if (!!F.richt?.a !== mikR.uit) { mikR.uit = !!F.richt?.a; document.body.classList.toggle('richt', mikR.uit); }
  if (F.richt) { const m = F.richt; m.t += dt; if (!m.a && m.t > .13) m.a = true;
    if (m.a && F.klim && !m.om) { m.om = true; const h0 = F.h + Math.PI; let g = null; for (const da of [0, .35, -.35, .7, -.7, 1.05, -1.05, 1.5, -1.5, 2, -2]) { cy = h0 + da; for (const p of [.75, .5, 1.05, 1.3]) if ((g = richten(p))) { m.p = p; break; } if (g) break; } if (!g) cy = h0; else cy = Math.atan2(g.x - F.x, g.z - F.z); } }
  if (F.richt?.a) { if ((F.mikT = (F.mikT || 0) - dt) < 0 || F.v > .05) { F.mikT = .045; F.mik = F.richt.p < .03 ? null : richten(F.richt.p); } const q = F.mik; if (q) { const d = Math.hypot(q.x - F.x, q.z - F.z), doel = blik || F.klim ? .16 - Math.atan2(q.T + .04 - F.y - .21, d) * .55 : q.T < F.y - .1 ? .50 : q.T > F.y + .1 ? .30 : .26; kijk.el += (doel - kijk.el) * (1 - Math.exp(-dt * 5)); } }
  else if (F.jump < 0 && F.on && (F.mikT = (F.mikT || 0) - dt) < 0) { F.mikT = .10; F.mik = F.klim || F.kruip > .4 || ZUIG.mee || kast || AL.s === 3 || F.lie > .1 || klimbaar(hoek) ? null : mikken(hoek) || (Math.abs(F.v) < .05 ? mikken(F.h) : null); }
  if (F.prooi && F.jump >= 0) F.mik = prooiBoog(prooi(F.h, 1.5, 1.6, F.prooi)) || F.mik; if (!F.on || F.klim && !F.richt?.a) F.mik = F.vlucht ? F.mik : null; const m = F.mik; mikR.visible = STIP.visible = !!m && !F.vlucht && !!(F.richt?.a || F.raak && F.jump >= 0); if (m && mikR.visible) { const b = boog(m.x, m.z, m.T); for (let i = 0; i < 9; i++) { const k = (i + 1) / 10, t = k * b.t; v1.set(lerp(b.x0, b.x, k), b.y0 + .06 + b.vy * t - GR * t * t / 2, lerp(b.z0, b.z, k)); const q = v1.distanceTo(cam.position), w = q < .24 ? 0 : clamp(q * .95, .2, 1.4); stipM.makeScale(w, w, w).setPosition(v1); STIP.setMatrixAt(i, stipM); } STIP.instanceMatrix.needsUpdate = true; mikV.set(m.x, m.T + .05, m.z); if (!mikR.los || mikR.position.distanceTo(mikV) > .7) mikR.position.copy(mikV); else mikR.position.lerp(mikV, 1 - Math.exp(-dt * 26)); mikR.quaternion.copy(cam.quaternion);  const k = F.jump >= 0 ? .8 : 1 + (calm ? 0 : .04 * Math.sin(G.klok * 4)); { const q = clamp(mikR.position.distanceTo(cam.position) * .85, .45, 1.7); mikR.scale.setScalar(k * q);  } mikR.material.opacity = F.jump >= 0 ? .75 : .6; } mikR.los = mikR.visible;
}
function laatLos(sprong) { const k = F.klim; if (!k || k.k === 'rand') return; F.klim = null; F.klimT = .6; F.on = false; const uit = k.k === 'paal' ? .17 : .06; F.x -= Math.sin(F.h) * uit; F.z -= Math.cos(F.h) * uit; F.vy = sprong ? 2.1 : 0; F.v = sprong ? .95 : 0; if (sprong) F.h += Math.PI; LIJF.u = .1; }
function klimStap(dt, x, y) {
  const K = F.klim; F.on = true; F.vy = 0; F.jump = -1; F.wantSit = false; F.idle = 0; const e = (a, b, k) => a + (b - a) * (1 - Math.exp(-k * dt));
  if (K.k === 'rand') { K.t += dt / .55; const u = clamp(K.t / .6, 0, 1), w = sm(clamp((K.t - .5) / .5, 0, 1)); F.x = lerp(K.x0, K.px, w); F.z = lerp(K.z0, K.pz, w); F.y = lerp(lerp(K.y0, K.T - .10, sm(u)), K.T, w); F.tilt = e(F.tilt, K.t < .55 ? 1.25 : 0, K.t < .55 ? 16 : 13); F.v = .35; if (K.t >= 1) { F.klim = null; F.y = K.T; F.v = K.stil ? 0 : .3; F.wacht = !!K.stil; landen(.8); if (!K.stil) lawaai(.03); } return; }
  const snel = Math.min(1, Math.hypot(x, y)), dy = -y * .55 * dt; if (Math.abs(y) < .15 && Math.abs(x) < .15) F.v = e(F.v, 0, 10); else F.v = e(F.v, .42 * snel, 8);
  if (snel > .15) F.y += dy; const zij = Math.abs(x) > .2 ? x * .34 * dt : 0;
  if (K.k === 'boom' || K.k === 'paal') {
    const o = K.k === 'boom' ? TREE : PAAL, r = K.k === 'boom' ? rB(F.y + .12) : .055; if (zij) { F.x -= Math.cos(F.h) * zij; F.z += Math.sin(F.h) * zij; } const a = Math.atan2(F.x - o.x, F.z - o.z), rr = e(Math.hypot(F.x - o.x, F.z - o.z), r, 14); F.x = o.x + Math.sin(a) * rr; F.z = o.z + Math.cos(a) * rr; F.h = a + Math.PI;
    if (K.k === 'boom') { TREE.wv += (snel * 2.6 * Math.sin(G.klok * 7) + .3 * Math.sin(G.klok * 2)) * dt; if (F.y > 1.55) { F.y = 1.55; if (!K.top) { K.top = true; ev('piek'); joy = 1; meow(1.35); say('Fox is in de piek van de boom!', 3); } } }
    else if (F.y > .42) { const h = F.h; F.klim = { k: 'rand', t: .3, x0: F.x, z0: F.z, y0: F.y, T: .66, px: PAAL.x, pz: PAAL.z, stil: true }; F.h = h; ev('paal'); say('Bovenop de krabpaal!'); return; }
  } else { const g = K.k === 'los'; F.x = e(F.x, g ? 2.545 : 2.80, 14); F.h = e(F.h - Math.round((F.h - Math.PI / 2) / 6.2832) * 6.2832, Math.PI / 2, 12); F.z = clamp(F.z + zij, g ? GORD.z - .54 : -2.3, g ? GORD.z + .54 : 1.8); F.y = Math.min(F.y, 2.25); if (snel > .3) { lawaai(.05 * dt); if ((K.krab = (K.krab || 0) - dt) < 0) { K.krab = .32; bump(.15); } } }
  F.tilt = e(F.tilt, K.k === 'boom' ? 1.30 : 1.5, 12);
  if (F.y <= 0) { F.y = 0; if (y > .15) { laatLos(false); F.on = true; } }
}

// meubels tussen camera en Fox even weglaten
const rayO = new T.Ray(), hitP = new T.Vector3(); let ob = Math.PI / 2;
function hideNear() { v1.set(F.x, F.y + .15, F.z); const len = v1.distanceTo(cam.position); rayO.origin.copy(cam.position); rayO.direction.copy(v1).sub(cam.position).normalize(); for (const o of OCC) { o.box ??= new T.Box3().setFromObject(o.g); const b = o.box, on = F.x > b.min.x && F.x < b.max.x && F.z > b.min.z && F.z < b.max.z && F.y > .1; { const vrij = on || o.uit || !(b.containsPoint(cam.position) || (rayO.intersectBox(b, hitP) && hitP.distanceTo(cam.position) < len - .1)); if (o.zacht) { o.g.visible = !o.uit && (vrij || role === 'fox'); o.m ??= (() => { const l = new Set(); o.g.traverse(q => q.material && l.add(q.material)); return [...l]; })(); for (const m of o.m) { if (m.transparent !== !vrij) { m.transparent = !vrij; m.needsUpdate = true; } m.opacity = vrij ? 1 : .32; m.depthWrite = vrij; } } else o.g.visible = vrij; } if (o.tree) for (const t of THINGS) if (t.orn) t.g.visible = o.g.visible || t.live || t.down; } }
let hudT = 0, twT = 0; const twC = new T.Color();
function step(dt, now, draw = true) {
  const ease = (a, b, s) => a + (b - a) * (1 - Math.exp(-s * dt)), wrap = a => Math.atan2(Math.sin(a), Math.cos(a)), bp = ball.position, care = role === 'zorg';
  bs.position.x = bp.x + .008; bs.position.z = bp.z; bs.material.opacity = clamp(1 - (bp.y - BR) * 3, .1, 1);
  zuigStap(dt); dagStap(dt);
  // waar wil Fox heen?
  let want = 0, face = null, busy = false; const bx = bp.x - F.x, bz = bp.z - F.z, bd = Math.hypot(bx, bz);
  if (F.mep) F.mepT = (F.mepT || 0) + dt;
  if (F.bat > 0) { const b = F.bat; F.bat = Math.max(0, F.bat - dt * 3.1);
    if (!care && b > .58 && F.bat <= .58 && F.mep && !F.slag && duwbaar(F.doel)) { if (F.mepT < .24) F.bat = .581; else { F.duwt = F.doel; F.bat = 0; } }      // nog ingedrukt: even afwachten of het duwen wordt
    if (F.bat === 0 && !F.duwt) F.poot = -F.poot;
    if (b > .58 && F.bat <= .58 && !F.duwt) { const k = care || F.slag || !F.doel ? '' : F.doel.k; if (!care) F.slag ? veegWeg() : F.doel ? tik_() : mep(); if (!k || k === 'muis') muisRaak(); if (!k || k === 'zuig') { zuigTik(); if (k) F.mep = false; }
      if ((!k || k === 'bal') && bd < (care ? .3 : .40) && F.y < .1) { const g = F.slag, a = care ? Math.atan2(bx, bz) + (Math.random() - .5) * 1.2 : g ? Math.atan2(g.x, g.z) : F.h - F.poot * .5 + (Math.random() - .5) * .3; bb.op = care ? .4 : g ? 1.2 : .9; if (F.chase) { F.chase--; NEED.plezier = Math.min(1, NEED.plezier + .10); } const s = g ? 2.4 : F.chase || !care ? 1.3 : .4; bv.set(Math.sin(a) * s, Math.cos(a) * s); bump(.2); if (!care) { ev('bal'); lawaai(.02); } } F.slag = null; } }
  doelStap(dt); const duwt = !care && duwStap(dt); F.druk = ease(F.druk || 0, duwt || F.pak ? 1 : 0, duwt || F.pak ? 16 : 10);
  if (kast) { F.goal = null; F.chase = 0; F.idle = Math.min(F.idle, 2); } LAMP.t = Math.max(0, LAMP.t - dt); LAMP.dot.visible = care && LAMP.t > 0; LAMP.dot.position.set(LAMP.x, .010, LAMP.z);
  const lampAan = care && LAMP.t > 0 && !F.act && !sick(), jaagt = care && B.muis && !F.act && !F.goal && !F.chase && !kast && !brushing && !pet && !sick(); if (jaagt && (MUIS.wacht -= dt) < 0) { MUIS.wacht = 9 + Math.random() * 8; MUIS.jacht = 5; } MUIS.jacht = jaagt && MUIS.om <= 0 ? Math.max(0, MUIS.jacht - dt) : 0;
  if (F.mep && !care && !F.str && F.mepT > .26 && !F.slag && (F.doel?.k === 'krab' || F.doel?.k === 'paal')) { if (streekAan('scherp')) { F.str.wat = F.doel.k; F.bat = 0; } } if (F.str?.k === 'scherp' && !F.mep) streekUit();
  let kx = 0, ky = 0; if (F.mep && !care && !duwt && !F.str && F.bat < .12 && AL.s !== 3) paw();
  if (!care) {
    let x = stick.x + (keys.r || 0) - (keys.l || 0), y = stick.y + (keys.d || 0) - (keys.u || 0); const n = Math.min(1, Math.hypot(x, y));
    if (n > .15 && AL.s !== 3) { kx = x / Math.max(1, Math.hypot(x, y)); ky = y / Math.max(1, Math.hypot(x, y)); } if (n < .15 || kast) F.wacht = false; if (n > .15 && AL.s !== 3 && !F.klim && !F.wacht && !(ZUIG.mee && ZUIG.s === 'rij' && F.jump < 0)) { face = cy - Math.atan2(x, -y); want = n < .5 ? lerp(.09, .24, (n - .15) / .35) : n < .85 ? lerp(.24, .74, (n - .5) / .35) : lerp(.74, 1.2, (n - .85) / .15); F.wantSit = false; }
    F.sluip = ease(F.sluip || 0, n > .15 && n < .5 && F.on && !F.klim ? 1 : 0, 6); if (duwt) { if (face === null) { face = F.hoekD; if (F.dD > .13 && veiligStap(F.x + Math.sin(F.h) * .10, F.z + Math.cos(F.h) * .10)) want = .22; } else want = Math.min(want, .26); }
    // besluipen: laag bij de grond zolang er een prooi voor hem ligt
    if ((F.loerK = (F.loerK || 0) - dt) < 0) { F.loerK = .09; F.loerQ = F.on && !F.klim && !F.balk && F.y < 1.2 && F.sit < .2 && !(F.bat > 0) && !F.pak ? prooi(F.h, F.loer > .3 ? 1.6 : 1.4, F.loer > .3 ? 1.2 : .9) : null; } F.loerT = F.v > .06 ? 0 : (F.loerT || 0) + dt;
    { const q = F.loerQ, aan = q && F.on && (n > .15 ? n < .5 && F.v < .4 : F.loer > .3 && F.loerT < 7); F.loer = ease(F.loer || 0, aan ? 1 : 0, aan ? 5 : 7); if (F.loer > .3 && aan && face === null && !blik && !duwt) face = q.a; } pakStap(dt, n); if (F.pak) want = 0; if (F.klim && F.richt?.a) kx = ky = 0;
    const str = streekStap(dt, n); if (str) { face = str[0]; want = str[1]; F.loer = 0; } else if (F.kolder > 0 && want > .5) want *= 1.42;
    const mikt = F.bat > .55 && !F.slag && F.doel; if (mikt && (n < .15 || Math.abs(F.doel.a) < .9)) { face = Math.atan2(F.doel.x - F.x, F.doel.z - F.z); if (n < .15) want = 0; }
    if (blik && face === null && !F.str && F.on && !F.klim && F.jump < 0 && !kast && AL.s !== 3 && Math.abs(wrap(cy - F.h)) > .12) face = cy; if (F.richt?.a) { if (face === null && Math.abs(wrap(cy - F.h)) > .004) face = cy; want *= .4; }
    if (F.balk && balkHier() !== F.balk || F.richt?.a) F.balk = null; if (!F.balk && F.jump < 0 && !F.richt?.a && (F.balkR = (F.balkR || 0) - dt) < 0) { F.balk = balkHier(); F.balkT = 0; if (F.balk?.tv && !F.balkZ) { F.balkZ = true; joy = 1; say('Fox balanceert boven op de tv!', 3); } }
    if (F.balk && F.jump < 0 && want > 0) { const b = F.balk, al = b.as === 'x' ? Math.sin(face) : Math.cos(face), u = F[b.as], eind = al > 0 ? u >= b.hi - .005 : u <= b.lo + .005; if (Math.abs(al) > .38 && !eind) { F.balkT = 0; face = b.as === 'x' ? (al > 0 ? Math.PI / 2 : -Math.PI / 2) : al > 0 ? 0 : Math.PI; want = Math.min(want * Math.abs(al), .55); } else { F.balkT += dt; if (n > .5 && F.balkT > .28) { F.balkT = 0; hopAf(face); } face = null; want = 0; } }
  } else if (F.chase && F.bat <= 0) { const w = way(bp.x, bp.z, dt); face = bd > .3 ? Math.atan2(w[0] - F.x, w[1] - F.z) : Math.atan2(bx, bz); if (bd > .20) want = clamp((bd - .14) * 2.4, .09, .80); else if (Math.abs(wrap(face - F.h)) < .45) F.bat = 1; }
  else if ((lampAan || MUIS.jacht > 0) && F.bat <= 0 && F.on) { const o = lampAan ? LAMP : MUIS, d = Math.hypot(o.x - F.x, o.z - F.z), w = way(o.x, o.z, dt); face = d > .3 ? Math.atan2(w[0] - F.x, w[1] - F.z) : Math.atan2(o.x - F.x, o.z - F.z); if (d > .21) want = clamp((d - .12) * 2.6, .10, .95); else if (Math.abs(wrap(face - F.h)) < .6) { F.bat = 1; if (lampAan) { NEED.plezier = Math.min(1, NEED.plezier + .025); if (++LAMP.n % 6 === 0) say(['Bijna!', 'Hebbes! O nee…', 'Waar is die stip nou?'][LAMP.n / 6 % 3]); } } }
  else if (F.goal) { const gx = F.goal[0] - F.x, gz = F.goal[1] - F.z, d = Math.hypot(gx, gz); if (d < .03) F.goal = null; else { const w = way(F.goal[0], F.goal[1], dt); face = Math.atan2(w[0] - F.x, w[1] - F.z); want = clamp(d * 1.6, .07, d > .6 ? .80 : .34); if (sick()) want = Math.min(want, .16); } }
  else if (F.act) {        // aangekomen bij bak of mandje
    busy = true; const h = F.act === 'eet' ? Math.PI / 2 : F.stage === 2 ? 1.1 : Math.PI; if (Math.abs(wrap(h - F.h)) > .06) face = h;
    else if (F.act === 'eet') { F.actT += dt; if (F.actT > .8) { NEED.honger = Math.min(1, NEED.honger + dt * .16); kib.scale.setScalar(clamp(1.1 - (F.actT - .8) / 4.5, .01, 1)); } if (F.actT > 5.2) { stopAll(); say('Dat smaakte goed'); meow(); joy = .3; } }
    else if (F.stage === 0) { F.stage = 1; F.jump = 0; } else if (F.stage === 1) { if (F.on && F.y > .4) { F.stage = 2; F.goal = [REST.x, REST.z]; } else if (F.on && F.jump < 0) F.stage = 0; }
    else { F.actT += dt; if (F.actT > 1.5) NEED.energie = Math.min(1, NEED.energie + dt * .075); if (NEED.energie >= 1 && F.actT > 5) { stopAll(); say('Fox is uitgeslapen'); meow(); } }
  }
  const lying = F.act === 'slaap' && F.stage === 2 && busy && face === null, eating = F.act === 'eet' && busy && face === null && F.actT < 5;
  const zachtHier = !care && F.on && !F.klim && (F.y > .45 && F.y < .55 && F.z < -1.45 && F.z > -2.3 && Math.abs(F.x) < 1.7 || F.y < .1 && (Math.hypot(F.x - KUSSEN.x, F.z - KUSSEN.z) < .26 || Math.hypot(F.x - MAND.x, F.z - MAND.z) < .22)); F.dut = zachtHier && F.sit >= 1 && F.wantSit && !AL.s ? F.dut + dt : 0; if (F.dut > 2.5 && F.dut - dt <= 2.5) say('Fox doet een dutje…', 2.5);
  if (F.dut > .3 && F.dut < 3.5 && F.y > .3 && Math.hypot(F.x - REST.x, F.z - REST.z) < .60) { F.x = ease(F.x, REST.x, 1.6); F.z = ease(F.z, REST.z, 1.6); }
  F.lie = clamp(F.lie + (lying || F.dut > 2.5 ? dt : -dt) * .9, 0, 1); F.eat = clamp(F.eat + (eating ? dt : -dt) * 2.2, 0, 1); if (F.act !== 'eet' && F.eat <= 0) kib.scale.setScalar(1);
  if (want || F.v > .05 || F.chase || !F.on || busy) F.idle = 0; else F.idle += dt; if (F.idle > (care ? 5 : 20) && (F.on)) F.wantSit = true; if (want || F.chase || busy) F.wantSit = false;
  F.sit = clamp(F.sit + (F.wantSit && F.v < .05 && F.on ? dt : -dt) * 2, 0, 1);
  let tr = 0; const hap = !care && F.bat > .55 && F.doel && !F.slag && F.on; if (hap) { const q = F.doel, dx = q.x - F.x, dz = q.z - F.z, d = Math.hypot(dx, dz) || 1, m = Math.min(dt * .9, d - q.r - .20), w = q.k !== 'krab' && m > 0 && F.v < .5; if (w && veiligStap(F.x + dx / d * m, F.z + dz / d * m)) { F.x += dx / d * m; F.z += dz / d * m; } }
  if (face !== null && F.sit < .35 && F.lie < .3) { const df = wrap(face - F.h); { const mx = care ? 3.4 : hap ? 14 : lerp(8.5, 6, clamp(F.v / 1.1, 0, 1)); tr = clamp(df * (care ? 5 : hap ? 22 : 10), -mx, mx); F.tr = care || hap ? tr : ease(F.tr || 0, tr, 24); if (Math.abs(F.tr * dt) > Math.abs(df)) F.tr = df / dt; tr = F.tr; } F.h += tr * dt; want *= clamp((care ? 1.25 : 1.4) - Math.abs(df) * (care ? .75 : .62), .12, 1); if (Math.abs(df) > .25 && !busy && !(!care && (blik || F.richt?.a || hap || duwt))) want = Math.max(want, .07); } else { want = 0; F.tr = 0; }
  let gy = 0; F.klimT = Math.max(0, F.klimT - dt);
  if (!care && !F.klim && !F.vlucht && !F.on && want > .1 && AL.s !== 3) { if (F.klimT <= 0 && F.vy < 2.8) { const k = want > .3 ? grijp() : ''; if (k) { F.klim = { k }; F.h = Math.atan2(Math.sin(F.h), Math.cos(F.h)); landen(.8); if (k === 'los' || k === 'vast') { lawaai(.12); ev('gordijn'); } bump(.3); } } if (!F.klim && F.vy < 1.3) { const k = rand(); if (k) { F.klim = k; bump(.2); } } }
  if (!care) { mikStap(dt, face ?? cy); if (F.jump >= 0 && F.mik) { F.h += clamp(wrap(Math.atan2(F.mik.x - F.x, F.mik.z - F.z) - F.h), -dt * 9, dt * 9); } } else mikR.visible = STIP.visible = false; if (F.vlucht && (F.on || care || AL.s === 3)) F.vlucht = null;
  if (F.vlucht || F.klim) { F.gx = F.gz = F.gladT = F.slip = F.glij = F.glijA = 0; }
  if (F.vlucht) { const b = F.vlucht; b.u = Math.min(b.t, b.u + dt); F.tilt *= Math.exp(-dt * 10); F.balk = null;
    if (b.prooi) { const q = prooi(F.h, 2, 2.5, b.prooi); if (q && q.d > .2) { const k = q.k === 'zuig' ? 0 : .13, tx = q.x - Math.sin(F.h) * k, tz = q.z - Math.cos(F.h) * k, nx = b.x + clamp(tx - b.x, -1.3 * dt, 1.3 * dt), nz = b.z + clamp(tz - b.z, -1.3 * dt, 1.3 * dt); if (isIn(nx, nz, .11) && !SOLID.some(o => o !== ZB && !eronder(o) && inside(o, nx, nz, .06))) { b.x = nx; b.z = nz; } } } const k = b.u / b.t; F.x = lerp(b.x0, b.x, k); F.z = lerp(b.z0, b.z, k); F.y = b.y0 + b.vy * b.u - GR * b.u * b.u / 2; F.vy = b.vy - GR * b.u; F.v = b.v; gy = Math.min(F.y, ground()); if (b.u >= b.t) { landen(-F.vy); F.y = gy = b.T; F.on = true; F.land = 1; F.vlucht = F.mik = null; if (b.prooi) vang(b.prooi); F.v = b.prooi ? 0 : want > .1 ? Math.min(.62, b.v) : .08; F.vy = 0; lawaai(.03); bump(.12); } }
  else if (F.klim) { klimStap(dt, kx, ky); gy = Math.min(F.y, ground()); } else { F.tilt *= Math.exp(-dt * 10);
  if (F.jump >= 0) { F.jump += dt; if (F.v < .2) want *= .55; if (F.jump > (F.prooi && !F.raak ? (F.v < .25 ? .32 : .07) : F.raak ? .05 : F.v < .2 ? (F.houd ? 1.6 : .40) : .12)) { F.jump = -1; F.raak = false; LIJF.u = 0; const raak = !care && F.mik ? boog(F.mik.x, F.mik.z, F.mik.T) : null; if (raak && F.mik.m) raak.m = F.mik.m; if (raak && raak.v < 2.2 && boogVrij(raak)) { F.vlucht = raak; raak.prooi = F.prooi; F.h = Math.atan2(raak.x - F.x, raak.z - F.z); } if (!care && want > .1) F.v = Math.max(F.v, .75); F.vy = V0; F.on = false; F.prooi = null; if (F.act === 'slaap') F.v = .85; } }
  if (!F.on) want = Math.max(want, F.v * .98);
  if (F.on && !F.klim) { const s = Math.sin(F.h), c = Math.cos(F.h); F.dak = Math.min(dak(F.x, F.z), dak(F.x + s * .15, F.z + c * .15), dak(F.x - s * .12, F.z - c * .12)); } if (F.str?.k === 'scherp') F.dak = 9; F.kruip = ease(F.kruip, F.on && !F.klim && F.dak < .27 ? 1 : 0, 12); if (F.kruip > .3) want = Math.min(want, .55);
  const hout = !care && F.on && !F.klim && F.y < .03 && (Math.abs(F.x - VK.x) > VK.w / 2 || Math.abs(F.z - VK.z) > VK.d / 2); F.v = ease(F.v, want, want > F.v ? (care ? 5 : 6.5) : hout && F.v > .5 ? 7 : 8); if (F.v < .008) F.v = 0; F.bend = ease(F.bend, clamp(tr * .13, -.4, .4), 6);
  if (F.duw) { const [a, b] = F.duw; if (free(F.x + a * dt, F.z)) F.x += a * dt; if (free(F.x, F.z + b * dt)) F.z += b * dt; if (F.on) F.duw = null; }
  // op hout glijdt hij in een snelle bocht even door, op het kleed heeft hij grip
  const ux = Math.sin(F.h) * F.v, uz = Math.cos(F.h) * F.v; if (hout) { F.gx ??= ux; F.gz ??= uz; const dx = ux - F.gx, dz = uz - F.gz, d = Math.hypot(dx, dz), g = Math.hypot(F.gx, F.gz); if (g > .45 || F.gladT > 0) { F.gladT = g > .12 ? .1 : 0; const a = (F.v > g ? 5 : want < .05 ? 1.1 : 2.4) * dt, k = d > a ? a / d : 1; F.gx += dx * k; F.gz += dz * k; } else { F.gx = ease(F.gx, ux, 13); F.gz = ease(F.gz, uz, 13); } } else if (F.on && !care && !F.klim) { F.gx = ease(F.gx ?? ux, ux, 26); F.gz = ease(F.gz ?? uz, uz, 26); } else { F.gx = ux; F.gz = uz; }
  F.slip = hout ? Math.hypot(F.gx - ux, F.gz - uz) : 0; F.glijA = ease(F.glijA || 0, clamp((F.slip - .22) / .45, 0, 1) * (Math.hypot(F.gx, F.gz) > .2 ? 1 : 0), 12); const vg0 = Math.hypot(F.gx, F.gz);
  F.glij = (F.gx - ux) * -Math.cos(F.h) + (F.gz - uz) * Math.sin(F.h);
  const mx = F.gx * dt, mz = F.gz * dt; let ok = false; const Bk = !care && F.on && F.jump < 0 ? F.balk : null; F.bal = ease(F.bal || 0, Bk ? 1 : 0, 8); { const g = F.bal * F.v; F.wiegV = (F.wiegV || 0) + (-70 * (F.wieg || 0) - 5 * (F.wiegV || 0) + g * 9 * Math.sin(now * 5.3) + F.bal * (tr * .5 + .5 * Math.sin(now * 2.1))) * dt; F.wieg = clamp((F.wieg || 0) + F.wiegV * dt, -.2, .2); }
  if (Bk) { const u = Bk.as, w = u === 'x' ? 'z' : 'x'; F[u] = clamp(F[u] + (u === 'x' ? Math.sin(F.h) : Math.cos(F.h)) * F.v * dt, Bk.lo, Bk.hi); F[w] = ease(F[w], Bk.c, 12); ok = true; } else {
  if (free(F.x + mx, F.z)) { F.x += mx; ok = Math.abs(mx) > Math.abs(mz) * .5; } else F.gx = 0; if (free(F.x, F.z + mz)) { F.z += mz; ok = ok || Math.abs(mz) > Math.abs(mx) * .5; } else F.gz = 0; if (hout && F.glijA > .3 && vg0 > .5 && Math.hypot(F.gx, F.gz) < vg0 * .5) { plof(vg0 * 2); landen(.9); } }
  if (F.goal && F.v > .08 && !ok) { F.stuck += dt; if (F.stuck > .7) stopAll(); } else F.stuck = 0;
  if (!F.on) { F.vy -= GR * dt; F.y += F.vy * dt; for (const b of SOLID) { const k = b[5] < .25 ? LAAG : HOOG; if (b[5] && F.vy > 0 && F.y < b[5] && F.y + k > b[5] && inside(b, F.x, F.z, 0)) { F.y = b[5] - k; F.vy = 0; } } } gy = ground();
  if (F.on && !care) { if (!Bk) lijfBots(dt); gy = ground(); if (gy < F.y && gy > F.y - .15) F.zak = (F.zak || 0) + F.y - gy; else if (gy > F.y + .002) F.zak = (F.zak || 0) + F.y - gy; if (gy > F.y - .15) F.y = gy; } F.zak = clamp((F.zak || 0) * Math.exp(-dt * 13), -.16, .16);
  if (F.on && gy < F.y - .02) { F.on = false; F.vy = 0; LIJF.u = .45; } if (!F.on && F.vy <= 0 && F.y <= gy + .001) { landen(-F.vy); F.y = gy; F.on = true; F.land = 1; if (!care && F.y > .3 && F.vy < -.5) lawaai(.05); F.vy = 0; bump(.12); } if (F.on) F.y = gy; F.land = Math.max(0, F.land - dt * 4.5);
  }
  if (!care) { bufStap(dt); tipStap(dt); } gevoel(dt);
  if (care) for (const p of PLEK) p.g.visible = p.s.visible = p.l.visible = false;
  turn.position.set(F.x, F.y - (F.zinkA = ease(F.zinkA || 0, !care && F.on && F.y > .4 && ondergrond() === 'zacht' ? .013 : 0, 9)) + (F.on && !care && !F.klim ? F.zak || 0 : 0) + (F.lie > 0 ? sm(F.lie) * (!care ? F.y > .3 ? .027 : F.x < -4 ? .065 : .04 : F.bed === REST ? .032 : F.bed === MAND ? .11 : .09) : 0) + .13 * Math.sin(F.tilt), F.z); turn.rotation.set(-F.tilt, F.h, 0, 'YXZ'); if (F.rolA > .005) { const a = F.rolA, R_ = sm(clamp(a, 0, 1)) * (2.75 + .42 * Math.sin(now * 2.6)), hB = .098, m = lerp(hB, .072, a); turn.rotation.z = R_; const zij = hB * Math.sin(R_); turn.position.x += Math.cos(F.h) * zij; turn.position.z -= Math.sin(F.h) * zij; turn.position.y += m - hB * Math.cos(R_); }
  { const x = F.x - Math.sin(F.h) * .025, z = F.z - Math.cos(F.h) * .025, sc = 1 - Math.min(.7, F.y - gy); for (const m of [shade, shade2]) { m.position.set(x, gy + (m === shade ? .005 : .003) + (gy > .1 ? .012 : 0), z); m.rotation.z = F.h; } shade.scale.set(lerp(1, 1.25, F.sit) * sc, lerp(1, .72, F.sit) * sc, 1); shade.material.opacity = sc; shade2.visible = gy < .05; }
  ringT = Math.max(0, ringT - dt * .9); ring.visible = ringT > 0; ring.material.opacity = ringT; ring.scale.setScalar(1.6 - ringT * .6);
  if (Math.floor(now / 40) !== TV.nu) { TV.nu = Math.floor(now / 40); tv.material.map = TV.b[(TV.nu + TV.start) % 3]; }
  kamerLeeft(dt, now);
  things(dt);
  TREE.wv += (-TREE.wob * 60 - TREE.wv * 2.6) * dt; TREE.wob += TREE.wv * dt; TREE.g.rotation.z = TREE.wob * .10; TREE.g.rotation.x = TREE.wob * .06;
  if (!calm && (twT -= dt) < 0) { twT = .18; for (let i = 0; i < 90; i++) lampjes.setColorAt(i, twC.setRGB(1, .80, .42).multiplyScalar(.55 + .6 * Math.abs(Math.sin(now * 1.3 + i * 1.7)))); lampjes.instanceColor.needsUpdate = true; }
  // camera
  if (care) {
    if (blikWas !== null) { blikWas = null; fox.visible = true; cam.near = .05; cam.updateProjectionMatrix(); pootG.visible = false; }
    ob = ease(ob, F.z < -1.0 && F.x > -2.2 ? .45 : Math.PI / 2, 1.8); orbit = ease(orbit, torbit, 9); pitch = ease(pitch, tp, 9); camT.x = ease(camT.x, F.x, 2.6); camT.z = ease(camT.z, F.z, 2.6); camT.y = ease(camT.y, .145 + (zoom - 1) * .04 + F.y * .8, 4);
    const dist = Math.max(3.5, 3.0 / Math.min(cam.aspect, 1)) * KS * 1.5 / zoom, el = .17 + pitch + (F.bed === REST ? 0 : .22 * F.lie); cam.position.set(camT.x + dist * Math.sin(orbit + ob) * Math.cos(el), camT.y + dist * Math.sin(el), camT.z + dist * Math.cos(orbit + ob) * Math.cos(el)); cam.lookAt(camT);
  } else {
    kijk.rust = kijk.id === null && !F.richt?.a ? kijk.rust + dt : 0; if (kijk.id !== null) kijk.terug = null; if (kijk.terug != null && !F.richt && F.on && F.jump < 0) { kijk.el = ease(kijk.el, kijk.terug, 3); if (Math.abs(kijk.el - kijk.terug) < .01) kijk.terug = null; } if (F.klim && F.klim.k !== 'rand' && kijk.rust > .6) cy += wrap(F.h - cy) * (1 - Math.exp(-dt * 2.5)); if ((F.v > .1 || (ZUIG.mee && ZUIG.v > .1)) && kijk.rust > .3 && !F.klim && !F.richt?.a) {      // de camera draait vlot mee, zodat je achter Fox blijft; rondkijken met de rechterduim gaat voor
      const d = wrap(F.h - cy), k = clamp((kijk.rust - .3) / .4, 0, 1) * clamp((ZUIG.mee ? ZUIG.v * 2 : F.v) / .45, .3, 1), t = Math.sign(d) * Math.max(Math.sin(Math.min(Math.abs(d), 1.57)), 0) * (Math.abs(d) > 2.3 ? clamp((Math.PI - Math.abs(d)) / .84, .25, 1) : 1) * 2.05 * k; kijk.mee = ease(kijk.mee || 0, t, 9); cy += kijk.mee * dt; if (kijk.rust > 1) kijk.el = ease(kijk.el, blik ? .16 : .20, .9); } else kijk.mee = 0;
    const boven = F.klim ? 9 : F.dak ?? 9, sx0 = Math.sin(cy), sz0 = Math.cos(cy), ogen = !kast && AL.s !== 3 && !(F.rolA > .1) && (F.klim ? !!F.richt?.om : blik && F.lie < .2); let el = kijk.el;
    let sx = sx0, sz = sz0; if (ogen) {      // door de ogen van Fox
      const h = lerp(lerp(.215, .125, F.kruip), .245, F.sit) + (F.v > .03 && F.on ? .006 * Math.sin(F.ph * 4 * Math.PI) * clamp(F.v * 2, 0, 1) : 0) - LIJF.q * .22 - LIJF.hurk * .03; let vr = .10; for (const d of [.10, .06, .02]) { vr = d; if (!SOLID.some(b => b[4] > F.y + h - .03 && (b[5] || 0) < F.y + h + .03 && inside(b, F.x + sx * d, F.z + sz * d, .035))) break; }
      camT.set(F.x + sx * vr, 0, F.z + sz * vr); kijk.oy = blikWas ? ease(kijk.oy, F.y + h, 26) : F.y + h; cam.position.set(camT.x, Math.min(kijk.oy, F.y + boven - .03), camT.z); const e = -(el - .16) * 1.15, ce = Math.cos(e); v1.set(cam.position.x + sx * ce, cam.position.y + Math.sin(e), cam.position.z + sz * ce); cam.lookAt(v1); camT.y = F.y + .15;
    } else {         // laag en vlak achter Fox, en nooit door een meubel heen
      const ruim = lerp(1.04, 1.9, sm(clamp((F.dut - 3) / 14, 0, 1))) * (cam.aspect < 1 ? 1.08 : 1) * (1 + .10 * (kijk.vaart = ease(kijk.vaart || 0, clamp((F.v - .6) / .5, 0, 1.8), 2.2))), ty = Math.min(.185, boven - .075); if (blikWas) { camT.set(F.x, F.y + ty, F.z); kijk.d = .3; } camT.x = ease(camT.x, F.x, 9); camT.z = ease(camT.z, F.z, 9); camT.y = Math.min(ease(camT.y, F.y + ty, F.on && Math.abs(F.y + ty - camT.y) < .16 ? 4.5 : 7), boven < .5 ? F.y + boven - .06 : 9); if (boven < .5) el = Math.min(el, Math.asin(clamp((boven - .045 - ty) / .7, 0, 1)));
      const mk = .055, vrij = e => { const ce = Math.cos(e), dx = -sx * ce, dy = Math.sin(e), dz = -sz * ce; let d = ruim; for (const b of (kijk.dik?.length === CAMB.length + SOLID.length ? kijk.dik : kijk.dik = CAMB.concat(SOLID))) { if (b === ZB || b[4] < camT.y - .3 && dy >= 0) continue; let t0 = 0, t1 = d; const y0 = (b[5] || -.5) - mk * .5, y1 = b[4] + mk; if (inside(b, camT.x, camT.z, mk) && camT.y > y0 && camT.y < y1) continue; for (const [o, q, lo, hi] of [[camT.x, dx, b[0] - mk, b[1] + mk], [camT.y, dy, y0, y1], [camT.z, dz, b[2] - mk, b[3] + mk]]) { if (Math.abs(q) < 1e-5) { if (o < lo || o > hi) t1 = -1; continue; } let a = (lo - o) / q, c = (hi - o) / q; if (a > c) [a, c] = [c, a]; t0 = Math.max(t0, a); t1 = Math.min(t1, c); } if (t1 > t0 && t0 < d) d = t0; } const g = clampIn(camT.x + dx * d, camT.z + dz * d, .10); return Math.min(d, Math.max(Math.hypot(g[0] - camT.x, g[1] - camT.z), Math.sin(e) * d * .9) / Math.max(ce, .25)); };
      let hoog = 0, d = vrij(el); if (d < .62 && boven > .5) for (const h of [.25, .5, .75, 1.0, 1.2]) { if (el + h > 1.32) break; const q = vrij(el + h); if (q > d + .06) { d = q; hoog = h; if (q > .62) break; } } kijk.op = ease(kijk.op || 0, hoog, hoog > (kijk.op || 0) ? 7 : 2.4); if (kijk.op > .02) { el += kijk.op; d = Math.max(vrij(el), .2); }
      let zij = 0; if (d < .45) { let m = d; for (const a of [.45, -.45, .85, -.85]) { sx = Math.sin(cy + a); sz = Math.cos(cy + a); const q = vrij(el); if (q > m + .12) { m = q; zij = a; } } } kijk.zij = ease(kijk.zij || 0, zij, zij ? 5 : 2.5); sx = Math.sin(cy + kijk.zij); sz = Math.cos(cy + kijk.zij); if (Math.abs(kijk.zij) > .01) d = Math.max(vrij(el), .2);
      const ce = Math.cos(el), dx = -sx * ce, dy = Math.sin(el), dz = -sz * ce;
      d = Math.max(.20, d); kijk.d = d < kijk.d ? ease(kijk.d, d, 28) : ease(kijk.d, d, 3.2); const q = clampIn(camT.x + dx * kijk.d, camT.z + dz * kijk.d, .10), nr = Math.hypot(q[0] - camT.x, q[1] - camT.z); v1.set(q[0], camT.y + dy * kijk.d + Math.max(0, .34 * ce - nr) * (boven < .5 ? 0 : .75), q[1]); v1.y = clamp(v1.y, .05, PH - .12); if (blikWas) cam.position.copy(v1);
      cam.position.set(ease(cam.position.x, v1.x, 26), ease(cam.position.y, v1.y, 20), ease(cam.position.z, v1.z, 26)); v1.set(camT.x + sx * .30 * ce, camT.y + (boven < .5 ? 0 : .055), camT.z + sz * .30 * ce); cam.lookAt(v1);
    }
    if (ogen !== blikWas || cam.userData.k !== W / H) { blikWas = ogen; cam.userData.k = W / H; cam.near = ogen ? .015 : .035; cam.fov = ogen ? (cam.aspect < 1 ? 82 : 66) : cam.aspect < 1 ? 64 : 52; cam.updateProjectionMatrix(); fox.visible = !ogen; kijk.fov = cam.fov; } { const f = kijk.fov + (ogen ? 0 : 5 * (kijk.vaart || 0) - 5 * (kijk.loer = ease(kijk.loer || 0, F.loer > .4 ? 1 : 0, 3))); if (Math.abs(f - cam.fov) > .04) { cam.fov = f; cam.updateProjectionMatrix(); } } pootjes(ogen && !F.klim, dt, now);
  }
  if (kast) { const d = .36 / Math.tan(cam.fov * Math.PI / 360) / Math.min(1, cam.aspect * 1.9), a = F.h + .45, q = clampIn(F.x + Math.sin(a) * d, F.z + Math.cos(a) * d, .1); v1.set(q[0], F.y + .30, q[1]); cam.position.lerp(v1, 1 - Math.exp(-dt * 7)); camT.set(F.x, F.y + .15, F.z); v1.set(F.x, F.y - .02, F.z); cam.lookAt(v1); }
  if (care) hideNear(); else { const d = Math.hypot(cam.position.x - TREE.x, cam.position.z - TREE.z); for (const o of OCC) { const v = !o.uit && !(o.tree && (F.klim?.k === 'boom' ? !!F.richt?.om : d < rB(cam.position.y) * .95)); if (o.g.visible !== v) o.g.visible = v; if (o.m) for (const m of o.m) if (m.opacity !== 1 || m.transparent) { m.transparent = false; m.opacity = 1; m.depthWrite = true; m.needsUpdate = true; } } for (const t of THINGS) if (t.orn && !t.live && !t.down) t.g.visible = OCC.find(o => o.tree).g.visible; }
  // hoofd, ogen, humeur
  if (care) { F.wasA = F.rekA = 0; NG.doe = null; } else nieuwsgierig(dt);
  cross = care && (low().length > 0) && !F.chase;
  let ly, lp; if (kast) { ly = wrap(Math.atan2(cam.position.x - F.x, cam.position.z - F.z) - F.h); lp = -.04; } else if (!care && F.loer > .3 && F.loerQ) { ly = wrap(F.loerQ.a - F.h); lp = -.18; } else if (F.chase || (bv.length() > .1 && F.y < .1)) { ly = wrap(Math.atan2(bx, bz) - F.h); lp = .25; } else if (F.v < .1 && !ZUIG.mee && zrijdt() && F.y < 1.2 && Math.hypot(ZUIG.x - F.x, ZUIG.z - F.z) < 1.5) { ly = wrap(Math.atan2(ZUIG.x - F.x, ZUIG.z - F.z) - F.h); lp = .22; } else if (F.v > .1 || !care) { ly = F.sit > .5 && Math.hypot(F.x - CAGE.x, F.z - CAGE.z) < 1.2 ? wrap(Math.atan2(CAGE.x - F.x, CAGE.z - F.z) - F.h) : 0; lp = !care && F.sit > .5 ? -.12 : .05; if (!care && !F.kopA) { ly = NG.y; lp += NG.p; } } else { ly = wrap(Math.atan2(cam.position.x - F.x, cam.position.z - F.z) - F.h); lp = -.04 - pitch * .3; if (cross) { ly += .7; lp += .12; } if (look && !pet) { ly += lookAt.x * .45; lp -= lookAt.y * .2; } }
  if (F.lie > .2 || F.eat > .1) { ly = 0; lp = 0; }
  joy = Math.max(0, joy - dt * .16); if (pet) { lp -= .10 * joy; ly += .12 * Math.sin(now * 1.3) * joy; } if (Math.abs(ly) > 2.2) ly = 0;
  hy = ease(hy, clamp(ly, -1.0, 1.0), 5); hp = ease(hp, lp, 5); lijf(dt, tr); pose(now, dt); head.matrix.copy(BM[3]); head.matrixWorldNeedsUpdate = true; nek.matrix.copy(BM[2]); nek.matrixWorldNeedsUpdate = true;
  nextBlink -= dt; if (nextBlink < 0) { blink = 1; nextBlink = 2.5 + Math.random() * 4; } blink = Math.max(0, blink - dt * 4.5);
  lid = ease(lid, F.lie > .7 ? 1 : joy > .35 && !F.chase ? .5 + joy * .5 : sick() && care ? .55 : cross ? .36 : .72 * (F.wasA || 0), 5); uLid.value = Math.max(lid, Math.sin(blink * Math.PI));
  U.uShut.value = clamp((uLid.value - .55) * 2.2, 0, 1); uPupil.value = ease(uPupil.value, F.chase || F.bat || F.kolder > 0 || F.loer > .4 ? .60 : dark > .4 ? .55 : lerp(.38, .60, DAG.n), 4); uGaze.value.set(clamp((ly - hy) * .6, -.35, .35), -1, F.chase ? -.12 : .04);
  U.uPress.value = ease(U.uPress.value, pet, 7); U.uT.value = calm ? 0 : now; U.uMess.value = ease(U.uMess.value, clamp(1 - NEED.vacht * 1.5, 0, .9), 3);
  dark = ease(dark, F.lie > .6 ? (care ? 1 : .3) : 0, 1.6); licht = ease(licht, care ? 1 : AL.s === 1 || AL.s === 2 ? 1.32 : .94 + .45 * F.kruip + (.38 + (blik ? .12 : 0)) * DAG.n, AL.s ? 5 : 2); R.toneMappingExposure = 1.12 * (1 - .55 * dark) * licht; gang.material.opacity = ease(gang.material.opacity, AL.s === 1 || AL.s === 2 ? .8 : 0, 4); gang.visible = gang.material.opacity > .01;
  // behoeften
  if (care && !document.hidden) for (const k in NEED) if (!(k === 'energie' && F.lie > .5)) NEED[k] = Math.max(.03, NEED[k] - DECAY[k] * dt / 60);
  hudT -= dt; if (hudT < 0) { hudT = .25; if (!care) { if (M.dag !== vandaag() && $('klaar').hidden && !AL.s) laadDag(); const w = AL.s ? 1 : AL.law; $('law').firstElementChild.style.width = w * 100 + '%'; $('law').classList.toggle('hoog', w > .66); $('law').setAttribute('aria-valuenow', Math.round(w * 100)); } for (const k in NEED) { const b = $('n-' + k); b.firstElementChild.style.width = NEED[k] * 100 + '%'; b.classList.toggle('laag', NEED[k] < .22); b.setAttribute('aria-valuenow', Math.round(NEED[k] * 100)); } $('stem').textContent = mood(); $('slaap').textContent = F.act === 'slaap' ? 'Wakker' : 'Slapen'; $('zit').textContent = F.wantSit ? 'Sta op' : 'Zit'; if ((saveT -= .25) < 0) { saveT = 4; save(); } }
  if (sayT > 0 && (sayT -= dt) <= 0) $('say').classList.remove('on');
  turn.updateMatrixWorld(true); U.uEye.value.copy(fox.worldToLocal(v1.copy(cam.position)));
  v1.copy(KEYW).applyAxisAngle(UP, -F.h).applyAxisAngle(XAS, F.tilt); U.uKey.value.set(v1.x, -v1.z, v1.y);
  if (gain) gain.gain.setTargetAtTime(on ? Math.max(joy, F.lie * .35) * .9 : 0, ac.currentTime, .2);
  shell.instanceCount = uLayers.value; if (draw) R.render(scene, cam);
}
const v1 = new T.Vector3(), UP = new T.Vector3(0, 1, 0), XAS = new T.Vector3(1, 0, 0); let saveT = 4;
let kwalB = 0, kwalO = 0; const DPR = dpr, zetKwal = () => { uLayers.value = [24, 19, 15, 15, 15, 14][kwal]; const d = Math.min(DPR, [2, 2, 2, 1.7, 1.45, 1.25][kwal]); if (d !== dpr) { dpr = d; size(); } };
try { kwal = kwalO = clamp(+localStorage.getItem('fox-kwal') || 0, 0, 5) | 0; if (kwal) zetKwal(); } catch {}
canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); save(); let t = 0; try { t = +sessionStorage.getItem('fox-weg') || 0; sessionStorage.setItem('fox-weg', Date.now()); } catch {} if (Date.now() - t > 60000) setTimeout(() => location.reload(), 300); else say('Het beeld is weggevallen. Ververs de pagina', 60); });
function tune(ms) {
  if (skip > 0) { skip--; return; } acc += ms; if (++cnt < 45) return; const fps = 1000 * cnt / acc; acc = cnt = 0;
  // te traag: stapje eenvoudiger tekenen. Helpt dat niet (spaarstand van de telefoon), dan weer mooi en zo laten
  if (vorigF) { if (fps < vorigF * 1.07 && kwal === 1 + kwalB) { vast_ = true; kwal = kwalB; zetKwal(); } vorigF = 0; }
  else if (fps < 48 && !vast_ && kwal < 5) { vorigF = fps; kwalB = kwal++; zetKwal(); skip = 10; } else if (fps > 50 && kwal !== kwalO) { kwalO = kwal; try { localStorage.setItem('fox-kwal', kwal); } catch {} }
  $('stat').hidden = false; $('stat').textContent = `${Math.round(fps)} beelden/s`;
}
document.addEventListener('visibilitychange', () => { prev = 0; skip = 20; acc = cnt = 0; });
function loop(t) { const ms = prev ? t - prev : 16; prev = t; step(Math.min(ms, 60) / 1000, t / 1000); tune(ms); requestAnimationFrame(loop); }
document.addEventListener('visibilitychange', save); addEventListener('pagehide', save); addEventListener('resize', () => showStick());
// stilstaande spullen van dezelfde stof samenvoegen: veel minder tekenwerk voor de telefoon
function bundel(g, niet = []) {
  g.updateMatrixWorld(true); const inv = g.matrixWorld.clone().invert(), vak = new Map();
  g.traverse(o => { if (!o.isMesh || o.isInstancedMesh || o.children.length || Array.isArray(o.material) || !o.visible) return; for (let q = o; q; q = q.parent) if (niet.includes(q)) return; const m = o.material, k = [m.type, m.color?.getHex(), m.roughness, m.metalness, m.map?.uuid, m.bumpMap?.uuid, m.bumpScale, m.emissive?.getHex(), m.emissiveIntensity, m.side, m.transparent, m.opacity, m.vertexColors, m.depthWrite, m.aoMap?.uuid].join(); if (m.transparent) return; vak.has(k) ? vak.get(k).push(o) : vak.set(k, [o]); });
  for (const l of vak.values()) { if (l.length < 2) continue; const m = l[0].material, gs = l.map(o => { const s = o.geometry, n = new T.BufferGeometry(); for (const a of m.vertexColors ? ['position', 'normal', 'uv', 'color'] : ['position', 'normal', 'uv']) n.setAttribute(a, s.attributes[a] ? s.attributes[a].clone() : new T.BufferAttribute(new Float32Array(s.attributes.position.count * (a === 'uv' ? 2 : 3)), a === 'uv' ? 2 : 3)); n.setIndex(s.index ? [...s.index.array] : Array.from({ length: s.attributes.position.count }, (_, i) => i)); return n.applyMatrix4(inv.clone().multiply(o.matrixWorld)); }), r = mergeGeometries(gs); if (!r) continue; for (const o of l) { o.removeFromParent(); o.geometry.dispose(); } g.add(new T.Mesh(r, m)); }
}
for (const o of OCC.slice(0, OCC.findIndex(o => o.g === eet) + 6)) bundel(o.g, [tv, pig]); bundel(TREE.g, THINGS.map(t => t.g)); for (const t of TV.b) R.initTexture(t);
for (const o of [ball, MUIS.g, tunG, ...THINGS.map(t => t.g), ...MICE.map(m => m.g ?? m), ...LOS]) if (o?.userData) o.userData.los = true; bakAlles(); { const gezien = new Set(); scene.traverse(o => { const m = o.material; if (!m || Array.isArray(m) || gezien.has(m)) return; gezien.add(m); if (m.map === gordT) stofBuigt(m, 'gordijn'); else if (m.map === suedeT || m === dekenM || m.color?.getHexString() === '453a34') stofBuigt(m, 'zacht'); }); }
setRole('fox'); for (const k of ['hals', 'kop']) if (B[k] && !(spul(B[k]) && vrij(spul(B[k])))) B[k] = ''; for (const k of ['bal', 'tunnel', 'lamp', 'muis']) if (B[k] && !vrij(spul(k))) B[k] = false; kleed(); kib.scale.setScalar(1);
// stofjes die overdag in het licht bij het raam zweven
const ZWN = 34, zwP = new Float32Array(ZWN * 3), zwG = new T.BufferGeometry(); for (let i = 0; i < ZWN; i++) { zwP[i * 3] = .4 + Math.random() * 2.3; zwP[i * 3 + 1] = .15 + Math.random() * 1.3; zwP[i * 3 + 2] = -1.3 + Math.random() * 3; } zwG.setAttribute('position', new T.BufferAttribute(zwP, 3));
const zweef = new T.Points(zwG, new T.PointsMaterial({ size: .011, color: '#fff1d6', transparent: true, opacity: .5, depthWrite: false, map: stofM.material.map })); zweef.frustumCulled = false; scene.add(zweef);
window.foxTest = { NG, tune, kwalNu: () => [kwal, uLayers.value, dpr, vast_], CAV, uWaai, zweef, R, scene, OCC, view: (a, b) => { for (const o of OCC) o.g.visible = true; cam.fov = 62; cam.updateProjectionMatrix(); cam.position.set(...a); cam.lookAt(...b); R.render(scene, cam); }, step, F, G, NEED, THINGS, MICE, stick, setRole, jump, paw, goTo, chase, feed, sleep, setBrush, U, ball, cam, camT, cy: v => { cy = v; }, cyNu: () => cy, blik: v => { zetBlik(v); kijk.el = .16; }, mikken, SOLID, ZB, richtAan, richtMee, zoekDoel, prooi, prooiBoog, BALK, bv, veegMep, streekAan, streekUit, vlakbij, stof, stofM, PAAL, pootAan, pootUit, richtUit, inside, TV, tv, kijk, LIJF, BM, wereld, SCH, ZUIG, DAG, DANS, donkerte, zvrij, zuigTik, zknop, nacht, NACHTM, B, SPUL, kleed, kleding: () => kast, openKast, MUIS, LAMP, TUN, laatLos, grijp, newRound, SOORT: [...MAKKELIJK, ...GEWOON, ...LASTIG, ...NIEUW, ...ZUIGM], RANG, PLEK, deur: v => v === undefined ? deurOpen : (deurOpen = v), kies, pijl, M, AL, HIDE, lawaai, laadDag, lijst, bonus, verstopt };
$('msg').remove();
if (!location.hash.includes('stil')) requestAnimationFrame(loop);
