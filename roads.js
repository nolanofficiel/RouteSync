'use strict';

/*
 * RouteSync — calcul d'itineraire sur le reseau routier d'ETS2
 * ---------------------------------------------------------------------------
 * Le SDK de telemetrie du jeu ne fournit AUCUN trace d'itineraire (seulement
 * la distance et le temps restants). Ce module calcule donc le trace sur le
 * reseau routier reel d'ETS2 (graphe + geometrie des routes, projet
 * Rares-Muntean/TruckNav-Maps, dossier « ets2 »), telecharge une seule fois
 * puis mis en cache dans .cache/roads/ (aucun telechargement a chaque usage).
 *
 * Format du graphe (v2) : en-tete 4 flottants [-2, 2, pas, 0] puis, pour
 * chaque arete : u, v, poids, capEntree, capSortie, ferry, dlc, prefab,
 * debutGeometrie, nbPoints, manoeuvre, sortie, palier. La geometrie est une
 * suite de couples (lng, lat) en projection Mercator (rayon 300 000) des
 * coordonnees X/Z du jeu. On repasse dans le repere X/Z de notre carte.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const MERCATOR_R = 300000;
const MAP_ID = 'ets2';
const GRAPH_REL = 'roadnetwork/graph.bin';
const GEOM_REL = 'roadnetwork/geometry.bin';
const ZIP_NAME = 'ets2.zip';
const UA = 'RouteSync-roads';
const MANIFEST_URLS = [
  'https://raw.githubusercontent.com/Rares-Muntean/TruckNav-Maps/main/maps-manifest.json',
  'https://trucknavapp.com/maps-manifest.json',
];
const FALLBACK_URLS = [
  'https://github.com/Rares-Muntean/TruckNav-Maps/releases/download/map-assets/ets2.zip',
  'https://trucknavapp.com/ets2.zip',
];
const RETRY_DELAY_MS = 30000;

const status = {
  loaded: false,
  downloading: false,
  error: null,
  progress: null,
  loadedAt: 0,
  edges: 0,
  nodes: 0,
};

let net = null; // tables du graphe
let ensurePromise = null;
let lastAttemptAt = 0;

/* ===================== Projection ETS2 <-> Mercator ===================== */

function lonLatToXZ(lonDeg, latDeg) {
  const x = ((lonDeg * Math.PI) / 180) * MERCATOR_R;
  const yMerc = Math.log(Math.tan((((latDeg * Math.PI) / 180) + Math.PI / 2) / 2));
  return [x, -yMerc * MERCATOR_R];
}

/* ===================== Chargement du graphe ===================== */

function loadFromDisk(dir) {
  const graphFile = path.join(dir, GRAPH_REL);
  const geomFile = path.join(dir, GEOM_REL);
  if (!fs.existsSync(graphFile) || !fs.existsSync(geomFile)) return false;
  const gbuf = fs.readFileSync(graphFile);
  const geobuf = fs.readFileSync(geomFile);
  if (gbuf.length < 16 || geobuf.length < 8) return false;
  const gf = new Float32Array(gbuf.buffer.slice(gbuf.byteOffset, gbuf.byteOffset + gbuf.byteLength));
  const geo = new Float32Array(geobuf.buffer.slice(geobuf.byteOffset, geobuf.byteOffset + geobuf.byteLength));
  if (gf[0] !== -2) return false; // seul le format v2 est reconnu
  const stride = gf[2] | 0;
  if (stride < 12) return false;
  const edgeCount = Math.floor((gf.length - 4) / stride);
  if (edgeCount < 100) return false;

  let maxNode = 0;
  for (let e = 0, i = 4; e < edgeCount; e++, i += stride) {
    const u = gf[i] | 0;
    const v = gf[i + 1] | 0;
    if (u > maxNode) maxNode = u;
    if (v > maxNode) maxNode = v;
  }
  if (maxNode > 4000000) return false;
  const nodeCount = maxNode + 1;

  const nodeLon = new Float64Array(nodeCount).fill(NaN);
  const nodeLat = new Float64Array(nodeCount).fill(NaN);
  const head = new Int32Array(nodeCount).fill(-1);
  const next = new Int32Array(edgeCount);
  const eu = new Int32Array(edgeCount);
  const ev = new Int32Array(edgeCount);
  const ew = new Float32Array(edgeCount);
  const eStart = new Int32Array(edgeCount);
  const eCount = new Int32Array(edgeCount);
  const eMan = new Int8Array(edgeCount); // manoeuvre : 1 gauche, 2 droite, 3 rond-point, 5 sortie, 6/7 garder
  const eExit = new Int8Array(edgeCount); // numero de sortie d'un rond-point
  const outDeg = new Int32Array(nodeCount); // nombre de routes sortantes (carrefour si >= 3)

  for (let e = 0, i = 4; e < edgeCount; e++, i += stride) {
    const u = gf[i] | 0;
    const v = gf[i + 1] | 0;
    eu[e] = u;
    ev[e] = v;
    ew[e] = gf[i + 2];
    const si = gf[i + 8] | 0;
    const pc = gf[i + 9] | 0;
    if (si < 0 || pc < 1 || si + (pc - 1) * 2 + 1 >= geo.length) continue;
    eStart[e] = si;
    eCount[e] = pc;
    eMan[e] = gf[i + 10] | 0;
    eExit[e] = gf[i + 11] | 0;
    outDeg[u] += 1;
    next[e] = head[u];
    head[u] = e;
    if (Number.isNaN(nodeLon[u])) { nodeLon[u] = geo[si]; nodeLat[u] = geo[si + 1]; }
    if (Number.isNaN(nodeLon[v])) {
      const j = si + (pc - 1) * 2;
      nodeLon[v] = geo[j];
      nodeLat[v] = geo[j + 1];
    }
  }

  const nodeX = new Float64Array(nodeCount);
  const nodeZ = new Float64Array(nodeCount);
  let validNodes = 0;
  for (let n = 0; n < nodeCount; n++) {
    if (Number.isNaN(nodeLon[n]) || Number.isNaN(nodeLat[n])) continue;
    const p = lonLatToXZ(nodeLon[n], nodeLat[n]);
    nodeX[n] = p[0];
    nodeZ[n] = p[1];
    validNodes += 1;
  }
  if (validNodes < 100) return false;

  net = { geo, head, next, eu, ev, ew, eStart, eCount, eMan, eExit, outDeg, nodeLon, nodeLat, nodeX, nodeZ, nodeCount };
  status.loaded = true;
  status.error = null;
  status.progress = null;
  status.loadedAt = Date.now();
  status.edges = edgeCount;
  status.nodes = validNodes;
  return true;
}

/* ===================== Telechargement (une seule fois) ===================== */

async function fetchManifest() {
  for (const url of MANIFEST_URLS) {
    try {
      const res = await fetch(`${url}?t=${Date.now()}`, {
        headers: { 'User-Agent': UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) continue;
      const data = await res.json();
      const map = data && data.maps && data.maps[MAP_ID];
      if (map && Array.isArray(map.urls) && map.urls.length) {
        return { urls: map.urls, sha256: typeof map.zipSha256 === 'string' ? map.zipSha256 : null };
      }
    } catch (_) { /* miroir suivant */ }
  }
  return null;
}

function extractRoadFiles(zipFile, dir) {
  const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (process.platform === 'win32' && fs.existsSync(sysTar)) {
    try {
      execFileSync(sysTar, ['-xf', zipFile, '-C', dir, GRAPH_REL, GEOM_REL], { windowsHide: true, timeout: 90000, stdio: 'ignore' });
      if (fs.existsSync(path.join(dir, GRAPH_REL)) && fs.existsSync(path.join(dir, GEOM_REL))) return true;
    } catch (_) { /* on essaie PowerShell */ }
  }
  if (process.platform === 'win32') {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -LiteralPath ${q(zipFile)} -DestinationPath ${q(dir)} -Force`], { windowsHide: true, timeout: 180000, stdio: 'ignore' });
  } else {
    execFileSync('unzip', ['-o', '-q', zipFile, GRAPH_REL, GEOM_REL, '-d', dir], { timeout: 90000, stdio: 'ignore' });
  }
  return fs.existsSync(path.join(dir, GRAPH_REL)) && fs.existsSync(path.join(dir, GEOM_REL));
}

async function downloadRoads(dir) {
  const manifest = await fetchManifest();
  const urls = manifest ? manifest.urls : FALLBACK_URLS;
  const expectedSha = manifest ? manifest.sha256 : null;
  fs.mkdirSync(dir, { recursive: true });
  const zipFile = path.join(dir, ZIP_NAME);
  let lastError = 'reseau routier introuvable';
  for (const url of urls) {
    try {
      status.progress = 0;
      const res = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(300000) });
      if (!res.ok) { lastError = `HTTP ${res.status}`; continue; }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 1000000) { lastError = 'archive trop petite'; continue; }
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      if (expectedSha && sha !== expectedSha) { lastError = 'empreinte SHA-256 differente'; continue; }
      status.progress = 80;
      fs.writeFileSync(zipFile, buf);
      let ok = false;
      try {
        ok = extractRoadFiles(zipFile, dir);
      } finally {
        try { fs.rmSync(zipFile, { force: true }); } catch (_) { /* rien */ }
      }
      if (ok && loadFromDisk(dir)) return true;
      lastError = 'extraction impossible';
    } catch (err) {
      lastError = (err && (err.name === 'TimeoutError' ? 'delai depasse' : err.message)) || 'erreur reseau';
    }
  }
  throw new Error(lastError);
}

// Lance (ou reprend) le chargement du reseau routier. Ne rejette jamais.
function ensure(dir) {
  if (status.loaded) return Promise.resolve(true);
  if (ensurePromise) return ensurePromise;
  if (Date.now() - lastAttemptAt < RETRY_DELAY_MS) return Promise.resolve(false);
  lastAttemptAt = Date.now();
  ensurePromise = (async () => {
    try {
      if (loadFromDisk(dir)) return true;
      status.downloading = true;
      status.error = null;
      const ok = await downloadRoads(dir);
      if (ok) return true;
      status.error = 'reseau routier indisponible';
      return false;
    } catch (err) {
      status.error = (err && err.message) || 'erreur inconnue';
      return false;
    } finally {
      status.downloading = false;
      status.progress = null;
      ensurePromise = null;
    }
  })();
  return ensurePromise;
}

/* ===================== Recherche d'itineraire (A*) ===================== */

function nearestNodes(x, z, k) {
  const best = [];
  const { nodeX, nodeZ, nodeLon, nodeCount } = net;
  for (let n = 0; n < nodeCount; n++) {
    if (Number.isNaN(nodeLon[n])) continue;
    const dx = nodeX[n] - x;
    const dz = nodeZ[n] - z;
    const d = dx * dx + dz * dz;
    if (best.length === k && d >= best[k - 1].d) continue;
    let i = best.length;
    best.push({ n, d });
    while (i > 0 && best[i - 1].d > d) {
      best[i] = best[i - 1];
      i -= 1;
    }
    best[i] = { n, d };
    if (best.length > k) best.length = k;
  }
  return best
    .filter((b) => !Number.isNaN(nodeLon[b.n]))
    .map((b) => ({ node: b.n, dist: Math.sqrt(b.d) }));
}

function astar(start, goal) {
  const { head, next, ev, ew, nodeX, nodeZ, nodeCount } = net;
  if (start === goal) return { edges: [], weight: 0 };
  const gScore = new Float64Array(nodeCount).fill(Infinity);
  const cameEdge = new Int32Array(nodeCount).fill(-1);
  const cameNode = new Int32Array(nodeCount).fill(-1);
  const closed = new Uint8Array(nodeCount);
  const heapF = [];
  const heapN = [];
  const push = (f, n) => {
    let i = heapF.length;
    heapF.push(f);
    heapN.push(n);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= heapF[i]) break;
      [heapF[p], heapF[i]] = [heapF[i], heapF[p]];
      [heapN[p], heapN[i]] = [heapN[i], heapN[p]];
      i = p;
    }
  };
  const pop = () => {
    const node = heapN[0];
    const lastF = heapF.pop();
    const lastN = heapN.pop();
    if (heapF.length) {
      heapF[0] = lastF;
      heapN[0] = lastN;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heapF.length && heapF[l] < heapF[m]) m = l;
        if (r < heapF.length && heapF[r] < heapF[m]) m = r;
        if (m === i) break;
        [heapF[m], heapF[i]] = [heapF[i], heapF[m]];
        [heapN[m], heapN[i]] = [heapN[i], heapN[m]];
        i = m;
      }
    }
    return node;
  };
  const gx = nodeX[goal];
  const gz = nodeZ[goal];
  gScore[start] = 0;
  push(Math.hypot(nodeX[start] - gx, nodeZ[start] - gz), start);
  let found = false;
  while (heapF.length) {
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goal) { found = true; break; }
    const base = gScore[cur];
    for (let e = head[cur]; e !== -1; e = next[e]) {
      const v = ev[e];
      if (closed[v]) continue;
      const w = ew[e];
      if (!(w >= 0)) continue;
      const ng = base + w;
      if (ng < gScore[v]) {
        gScore[v] = ng;
        cameEdge[v] = e;
        cameNode[v] = cur;
        push(ng + Math.hypot(nodeX[v] - gx, nodeZ[v] - gz), v);
      }
    }
  }
  if (!found) return null;
  const edges = [];
  let cur = goal;
  let guard = 0;
  while (cur !== start && guard < 5000000) {
    const e = cameEdge[cur];
    if (e < 0) return null;
    edges.push(e);
    cur = cameNode[cur];
    guard += 1;
  }
  if (cur !== start) return null;
  edges.reverse();
  return { edges, weight: gScore[goal] };
}

// Trace geometrique (points X/Z du jeu) d'une suite d'aretes.
function edgesToPoints(edges) {
  const { geo, eu, eStart, eCount, nodeLon, nodeLat } = net;
  const pts = [];
  for (const e of edges) {
    const si = eStart[e];
    const pc = eCount[e];
    if (pc < 1) continue;
    const from = eu[e];
    const firstLon = geo[si];
    const firstLat = geo[si + 1];
    const lastLon = geo[si + (pc - 1) * 2];
    const lastLat = geo[si + (pc - 1) * 2 + 1];
    const dFirst = Math.hypot(firstLon - nodeLon[from], firstLat - nodeLat[from]);
    const dLast = Math.hypot(lastLon - nodeLon[from], lastLat - nodeLat[from]);
    const rev = dLast < dFirst;
    for (let k = 0; k < pc; k++) {
      const idx = rev ? pc - 1 - k : k;
      const p = lonLatToXZ(geo[si + idx * 2], geo[si + idx * 2 + 1]);
      const last = pts[pts.length - 1];
      if (last && Math.abs(last[0] - p[0]) < 0.05 && Math.abs(last[1] - p[1]) < 0.05) continue;
      pts.push(p);
    }
  }
  return pts;
}

// Point de depart reel de la geometrie d'une arete dans le sens de circulation u -> v.
// (Le noeud du graphe peut etre decale de quelques unites dans un prefab : on prend le
// point du trace, pour que l'instruction tombe exactement sur la polyligne affichee.)
function edgeStartPoint(e) {
  const { geo, eStart, eCount, nodeLon, nodeLat, eu } = net;
  const si = eStart[e];
  const pc = eCount[e];
  if (pc < 1) return [0, 0];
  const firstLon = geo[si];
  const firstLat = geo[si + 1];
  const lastLon = geo[si + (pc - 1) * 2];
  const lastLat = geo[si + (pc - 1) * 2 + 1];
  const from = eu[e];
  const rev = Math.hypot(lastLon - nodeLon[from], lastLat - nodeLat[from]) < Math.hypot(firstLon - nodeLon[from], firstLat - nodeLat[from]);
  const idx = rev ? pc - 1 : 0;
  return lonLatToXZ(geo[si + idx * 2], geo[si + idx * 2 + 1]);
}

// Vecteurs de direction (repere X/Z du jeu) au debut et a la fin d'une arete, dans le
// sens de circulation u -> v (la geometrie peut etre stockee dans l'autre sens).
function edgeDirs(e) {
  const { geo, eStart, eCount, nodeLon, nodeLat, eu } = net;
  const si = eStart[e];
  const pc = eCount[e];
  if (pc < 2) return null;
  const firstLon = geo[si];
  const firstLat = geo[si + 1];
  const lastLon = geo[si + (pc - 1) * 2];
  const lastLat = geo[si + (pc - 1) * 2 + 1];
  const from = eu[e];
  const rev = Math.hypot(lastLon - nodeLon[from], lastLat - nodeLat[from]) < Math.hypot(firstLon - nodeLon[from], firstLat - nodeLat[from]);
  const at = (k) => {
    const idx = rev ? pc - 1 - k : k;
    return lonLatToXZ(geo[si + idx * 2], geo[si + idx * 2 + 1]);
  };
  const p0 = at(0);
  const p1 = at(pc - 1);
  let a = p0;
  let b = p1;
  for (let k = 1; k < pc; k++) {
    const p = at(k);
    if (Math.hypot(p[0] - p0[0], p[1] - p0[1]) > 0.05) { a = p; break; }
  }
  for (let k = pc - 2; k >= 0; k--) {
    const p = at(k);
    if (Math.hypot(p[0] - p1[0], p[1] - p1[1]) > 0.05) { b = p; break; }
  }
  return { start: [a[0] - p0[0], a[1] - p0[1]], end: [p1[0] - b[0], p1[1] - b[1]] };
}

// Angle signe (degres, positif = a droite) entre l'arete precedente et l'arete courante au noeud.
function turnInfo(edges, i) {
  if (i <= 0) return null;
  const a = edgeDirs(edges[i - 1]);
  const b = edgeDirs(edges[i]);
  if (!a || !b) return null;
  const la = Math.hypot(a.end[0], a.end[1]);
  const lb = Math.hypot(b.start[0], b.start[1]);
  if (la < 1e-6 || lb < 1e-6) return null;
  const ux = a.end[0] / la;
  const uz = a.end[1] / la;
  const vx = b.start[0] / lb;
  const vz = b.start[1] / lb;
  const cross = ux * vz - uz * vx;
  const dot = ux * vx + uz * vz;
  return { angle: (Math.atan2(cross, dot) * 180) / Math.PI };
}

// Points d'une arete dans le sens de circulation u -> v (geometrie reelle).
function edgePoints(e) {
  const { geo, eStart, eCount, nodeLon, nodeLat, eu } = net;
  const si = eStart[e];
  const pc = eCount[e];
  if (pc < 1) return [];
  const from = eu[e];
  const firstLon = geo[si];
  const firstLat = geo[si + 1];
  const lastLon = geo[si + (pc - 1) * 2];
  const lastLat = geo[si + (pc - 1) * 2 + 1];
  const rev = Math.hypot(lastLon - nodeLon[from], lastLat - nodeLat[from]) < Math.hypot(firstLon - nodeLon[from], firstLat - nodeLat[from]);
  const pts = [];
  for (let k = 0; k < pc; k++) {
    const idx = rev ? pc - 1 - k : k;
    const p = lonLatToXZ(geo[si + idx * 2], geo[si + idx * 2 + 1]);
    const last = pts[pts.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 0.05 && Math.abs(last[1] - p[1]) < 0.05) continue;
    pts.push(p);
  }
  return pts;
}

// Virage reel de l'itineraire au debut de l'arete edges[i] : angle signe (degres,
// positif = a droite) entre la direction d'arrivee (fenetre 'back' unites avant) et
// la direction prise 'ahead' unites plus loin le long du trace. Sert a classer les
// intersections sans code de manoeuvre d'apres la geometrie reelle de l'itineraire.
function routeTurnAngle(ptsList, i, back, ahead) {
  const cur = ptsList[i];
  if (!cur || cur.length < 2) return null;
  const start = cur[0];
  // Point d'arrivee : remonte les aretes precedentes jusqu'a 'back' unites.
  let prev = start;
  let acc = 0;
  for (let k = i - 1; k >= 0 && acc < back; k--) {
    const p = ptsList[k];
    if (!p || p.length < 2) continue;
    for (let j = p.length - 1; j >= 0; j--) {
      const d = Math.hypot(prev[0] - p[j][0], prev[1] - p[j][1]);
      if (d < 1e-6) continue;
      acc += d;
      prev = p[j];
      if (acc >= back) break;
    }
  }
  if (acc < 1) return null; // debut d'itineraire : pas de direction d'arrivee fiable
  const inPt = prev;
  // Point vise : avance dans l'arete puis les suivantes jusqu'a 'ahead' unites.
  prev = start;
  acc = 0;
  for (let k = i; k < ptsList.length && acc < ahead; k++) {
    const p = ptsList[k];
    if (!p || p.length < 2) continue;
    for (let j = 1; j < p.length; j++) {
      const d = Math.hypot(prev[0] - p[j][0], prev[1] - p[j][1]);
      if (d < 1e-6) continue;
      acc += d;
      prev = p[j];
      if (acc >= ahead) break;
    }
  }
  if (acc < 5) return null;
  const outPt = prev;
  const ix = start[0] - inPt[0];
  const iz = start[1] - inPt[1];
  const ox = outPt[0] - start[0];
  const oz = outPt[1] - start[1];
  const li = Math.hypot(ix, iz);
  const lo = Math.hypot(ox, oz);
  if (li < 0.01 || lo < 0.01) return null;
  return (Math.atan2(ix * oz - iz * ox, ix * ox + iz * oz) * 180) / Math.PI;
}

// Seuil de virage (degres) et fenetre (unites ETS2) pour classer une intersection
// sans code : la route tourne nettement dans les ~550 m qui suivent le noeud.
const ROUTE_TURN_MIN_DEG = 35;
const ROUTE_TURN_AHEAD = 45;

// Instructions reelles aux intersections a partir des manoeuvres du graphe ETS2 :
// 1 gauche, 2 droite, 3 rond-point (numero de sortie), 5 sortie d'autoroute (gauche/droite
// selon la geometrie), 6 garder a gauche, 7 garder a droite ; un noeud a 3 routes ou plus
// ou l'itineraire continue tout droit donne « tout droit ». Sans code de manoeuvre, le
// virage est mesure sur la geometrie reelle de l'itineraire (bretelles, sorties non
// codees) : droite/gauche/demi-tour au lieu de « tout droit ». Les aretes de rond-point
// consecutives sont regroupees en une seule instruction avec le numero de sortie.
function buildManeuvers(edges) {
  const { eMan, eExit, eu, outDeg } = net;
  const ptsList = edges.map(edgePoints);
  const out = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    const u = eu[e];
    const man = eMan[e] | 0;
    if (man === 3) {
      let exit = eExit[e] | 0;
      if (exit === -3) exit = 1;
      else if (exit < 0) exit = -exit;
      const p = edgeStartPoint(e);
      out.push({ x: round1(p[0]), z: round1(p[1]), type: 'roundabout', exit: exit > 0 ? exit : 0 });
      while (i + 1 < edges.length && (eMan[edges[i + 1]] | 0) === 3) i += 1;
      continue;
    }
    const info = turnInfo(edges, i);
    let type = '';
    if (man === 1) type = 'left';
    else if (man === 2) type = 'right';
    else if (man === 4) type = 'uturn';
    else if (man === 5) type = info && info.angle < 0 ? 'left' : 'right';
    else if (man === 6) type = 'left';
    else if (man === 7) type = 'right';
    if (info && Math.abs(info.angle) >= 150 && man !== 5 && man !== 6 && man !== 7) type = 'uturn';
    if (!type && outDeg[u] >= 3) {
      const turn = routeTurnAngle(ptsList, i, 10, ROUTE_TURN_AHEAD);
      if (turn != null && Math.abs(turn) >= 150) type = 'uturn';
      else if (turn != null && turn >= ROUTE_TURN_MIN_DEG) type = 'right';
      else if (turn != null && turn <= -ROUTE_TURN_MIN_DEG) type = 'left';
      else type = 'straight';
    }
    if (type) {
      const p = edgeStartPoint(e);
      out.push({ x: round1(p[0]), z: round1(p[1]), type });
    }
  }
  return out;
}

// Simplification Douglas-Peucker (tolerance en unites monde ETS2).
function simplify(points, tol) {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack = [[0, points.length - 1]];
  const tol2 = tol * tol;
  while (stack.length) {
    const [a, b] = stack.pop();
    if (b - a < 2) continue;
    const ax = points[a][0];
    const az = points[a][1];
    const bx = points[b][0];
    const bz = points[b][1];
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    let maxD = -1;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      const px = points[i][0] - ax;
      const pz = points[i][1] - az;
      let d;
      if (len2 < 1e-9) {
        d = px * px + pz * pz;
      } else {
        const t = Math.max(0, Math.min(1, (px * dx + pz * dz) / len2));
        const ex = px - t * dx;
        const ez = pz - t * dz;
        d = ex * ex + ez * ez;
      }
      if (d > maxD) { maxD = d; maxI = i; }
    }
    if (maxD > tol2 && maxI > 0) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const out = [];
  for (let i = 0; i < points.length; i++) if (keep[i]) out.push(points[i]);
  return out;
}

const round1 = (v) => Math.round(v * 10) / 10;

/*
 * Itineraire routier de (fromX, fromZ) vers (toX, toZ).
 * Retourne { points: [[x,z], ...], lengthUnits, startSnap, endSnap } ou null.
 */
function route(fromX, fromZ, toX, toZ) {
  if (!status.loaded || !net) return null;
  if (![fromX, fromZ, toX, toZ].every((v) => Number.isFinite(v))) return null;
  const starts = nearestNodes(fromX, fromZ, 6);
  const goals = nearestNodes(toX, toZ, 5);
  if (!starts.length || !goals.length) return null;
  // On choisit le depart qui donne le trajet total le plus court (raccord de depart +
  // route + raccord d'arrivee). Sinon le premier noeud essaye peut etre derriere le
  // camion et imposer un crochet en sens inverse au debut du trace. On affine ensuite
  // avec les autres noeuds d'arrivee proches pour le depart retenu.
  let bestStart = null;
  for (const s of starts) {
    for (const g of goals) {
      const r = astar(s.node, g.node);
      if (!r) continue;
      const total = s.dist + r.weight + g.dist;
      if (!bestStart || total < bestStart.total) bestStart = { total, s, g, r };
      break;
    }
  }
  if (!bestStart) return null;
  let best = bestStart;
  for (const g of goals) {
    if (g === bestStart.g) continue;
    const r = astar(bestStart.s.node, g.node);
    if (!r) continue;
    const total = bestStart.s.dist + r.weight + g.dist;
    if (total < best.total) best = { total, s: bestStart.s, g, r };
  }
  const sol = best.r;
  const raw = sol.edges.length ? edgesToPoints(sol.edges) : [];
  const full = [[fromX, fromZ], ...raw, [toX, toZ]];
  if (full.length < 2) return null;
  // Tolerance 0,2 unite (~2,5 m) : le trace brut d'ETS2 est deja lisse, une tolerance
  // plus large (2 unites) creait de faux angles nets dans les virages et les bretelles.
  const simple = simplify(full, 0.2);
  const points = simple.map((p) => [round1(p[0]), round1(p[1])]);
  return {
    points,
    maneuvers: buildManeuvers(sol.edges),
    lengthUnits: Math.round(sol.weight),
    startSnap: Math.round(best.s.dist),
    endSnap: Math.round(best.g.dist),
  };
}

function getStatus() {
  return { ...status };
}

module.exports = { ensure, route, getStatus, lonLatToXZ };
