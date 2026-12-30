'use strict';

/*
 * RouteSync — serveur compagnon
 * ---------------------------------------------------------------------------
 * Chaine de donnees reelle :
 *   ETS2 + plugin trucksim-gps-telemetry.dll
 *     -> memoire partagee Local\TSGPSTelemetry
 *     -> lecteur integre RouteSyncTelemetry.exe (dans tools\telemetry-reader)
 *     -> CE serveur : normalisation + WebSocket + REST + fichiers PWA
 *     -> telephone / tablette / PC (http://IP-DU-PC:2000)
 *
 * Chaque champ vient de la telemetrie du jeu ; sinon il vaut null et
 * l'interface affiche "indisponible" ou "--".
 */

const http = require('http');
const https = require('https');
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const roads = require('./roads.js');

// La version vient de package.json (ex. "1.0.0") : c'est elle que la mise a jour
// automatique compare avec le dernier tag publie sur GitHub (ex. v1.0.1).
const APP_VERSION = (() => {
  const pkg = readJson(path.join(__dirname, 'package.json'));
  return String((pkg && pkg.version) || '0.0.0').replace(/^v/i, '');
})();
const PORT = Number(process.env.PORT) || 2000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const ETS2_DATA_DIR = path.join(DATA_DIR, 'ets2');
const TILE_CACHE_DIR = path.join(__dirname, '.cache', 'tiles');
const ROADS_DIR = path.join(__dirname, '.cache', 'roads');
const TRAIL_FILE = path.join(__dirname, '.cache', 'trail.json');
const MAP_VERSION = process.env.ETS2_MAP_VERSION || '1.62';
const ENV_TOKEN = String(process.env.ROUTESYNC_TOKEN || '').trim();
const ENV_ALLOW_PUBLIC = process.env.ALLOW_PUBLIC === '1';
// Configuration modifiable dans Parametres (sans redemarrer) : acces depuis Internet
// (IP publique de la box + redirection de port) et jeton d'acces.
const CONFIG_FILE = path.join(__dirname, '.cache', 'config.json');
const CONFIG_RAW = (() => {
  const data = readJson(CONFIG_FILE);
  return data && typeof data === 'object' ? data : {};
})();
const access = {
  publicAccess: ENV_ALLOW_PUBLIC || CONFIG_RAW.publicAccess === true,
  token: ENV_TOKEN || String(CONFIG_RAW.token || '').trim(),
  publicPort: (() => {
    const p = Number(CONFIG_RAW.publicPort);
    return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : PORT;
  })(),
};
if (access.publicAccess && !access.token) access.token = crypto.randomBytes(16).toString('hex');

function saveConfig() {
  try {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
    const data = readJson(CONFIG_FILE) || {};
    data.publicAccess = access.publicAccess;
    if (!ENV_TOKEN) data.token = access.token;
    data.publicPort = access.publicPort;
    const tmp = `${CONFIG_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, CONFIG_FILE);
  } catch (err) {
    log('error', `Enregistrement de la configuration impossible : ${err.message}`);
  }
}
if (access.publicAccess && !ENV_TOKEN) saveConfig();
const ALLOWED_ORIGINS = String(process.env.ROUTESYNC_ORIGINS || '')
  .split(',').map((s) => s.trim()).filter(Boolean);
const TLS_CERT = process.env.TLS_CERT || '';
const TLS_KEY = process.env.TLS_KEY || '';
const TELEM_AUTOSTART = process.env.ROUTESYNC_TELEM_AUTOSTART !== '0';
// Lecteur de telemetrie integre a RouteSync : lit la memoire partagee du plugin ETS2
// et ecrit une ligne JSON par rafraichissement (aucun serveur externe installe sur le PC).
const TELEM_READER_EXE = process.env.ROUTESYNC_TELEMETRY_READER
  || path.join(__dirname, 'tools', 'telemetry-reader', 'RouteSyncTelemetry.exe');
// HTTPS pour installer l'application sur le telephone (Chrome) : Tailscale Funnel.
const TAILSCALE_EXE = process.env.TAILSCALE_EXE
  || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe');
const HTTPS_PORT = 443;
const LEGACY_HTTPS_PORT = 8443;

const FALLBACK_MAP_INFO = { x1: -113177.305, x2: 97925.63, y1: -122648.086, y2: 88454.85, minZoom: 0, maxZoom: 8 };

// Meme decoupage de tuiles que ETS2-map-toolkit (carte ETS2 officielle rendue par TsMap).
const TILE_URLS = [
  'https://raw.githubusercontent.com/nulijiazaizhong/ETS2-map-toolkit/main/data/maps/{version}/ETS2/Europe/{z}/{x}/{y}.png',
  'https://cdn.jsdelivr.net/gh/nulijiazaizhong/ETS2-map-toolkit@main/data/maps/{version}/ETS2/Europe/{z}/{x}/{y}.png',
];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

/* ===================== Journal technique ===================== */

const LOGS = [];
const MAX_LOGS = 80;

function log(level, message) {
  const entry = { t: Date.now(), level, message: String(message).slice(0, 400) };
  LOGS.push(entry);
  if (LOGS.length > MAX_LOGS) LOGS.shift();
  const line = `[${level}] ${entry.message}`;
  if (level === 'error') console.error(line);
  else console.log(line);
}

/* ===================== Donnees ETS2 (villes, carte) ===================== */

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (_) {
    return null;
  }
}

const MAP_INFO = readJson(path.join(ETS2_DATA_DIR, 'TileMapInfo.json')) || FALLBACK_MAP_INFO;
const CITIES_RAW = readJson(path.join(ETS2_DATA_DIR, 'Cities.json')) || [];
const MAX_TILE_ZOOM = Number.isFinite(Number(MAP_INFO.maxZoom)) ? Number(MAP_INFO.maxZoom) : 8;
// Secteurs reels de la carte (grille de 4000 unites) : chaque secteur appartient a une archive.
const DLC_SECTORS = readJson(path.join(ETS2_DATA_DIR, 'DlcSectors.json')) || [];
const MAP_DLC_ARCHIVES = [...new Set(DLC_SECTORS.map((sector) => sector && sector.Archive).filter(Boolean))];
const MAP_BACKGROUND = readJson(path.join(ETS2_DATA_DIR, 'Background.json')) || null;

function normalizeName(value) {
  return String(value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const cityByAlias = new Map();
for (const city of CITIES_RAW) {
  const aliases = [city.Name, ...Object.values(city.LocalizedNames || {})];
  for (const alias of aliases) {
    const key = normalizeName(alias);
    if (key && !cityByAlias.has(key)) cityByAlias.set(key, city);
  }
}

function cityZoneRadius(city) {
  const w = Number(city.Width) || 0;
  const h = Number(city.Height) || 0;
  return Math.round(Math.hypot(w, h) / 2);
}

function findCity(name) {
  const city = cityByAlias.get(normalizeName(name));
  if (!city) return null;
  return {
    name: city.Name,
    x: Number(city.CenterX),
    z: Number(city.CenterY),
    radius: cityZoneRadius(city),
  };
}

const CITY_LIST = CITIES_RAW.map((city) => {
  const localized = city.LocalizedNames || {};
  const display = localized.fr_fr || city.Name;
  const aliases = [...new Set([city.Name, localized.fr_fr, localized.en_gb].filter(Boolean))];
  return { n: display, a: aliases, x: Number(city.CenterX), z: Number(city.CenterY), archive: city.SourceArchive || 'base_map.scs' };
});

/* ===================== Normalisation telemetrie ETS2 ===================== */

const asNumber = (value) => {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};
const asText = (value) => (typeof value === 'string' ? value.trim() : '');
const round = (n, d = 1) => (n === null ? null : Math.round(n * 10 ** d) / 10 ** d);

/* ===================== Entrepots ETS2 (point de livraison reel) ===================== */

// La telemetrie ne donne que la ville et l'entreprise de destination
// (destinationCityId / destinationCompanyId), jamais de coordonnees. Ce fichier
// contient la position reelle de chaque entrepot (entreprise) du jeu, en
// coordonnees "geo" Mercator (meme repere que le reseau routier de roads.js).
// Source : donnees de carte TruckNav-Maps (map-data/search.json, projet
// Rares-Muntean/TruckNav-Maps), extraites dans data/ets2/Companies.json.
// Chaque position convertie tombe sur un carrefour du reseau routier ETS2
// (verifie : distance 0 a quelques unites).
const MAP_MERCATOR_R = 300000;

function geoPointToGame(lonDeg, latDeg) {
  const x = (lonDeg * Math.PI / 180) * MAP_MERCATOR_R;
  const yMerc = Math.log(Math.tan(((latDeg * Math.PI / 180) + Math.PI / 2) / 2));
  return [x, -yMerc * MAP_MERCATOR_R];
}

const COMPANIES_RAW = readJson(path.join(ETS2_DATA_DIR, 'Companies.json')) || [];
const companiesBySprite = new Map();
const companiesByName = new Map();
for (const raw of COMPANIES_RAW) {
  const sprite = asText(raw.s).toLowerCase();
  const cityId = asText(raw.t).toLowerCase();
  const name = asText(raw.n);
  const gx = asNumber(raw.x);
  const gy = asNumber(raw.y);
  if (!sprite || !cityId || !name || gx === null || gy === null) continue;
  const game = geoPointToGame(gx, gy);
  const entry = { sprite, name, nameKey: normalizeName(name), cityName: asText(raw.c), cityId, x: game[0], z: game[1] };
  if (!companiesBySprite.has(sprite)) companiesBySprite.set(sprite, []);
  companiesBySprite.get(sprite).push(entry);
  if (!companiesByName.has(entry.nameKey)) companiesByName.set(entry.nameKey, []);
  companiesByName.get(entry.nameKey).push(entry);
}

// Retrouve l'entrepot de destination : entreprise + ville de la telemetrie.
// Renvoie null si l'entreprise est inconnue (mods, DLC non couverts) : le
// marqueur retombe alors sur le centre-ville.
function findDepot(companyId, companyName, cityId, city) {
  let candidates = companiesBySprite.get(asText(companyId).toLowerCase()) || [];
  if (!candidates.length) {
    const key = normalizeName(companyName);
    if (key) candidates = companiesByName.get(key) || [];
  }
  if (!candidates.length) return null;
  const cityKey = asText(cityId).toLowerCase();
  if (cityKey) {
    const sameCity = candidates.filter((c) => c.cityId === cityKey);
    if (sameCity.length) candidates = sameCity;
    else if (!city || !Number.isFinite(city.x) || !Number.isFinite(city.z)) return null;
  }
  if (candidates.length === 1) return candidates[0];
  if (!city || !Number.isFinite(city.x) || !Number.isFinite(city.z)) return cityKey ? candidates[0] : null;
  // Plusieurs entrepots possibles (meme enseigne dans plusieurs villes, ou
  // plusieurs depots dans la ville) : on prend le plus proche de la ville.
  let best = null;
  let bestDist = Infinity;
  for (const c of candidates) {
    const d = Math.hypot(c.x - city.x, c.z - city.z);
    if (d < bestDist) { bestDist = d; best = c; }
  }
  if (cityKey && best.cityId === cityKey) return best;
  return best && bestDist <= 8000 ? best : null;
}

// Les dates "jeu" de la telemetrie sont encodees en l'an 1 :
//   "0001-01-08T02:48:00Z"        -> date/heure du jeu
//   "0001-01-01T01:30:00Z"        -> duree de 1 h 30 (navigation.estimatedTime)
// Renvoie le nombre de minutes depuis 0001-01-01T00:00.
function year1Minutes(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?/.exec(value);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hh = Number(m[4]);
  const mm = Number(m[5]);
  const ss = Number(m[6] || 0);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const cum = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const days = (year - 1) * 365 + cum[month - 1] + (day - 1);
  return days * 1440 + hh * 60 + mm + ss / 60;
}

function formatGameClock(minutes) {
  if (minutes === null) return null;
  const total = Math.floor(minutes);
  const day = Math.floor(total / 1440) + 1;
  const hh = String(Math.floor((total % 1440) / 60)).padStart(2, '0');
  const mm = String(total % 60).padStart(2, '0');
  return { day, hhmm: `${hh}:${mm}`, label: day > 1 ? `Jour ${day} · ${hh}:${mm}` : `${hh}:${mm}` };
}

function formatDuration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `${h} h ${String(m).padStart(2, '0')}`;
  return `${m} min`;
}

// Le cap du SDK est en tours [0,1) : 0 = nord, 0,25 = ouest (sens anti-horaire).
// La boussole CSS tourne dans le sens horaire depuis le nord.
function headingToDeg(unit) {
  if (unit === null) return null;
  const turns = ((unit % 1) + 1) % 1;
  return Math.round((360 - turns * 360) % 360 * 10) / 10;
}

/* --- Suivi d'etat (evenements, donnees figees) --- */

const tracker = {
  prevFlags: null,        // etat precedent des evenements "toggle" du SDK
  suppressJob: false,     // vrai apres une livraison/annulation tant que onJob reste vrai
  suppressedKey: '',
  event: null,            // dernier evenement reel (livraison terminee / annulee)
  eventSeq: 0,
  lastProgressAt: 0,
  lastSignature: '',
  connected: false,
  paused: false,
};

function jobSignature(job) {
  return [asText(job && job.cargoId), asText(job && job.sourceCityId), asText(job && job.destinationCityId), asText(job && job.destinationCompanyId)].join('|');
}

function buildState(raw, meta) {
  const now = Date.now();
  const base = {
    ts: now,
    status: 'offline',
    live: false,
    source: {
      url: 'Lecteur intégré RouteSync (RouteSyncTelemetry.exe)',
      reachable: Boolean(meta.reachable),
      latencyMs: meta.latencyMs ?? null,
      lastOkAgoS: meta.lastOkAt ? Math.round((now - meta.lastOkAt) / 1000) : null,
      lastError: meta.lastError || null,
    },
    game: { name: null, version: null, pluginVersion: null, connected: false, paused: false, timeMinutes: null, timeText: null, timeLabel: null, timeScale: null },
    position: null,
    navigation: null,
    job: null,
    truck: null,
    trailer: null,
    trailerAttached: false,
    event: tracker.event && now - tracker.event.at < 10000 ? tracker.event : null,
  };

  if (!meta.reachable || !raw || typeof raw !== 'object') {
    tracker.connected = false;
    tracker.prevFlags = null;
    return base;
  }

  const game = raw.game || {};
  const truckRaw = raw.truck || {};
  const navRaw = raw.navigation || {};
  const jobRaw = raw.job || {};
  const gpRaw = raw.gameplay || {};
  const gpDetails = gpRaw.jobDeliveredDetails || {};
  const gcDetails = gpRaw.jobCancelledDetails || {};

  const gameMin = year1Minutes(game.time);
  if (gameMin !== null) {
    base.game.timeMinutes = Math.round(gameMin);
    const clock = formatGameClock(gameMin);
    base.game.timeText = clock.hhmm;
    base.game.timeLabel = clock.label;
  }
  base.game.name = asText(game.gameName) || null;
  base.game.version = asText(game.version) || null;
  base.game.pluginVersion = asText(game.telemetryPluginVersion) || null;
  base.game.timeScale = asNumber(game.timeScale);
  base.game.paused = game.paused === true;
  base.game.connected = game.connected === true;

  if (!base.game.connected) {
    // Jeu ferme / plugin inactif : on ne montre aucune ancienne donnee.
    tracker.connected = false;
    tracker.prevFlags = null;
    base.status = 'waiting';
    return base;
  }

  // --- Suivi de la progression (pour detecter des donnees figees) ---
  const pos = truckRaw.placement || {};
  const px = asNumber(pos.x);
  const pz = asNumber(pos.z);
  const ph = asNumber(pos.heading);
  const signature = [
    gameMin !== null ? Math.floor(gameMin) : '',
    asNumber(truckRaw.odometer),
    asNumber(truckRaw.engineRpm),
    px !== null ? Math.round(px * 10) : '',
    pz !== null ? Math.round(pz * 10) : '',
    asNumber(truckRaw.fuel),
    asNumber(navRaw.estimatedDistance),
  ].join('|');
  if (!tracker.connected || signature !== tracker.lastSignature) {
    tracker.lastSignature = signature;
    tracker.lastProgressAt = now;
  }
  tracker.connected = true;

  // --- Evenements reels (drapeaux "toggle" du SDK) ---
  const flags = {
    jobDelivered: gpRaw.jobDelivered === true,
    jobCancelled: gpRaw.jobCancelled === true,
    jobFinished: gpRaw.jobFinished === true,
  };
  const prev = tracker.prevFlags;
  if (prev) {
    if (flags.jobDelivered !== prev.jobDelivered) {
      tracker.eventSeq += 1;
      tracker.event = {
        id: tracker.eventSeq,
        type: 'delivered',
        at: now,
        revenue: asNumber(gpDetails.revenue),
        distanceKm: round(asNumber(gpDetails.distanceKm), 1),
        cargoDamagePct: gpDetails.cargoDamage !== undefined ? Math.round((asNumber(gpDetails.cargoDamage) || 0) * 1000) / 10 : null,
        earnedXp: asNumber(gpDetails.earnedXp),
        autoParked: gpDetails.autoParked === true,
      };
      tracker.suppressJob = true;
      tracker.suppressedKey = jobSignature(jobRaw);
      log('info', 'Evenement jeu : livraison terminee');
    } else if (flags.jobCancelled !== prev.jobCancelled) {
      tracker.eventSeq += 1;
      tracker.event = {
        id: tracker.eventSeq,
        type: 'cancelled',
        at: now,
        penalty: asNumber(gcDetails.penalty),
      };
      tracker.suppressJob = true;
      tracker.suppressedKey = jobSignature(jobRaw);
      log('info', 'Evenement jeu : livraison annulee');
    }
  }
  tracker.prevFlags = flags;

  const onJob = gpRaw.onJob === true;
  if (!onJob) tracker.suppressJob = false;
  else if (tracker.suppressJob && jobSignature(jobRaw) !== tracker.suppressedKey) tracker.suppressJob = false;

  // --- Statut ---
  const scale = Math.max(1, asNumber(game.timeScale) || 1);
  // Le temps de jeu avance d'une minute toutes les (60 / timeScale) secondes reelles.
  const staleLimitMs = Math.max(10000, Math.ceil((60000 / scale) * 2.5));
  const frozenFor = now - tracker.lastProgressAt;
  if (base.game.paused) {
    base.status = 'paused';
  } else if (frozenFor > staleLimitMs) {
    base.status = 'stale';
  } else {
    base.status = 'connected';
  }
  base.live = base.status === 'connected' || base.status === 'paused';

  // --- Position / camion / navigation (uniquement quand les donnees sont utilisables) ---
  if (base.live) {
    if (px !== null && pz !== null) {
      base.position = {
        x: round(px, 2),
        y: round(asNumber(pos.y), 2),
        z: round(pz, 2),
        heading: ph,
        headingDeg: headingToDeg(ph),
      };
    }

    const fuel = asNumber(truckRaw.fuel);
    const fuelCap = asNumber(truckRaw.fuelCapacity);
    base.truck = {
      make: asText(truckRaw.make) || null,
      model: asText(truckRaw.model) || null,
      licensePlate: asText(truckRaw.licensePlate) || null,
      speedKph: round(asNumber(truckRaw.speed), 1),
      gear: asNumber(truckRaw.displayedGear) !== null ? asNumber(truckRaw.displayedGear) : asNumber(truckRaw.gear),
      selectedGear: asNumber(truckRaw.gear),
      forwardGears: asNumber(truckRaw.forwardGears),
      rpm: round(asNumber(truckRaw.engineRpm), 0),
      rpmMax: round(asNumber(truckRaw.engineRpmMax), 0),
      fuelL: round(fuel, 1),
      fuelCapacityL: round(fuelCap, 1),
      fuelPct: fuel !== null && fuelCap !== null && fuelCap > 0 ? round((fuel / fuelCap) * 100, 1) : null,
      cruiseControlOn: truckRaw.cruiseControlOn === true,
      cruiseControlSpeedKph: truckRaw.cruiseControlOn === true ? round(asNumber(truckRaw.cruiseControlSpeed), 0) : null,
      engineOn: truckRaw.engineOn === true,
      odometerKm: round(asNumber(truckRaw.odometer), 1),
    };

    const trailerRaw = Array.isArray(raw.trailers) ? raw.trailers.find((t) => t && t.attached === true) : null;
    base.trailerAttached = Boolean(trailerRaw);
    if (trailerRaw) {
      const dmg = asNumber(trailerRaw.cargoDamage);
      base.trailer = {
        name: asText(trailerRaw.name) || null,
        brand: asText(trailerRaw.brand) || null,
        licensePlate: asText(trailerRaw.licensePlate) || null,
        cargoDamagePct: dmg !== null ? round(dmg * 100, 1) : null,
      };
    }

    const navDist = asNumber(navRaw.estimatedDistance);
    const navTimeMin = year1Minutes(navRaw.estimatedTime);
    const navLimit = asNumber(navRaw.speedLimit);
    base.navigation = {
      active: navDist !== null && navDist > 0,
      distanceM: navDist !== null && navDist > 0 ? Math.round(navDist) : null,
      etaSec: navTimeMin !== null && navDist !== null && navDist > 0 ? Math.round((navTimeMin - year1Minutes('0001-01-01T00:00:00') || 0) * 60) : null,
      speedLimitKph: navLimit !== null && navLimit > 0 ? Math.round(navLimit) : null,
    };

    // --- Livraison active ---
    const destCity = asText(jobRaw.destinationCity);
    const srcCity = asText(jobRaw.sourceCity);
    const cargo = asText(jobRaw.cargo);
    const jobActive = onJob && !tracker.suppressJob && Boolean(destCity || cargo);
    if (jobActive) {
      const deadlineMin = year1Minutes(jobRaw.deadlineTime);
      const startMin = year1Minutes('0001-01-01T00:00:00');
      const remainingMinGame = deadlineMin !== null && gameMin !== null && deadlineMin > startMin ? Math.round(deadlineMin - gameMin) : null;
      const dest = findCity(destCity);
      const src = findCity(srcCity);
      // Point de livraison reel : l'entrepot de l'entreprise de destination
      // (pas le centre-ville). Repli sur la ville si l'entreprise est inconnue.
      const depot = findDepot(jobRaw.destinationCompanyId, jobRaw.destinationCompany, jobRaw.destinationCityId, dest);
      base.job = {
        active: true,
        sourceCity: srcCity || null,
        sourceCompany: asText(jobRaw.sourceCompany) || null,
        destCity: destCity || null,
        destCompany: asText(jobRaw.destinationCompany) || null,
        destX: depot ? depot.x : (dest ? dest.x : null),
        destZ: depot ? depot.z : (dest ? dest.z : null),
        destPoint: depot ? 'depot' : (dest ? 'city' : null),
        destRadius: dest ? dest.radius : null,
        sourceX: src ? src.x : null,
        sourceZ: src ? src.z : null,
        cargo: cargo || null,
        cargoId: asText(jobRaw.cargoId) || null,
        cargoMassKg: asNumber(jobRaw.cargoMass),
        unitCount: asNumber(jobRaw.unitCount),
        plannedDistanceKm: asNumber(jobRaw.plannedDistanceKm),
        income: asNumber(jobRaw.income),
        market: asText(jobRaw.jobMarket) || null,
        deadlineMinutes: deadlineMin !== null && deadlineMin > startMin ? Math.round(deadlineMin) : null,
        deadlineLabel: deadlineMin !== null && deadlineMin > startMin ? formatGameClock(deadlineMin).label : null,
        remainingInGameMin: remainingMinGame,
        remainingInGameLabel: remainingMinGame !== null ? formatDuration(Math.abs(remainingMinGame) * 60) : null,
        late: remainingMinGame !== null ? remainingMinGame < 0 : null,
        cargoDamagePct: base.trailer && base.trailer.cargoDamagePct !== null ? base.trailer.cargoDamagePct : null,
      };
    }
  }

  return base;
}

/* ===================== Trace parcouru (bleu) et itineraire (bleu clair) ===================== */

const TRAIL_MIN_STEP = 15; // unites monde entre deux points enregistres
const TRAIL_MAX_POINTS = 30000; // limite memoire / taille du fichier
const TRAIL_JUMP = 800; // saut plus grand = teleportation -> nouveau segment
const ROUTE_MOVE = 120; // le camion a assez bouge -> trace bleu recalcule
const ROUTE_REFRESH_MS = 15000;

const trail = { version: 0, segments: [], count: 0, loaded: false, dirty: false, lastSaveAt: 0, lastAdded: null };

function loadTrail() {
  if (trail.loaded) return;
  trail.loaded = true;
  const data = readJson(TRAIL_FILE);
  if (!data || !Array.isArray(data.segments)) return;
  const segs = [];
  let count = 0;
  for (const seg of data.segments) {
    if (!Array.isArray(seg)) continue;
    const clean = [];
    for (const p of seg) {
      if (Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]) && Math.abs(p[0]) < 1e6 && Math.abs(p[1]) < 1e6) {
        clean.push([round(p[0], 1), round(p[1], 1)]);
      }
    }
    if (clean.length) { segs.push(clean); count += clean.length; }
  }
  trail.segments = segs;
  trail.count = count;
  const v = Number(data.version);
  trail.version = Number.isFinite(v) ? Math.round(v) : 1;
}

function saveTrail() {
  if (!trail.loaded) return;
  trail.dirty = false;
  trail.lastSaveAt = Date.now();
  try {
    fs.mkdirSync(path.dirname(TRAIL_FILE), { recursive: true });
    const tmp = `${TRAIL_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: trail.version, segments: trail.segments }));
    fs.renameSync(tmp, TRAIL_FILE);
  } catch (err) {
    log('error', `Enregistrement du trace parcouru impossible : ${err.message}`);
  }
}

function trimTrail() {
  while (trail.count > TRAIL_MAX_POINTS && trail.segments.length > 1) {
    const first = trail.segments[0];
    const excess = trail.count - TRAIL_MAX_POINTS;
    if (first.length <= excess) { trail.count -= first.length; trail.segments.shift(); }
    else { first.splice(0, excess); trail.count -= excess; }
  }
}

// Ajoute la position courante au trace d'exploration bleu (uniquement sur donnees reelles actives).
function recordTrail(pos) {
  loadTrail();
  const x = round(pos.x, 1);
  const z = round(pos.z, 1);
  const lastSeg = trail.segments[trail.segments.length - 1];
  const last = lastSeg && lastSeg.length ? lastSeg[lastSeg.length - 1] : null;
  if (last) {
    const d = Math.hypot(x - last[0], z - last[1]);
    if (d < TRAIL_MIN_STEP) return;
    if (d > TRAIL_JUMP) trail.segments.push([[x, z]]);
    else lastSeg.push([x, z]);
  } else {
    trail.segments.push([[x, z]]);
  }
  trail.count += 1;
  trimTrail();
  trail.version += 1;
  trail.lastAdded = [x, z];
  trail.dirty = true;
}

function clearTrail() {
  loadTrail();
  trail.segments = [];
  trail.count = 0;
  trail.version += 1;
  trail.lastAdded = null;
  trail.dirty = true;
  saveTrail();
}

const navState = {
  jobKey: '',
  destCity: null,
  points: null,
  maneuvers: null,
  lengthUnits: null,
  originX: null,
  originZ: null,
  computedAt: 0,
  lastAttemptAt: 0,
  routeVersion: 0,
};

function resetRoute() {
  if (!navState.points && !navState.jobKey) return;
  navState.jobKey = '';
  navState.destCity = null;
  navState.points = null;
  navState.maneuvers = null;
  navState.lengthUnits = null;
  navState.originX = null;
  navState.originZ = null;
  navState.computedAt = 0;
  navState.routeVersion += 1;
}

function ensureRoads() {
  const st = roads.getStatus();
  if (st.loaded || st.downloading) return;
  roads.ensure(ROADS_DIR).then((ok) => {
    if (ok) {
      const s = roads.getStatus();
      log('info', `Reseau routier ETS2 pret (${s.edges} routes, ${s.nodes} carrefours) : trace bleu actif`);
    } else {
      log('error', `Reseau routier ETS2 indisponible : ${roads.getStatus().error || 'erreur'}`);
    }
  }).catch(() => { /* deja journalise */ });
}

// Trace bleu : itineraire routier calcule du camion vers la destination de la livraison.
function updateRoute() {
  const job = state.live && state.job && state.job.active ? state.job : null;
  const pos = state.live ? state.position : null;
  if (!job || !pos || job.destX == null || job.destZ == null) {
    resetRoute();
    return;
  }
  const jobKey = [job.sourceCity || '', job.destCity || '', job.cargo || '', job.sourceCompany || '', job.destCompany || '', job.destX, job.destZ].join('|');
  if (jobKey !== navState.jobKey) {
    navState.jobKey = jobKey;
    navState.destCity = job.destCity || null;
    navState.points = null;
    navState.maneuvers = null;
    navState.lengthUnits = null;
    navState.originX = null;
    navState.originZ = null;
    navState.computedAt = 0;
    navState.routeVersion += 1;
  }
  if (!roads.getStatus().loaded) {
    ensureRoads();
    return;
  }
  const now = Date.now();
  if (navState.points) {
    const moved = Math.hypot(pos.x - navState.originX, pos.z - navState.originZ);
    const paused = state.status === 'paused';
    if (moved < ROUTE_MOVE && (paused || now - navState.computedAt < ROUTE_REFRESH_MS)) return;
  }
  if (now - navState.lastAttemptAt < 1200) return;
  navState.lastAttemptAt = now;
  const res = roads.route(pos.x, pos.z, job.destX, job.destZ);
  navState.originX = pos.x;
  navState.originZ = pos.z;
  navState.computedAt = now;
  let changed = false;
  if (res && res.points.length >= 2) {
    const p0 = navState.points && navState.points[0];
    const nextMan = Array.isArray(res.maneuvers) ? res.maneuvers : [];
    changed = !p0 || navState.points.length !== res.points.length || navState.lengthUnits !== res.lengthUnits
      || Math.abs(p0[0] - res.points[0][0]) > 0.15 || Math.abs(p0[1] - res.points[0][1]) > 0.15
      || JSON.stringify(navState.maneuvers || []) !== JSON.stringify(nextMan);
    navState.points = res.points;
    navState.maneuvers = nextMan;
    navState.lengthUnits = res.lengthUnits;
  } else if (navState.points) {
    navState.points = null;
    navState.maneuvers = null;
    navState.lengthUnits = null;
    changed = true;
  }
  navState.destCity = job.destCity || null;
  if (changed) navState.routeVersion += 1;
}

/* ===================== Boucle de collecte telemetrie ===================== */

const sourceMeta = { reachable: false, latencyMs: null, lastOkAt: 0, lastError: null, failures: 0 };
let state = buildState(null, sourceMeta);
let lastBroadcastSig = '';
let lastBroadcastAt = 0;
let telemetryStoppedByUser = false; // arret demande depuis l'application : pas de relance automatique
let telemetryChild = null;          // processus RouteSyncTelemetry.exe (lecteur integre)
let telemetryRaw = null;            // dernier objet JSON recu du lecteur
let telemetryLastLineAt = 0;        // date du dernier objet recu
let telemetrySpawnAt = 0;           // date du dernier lancement du lecteur

function startTelemetryReader() {
  if (telemetryStoppedByUser) return false;
  if (process.platform !== 'win32') return false;
  if (telemetryChild) return true;
  if (!fs.existsSync(TELEM_READER_EXE)) return false;
  telemetrySpawnAt = Date.now();
  try {
    const child = spawn(TELEM_READER_EXE, ['100'], {
      cwd: path.dirname(TELEM_READER_EXE),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    telemetryChild = child;
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim();
        buffer = buffer.slice(idx + 1);
        if (!line) continue;
        try {
          telemetryRaw = JSON.parse(line);
          telemetryLastLineAt = Date.now();
        } catch (_) { /* ligne incomplete : ignoree */ }
      }
      if (buffer.length > 1048576) buffer = '';
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      const text = String(chunk || '').trim();
      if (text) log('error', `Lecteur de telemetrie : ${text.slice(0, 200)}`);
    });
    child.on('error', (err) => { log('error', `Lecteur de telemetrie : ${err.message}`); });
    child.on('exit', (code) => {
      if (telemetryChild === child) telemetryChild = null;
      telemetryRaw = null;
      if (!telemetryStoppedByUser && code) log('error', `Lecteur de telemetrie arrete (code ${code})`);
    });
    log('info', 'Lecteur de telemetrie integre demarre');
    return true;
  } catch (err) {
    log('error', `Lancement du lecteur de telemetrie impossible : ${err.message}`);
    return false;
  }
}

function stopTelemetryReader() {
  const child = telemetryChild;
  telemetryChild = null;
  telemetryRaw = null;
  telemetryLastLineAt = 0;
  if (child) {
    try { child.kill(); } catch (_) { /* deja arrete */ }
  }
}

// Relance automatique du lecteur s'il s'est arrete (sauf arret demande depuis l'application).
function ensureTelemetryReader() {
  if (telemetryStoppedByUser || !TELEM_AUTOSTART || process.platform !== 'win32') return;
  if (telemetryChild) return;
  if (Date.now() - telemetrySpawnAt < 5000) return;
  startTelemetryReader();
}

let polling = false;
async function pollTelemetry() {
  if (polling) return;
  polling = true;
  const started = Date.now();
  let raw = null;
  try {
    ensureTelemetryReader();
    if (telemetryStoppedByUser) throw new Error('Télémétrie arrêtée');
    if (!fs.existsSync(TELEM_READER_EXE)) throw new Error('Lecteur de télémétrie introuvable');
    if (!telemetryChild) throw new Error('Lecteur de télémétrie arrêté');
    if (!telemetryRaw || !telemetryLastLineAt) throw new Error('En attente du lecteur de télémétrie');
    if (Date.now() - telemetryLastLineAt > 1500) throw new Error('Lecteur de télémétrie sans réponse');
    raw = telemetryRaw;
    const wasReachable = sourceMeta.reachable;
    sourceMeta.reachable = true;
    sourceMeta.latencyMs = Date.now() - started;
    sourceMeta.lastOkAt = Date.now();
    sourceMeta.lastError = null;
    sourceMeta.failures = 0;
    if (!wasReachable) log('info', 'Telemetrie prete (lecteur integre)');
  } catch (err) {
    const msg = (err && err.message) || 'Indisponible';
    sourceMeta.failures += 1;
    if (sourceMeta.reachable || (sourceMeta.failures === 1 && Date.now() - telemetrySpawnAt > 1500)) {
      log('error', `Telemetrie indisponible (${msg})`);
    }
    sourceMeta.reachable = false;
    sourceMeta.latencyMs = null;
    sourceMeta.lastError = msg;
    raw = null;
  } finally {
    polling = false;
  }

  const prevStatus = state.status;
  const next = buildState(raw, sourceMeta);
  state = next;

  // Trace bleu (chemin parcouru) et trace bleu clair (itineraire) : donnees reelles uniquement.
  trail.lastAdded = null;
  if (state.live && state.position) {
    recordTrail(state.position);
  }
  updateRoute();
  if (trail.dirty && Date.now() - trail.lastSaveAt > 6000) saveTrail();
  state.routeVersion = navState.routeVersion;
  state.trailVersion = trail.version;
  state.trailCount = trail.count;
  state.trailSegments = trail.segments.length;
  state.trailLast = trail.lastAdded;

  if (next.status !== prevStatus) {
    const labels = { connected: 'Connecte', paused: 'Jeu en pause', waiting: 'Jeu deconnecte', stale: 'Donnees indisponibles', offline: 'Source hors ligne' };
    log('info', `Etat : ${labels[next.status] || next.status}`);
    lastBroadcastSig = ''; // force l'envoi
  }
  broadcast();
}

/* ===================== WebSocket (RFC 6455, serveur -> client) ===================== */

const wsClients = new Set();

function wsFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81; header[1] = 126; header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81; header[1] = 127; header.writeUInt32BE(0, 2); header.writeUInt32BE(payload.length, 6);
  }
  return Buffer.concat([header, payload]);
}

function broadcast() {
  const sig = JSON.stringify({ ...state, ts: 0, source: { reachable: state.source.reachable } });
  const now = Date.now();
  const due = sig !== lastBroadcastSig || now - lastBroadcastAt > 1000;
  if (!due || wsClients.size === 0) return;
  lastBroadcastSig = sig;
  lastBroadcastAt = now;
  const frame = wsFrame(JSON.stringify(state));
  for (const socket of wsClients) {
    try {
      if (!socket.destroyed) socket.write(frame);
    } catch (_) {
      wsClients.delete(socket);
    }
  }
}

function handleUpgrade(req, socket) {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') { socket.end('HTTP/1.1 404 Not Found\r\n\r\n'); return; }
    const wsIp = clientIp(req);
    if (!access.publicAccess && !isPrivateAddress(wsIp)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    if (access.token && !authOk(req, url)) {
      if (authBlocked(wsIp)) { socket.end('HTTP/1.1 429 Too Many Requests\r\n\r\n'); return; }
      noteAuthFailure(wsIp);
      socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n'); return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const accept = crypto.createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.setNoDelay(true);
    wsClients.add(socket);
    socket.on('data', (buf) => {
      // Le client n'envoie rien d'utile : on ferme proprement sur trame Close (0x8) ou Ping (0x9).
      if (!buf.length) return;
      const opcode = buf[0] & 0x0f;
      if (opcode === 0x8) { try { socket.end(Buffer.from([0x88, 0x00])); } catch (_) { /* deja ferme */ } }
    });
    const drop = () => wsClients.delete(socket);
    socket.on('close', drop);
    socket.on('error', drop);
    socket.on('end', drop);
    socket.write(wsFrame(JSON.stringify(state)));
  } catch (_) {
    try { socket.destroy(); } catch (_e) { /* rien */ }
  }
}

/* ===================== Reseau / securite ===================== */

function clientIp(req) {
  let ip = (req.socket && req.socket.remoteAddress) || '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip;
}

function isPrivateAddress(raw) {
  if (!raw) return false;
  let ip = raw;
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return true;
  return false;
}

function isLoopback(raw) {
  if (!raw) return false;
  let ip = raw;
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  return ip === '::1' || ip === '127.0.0.1' || ip.startsWith('127.');
}

function tokenMatches(candidate) {
  if (!access.token) return true;
  const a = Buffer.from(String(candidate || ''));
  const b = Buffer.from(access.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Jeton exige des qu'un jeton existe, sauf depuis le PC lui-meme (loopback, sans proxy)
// pour ne pas s'enfermer dehors quand l'acces public est active depuis le navigateur du PC.
function authOk(req, url) {
  if (!access.token) return true;
  if (tokenMatches(requestToken(req, url))) return true;
  const proxied = Boolean(req.headers['x-forwarded-for'] || req.headers['x-real-ip'] || req.headers.forwarded
    || req.headers['x-forwarded-proto'] || req.headers['x-forwarded-host']);
  return isLoopback(clientIp(req)) && !proxied;
}

// Limite les essais de jeton (40 echecs max par adresse sur 5 minutes).
const authFailures = new Map();
function authBlocked(ip) {
  const e = authFailures.get(ip);
  if (!e) return false;
  if (Date.now() > e.until) { authFailures.delete(ip); return false; }
  return e.count >= 40;
}
function noteAuthFailure(ip) {
  const now = Date.now();
  const e = authFailures.get(ip);
  if (!e || now > e.until) authFailures.set(ip, { count: 1, until: now + 5 * 60 * 1000 });
  else e.count += 1;
  if (authFailures.size > 500) {
    for (const [k, v] of authFailures) if (now > v.until) authFailures.delete(k);
  }
}

function requestToken(req, url) {
  const header = req.headers['x-gps-token'];
  if (typeof header === 'string' && header) return header;
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '');
  return url.searchParams.get('token') || '';
}

function corsHeaders(req) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    return {
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Gps-Token, Authorization',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    };
  }
  return { Vary: 'Origin' };
}

function securityHeaders() {
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  };
}

/* ===================== Parametres serveur (demarrage auto) ===================== */

const STARTUP_DIR = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  : '';
const AUTOSTART_FILE = STARTUP_DIR ? path.join(STARTUP_DIR, 'RouteSync-Server.vbs') : '';

function autostartStatus() {
  if (process.platform !== 'win32' || !AUTOSTART_FILE) return { supported: false, enabled: false };
  return { supported: true, enabled: fs.existsSync(AUTOSTART_FILE) };
}

function setAutostart(enabled) {
  if (process.platform !== 'win32' || !AUTOSTART_FILE) throw new Error('Demarrage automatique disponible uniquement sous Windows');
  if (!enabled) {
    try { fs.unlinkSync(AUTOSTART_FILE); } catch (_) { /* deja absent */ }
    log('info', 'Demarrage automatique du serveur compagnon : desactive');
    return autostartStatus();
  }
  fs.mkdirSync(STARTUP_DIR, { recursive: true });
  const node = process.execPath;
  const entry = path.join(__dirname, 'server.js');
  const vbs = [
    "' RouteSync - demarrage automatique du serveur compagnon (genere par l'application)",
    'Set sh = CreateObject("WScript.Shell")',
    `sh.CurrentDirectory = "${__dirname.replace(/"/g, '""')}"`,
    `sh.Run """${node.replace(/"/g, '""')}"" ""${entry.replace(/"/g, '""')}""", 0, False`,
    '',
  ].join('\r\n');
  fs.writeFileSync(AUTOSTART_FILE, vbs, 'utf8');
  log('info', 'Demarrage automatique du serveur compagnon : active');
  return autostartStatus();
}

function lanUrls() {
  const scheme = tlsEnabled ? 'https' : 'http';
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const ni of list || []) {
      if (ni.family !== 'IPv4' || ni.internal) continue;
      if (isPrivateAddress(ni.address)) urls.push(`${scheme}://${ni.address}:${PORT}`);
    }
  }
  return urls;
}

/* ===================== Acces depuis Internet (IP publique de la box) ===================== */

let publicIpCache = { ip: null, at: 0 };

// IP publique vue de l'exterieur (celle de la box). Cache 10 minutes.
async function getPublicIp(force) {
  if (!force && publicIpCache.ip && Date.now() - publicIpCache.at < 10 * 60 * 1000) return publicIpCache.ip;
  for (const url of ['https://api.ipify.org?format=json', 'https://api64.ipify.org?format=json']) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } });
      if (!res.ok) continue;
      const data = await res.json();
      const ip = String((data && data.ip) || '').trim();
      if (ip.length >= 7 && /^[0-9a-fA-F:.]+$/.test(ip)) {
        publicIpCache = { ip, at: Date.now() };
        return ip;
      }
    } catch (_) { /* service suivant */ }
  }
  return publicIpCache.ip || null;
}

async function accessSummary(forceIp) {
  const scheme = tlsEnabled ? 'https' : 'http';
  const tokenQuery = access.token ? `?token=${encodeURIComponent(access.token)}` : '';
  const publicIp = access.publicAccess ? await getPublicIp(forceIp) : null;
  return {
    publicAccess: access.publicAccess,
    forcedByEnv: ENV_ALLOW_PUBLIC,
    tokenRequired: Boolean(access.token),
    tokenFromEnv: Boolean(ENV_TOKEN),
    token: access.token || null,
    publicIp,
    publicPort: access.publicPort,
    serverPort: PORT,
    publicUrl: publicIp ? `${scheme}://${publicIp}:${access.publicPort}/${tokenQuery}` : null,
    lanUrls: lanUrls().map((u) => `${u}/${tokenQuery}`),
  };
}

/* ===================== HTTPS telephone (PWA) via Tailscale Funnel ===================== */

function tsExec(args, timeout = 8000) {
  try {
    const out = execFileSync(TAILSCALE_EXE, args, { encoding: 'utf8', timeout, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, out: String(out || '') };
  } catch (err) {
    const out = `${(err && err.stdout) || ''}\n${(err && err.stderr) || ''}`;
    return { ok: false, out: out.trim() || String((err && err.message) || '') };
  }
}

function httpsUrlWithToken(base) {
  return `${base}/${access.token ? `?token=${encodeURIComponent(access.token)}` : ''}`;
}

let httpsCache = { at: 0, data: null };
function httpsStatus(force) {
  const now = Date.now();
  if (!force && httpsCache.data && now - httpsCache.at < 5000) return httpsCache.data;
  const info = {
    installed: fs.existsSync(TAILSCALE_EXE),
    connected: false,
    host: null,
    active: false,
    port: HTTPS_PORT,
    url: null,
    urlWithToken: null,
    error: null,
  };
  if (info.installed) {
    const st = tsExec(['status', '--json']);
    try {
      const j = JSON.parse(st.out);
      info.connected = j.BackendState === 'Running';
      info.host = j.Self && j.Self.DNSName ? String(j.Self.DNSName).replace(/\.$/, '') : null;
    } catch (_) { info.error = 'Tailscale ne répond pas'; }
    if (info.connected && info.host) {
      const fsOut = tsExec(['funnel', 'status', '--json']);
      try {
        const cfg = JSON.parse(fsOut.out);
        for (const port of [HTTPS_PORT, LEGACY_HTTPS_PORT]) {
          const key = `${info.host}:${port}`;
          const web = cfg && cfg.Web ? cfg.Web[key] : null;
          const proxy = web && web.Handlers && web.Handlers['/'] ? String(web.Handlers['/'].Proxy || '') : '';
          if (proxy && proxy.includes(`:${PORT}`)) {
            info.active = true;
            info.port = port;
            info.url = port === 443 ? `https://${info.host}` : `https://${info.host}:${port}`;
            info.urlWithToken = httpsUrlWithToken(info.url);
            break;
          }
        }
      } catch (_) { /* pas de configuration Funnel */ }
    }
  }
  httpsCache = { at: now, data: info };
  return info;
}

// En HTTPS public, le jeton d'acces devient obligatoire (comme pour l'acces depuis Internet).
function enablePublicTokenIfNeeded() {
  let changed = false;
  if (!access.publicAccess) { access.publicAccess = true; changed = true; }
  if (!access.token) { access.token = crypto.randomBytes(16).toString('hex'); changed = true; }
  if (changed && !ENV_TOKEN) saveConfig();
}

async function setupHttpsForPhone() {
  let ts = httpsStatus(true);
  if (!ts.installed) {
    return { ok: false, reason: 'not_installed', message: "Tailscale n'est pas installé sur ce PC.", help: 'Installez Tailscale (tailscale.com/download), connectez-vous, puis relancez.' };
  }
  if (!ts.connected) {
    return { ok: false, reason: 'not_connected', message: "Tailscale n'est pas connecté.", help: 'Ouvrez Tailscale et connectez-vous avec votre compte, puis relancez.' };
  }
  // Ancienne configuration sur le port 8443 : on passe sur le port 443 (lien sans numero de port).
  if (ts.active && ts.port !== HTTPS_PORT) {
    tsExec(['funnel', '--bg', `--https=${HTTPS_PORT}`, String(PORT)], 20000);
    const upgraded = httpsStatus(true);
    if (upgraded.active && upgraded.port === HTTPS_PORT) {
      tsExec(['funnel', `--https=${ts.port}`, 'off'], 8000);
      ts = httpsStatus(true);
    }
  }
  if (!ts.active) {
    const r = tsExec(['funnel', '--bg', `--https=${HTTPS_PORT}`, String(PORT)], 20000);
    const m = (r.out || '').match(/https:\/\/login\.tailscale\.com\/f\/funnel[^\s"']*/);
    const after = httpsStatus(true);
    if (!(after.active && after.url) && m) {
      return { ok: false, reason: 'funnel_disabled', enableUrl: m[0], message: 'Activez Funnel pour ce PC dans Tailscale (un clic), puis relancez.', help: m[0] };
    }
    if (!(after.active && after.url)) {
      return { ok: false, reason: 'error', message: 'Activation HTTPS impossible.', help: (r.out || '').trim().slice(0, 300) };
    }
    ts = after;
  }
  enablePublicTokenIfNeeded();
  const base = ts.port === 443 ? `https://${ts.host}` : `https://${ts.host}:${ts.port}`;
  return { ok: true, reason: 'active', baseUrl: base, url: httpsUrlWithToken(base), message: `HTTPS actif : ${base}` };
}

function buildDiag() {
  const now = Date.now();
  return {
    app: 'routesync',
    version: APP_VERSION,
    uptimeS: Math.round(process.uptime()),
    protocol: tlsEnabled ? 'https' : 'http',
    port: PORT,
    urls: lanUrls(),
    localUrl: `${tlsEnabled ? 'https' : 'http'}://localhost:${PORT}`,
    telemetry: {
      mode: 'integré',
      url: 'Lecteur intégré RouteSync (RouteSyncTelemetry.exe)',
      reachable: sourceMeta.reachable,
      latencyMs: sourceMeta.latencyMs,
      lastOkAgoS: sourceMeta.lastOkAt ? Math.round((now - sourceMeta.lastOkAt) / 1000) : null,
      lastError: sourceMeta.lastError,
      serverExe: TELEM_READER_EXE,
      serverExeFound: fs.existsSync(TELEM_READER_EXE),
      running: Boolean(telemetryChild),
      autostartEnabled: TELEM_AUTOSTART,
      stoppedByUser: telemetryStoppedByUser,
    },
    https: httpsStatus(false),
    status: state.status,
    game: {
      connected: state.game.connected,
      paused: state.game.paused,
      name: state.game.name,
      version: state.game.version,
      pluginVersion: state.game.pluginVersion,
      timeLabel: state.game.timeLabel,
    },
    wsClients: wsClients.size,
    security: {
      tokenRequired: Boolean(access.token),
      lanOnly: !access.publicAccess,
      publicAccess: access.publicAccess,
      tls: tlsEnabled,
      corsOrigins: ALLOWED_ORIGINS,
    },
    autostart: autostartStatus(),
    update: updateSummary(),
    roads: roads.getStatus(),
    trail: { count: trail.count, segments: trail.segments.length, version: trail.version },
    route: { active: Boolean(navState.points), version: navState.routeVersion, destCity: navState.destCity },
    dlcs: (() => { const scan = scanOwnedDlcs(); return { scanned: Boolean(scan.gameDir), gameDir: scan.gameDir, owned: scan.owned, archives: MAP_DLC_ARCHIVES }; })(),
    logs: LOGS.slice(-40),
  };
}

/* ===================== Tuiles de la carte ETS2 ===================== */

async function serveTile(res, z, x, y) {
  if (z < 0 || z > MAX_TILE_ZOOM || x < 0 || y < 0 || x >= 2 ** z || y >= 2 ** z) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Tuile hors carte');
    return;
  }

  const cacheFile = path.join(TILE_CACHE_DIR, String(z), String(x), `${y}.png`);
  try {
    const data = await fsp.readFile(cacheFile);
    res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'public, max-age=86400' });
    res.end(data);
    return;
  } catch (_) { /* pas encore en cache */ }

  let sawNotFound = false;
  for (const template of TILE_URLS) {
    const url = template.replace('{version}', MAP_VERSION).replace('{z}', z).replace('{x}', x).replace('{y}', y);
    try {
      const upstream = await fetch(url, { signal: AbortSignal.timeout(12000) });
      if (upstream.status === 404) { sawNotFound = true; continue; }
      if (!upstream.ok) continue;
      const data = Buffer.from(await upstream.arrayBuffer());
      if (!data.length) continue;
      fsp.mkdir(path.dirname(cacheFile), { recursive: true }).then(() => fsp.writeFile(cacheFile, data)).catch(() => {});
      res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': data.length, 'Cache-Control': 'public, max-age=86400' });
      res.end(data);
      return;
    } catch (_) { /* source suivante */ }
  }

  if (sawNotFound) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' });
    res.end('Tuile absente');
  } else {
    res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Tuile indisponible');
  }
}

/* ===================== Fichiers statiques ===================== */

function serveStatic(req, res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (_) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Requete invalide');
    return;
  }
  let relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
  if (relative === 'settings' || relative === 'settings/') relative = 'settings.html';
  const filePath = path.normalize(path.join(PUBLIC_DIR, relative));
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Interdit');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Introuvable');
      return;
    }
    const type = MIME_TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
    // no-store : le navigateur du telephone reprend toujours la derniere version
    // (HTML, JS, CSS) apres une mise a jour du serveur.
    const headers = {
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': 'no-store',
      ...securityHeaders(),
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end(); else res.end(data);
  });
}

function sendJson(req, res, status, body, extraHeaders) {
  const data = Buffer.from(JSON.stringify(body));
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    ...securityHeaders(),
    ...corsHeaders(req),
    ...(extraHeaders || {}),
  };
  res.writeHead(status, headers);
  res.end(data);
}

function readBody(req, limit = 8192) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { reject(new Error('Corps trop volumineux')); req.destroy(); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (_) { reject(new Error('JSON invalide')); }
    });
    req.on('error', reject);
  });
}

/* ===================== Installation automatique ===================== */

// Un seul bouton : trouve ETS2, copie le plugin et lance le lecteur de telemetrie integre.
// Aucune installation separee ni droit administrateur n'est necessaire.
const PLUGIN_SRC_DIR = path.join(__dirname, 'tools', 'trucksim', 'plugins');
let setupBusy = false;

function runPs(script, timeout = 10000) {
  try {
    return execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], { encoding: 'utf8', timeout, windowsHide: true }).trim();
  } catch (err) {
    return String((err && err.stdout) || '').trim();
  }
}

function md5File(file) {
  try { return crypto.createHash('md5').update(fs.readFileSync(file)).digest('hex'); } catch (_) { return null; }
}

function isValidGameDir(dir) {
  return Boolean(dir) && fs.existsSync(path.join(dir, 'bin', 'win_x64', 'eurotrucks2.exe'));
}

function findGameDir() {
  const candidates = [];
  const saved = readJson(CONFIG_FILE);
  if (saved && typeof saved.gamePath === 'string' && saved.gamePath) {
    if (isValidGameDir(saved.gamePath)) return saved.gamePath.replace(/\//g, '\\');
    candidates.push(saved.gamePath);
  }
  // 1) Processus du jeu en cours d'execution
  const procPath = runPs('(Get-Process eurotrucks2 -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Path)');
  if (procPath) candidates.push(path.resolve(procPath, '..', '..', '..'));
  // 2) Bibliotheques Steam (registre + libraryfolders.vdf)
  const steamPaths = [
    runPs("(Get-ItemProperty 'HKCU:\\Software\\Valve\\Steam' -ErrorAction SilentlyContinue).SteamPath"),
    runPs("(Get-ItemProperty 'HKLM:\\SOFTWARE\\WOW6432Node\\Valve\\Steam' -ErrorAction SilentlyContinue).InstallPath"),
  ];
  const libs = new Set();
  for (const sp of steamPaths) {
    if (!sp) continue;
    const root = sp.replace(/\//g, '\\');
    libs.add(root);
    for (const rel of ['steamapps\\libraryfolders.vdf', 'config\\libraryfolders.vdf']) {
      try {
        const text = fs.readFileSync(path.join(root, rel), 'utf8');
        const re = /"path"\s+"([^"]+)"/g;
        let m;
        while ((m = re.exec(text))) libs.add(m[1].replace(/\\\\/g, '\\'));
      } catch (_) { /* fichier absent */ }
    }
  }
  for (const lib of libs) candidates.push(path.join(lib, 'steamapps', 'common', 'Euro Truck Simulator 2'));
  // 3) Emplacements courants
  for (const drive of ['C', 'D', 'E', 'F', 'G']) {
    candidates.push(`${drive}:\\SteamLibrary\\steamapps\\common\\Euro Truck Simulator 2`);
    candidates.push(`${drive}:\\Program Files (x86)\\Steam\\steamapps\\common\\Euro Truck Simulator 2`);
  }
  for (const c of candidates) {
    if (isValidGameDir(c)) return c.replace(/\//g, '\\');
  }
  return null;
}

// DLC de carte possedes : fichiers dlc_*.scs presents dans le dossier du jeu.
// La carte de base (base_map.scs) est toujours presente avec le jeu.
const DLC_SCAN_TTL_MS = 10000;
let dlcScanCache = { at: 0, gameDir: null, owned: null };

function scanOwnedDlcs() {
  if (dlcScanCache.at && Date.now() - dlcScanCache.at < DLC_SCAN_TTL_MS) return dlcScanCache;
  let gameDir = null;
  try { gameDir = findGameDir(); } catch (_) { /* jeu introuvable */ }
  let owned = null;
  if (gameDir) {
    const found = new Set();
    for (const dir of [gameDir, path.join(gameDir, 'dlc')]) {
      let entries = [];
      try { entries = fs.readdirSync(dir); } catch (_) { continue; }
      for (const name of entries) found.add(String(name).toLowerCase());
    }
    owned = MAP_DLC_ARCHIVES.filter((archive) => found.has(archive.toLowerCase()));
    if (!owned.includes('base_map.scs')) owned.unshift('base_map.scs');
  }
  dlcScanCache = { at: Date.now(), gameDir, owned };
  return dlcScanCache;
}

function publicCity(city) {
  return { n: city.n, a: city.a, x: city.x, z: city.z };
}

// Cellules de la carte masquees par le client : secteurs des archives non possedees,
// plus les cellules possedees isolees (6 voisins sur 8 non possedes : bouts de carte
// de base perdus dans un DLC, comme Oslo, Uppsala ou Kouvola).
function maskedSectorCells(owned) {
  const ownedSet = new Set(owned);
  const byXY = new Map(DLC_SECTORS.map((sector) => [`${sector.X},${sector.Y}`, sector.Archive]));
  const ownedAt = (x, y) => { const archive = byXY.get(`${x},${y}`); return Boolean(archive) && ownedSet.has(archive); };
  const cells = new Set();
  for (const sector of DLC_SECTORS) {
    if (!ownedSet.has(sector.Archive)) cells.add(`${sector.X},${sector.Y}`);
  }
  for (const sector of DLC_SECTORS) {
    if (!ownedSet.has(sector.Archive)) continue;
    let free = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if ((dx || dy) && !ownedAt(sector.X + dx, sector.Y + dy)) free += 1;
      }
    }
    if (free >= 6) cells.add(`${sector.X},${sector.Y}`);
  }
  return cells;
}

function visibleCities(scan) {
  if (!scan || !Array.isArray(scan.owned)) return CITY_LIST;
  const owned = new Set(scan.owned);
  const hidden = maskedSectorCells(scan.owned);
  return CITY_LIST.filter((city) => owned.has(city.archive)
    && !hidden.has(`${Math.floor(city.x / 4000)},${Math.floor(city.z / 4000)}`));
}

async function waitTelemetry(timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (sourceMeta.reachable && telemetryRaw) return true;
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function runSetup() {
  const steps = [];
  const add = (id, label, ok, detail) => steps.push({ id, label, ok: Boolean(ok), detail: detail || '' });

  // 1) Trouver le jeu
  const gameDir = findGameDir();
  add('game', 'Jeu Euro Truck Simulator 2', Boolean(gameDir),
    gameDir || "Introuvable. Lancez ETS2 une fois (ou vérifiez l'installation Steam), puis réessayez.");
  if (!gameDir) return { ok: false, steps, gamePath: null, needsGameRestart: false, status: state.status };
  try {
    const cfg = readJson(CONFIG_FILE) || {};
    if (cfg.gamePath !== gameDir) {
      cfg.gamePath = gameDir;
      fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
      const tmp = `${CONFIG_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2));
      fs.renameSync(tmp, CONFIG_FILE);
    }
  } catch (_) { /* chemin non memorise : sans consequence */ }

  // 2) Copier le plugin (x64 + x86) dans le jeu
  let copied = 0; let same = 0; let pluginError = '';
  for (const arch of ['win_x64', 'win_x86']) {
    const src = path.join(PLUGIN_SRC_DIR, arch, 'trucksim-gps-telemetry.dll');
    const dstDir = path.join(gameDir, 'bin', arch, 'plugins');
    const dst = path.join(dstDir, 'trucksim-gps-telemetry.dll');
    try {
      if (!fs.existsSync(src)) throw new Error('DLL source absente');
      if (md5File(dst) === md5File(src)) { same += 1; continue; }
      fs.mkdirSync(dstDir, { recursive: true });
      fs.copyFileSync(src, dst);
      copied += 1;
    } catch (err) { pluginError = err.message; }
  }
  const pluginOk = !pluginError && (copied + same === 2);
  add('plugin', 'Plugin de télémétrie dans le jeu', pluginOk,
    pluginOk
      ? (copied ? `${copied} fichier(s) copié(s) dans bin\\win_x64\\plugins et bin\\win_x86\\plugins` : 'Déjà en place (x64 + x86)')
      : `Échec de copie : ${pluginError || 'DLL manquante'}`);

  // 3) Lecteur de telemetrie integre a RouteSync (aucune installation separee, aucun droit admin)
  const readerFound = fs.existsSync(TELEM_READER_EXE);
  let telemOk = sourceMeta.reachable;
  let telemDetail = telemOk ? 'Déjà actif' : '';
  if (!telemOk && readerFound) {
    telemetryStoppedByUser = false;
    telemetrySpawnAt = 0;
    startTelemetryReader();
    telemOk = await waitTelemetry(8000);
    telemDetail = telemOk ? 'Lancé (intégré à RouteSync)' : 'Ne répond pas';
  }
  if (!telemOk && !telemDetail) telemDetail = 'Lecteur de télémétrie introuvable (réinstallez RouteSync)';
  add('telemetry', 'Lecteur de télémétrie intégré', readerFound && telemOk, telemDetail);

  // 4) HTTPS pour installer l'application sur le telephone (Chrome) via Tailscale Funnel.
  //    Si Tailscale manque, installation silencieuse par winget (une autorisation Windows peut s'afficher).
  let httpsResult = { ok: false, reason: 'not_installed', message: 'Tailscale non installé' };
  try {
    if (!fs.existsSync(TAILSCALE_EXE) && process.platform === 'win32') {
      runPs("Start-Process powershell -Verb RunAs -WindowStyle Hidden -ArgumentList '-NoProfile','-Command','winget install --id Tailscale.Tailscale --exact --silent --accept-package-agreements --accept-source-agreements' -Wait", 240000);
    }
    httpsResult = await setupHttpsForPhone();
  } catch (err) { httpsResult = { ok: false, reason: 'error', message: err.message }; }
  let httpsDetail;
  if (httpsResult.ok) httpsDetail = `${httpsResult.message} — sur le téléphone (Chrome) : ouvrez ${httpsResult.url} puis menu ⋮ → « Installer l'application »`;
  else if (httpsResult.reason === 'funnel_disabled') httpsDetail = `À activer une fois (un clic) : ${httpsResult.enableUrl}`;
  else httpsDetail = `${httpsResult.message}${httpsResult.help ? ` ${httpsResult.help}` : ''}`;
  add('https', 'Installer sur le téléphone (Chrome, HTTPS)', httpsResult.ok, httpsDetail);

  // 5) Session de jeu en cours
  const gameRunning = /eurotrucks2|amtrucks/i.test(runPs('(Get-Process eurotrucks2,amtrucks -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty ProcessName)'));
  await new Promise((r) => setTimeout(r, 350));
  const liveStatus = state.status === 'connected' || state.status === 'paused';
  let needsGameRestart = false; let sessionDetail = '';
  if (liveStatus) {
    sessionDetail = 'Jeu connecté, télémétrie reçue';
  } else if (gameRunning) {
    needsGameRestart = copied > 0;
    sessionDetail = copied > 0
      ? 'Plugin copié pendant que le jeu tournait : relancez le jeu pour le charger'
      : 'Jeu en cours de démarrage ou en menu : chargez une partie, la connexion se fait automatiquement';
  } else {
    sessionDetail = 'Lancez ETS2 : le plugin se chargera au démarrage';
  }
  add('session', 'Connexion au jeu', liveStatus, sessionDetail);

  log('info', `Installation automatique : jeu=${gameDir}, plugin=${copied} copie(s), telemetrie=${telemOk}, https=${httpsResult.ok ? 'actif' : httpsResult.reason}, session=${sessionDetail}`);
  return { ok: pluginOk && telemOk, steps, gamePath: gameDir, needsGameRestart, status: state.status, https: httpsResult };
}

/* ===================== Mise a jour automatique (GitHub Releases) ===================== */

// Au demarrage, le serveur interroge la derniere version publiee sur GitHub.
// Si elle est plus recente (ex. v1.0.1), il telecharge l'archive, verifie son
// empreinte SHA-256, l'extrait, puis tools/update-apply.js remplace les fichiers
// et relance le serveur.
const UPDATE_REPO = process.env.ROUTESYNC_REPO || 'nolanofficiel/RouteSync';
const UPDATE_API_URL = process.env.ROUTESYNC_UPDATE_API || `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
const AUTO_UPDATE = process.env.ROUTESYNC_AUTO_UPDATE !== '0';
const UPDATE_ASSET = 'routesync-app.zip';
const UPDATE_CHECK_DELAY_MS = Math.max(500, Number(process.env.ROUTESYNC_UPDATE_DELAY_MS) || 4000);
const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000;
const UPDATER_SCRIPT = path.join(__dirname, 'tools', 'update-apply.js');

const updateState = {
  latest: null,
  updateAvailable: false,
  status: 'idle', // idle | checking | up-to-date | no-release | available | downloading | extracting | applying | error
  lastCheck: null,
  lastError: null,
  releaseUrl: null,
  notes: '',
  publishedAt: null,
  assetZipUrl: null,
  assetShaUrl: null,
  assetSize: 0,
  checking: false,
  applying: false,
  lastAutoAttempt: 0,
};

function parseVersion(value) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(String(value || '').trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function updateSummary() {
  return {
    current: APP_VERSION,
    latest: updateState.latest,
    updateAvailable: updateState.updateAvailable,
    status: updateState.status,
    lastCheck: updateState.lastCheck,
    lastError: updateState.lastError,
    releaseUrl: updateState.releaseUrl,
    notes: updateState.notes,
    publishedAt: updateState.publishedAt,
    autoUpdate: AUTO_UPDATE,
    applying: updateState.applying,
    repo: UPDATE_REPO,
  };
}

async function checkForUpdate(force) {
  if (updateState.checking || updateState.applying) return updateSummary();
  if (!force && updateState.lastCheck && Date.now() - updateState.lastCheck < 60 * 1000) return updateSummary();
  updateState.checking = true;
  if (!updateState.applying) updateState.status = 'checking';
  updateState.lastError = null;
  try {
    const res = await fetch(UPDATE_API_URL, {
      headers: { 'User-Agent': `RouteSync/${APP_VERSION}`, Accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(12000),
    });
    updateState.lastCheck = Date.now();
    if (res.status === 404) {
      updateState.latest = null;
      updateState.updateAvailable = false;
      updateState.status = 'no-release';
      if (force) log('info', 'Mise a jour : aucune version publiee sur GitHub');
      return updateSummary();
    }
    if (!res.ok) throw new Error(res.status === 403 ? 'limite GitHub atteinte, réessayez plus tard' : `GitHub HTTP ${res.status}`);
    const rel = await res.json();
    const tag = String(rel.tag_name || rel.name || '').trim();
    updateState.latest = tag.replace(/^v/i, '') || null;
    updateState.releaseUrl = rel.html_url || null;
    updateState.notes = String(rel.body || '').trim().slice(0, 1200);
    updateState.publishedAt = rel.published_at || null;
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const assetZip = assets.find((a) => a.name === UPDATE_ASSET);
    const assetSha = assets.find((a) => a.name === `${UPDATE_ASSET}.sha256`);
    updateState.assetZipUrl = assetZip ? assetZip.browser_download_url : null;
    updateState.assetShaUrl = assetSha ? assetSha.browser_download_url : null;
    updateState.assetSize = assetZip ? Number(assetZip.size) || 0 : 0;
    updateState.updateAvailable = Boolean(
      updateState.latest
      && parseVersion(updateState.latest)
      && compareVersions(updateState.latest, APP_VERSION) > 0
      && updateState.assetZipUrl
    );
    if (updateState.updateAvailable) {
      updateState.status = 'available';
      log('info', `Mise a jour disponible : v${updateState.latest} (version actuelle v${APP_VERSION})`);
    } else {
      updateState.status = 'up-to-date';
      log('info', `Application a jour (v${APP_VERSION})`);
    }
  } catch (err) {
    updateState.lastCheck = Date.now();
    updateState.lastError = err && err.name === 'TimeoutError'
      ? 'délai dépassé (GitHub injoignable)'
      : ((err && err.message) || 'vérification impossible');
    updateState.status = 'error';
    log('error', `Mise a jour : verification impossible (${updateState.lastError})`);
  } finally {
    updateState.checking = false;
  }
  return updateSummary();
}

function extractZipArchive(zipFile, destDir) {
  const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (process.platform === 'win32' && fs.existsSync(sysTar)) {
    try {
      execFileSync(sysTar, ['-xf', zipFile, '-C', destDir], { windowsHide: true, timeout: 90000, stdio: 'ignore' });
      return;
    } catch (_) { /* on essaie PowerShell */ }
  }
  if (process.platform === 'win32') {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `Expand-Archive -LiteralPath ${q(zipFile)} -DestinationPath ${q(destDir)} -Force`], { windowsHide: true, timeout: 120000, stdio: 'ignore' });
    return;
  }
  execFileSync('unzip', ['-o', '-q', zipFile, '-d', destDir], { timeout: 90000, stdio: 'ignore' });
}

async function applyUpdate() {
  if (updateState.applying) throw new Error('Mise à jour déjà en cours');
  if (!updateState.updateAvailable) await checkForUpdate(true);
  if (!updateState.updateAvailable) throw new Error('Aucune mise à jour disponible');
  if (!updateState.assetZipUrl) throw new Error('Archive de mise à jour absente dans la version publiée');
  updateState.applying = true;
  updateState.lastError = null;
  const version = updateState.latest;
  const tmpRoot = path.join(os.tmpdir(), `routesync-update-${version}-${Date.now()}`);
  try {
    updateState.status = 'downloading';
    log('info', `Mise a jour v${version} : telechargement de l'archive...`);
    fs.mkdirSync(tmpRoot, { recursive: true });
    const zipFile = path.join(tmpRoot, UPDATE_ASSET);
    const res = await fetch(updateState.assetZipUrl, {
      headers: { 'User-Agent': `RouteSync/${APP_VERSION}` },
      signal: AbortSignal.timeout(180000),
    });
    if (!res.ok) throw new Error(`téléchargement impossible (HTTP ${res.status})`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 200) throw new Error('archive vide ou invalide');
    fs.writeFileSync(zipFile, buf);
    if (updateState.assetShaUrl) {
      const shaRes = await fetch(updateState.assetShaUrl, {
        headers: { 'User-Agent': `RouteSync/${APP_VERSION}` },
        signal: AbortSignal.timeout(20000),
      });
      if (shaRes.ok) {
        const expected = ((await shaRes.text()).match(/[a-f0-9]{64}/i) || [])[0];
        const actual = crypto.createHash('sha256').update(buf).digest('hex');
        if (!expected || expected.toLowerCase() !== actual) throw new Error('archive corrompue (empreinte SHA-256 différente)');
      }
    }
    updateState.status = 'extracting';
    const staging = path.join(tmpRoot, 'app');
    fs.mkdirSync(staging, { recursive: true });
    extractZipArchive(zipFile, staging);
    if (!fs.existsSync(path.join(staging, 'server.js')) || !fs.existsSync(path.join(staging, 'public', 'index.html'))) {
      throw new Error('archive de mise à jour invalide');
    }
    updateState.status = 'applying';
    log('info', `Mise a jour v${version} prete : redemarrage du serveur...`);
    const child = spawn(process.execPath, [UPDATER_SCRIPT, '--staging', staging, '--app', __dirname, '--pid', String(process.pid), '--version', version, '--cleanup', tmpRoot], {
      cwd: __dirname, detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    // Laisse les reponses HTTP / WebSocket partir, puis s'arrete : update-apply.js prend le relais.
    setTimeout(() => {
      log('info', 'Arret du serveur pour appliquer la mise a jour');
      process.exit(0);
    }, 900);
  } catch (err) {
    updateState.applying = false;
    updateState.status = 'error';
    updateState.lastError = (err && err.message) || 'échec de la mise à jour';
    log('error', `Mise a jour : echec (${updateState.lastError})`);
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) { /* rien */ }
    throw err;
  }
  return updateSummary();
}

async function updateTick(manual) {
  await checkForUpdate(Boolean(manual));
  const canAuto = AUTO_UPDATE && updateState.updateAvailable && !updateState.applying
    && Date.now() - updateState.lastAutoAttempt > 10 * 60 * 1000;
  if (!manual && canAuto) {
    updateState.lastAutoAttempt = Date.now();
    try { await applyUpdate(); } catch (_) { /* erreur deja journalisee */ }
  }
}

function scheduleUpdateJobs() {
  setTimeout(() => { updateTick(false); }, UPDATE_CHECK_DELAY_MS);
  const timer = setInterval(() => { if (!updateState.applying) updateTick(false); }, UPDATE_INTERVAL_MS);
  if (timer.unref) timer.unref();
}

/* ===================== Requetes HTTP ===================== */

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const ip = clientIp(req);

  // 1) Restriction reseau : reseau prive uniquement, sauf acces public active
  //    (Parametres -> Acces depuis Internet, ou ALLOW_PUBLIC=1).
  if (!access.publicAccess && !isPrivateAddress(ip)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...securityHeaders() });
    res.end('Acces autorise uniquement depuis le reseau local');
    return;
  }

  // 2) CORS restrictif : aucune entete cross-origin sauf origines configurees.
  if (req.method === 'OPTIONS') {
    const headers = corsHeaders(req);
    if (headers['Access-Control-Allow-Origin']) {
      res.writeHead(204, { ...headers, ...securityHeaders() });
    } else {
      res.writeHead(204, { ...securityHeaders() });
    }
    res.end();
    return;
  }

  const pathname = url.pathname;

  // 3) Fichiers publics (app, PWA, carte) : toujours servis.
  if (req.method === 'GET' || req.method === 'HEAD') {
    const tile = /^\/tiles\/(\d{1,2})\/(\d{1,3})\/(\d{1,3})\.png$/.exec(pathname);
    if (tile) {
      await serveTile(res, Number(tile[1]), Number(tile[2]), Number(tile[3]));
      return;
    }
    if (!pathname.startsWith('/api/')) {
      serveStatic(req, res, pathname);
      return;
    }
  }

  // 4) API : jeton obligatoire des qu'un jeton existe (obligatoire en acces public).
  if (access.token && !authOk(req, url)) {
    if (authBlocked(ip)) {
      sendJson(req, res, 429, { error: 'too_many_attempts', message: 'Trop de tentatives. Reessayez dans quelques minutes.' });
      return;
    }
    // Le ping de version est appele a chaque ouverture de page : il ne compte pas
    // comme une tentative de jeton (sinon un nouvel appareil bloque tout le monde).
    if (pathname !== '/api/ping') noteAuthFailure(ip);
    sendJson(req, res, 401, { error: 'token_required', message: "Jeton d'acces requis" });
    return;
  }

  if (pathname === '/api/state') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    sendJson(req, res, 200, state);
    return;
  }

  if (pathname === '/api/diag') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    sendJson(req, res, 200, buildDiag());
    return;
  }

  if (pathname === '/api/cities') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    const scan = scanOwnedDlcs();
    sendJson(req, res, 200, {
      version: MAP_VERSION,
      info: MAP_INFO,
      cities: visibleCities(scan).map(publicCity),
      dlcs: { scanned: Boolean(scan.gameDir), owned: scan.owned, archives: MAP_DLC_ARCHIVES },
      sectors: DLC_SECTORS,
      background: MAP_BACKGROUND ? { bounds: MAP_BACKGROUND.bounds, image: '/media/map-background.svg' } : null,
    }, { 'Cache-Control': 'no-store' });
    return;
  }

  if (pathname === '/api/access') {
    if (req.method === 'GET' || req.method === 'HEAD') {
      sendJson(req, res, 200, await accessSummary(url.searchParams.get('refresh') === '1'));
      return;
    }
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    try {
      const body = await readBody(req);
      if (typeof body.publicAccess === 'boolean') {
        const next = body.publicAccess || ENV_ALLOW_PUBLIC;
        if (next !== access.publicAccess) {
          access.publicAccess = next;
          if (next && !access.token) access.token = crypto.randomBytes(16).toString('hex');
          log('info', `Acces depuis Internet (IP de la box) : ${next ? 'active' : 'desactive'}`);
        }
      }
      if (body.publicPort !== undefined) {
        const p = Number(body.publicPort);
        if (!Number.isInteger(p) || p < 1 || p > 65535) {
          sendJson(req, res, 400, { error: 'bad_port', message: 'Port invalide (1 a 65535)' });
          return;
        }
        access.publicPort = p;
      }
      saveConfig();
      sendJson(req, res, 200, await accessSummary(false));
    } catch (err) {
      sendJson(req, res, 500, { error: 'access_failed', message: err.message });
    }
    return;
  }

  if (pathname === '/api/route') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    sendJson(req, res, 200, {
      version: navState.routeVersion,
      method: 'itineraire calcule sur le reseau routier ETS2',
      destCity: navState.destCity,
      lengthUnits: navState.lengthUnits,
      points: navState.points,
      maneuvers: navState.maneuvers,
      roads: roads.getStatus(),
    });
    return;
  }

  if (pathname === '/api/trail') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    loadTrail();
    sendJson(req, res, 200, { version: trail.version, count: trail.count, segments: trail.segments });
    return;
  }

  if (pathname === '/api/trail/clear') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    clearTrail();
    log('info', 'Trace parcouru efface');
    sendJson(req, res, 200, { ok: true, version: trail.version });
    return;
  }

  if (pathname === '/api/setup') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    if (setupBusy) { sendJson(req, res, 409, { error: 'setup_running', message: 'Installation deja en cours' }); return; }
    setupBusy = true;
    try {
      const result = await runSetup();
      sendJson(req, res, 200, result);
    } catch (err) {
      log('error', `Installation automatique : ${err.message}`);
      sendJson(req, res, 500, { ok: false, error: err.message, steps: [] });
    } finally {
      setupBusy = false;
    }
    return;
  }

  if (pathname === '/api/telemetry/start') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    telemetryStoppedByUser = false;
    const exeFound = fs.existsSync(TELEM_READER_EXE);
    let ok = sourceMeta.reachable;
    if (!ok && exeFound) {
      telemetrySpawnAt = 0;
      startTelemetryReader();
      ok = await waitTelemetry(8000);
    }
    log('info', `Telemetrie : demarrage demande (${ok ? 'active' : 'echec'})`);
    sendJson(req, res, 200, { ok, reachable: ok, serverExeFound: exeFound, needInstall: !ok && !exeFound });
    return;
  }

  if (pathname === '/api/telemetry/stop') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    telemetryStoppedByUser = true;
    stopTelemetryReader();
    await new Promise((r) => setTimeout(r, 300));
    log('info', 'Telemetrie : arret demande (lecteur integre arrete)');
    sendJson(req, res, 200, { ok: true, reachable: false });
    return;
  }

  if (pathname === '/api/https/setup') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    let result;
    try { result = await setupHttpsForPhone(); } catch (err) { result = { ok: false, reason: 'error', message: err.message }; }
    log('info', `HTTPS telephone : ${result.ok ? `actif (${result.baseUrl})` : `${result.reason} (${result.message})`}`);
    sendJson(req, res, 200, result);
    return;
  }

  if (pathname === '/api/shutdown') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    log('info', "Arret du serveur demande par l'application");
    sendJson(req, res, 200, { ok: true });
    setTimeout(() => process.exit(0), 200);
    return;
  }

  if (pathname === '/api/update') {
    if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    sendJson(req, res, 200, updateSummary());
    return;
  }

  if (pathname === '/api/update/check') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    await checkForUpdate(true);
    sendJson(req, res, 200, updateSummary());
    return;
  }

  if (pathname === '/api/update/apply') {
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    if (updateState.applying) { sendJson(req, res, 409, { ok: false, error: 'update_running', message: 'Mise à jour déjà en cours', ...updateSummary() }); return; }
    try {
      if (!updateState.updateAvailable) await checkForUpdate(true);
      if (!updateState.updateAvailable) { sendJson(req, res, 409, { ok: false, error: 'no_update', message: 'Aucune mise à jour disponible', ...updateSummary() }); return; }
      await applyUpdate();
      sendJson(req, res, 200, { ok: true, ...updateSummary() });
    } catch (err) {
      sendJson(req, res, 500, { ok: false, error: err.message, ...updateSummary() });
    }
    return;
  }

  if (pathname === '/api/ping') {
    if (req.method !== 'POST' && req.method !== 'GET') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    sendJson(req, res, 200, { ok: true, time: Date.now(), clientIp: ip, serverVersion: APP_VERSION });
    return;
  }

  if (pathname === '/api/autostart') {
    if (req.method === 'GET') { sendJson(req, res, 200, autostartStatus()); return; }
    if (req.method !== 'POST') { sendJson(req, res, 405, { error: 'method_not_allowed' }); return; }
    try {
      const body = await readBody(req);
      if (typeof body.enabled !== 'boolean') { sendJson(req, res, 400, { error: 'bad_request', message: 'Champ enabled (booleen) attendu' }); return; }
      sendJson(req, res, 200, setAutostart(body.enabled));
    } catch (err) {
      sendJson(req, res, 500, { error: 'autostart_failed', message: err.message });
    }
    return;
  }

  sendJson(req, res, 404, { error: 'not_found' });
}

/* ===================== Demarrage ===================== */

let tlsEnabled = false;
let server;

try {
  if (TLS_CERT && TLS_KEY) {
    server = https.createServer({ cert: fs.readFileSync(TLS_CERT), key: fs.readFileSync(TLS_KEY) }, (req, res) => {
      handleRequest(req, res).catch((err) => fail(res, err));
    });
    tlsEnabled = true;
  } else {
    server = http.createServer((req, res) => {
      handleRequest(req, res).catch((err) => fail(res, err));
    });
  }
} catch (err) {
  console.error(`Certificat TLS illisible : ${err.message}`);
  process.exit(1);
}

function fail(res, err) {
  log('error', `Erreur HTTP : ${err && err.message ? err.message : err}`);
  if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Erreur serveur');
}

server.on('upgrade', handleUpgrade);

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Le port ${PORT} est deja utilise. Liberez-le ou lancez : PORT=3001 npm start`);
  } else {
    console.error(err.message);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  const scheme = tlsEnabled ? 'https' : 'http';
  log('info', `RouteSync ${APP_VERSION} demarre sur ${scheme}://${HOST}:${PORT}`);
  log('info', `Telemetrie : lecteur integre RouteSync (${path.relative(__dirname, TELEM_READER_EXE)})`);
  if (access.publicAccess) log('info', 'Acces depuis Internet active (IP publique de la box, jeton obligatoire) : redirigez un port de la box vers le port ' + PORT);
  else log('info', 'Acces limite au reseau local (loopback + adresses privees)');
  if (access.token) log('info', "Jeton d'acces active");
  for (const url of lanUrls()) log('info', `Telephone / tablette : ${url}`);
  ensureRoads();
  pollTelemetry();
  setInterval(pollTelemetry, 250);
  scheduleUpdateJobs();
});

process.on('exit', () => {
  try { stopTelemetryReader(); } catch (_) { /* rien */ }
  try { if (trail.dirty) saveTrail(); } catch (_) { /* rien */ }
});

process.on('unhandledRejection', (err) => log('error', `Promesse rejetee : ${err && err.message ? err.message : err}`));
process.on('uncaughtException', (err) => log('error', `Exception : ${err && err.message ? err.message : err}`));
