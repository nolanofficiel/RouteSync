/*
 * RouteSync — interface de navigation (donnees 100 % reelles)
 * ---------------------------------------------------------------------------
 * Toutes les valeurs affichees viennent de /api/state (WebSocket /ws + REST).
 * Aucune valeur par defaut : un champ absent vaut "--", "—" ou "Indisponible".
 */
(() => {
  'use strict';

  // Telephone (ecran tactile + petit ecran) ou fenetre etroite en portrait (test) :
  // la vue 3D inclinee, le suivi du camion et le maintien de l'ecran allume sont actifs.
  const IS_COARSE = (() => { try { return window.matchMedia('(pointer: coarse)').matches; } catch (_) { return false; } })();
  const IS_PHONE = (() => {
    try {
      const small = Math.min(window.screen.width || 9999, window.screen.height || 9999) <= 900;
      if (IS_COARSE && small) return true;
      return window.matchMedia('(orientation: portrait) and (max-width: 700px)').matches;
    } catch (_) { return false; }
  })();
  const IS_IOS = (() => {
    try {
      const ua = navigator.userAgent || '';
      return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    } catch (_) { return false; }
  })();

  const PREFS_KEY = 'routesync:prefs';
  const TOKEN_KEY = 'routesync:token';
  const DEFAULT_PREFS = { showJob: true, showTruck: true, follow: true, keepAwake: true, showCities: true, view3d: null, rotate: 'auto' };
  // Zoom du suivi rapproche sur le camion. Tuiles natives jusqu'au zoom 8 ; la carte
  // affiche un zoom de plus (9) en agrandissant les tuiles du zoom 8.
  const FOLLOW_ZOOM_PHONE = 8.5;
  const FOLLOW_ZOOM_DESKTOP = 7;
  const EXTRA_ZOOM = 1;
  const FALLBACK_INFO = { x1: -113177.305, x2: 97925.63, y1: -122648.086, y2: 88454.85, minZoom: 0, maxZoom: 8 };

  const $ = (id) => document.getElementById(id);

  /* ===================== Preferences locales ===================== */

  let prefs = { ...DEFAULT_PREFS };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const key of Object.keys(DEFAULT_PREFS)) {
        if (key === 'rotate') {
          if (saved[key] === 'auto' || saved[key] === 'north' || saved[key] === 'south') prefs.rotate = saved[key];
        } else if (typeof saved[key] === 'boolean') {
          prefs[key] = saved[key];
        }
      }
    }
  } catch (_) { /* preferences par defaut */ }
  if (typeof prefs.view3d !== 'boolean') prefs.view3d = IS_PHONE;
  if (!['auto', 'north', 'south'].includes(prefs.rotate)) prefs.rotate = 'auto';
  // Le suivi du camion est toujours en mode CAP (nez du vehicule vers le haut) :
  // on corrige un ancien reglage NORD / SUD enregistre avec le suivi actif.
  if (prefs.follow && prefs.rotate !== 'auto') {
    prefs.rotate = 'auto';
    savePrefs();
  }
  document.body.classList.toggle('is-phone', IS_PHONE);

  let token = '';
  try {
    const urlToken = new URLSearchParams(location.search).get('token');
    if (urlToken) {
      token = urlToken;
      localStorage.setItem(TOKEN_KEY, token);
      history.replaceState(null, '', location.pathname);
    } else {
      token = localStorage.getItem(TOKEN_KEY) || '';
    }
  } catch (_) { /* pas de jeton */ }

  /* ===================== Utilitaires de formatage ===================== */

  const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  function formatDistance(meters) {
    if (meters == null || !Number.isFinite(meters)) return null;
    if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
    const km = meters / 1000;
    return km < 100 ? `${nf1.format(km)} km` : `${nf0.format(km)} km`;
  }

  function formatDuration(seconds) {
    if (seconds == null || !Number.isFinite(seconds) || seconds < 0) return null;
    const totalMin = Math.round(seconds / 60);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h > 0) return `${h} h ${String(m).padStart(2, '0')}`;
    return `${m} min`;
  }

  function formatMoney(value) {
    if (value == null || !Number.isFinite(value) || value <= 0) return null;
    return `${nf0.format(value)} €`;
  }

  function formatMass(kg) {
    if (kg == null || !Number.isFinite(kg) || kg <= 0) return null;
    if (kg >= 1000) return `${nf1.format(kg / 1000)} t`;
    return `${nf0.format(kg)} kg`;
  }

  function formatGear(gear) {
    if (gear == null) return null;
    if (gear === 0) return 'N';
    if (gear < 0) return 'R';
    return String(gear);
  }

  // Ecrit une valeur ; affiche le texte "indisponible" et le style attenue si absente.
  function setVal(el, value, emptyText) {
    if (!el) return;
    if (value === null || value === undefined || value === '') {
      el.textContent = emptyText || 'Indisponible';
      el.classList.add('na');
    } else {
      el.textContent = String(value);
      el.classList.remove('na');
    }
  }

  /* ===================== Carte ETS2 ===================== */

  let info = FALLBACK_INFO;
  let cities = [];
  let map = null;
  let truckMarker = null;
  let truckIconEl = null;
  let destMarker = null;
  let destKey = '';
  let cityLabelLayer = null;
  let cityLabelKey = '';
  let mapBackground = null;
  let mapDlcSectors = [];
  let mapOwnedDlcs = null;
  let dlcCoverOverlay = null;
  let follow = prefs.follow;
  let view3d = false;
  let bearing = 0; // rotation appliquee a la carte (degres CSS)
  let bearingTarget = 0; // rotation visee
  let bearingRaf = null;
  let manualBearing = null; // rotation libre au doigt (deux doigts), null sinon
  let gestureActive = false;
  let firstFixDone = false;
  let mapReady = false;
  let routeLine = null;
  let trailLine = null;
  const trailData = { version: 0, count: 0, segments: [] };
  let routeViewVersion = -1;
  let routePoints = [];
  let routeManeuvers = [];
  let trailFetching = false;
  let trailRetryAt = 0;
  let routeFetching = false;
  let routeRetryAt = 0;

  // Meme projection que ETS2-map-toolkit : monde dans [-512..0] x [0..512] (CRS.Simple).
  function toLatLng(x, z) {
    return [
      ((info.y1 - z) * 512) / (info.y2 - info.y1),
      ((x - info.x1) * 512) / (info.x2 - info.x1),
    ];
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  // DLC de carte non possedes : on masque proprement leurs routes en recouvrant
  // les tuiles par une copie du fond de carte, decoupee sur les vrais secteurs
  // du jeu (data/ets2/DlcSectors.json : cellules de 4000 unites par archive).
  // Meme image que le fond dessous : aucune decoupe ni carre sombre visible,
  // seules les routes des secteurs non disponibles disparaissent.
  const DLC_SECTOR_SIZE = 4000;

  function buildDlcCover() {
    if (!mapReady || !mapBackground || !Array.isArray(mapBackground.bounds)) return;
    if (!mapOwnedDlcs || !mapDlcSectors.length) return;
    const byXY = new Map();
    for (const sector of mapDlcSectors) {
      if (sector) byXY.set(`${Number(sector.X)},${Number(sector.Y)}`, sector.Archive);
    }
    const ownedAt = (x, y) => {
      const archive = byXY.get(`${x},${y}`);
      return Boolean(archive) && mapOwnedDlcs.has(archive);
    };
    const cells = new Set();
    for (const sector of mapDlcSectors) {
      if (!sector || mapOwnedDlcs.has(sector.Archive)) continue;
      cells.add(`${Number(sector.X)},${Number(sector.Y)}`);
    }
    // Cellules possedees isolees dans un DLC (6 voisins sur 8 non possedes) :
    // bouts de carte de base perdus (Oslo, Uppsala, Suzzara...) masques aussi.
    for (const sector of mapDlcSectors) {
      if (!sector || !mapOwnedDlcs.has(sector.Archive)) continue;
      const sx = Number(sector.X);
      const sy = Number(sector.Y);
      let free = 0;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if ((dx || dy) && !ownedAt(sx + dx, sy + dy)) free += 1;
        }
      }
      if (free >= 6) cells.add(`${sx},${sy}`);
    }
    if (!cells.size) return;
    // Fusion gloutonne des cellules en rectangles (790 cellules -> ~90 rectangles) :
    // le clip-path reste leger et couvre exactement les secteurs non possedes.
    const rects = [];
    const keys = [...cells].map((key) => key.split(',').map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
    for (const [x0, y0] of keys) {
      if (!cells.has(`${x0},${y0}`)) continue;
      let w = 1;
      while (cells.has(`${x0 + w},${y0}`)) w += 1;
      let h = 1;
      for (;;) {
        let full = true;
        for (let i = 0; i < w; i++) {
          if (!cells.has(`${x0 + i},${y0 + h}`)) { full = false; break; }
        }
        if (!full) break;
        h += 1;
      }
      for (let j = 0; j < h; j++) {
        for (let i = 0; i < w; i++) cells.delete(`${x0 + i},${y0 + j}`);
      }
      rects.push([x0, y0, w, h]);
    }
    const ns = 'http://www.w3.org/2000/svg';
    let svg = document.getElementById('dlc-cover-clip-svg');
    if (!svg) {
      svg = document.createElementNS(ns, 'svg');
      svg.id = 'dlc-cover-clip-svg';
      svg.setAttribute('width', '0');
      svg.setAttribute('height', '0');
      svg.setAttribute('aria-hidden', 'true');
      svg.style.position = 'absolute';
      svg.style.pointerEvents = 'none';
      document.body.appendChild(svg);
    }
    svg.textContent = '';
    const clip = document.createElementNS(ns, 'clipPath');
    clip.id = 'dlc-cover-clip';
    clip.setAttribute('clipPathUnits', 'objectBoundingBox');
    const bounds = mapBackground.bounds;
    const west = Number(bounds[0][1]);
    const east = Number(bounds[1][1]);
    const south = Number(bounds[0][0]);
    const north = Number(bounds[1][0]);
    const spanX = east - west;
    const spanY = north - south;
    const toUV = (x, z) => {
      const ll = toLatLng(x, z);
      return [
        Math.min(1, Math.max(0, (ll[1] - west) / spanX)),
        Math.min(1, Math.max(0, (north - ll[0]) / spanY)),
      ];
    };
    for (const [x0, y0, w, h] of rects) {
      const [u0, v0] = toUV(x0 * DLC_SECTOR_SIZE, y0 * DLC_SECTOR_SIZE);
      const [u1, v1] = toUV((x0 + w) * DLC_SECTOR_SIZE, (y0 + h) * DLC_SECTOR_SIZE);
      const points = [
        `${u0.toFixed(5)},${v0.toFixed(5)}`,
        `${u1.toFixed(5)},${v0.toFixed(5)}`,
        `${u1.toFixed(5)},${v1.toFixed(5)}`,
        `${u0.toFixed(5)},${v1.toFixed(5)}`,
      ].join(' ');
      const poly = document.createElementNS(ns, 'polygon');
      poly.setAttribute('points', points);
      clip.appendChild(poly);
    }
    svg.appendChild(clip);
    dlcCoverOverlay = L.imageOverlay(mapBackground.image || '/media/map-background.svg', L.latLngBounds(bounds), {
      pane: 'dlc-cover', interactive: false, className: 'dlc-cover', alt: '',
    }).addTo(map);
    const applyClip = () => {
      const img = dlcCoverOverlay && dlcCoverOverlay.getElement();
      if (img) img.style.setProperty('clip-path', 'url(#dlc-cover-clip)', 'important');
    };
    dlcCoverOverlay.on('load', applyClip);
    applyClip();
    requestAnimationFrame(applyClip);
  }

  function buildMap() {
    const worldBounds = L.latLngBounds([-512, 0], [0, 512]);
    const nativeMaxZoom = Number.isFinite(Number(info.maxZoom)) ? Number(info.maxZoom) : 8;
    const mapMaxZoom = nativeMaxZoom + EXTRA_ZOOM;
    map = L.map('map', {
      crs: L.CRS.Simple,
      minZoom: info.minZoom,
      maxZoom: mapMaxZoom,
      zoomControl: false,
      attributionControl: false,
      zoomSnap: 0,
      zoomDelta: 1,
      // Pincement au-dela du zoom max : on bloque au lieu de depasser puis revenir
      // (le rebond faisait disparaitre les tuiles et noircissait la carte).
      bounceAtZoomLimits: false,
      maxBounds: worldBounds.pad(0.08),
      maxBoundsViscosity: 0.9,
      keyboard: false,
      // Tous les deplacements/pincements/rotations tactiles passent par bindCustomMapPan :
      // les gestionnaires natifs de Leaflet ne savent pas inverser la rotation CSS.
      dragging: false,
      touchZoom: false,
      doubleClickZoom: false,
      tap: false,
    });

    // Fond de carte officiel (terre / mer / cotes) sous les tuiles de routes transparentes.
    map.createPane('map-bg');
    map.getPane('map-bg').style.zIndex = '150';
    map.getPane('map-bg').style.pointerEvents = 'none';
    map.createPane('dlc-cover');
    map.getPane('dlc-cover').style.zIndex = '300';
    map.getPane('dlc-cover').style.pointerEvents = 'none';
    if (mapBackground && Array.isArray(mapBackground.bounds)) {
      L.imageOverlay(mapBackground.image || '/media/map-background.svg', L.latLngBounds(mapBackground.bounds), {
        pane: 'map-bg', interactive: false, className: 'map-bg', alt: '',
      }).addTo(map);
    }

    L.tileLayer('/tiles/{z}/{x}/{y}.png', {
      tileSize: 512,
      bounds: worldBounds,
      minZoom: info.minZoom,
      maxZoom: mapMaxZoom,
      maxNativeZoom: nativeMaxZoom,
      noWrap: true,
      keepBuffer: 4,
      updateWhenIdle: false,
      fadeAnimation: false,
    }).addTo(map);
    mapReady = true;
    buildDlcCover();

    cityLabelLayer = L.layerGroup().addTo(map);
    // Chemin deja parcouru (orange) puis itineraire restant (bleu clair vif) : sous les marqueurs.
    trailLine = L.polyline([], {
      color: '#ff9a1f', weight: 5, opacity: 0.95, lineJoin: 'round', lineCap: 'round', interactive: false, className: 'trail-line',
    }).addTo(map);
    routeLine = L.polyline([], {
      color: '#38bdf8', weight: 6, opacity: 1, lineJoin: 'round', lineCap: 'round', interactive: false, className: 'route-line',
    }).addTo(map);
    map.setView([-250, 256], 5);

    // Pendant un pincement, on ne change pas de vue (3D/2D) au milieu du geste.
    map.on('zoomend', () => { if (!gestureActive) applyViewMode(); scheduleCityLabels(60); });
    map.on('moveend', () => scheduleCityLabels(350));
    $('map').classList.toggle('smooth-follow', follow);
    bindCustomMapPan();
  }

  function setFollow(on) {
    const wasFollowing = follow;
    follow = Boolean(on);
    if (prefs.follow !== follow) {
      prefs.follow = follow;
      savePrefs();
    }
    // Le bouton Recentrer (suivi) remet toujours la camera dans l'orientation du
    // vehicule : mode CAP, nez du camion vers le haut de l'ecran.
    if (follow) {
      if (prefs.rotate !== 'auto') {
        prefs.rotate = 'auto';
        savePrefs();
      }
      manualBearing = null;
    } else if (wasFollowing && prefs.rotate === 'auto' && manualBearing == null) {
      // Deplacement au doigt : on garde l'orientation affichee au moment du geste.
      bearingTarget = bearing;
    }
    $('map').classList.toggle('smooth-follow', follow);
    document.body.classList.toggle('is-following', follow);
    $('recenter').classList.toggle('is-on', follow);
    if (!mapReady) return;
    if (follow) {
      // Recentrer ramene aussi au zoom de suivi (sans dezoomer si l'utilisateur a zoome davantage).
      const followZoom = Math.min(IS_PHONE ? FOLLOW_ZOOM_PHONE : FOLLOW_ZOOM_DESKTOP, map.getMaxZoom());
      if (map.getZoom() < followZoom) map.setZoom(followZoom);
      if (state && state.live && state.position) {
        map.panTo(toLatLng(state.position.x, state.position.z), { animate: false });
      }
    }
    applyViewMode();
  }

  function savePrefs() {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) { /* stockage indisponible */ }
  }

  let cityLabelTimer = null;
  // Regroupe les mises a jour des etiquettes de villes (apres un deplacement de carte).
  function scheduleCityLabels(delay) {
    clearTimeout(cityLabelTimer);
    cityLabelTimer = setTimeout(() => { cityLabelTimer = null; updateCityLabels(); }, delay);
  }

  function updateCityLabels(force) {
    if (!mapReady || !cityLabelLayer) return;
    const z = map.getZoom();
    // Cle par zones (1/5 d'ecran) : on ne reconstruit les etiquettes que quand la vue a assez bouge.
    const b = map.getBounds();
    const q = Math.max(0.3, (b.getEast() - b.getWest()) / 5);
    const key = `${z}|${Math.floor(b.getWest() / q)}|${Math.floor(b.getEast() / q)}|${Math.floor(b.getSouth() / q)}|${Math.floor(b.getNorth() / q)}`;
    if (!force && key === cityLabelKey) return;
    cityLabelKey = key;
    cityLabelLayer.clearLayers();
    if (!prefs.showCities || z < 5 || !cities.length) return;
    const bounds = map.getBounds().pad(0.25);
    let count = 0;
    for (const city of cities) {
      const ll = toLatLng(city.x, city.z);
      if (!bounds.contains(ll)) continue;
      cityLabelLayer.addLayer(
        L.tooltip({ permanent: true, direction: 'center', offset: [0, 22], interactive: false, className: 'city-label' })
          .setLatLng(ll)
          .setContent(`<span class="city-label-text">${escapeHtml(city.n)}</span>`),
      );
      count += 1;
      if (count >= 80) break;
    }
  }

  function updateTruckMarker(s) {
    if (!mapReady) return;
    if (!s.live || !s.position) {
      if (truckMarker && map.hasLayer(truckMarker)) map.removeLayer(truckMarker);
      return;
    }
    const ll = toLatLng(s.position.x, s.position.z);
    if (!truckMarker) {
      truckMarker = L.marker(ll, {
        icon: L.divIcon({
          className: 'truck-marker',
          html: '<div class="truck-icon" id="truck-icon-el"><svg viewBox="0 0 40 40" width="40" height="40" aria-hidden="true"><circle cx="20" cy="20" r="15.5" fill="rgba(16,22,28,0.88)" stroke="rgba(255,255,255,0.4)" stroke-width="1.5"/><path d="M20 6.5 30.6 33l-10.6-6-10.6 6Z" fill="#44a8ff" stroke="#ffffff" stroke-width="1.8" stroke-linejoin="round"/></svg></div>',
          iconSize: [40, 40],
          iconAnchor: [20, 20],
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 1000,
      }).addTo(map);
      truckIconEl = document.getElementById('truck-icon-el');
    } else {
      truckMarker.setLatLng(ll);
    }
    // En suivi, la carte tourne avec le cap du camion (nez du vehicule vers le haut
    // de l'ecran). Quand on deplace la carte (suivi desactive), l'orientation reste
    // celle de la vue en cours.
    if (follow) refreshRotationTarget();
    updateTruckIconRotation();
    if (!firstFixDone) {
      firstFixDone = true;
      const startZoom = IS_PHONE ? FOLLOW_ZOOM_PHONE : FOLLOW_ZOOM_DESKTOP;
      map.setView(ll, Math.max(6, Math.min(startZoom, map.getMaxZoom())));
      updateCityLabels(true);
    } else if (follow) {
      map.panTo(ll, { animate: false });
    }
  }

  function updateDestMarker(s) {
    if (!mapReady) return;
    const job = s.job && s.job.active ? s.job : null;
    if (!job || job.destX == null || job.destZ == null) {
      if (destMarker && map.hasLayer(destMarker)) map.removeLayer(destMarker);
      destKey = '';
      return;
    }
    const key = `${job.destCity}|${job.destX}|${job.destZ}`;
    const ll = toLatLng(job.destX, job.destZ);
    if (!destMarker) {
      destMarker = L.marker(ll, {
        icon: L.divIcon({
          className: 'dest-marker',
          html: `<div class="dest-pin"><div class="dest-pin-inner"><span class="dest-label" id="dest-pin-text"></span><svg class="dest-flag" viewBox="0 0 32 40" width="34" height="42" aria-hidden="true"><path d="M16 1C8.3 1 2 7.2 2 14.8 2 25.2 16 39 16 39s14-13.8 14-24.2C30 7.2 23.7 1 16 1Z" fill="#ff5a5f" stroke="#fff" stroke-width="2"/><path d="M11.5 20.5V10.5h8.2l-1.8 2.8 1.8 2.8h-8.2" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg></div></div>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
        interactive: false,
        keyboard: false,
        zIndexOffset: 900,
      }).addTo(map);
    } else {
      destMarker.setLatLng(ll);
    }
    if (key !== destKey) {
      destKey = key;
      const el = document.getElementById('dest-pin-text');
      if (el) el.textContent = (job.destPoint === 'depot' && job.destCompany) ? job.destCompany : (job.destCity || 'Destination');
    }
  }

  /* ===================== Trace d'exploration (parcouru) et trace d'itineraire ===================== */

  // Les deux traces viennent du serveur : positions reelles enregistrees (exploration,
  // orange) et itineraire routier calcule sur le reseau ETS2 (bleu clair vif). Rien n'est invente ici.
  function drawTrail() {
    if (!trailLine) return;
    trailLine.setLatLngs(trailData.segments.map((seg) => seg.map((p) => toLatLng(p[0], p[1]))));
    updateLegend();
  }

  function updateLegend() {
    const el = $('map-legend');
    if (!el) return;
    const trailShown = trailData.segments.some((seg) => seg.length > 1);
    const routeShown = Boolean(routeLine && routeLine.getLatLngs().length > 1 && state && state.live && state.job && state.job.active);
    el.hidden = !(trailShown || routeShown);
    const liRoute = $('legend-route');
    const liTrail = $('legend-trail');
    if (liRoute) liRoute.hidden = !routeShown;
    if (liTrail) liTrail.hidden = !trailShown;
  }

  async function fetchTrail() {
    if (trailFetching) return;
    trailFetching = true;
    try {
      const data = await apiGet('/api/trail');
      if (data && Array.isArray(data.segments)) {
        trailData.version = Number(data.version) || 0;
        trailData.count = Number(data.count) || 0;
        trailData.segments = data.segments
          .map((seg) => (Array.isArray(seg) ? seg.filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [Number(p[0]), Number(p[1])]) : []))
          .filter((seg) => seg.length > 0);
        trailRetryAt = 0;
        drawTrail();
      }
    } catch (_) {
      trailRetryAt = Date.now() + 4000;
    } finally {
      trailFetching = false;
    }
  }

  async function fetchRoute() {
    if (routeFetching) return;
    routeFetching = true;
    try {
      const data = await apiGet('/api/route');
      if (data) {
        routeViewVersion = Number(data.version) || 0;
        routeRetryAt = 0;
        if (Array.isArray(data.points) && data.points.length >= 2) {
          routePoints = data.points
            .filter((p) => Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
            .map((p) => [Number(p[0]), Number(p[1])]);
          routeManeuvers = Array.isArray(data.maneuvers)
            ? data.maneuvers.filter((m) => m && Number.isFinite(Number(m.x)) && Number.isFinite(Number(m.z)) && typeof m.type === 'string')
            : [];
        } else {
          routePoints = [];
          routeManeuvers = [];
        }
        if (routeLine) {
          routeLine.setLatLngs(routePoints.length >= 2 ? routePoints.map((p) => toLatLng(p[0], p[1])) : []);
        }
        updateLegend();
        updateGuidance();
      }
    } catch (_) {
      routeRetryAt = Date.now() + 3000;
    } finally {
      routeFetching = false;
    }
  }

  // Synchronise les deux traces avec l'etat recu (WebSocket / REST).
  function syncTracks(s) {
    // --- Exploration : chemin deja parcouru (enregistre par le serveur a partir des positions reelles)
    if (s.trailVersion != null && s.trailVersion !== trailData.version && Date.now() >= trailRetryAt) {
      const last = trailData.segments[trailData.segments.length - 1];
      const p = Array.isArray(s.trailLast) ? [Number(s.trailLast[0]), Number(s.trailLast[1])] : null;
      const validPoint = p && Number.isFinite(p[0]) && Number.isFinite(p[1]);
      if (validPoint && s.trailCount === trailData.count + 1 && s.trailSegments === trailData.segments.length) {
        // Point suivant dans le meme segment.
        if (last && trailData.segments.length) {
          const lp = last[last.length - 1];
          if (Math.hypot(p[0] - lp[0], p[1] - lp[1]) > 800) trailData.segments.push([p]);
          else last.push(p);
        } else {
          trailData.segments.push([p]);
        }
        trailData.count = s.trailCount;
        trailData.version = s.trailVersion;
        drawTrail();
      } else if (validPoint && s.trailCount === trailData.count + 1 && s.trailSegments === trailData.segments.length + 1) {
        // Teleportation / nouvelle zone : le serveur a ouvert un nouveau segment.
        trailData.segments.push([p]);
        trailData.count = s.trailCount;
        trailData.version = s.trailVersion;
        drawTrail();
      } else {
        fetchTrail();
      }
    }

    // --- Itineraire (bleu clair) : calcule vers la destination (uniquement pendant une livraison active)
    const jobActive = Boolean(s.live && s.job && s.job.active && s.job.destX != null && s.job.destZ != null);
    if (s.routeVersion != null && s.routeVersion !== routeViewVersion && Date.now() >= routeRetryAt) {
      if (!jobActive) {
        routeViewVersion = s.routeVersion;
        routePoints = [];
        routeManeuvers = [];
        if (routeLine) routeLine.setLatLngs([]);
        updateLegend();
        updateGuidance();
      } else {
        fetchRoute();
      }
    }
    if (!jobActive && routePoints.length) {
      routePoints = [];
      routeManeuvers = [];
    }
    if (routeLine && !jobActive && routeLine.getLatLngs().length) {
      routeLine.setLatLngs([]);
      updateLegend();
      updateGuidance();
    }
  }

  /* ===================== Guidage : prochaine direction / puis ===================== */

  // Les manoeuvres viennent des aretes reelles du reseau routier ETS2 (champ manoeuvre du
  // graphe : gauche, droite, rond-point avec numero de sortie, demi-tour) et de la
  // position reelle du camion. Types autorises : tout droit, a gauche, a droite,
  // demi-tour, sortie de rond-point. Les distances sont converties en metres avec
  // l'echelle deduite de la distance restante du jeu. Aucune donnee inventee.
  const GUIDANCE_ARROW_PATHS = {
    straight: 'M24 43V9M14 19L24 9L34 19',
    right: 'M15 43V23c0-4.4 3.6-8 8-8h13M29 8l7 7-7 7',
    left: 'M33 43V23c0-4.4-3.6-8-8-8H12M19 8l-7 7 7 7',
    uturn: 'M32 43V21a8 8 0 0 0-16 0v11M9 25l7 7 7-7',
    roundabout: 'M24 43V33M24 33a10 10 0 1 1 10-10M34 23V12M29 17l5-5 5 5',
    arrival: 'M15 43V8M15 10h19l-5 6 5 6H15',
  };
  const GUIDANCE_LABELS = {
    straight: 'Tout droit',
    right: 'Tournez à droite', left: 'Tournez à gauche',
    uturn: 'Faites demi-tour', arrival: 'Arrivée à destination',
  };
  const GUIDANCE_SHORT = {
    straight: 'tout droit',
    right: 'à droite', left: 'à gauche',
    uturn: 'demi-tour', arrival: 'arrivée',
  };
  const GUIDANCE_STEP_TYPES = new Set(['straight', 'left', 'right', 'uturn', 'roundabout']);

  function guidanceOrdinal(n) {
    const num = Math.round(Number(n));
    if (!Number.isFinite(num) || num < 1) return '';
    return num === 1 ? '1re' : `${num}e`;
  }
  function guidanceLabel(step) {
    if (!step) return '';
    if (step.type === 'roundabout') {
      const ord = guidanceOrdinal(step.exit);
      return ord ? `${ord} sortie du rond-point` : 'Au rond-point';
    }
    return GUIDANCE_LABELS[step.type] || '';
  }
  function guidanceShort(step) {
    if (!step) return '';
    if (step.type === 'roundabout') {
      const ord = guidanceOrdinal(step.exit);
      return ord ? `${ord} sortie` : 'le rond-point';
    }
    return GUIDANCE_SHORT[step.type] || '';
  }

  function guidanceArrow(type) {
    const d = GUIDANCE_ARROW_PATHS[type] || GUIDANCE_ARROW_PATHS.straight;
    return `<svg viewBox="0 0 48 48" width="46" height="46" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function computeGuidanceData(s) {
    if (!s || !s.live || !s.navigation || !s.navigation.active || routePoints.length < 3) return null;
    const pos = s.position;
    if (!pos || pos.x == null || pos.z == null) return null;
    const px0 = Number(pos.x);
    const pz0 = Number(pos.z);
    if (!Number.isFinite(px0) || !Number.isFinite(pz0)) return null;
    const navDist = Number.isFinite(s.navigation.distanceM) && s.navigation.distanceM >= 0 ? s.navigation.distanceM : null;

    // Trace serveur : [position du camion, ...noeuds du reseau, destination].
    // Le dernier segment est un raccord hors reseau vers le point de livraison : il compte
    // pour la distance d'arrivee mais pas pour la detection des virages. Si le premier
    // raccord repart en arriere (noeud choisi derriere le camion), on l'ignore aussi pour
    // eviter un faux demi-tour au demarrage.
    let routePts = routePoints.slice();
    if (routePts.length >= 3) {
      const ax = routePts[1][0] - routePts[0][0];
      const az = routePts[1][1] - routePts[0][1];
      const bx = routePts[2][0] - routePts[1][0];
      const bz = routePts[2][1] - routePts[1][1];
      const la = Math.hypot(ax, az);
      const lb = Math.hypot(bx, bz);
      if (la > 0.5 && lb > 0.5 && la < 250 && (ax * bx + az * bz) / (la * lb) < -0.5) {
        routePts = routePts.slice(1);
      }
    }
    if (routePts.length < 2) return null;

    // Point le plus proche du camion sur le trace et direction en ce point.
    let best = null;
    for (let i = 0; i < routePts.length - 1; i++) {
      const ax = routePts[i][0];
      const az = routePts[i][1];
      const bx = routePts[i + 1][0];
      const bz = routePts[i + 1][1];
      const dx = bx - ax;
      const dz = bz - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 1e-9 ? ((px0 - ax) * dx + (pz0 - az) * dz) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx;
      const qz = az + t * dz;
      const dist2 = (px0 - qx) * (px0 - qx) + (pz0 - qz) * (pz0 - qz);
      if (best && dist2 >= best.dist2) continue;
      const ux = len2 > 1e-9 ? dx / Math.sqrt(len2) : 0;
      const uz = len2 > 1e-9 ? dz / Math.sqrt(len2) : 0;
      best = { seg: i, qx, qz, dist2, ux, uz };
    }
    if (!best) return null;
    if (Math.sqrt(best.dist2) > 600) return null; // trop loin de l'itineraire : guidage masque

    const path = [[best.qx, best.qz]];
    for (let i = best.seg + 1; i < routePts.length; i++) {
      const p = routePts[i];
      const last = path[path.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.4) path.push(p);
    }
    const cum = new Array(path.length).fill(0);
    for (let i = 1; i < path.length; i++) {
      cum[i] = cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    }
    const total = cum[cum.length - 1];
    if (!(total > 1)) {
      return navDist != null && navDist <= 1500 ? { next: { type: 'arrival', distM: navDist }, after: null } : null;
    }

    // Echelle monde -> metres. En temps normal la distance restante du jeu et le trace
    // decrivent le meme trajet (environ 12,5 m par unite ETS2). Quand la valeur du jeu
    // est doublee (ratio ~25), on divise par deux. Repli : 12,5 m par unite.
    let scale = 12.5;
    if (navDist) {
      const ratio = navDist / total;
      if (ratio >= 6 && ratio <= 16) scale = ratio;
      else if (ratio > 18 && ratio <= 40) scale = ratio / 2;
    }

    // Instructions aux intersections : chaque manoeuvre du graphe ETS2 (serveur) est
    // replacee sur le trace, triee par distance, et donnee pour la PROCHAINE intersection.
    // « Tout droit » correspond a une intersection traversee tout droit ; « Puis » donne
    // le prochain virage proche (gauche, droite, demi-tour ou sortie de rond-point).
    const projectOnPath = (x, z) => {
      let bestD2 = Infinity;
      let bestAlong = 0;
      for (let i = 0; i < path.length - 1; i++) {
        const ax = path[i][0];
        const az = path[i][1];
        const bx = path[i + 1][0];
        const bz = path[i + 1][1];
        const dx = bx - ax;
        const dz = bz - az;
        const len2 = dx * dx + dz * dz;
        let t = len2 > 1e-9 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const qx = ax + t * dx;
        const qz = az + t * dz;
        const d2 = (x - qx) * (x - qx) + (z - qz) * (z - qz);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestAlong = cum[i] + Math.sqrt(len2) * t;
        }
      }
      return { d2: bestD2, along: bestAlong };
    };
    // Point du trace a une distance donnee depuis le camion.
    const pointAtAlong = (d) => {
      if (d <= 0) return path[0];
      for (let i = 1; i < path.length; i++) {
        if (cum[i] >= d) {
          const a = path[i - 1];
          const b = path[i];
          const seg = cum[i] - cum[i - 1];
          const t = seg > 1e-9 ? (d - cum[i - 1]) / seg : 0;
          return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        }
      }
      return path[path.length - 1];
    };
    // Virage reel du trace affiche au point situe a 'd' unites : positif = a droite.
    // Sert a corriger une instruction « tout droit » du graphe la ou la trajectoire
    // bleue tourne nettement (bretelle ou sortie sans code de manoeuvre).
    const traceTurnAt = (d) => {
      const p0 = pointAtAlong(d);
      const pb = pointAtAlong(Math.max(0, d - 10));
      const pa = pointAtAlong(Math.min(total, d + 45));
      const ix = p0[0] - pb[0];
      const iz = p0[1] - pb[1];
      const ox = pa[0] - p0[0];
      const oz = pa[1] - p0[1];
      const li = Math.hypot(ix, iz);
      const lo = Math.hypot(ox, oz);
      if (li < 1 || lo < 5) return null;
      return (Math.atan2(ix * oz - iz * ox, ix * ox + iz * oz) * 180) / Math.PI;
    };
    const events = [];
    for (const m of routeManeuvers) {
      let type = GUIDANCE_STEP_TYPES.has(m.type) ? m.type : 'straight';
      const pr = projectOnPath(Number(m.x), Number(m.z));
      if (pr.d2 > 225) continue; // manoeuvre trop loin du trace : ignoree
      if (pr.along <= 0.3 || pr.along >= total - 0.3) continue;
      if (type === 'straight') {
        const turn = traceTurnAt(pr.along);
        if (turn != null && Math.abs(turn) >= 150) type = 'uturn';
        else if (turn != null && turn >= 35) type = 'right';
        else if (turn != null && turn <= -35) type = 'left';
      }
      events.push({
        d: pr.along,
        type,
        exit: type === 'roundabout' ? Math.max(0, Math.round(Number(m.exit) || 0)) : 0,
      });
    }
    events.sort((a, b) => a.d - b.d);
    const steps = [];
    for (const ev of events) {
      const last = steps[steps.length - 1];
      if (last && ev.d - last.d < 2) {
        if (last.type === 'straight' && ev.type !== 'straight') steps[steps.length - 1] = ev;
        continue;
      }
      steps.push(ev);
    }

    const distM = (units) => Math.max(0, units * scale);
    const remainingM = distM(total);
    let next = null;
    let after = null;
    const first = steps[0];
    if (first) {
      const firstDist = distM(first.d);
      if (remainingM <= 300 && firstDist >= remainingM - 30) {
        next = { type: 'arrival', exit: 0, distM: remainingM };
      } else {
        next = { type: first.type, exit: first.exit, distM: firstDist };
        // « Puis » : prochain virage (hors tout droit) s'il est proche de la prochaine intersection.
        for (let i = 1; i < steps.length; i++) {
          const ev = steps[i];
          if (ev.type === 'straight') continue;
          if (ev.d - first.d <= 100) after = { type: ev.type, exit: ev.exit };
          break;
        }
      }
    } else if (remainingM <= 300) {
      next = { type: 'arrival', exit: 0, distM: remainingM };
    } else {
      next = { type: 'straight', exit: 0, distM: remainingM };
    }
    return { next, after };
  }

  let guidanceSig = '';
  // Dernieres valeurs ecrites dans le bandeau : on ne touche au DOM que si elles
  // changent (reecrire tout le bandeau a chaque changement de distance le faisait clignoter).
  const guidanceDom = { arrow: '', dist: '', instr: '', nextShown: null, nextArrow: '', nextText: '' };
  let phoneStatusTop = '';
  // Sur telephone en portrait : place la pastille d'etat juste sous le bandeau de
  // navigation, dont la hauteur change avec la ligne « Puis ».
  function syncPhoneTopLayout() {
    const style = document.documentElement.style;
    const g = $('guidance');
    let portrait = false;
    try { portrait = window.matchMedia('(orientation: portrait)').matches; } catch (_) { /* rien */ }
    let value = '';
    if (g && !g.hidden && portrait) {
      const rect = g.getBoundingClientRect();
      if (rect.height > 0) value = `${Math.round(rect.bottom + 8)}px`;
    }
    if (value === phoneStatusTop) return;
    phoneStatusTop = value;
    if (value) style.setProperty('--phone-status-top', value);
    else style.removeProperty('--phone-status-top');
  }
  function updateGuidance(nextState) {
    const s = nextState || state;
    const data = computeGuidanceData(s);

    // Details (feuille ou panneau) : meme prochaine direction, en texte.
    const detailEl = $('nav-instr-text');
    if (detailEl) {
      if (data) {
        const d = formatDistance(data.next.distM) || '—';
        let txt = `${guidanceLabel(data.next)} dans ${d}`;
        if (data.after) txt += `, puis ${guidanceShort(data.after)}`;
        detailEl.textContent = txt;
      } else {
        detailEl.textContent = "Prochaine direction : en attente de l'itinéraire";
      }
    }

    const g = $('guidance');
    if (!g || !IS_PHONE || !data) {
      if (g && !g.hidden) g.hidden = true;
      if (document.body.classList.contains('has-guidance')) document.body.classList.remove('has-guidance');
      guidanceSig = '';
      syncPhoneTopLayout();
      return;
    }
    if (g.hidden) g.hidden = false;
    if (!document.body.classList.contains('has-guidance')) document.body.classList.add('has-guidance');
    const distTxt = formatDistance(data.next.distM) || '—';
    const instr = guidanceLabel(data.next);
    const nextType = data.after ? data.after.type : '';
    const nextExit = data.after ? data.after.exit : 0;
    const sig = `${data.next.type}|${data.next.exit}|${distTxt}|${nextType}|${nextExit}`;
    if (sig === guidanceSig) return;
    guidanceSig = sig;
    // Mises a jour ciblees : la fleche n'est recreee que si le type change, les textes
    // ne sont reecrits que s'ils changent (pas de clignotement quand la distance defile).
    if (guidanceDom.arrow !== data.next.type) {
      guidanceDom.arrow = data.next.type;
      $('gd-arrow').innerHTML = guidanceArrow(data.next.type);
    }
    if (guidanceDom.dist !== distTxt) {
      guidanceDom.dist = distTxt;
      $('gd-dist').textContent = distTxt;
    }
    if (guidanceDom.instr !== instr) {
      guidanceDom.instr = instr;
      $('gd-instr').textContent = instr;
    }
    const hasNext = Boolean(data.after);
    if (guidanceDom.nextShown !== hasNext) {
      guidanceDom.nextShown = hasNext;
      $('gd-next').hidden = !hasNext;
    }
    if (hasNext) {
      if (guidanceDom.nextArrow !== nextType) {
        guidanceDom.nextArrow = nextType;
        $('gd-next-arrow').innerHTML = guidanceArrow(nextType);
      }
      const nextTxt = guidanceShort(data.after);
      if (guidanceDom.nextText !== nextTxt) {
        guidanceDom.nextText = nextTxt;
        $('gd-next-text').textContent = nextTxt;
      }
    }
    syncPhoneTopLayout();
  }

  /* ===================== Rendu de l'etat ===================== */

  let state = null;
  let lastEventId = 0;
  let toastTimer = null;

  const STATUS_META = {
    connected: { chip: 'CONNECTÉ' },
    paused: { chip: 'JEU EN PAUSE' },
    waiting: { chip: 'JEU DÉCONNECTÉ' },
    stale: { chip: 'DONNÉES INDISPONIBLES' },
    offline: { chip: 'DONNÉES INDISPONIBLES' },
  };

  const OVERLAY_META = {
    waiting: {
      title: 'JEU DÉCONNECTÉ',
      text: "Euro Truck Simulator 2 n'est pas lancé, ou aucune partie n'est chargée.",
      hint: "Lancez le jeu puis chargez votre partie. Le GPS se connecte automatiquement dès que la télémétrie arrive.",
    },
    offline: {
      title: 'DONNÉES INDISPONIBLES',
      text: 'Le lecteur de télémétrie intégré à RouteSync ne répond pas.',
      hint: "Démarrez la télémétrie dans l'application RouteSync (bouton « Démarrer la télémétrie ») ou utilisez « Installer / réparer la télémétrie ».",
    },
    stale: {
      title: 'DONNÉES INDISPONIBLES',
      text: "Le jeu n'envoie plus de données récentes.",
      hint: "Vérifiez que le jeu n'est pas figé ou en chargement. L'affichage revient dès que la télémétrie reprend.",
    },
  };

  function render() {
    const s = state;
    if (!s) return;
    const status = STATUS_META[s.status] ? s.status : 'offline';
    document.body.dataset.status = status;

    $('status-chip-text').textContent = STATUS_META[status].chip;
    $('pause-banner').hidden = status !== 'paused';

    // Horloge du jeu
    const clock = $('game-clock');
    if (s.game && s.game.timeLabel) {
      clock.hidden = false;
      $('game-clock-label').textContent = s.game.timeLabel;
    } else {
      clock.hidden = true;
    }

    renderSpeed(s);
    renderNav(s);
    renderJob(s);
    renderSheetSummary(s);
    updateGuidance();
    renderTruck(s);
    renderOverlay(s);
    updateTruckMarker(s);
    updateDestMarker(s);
    syncTracks(s);
    renderEvent(s);
  }

  function renderSpeed(s) {
    const t = s.live ? s.truck : null;
    $('speed-val').textContent = t && t.speedKph != null ? String(Math.round(t.speedKph)) : '--';
    const limit = s.live && s.navigation ? s.navigation.speedLimitKph : null;
    const sign = $('limit-sign');
    if (limit != null) {
      sign.classList.remove('na');
      $('limit-val').textContent = String(limit);
    } else {
      sign.classList.add('na');
      $('limit-val').textContent = '--';
    }
    $('gear-val').textContent = t && formatGear(t.gear) ? formatGear(t.gear) : '–';
    const cc = $('cc-chip');
    if (t && t.cruiseControlOn) {
      cc.hidden = false;
      $('cc-val').textContent = t.cruiseControlSpeedKph != null ? `${t.cruiseControlSpeedKph} km/h` : '';
    } else {
      cc.hidden = true;
    }
  }

  function renderNav(s) {
    const live = s.live;
    const nav = live ? s.navigation : null;
    const job = live && s.job && s.job.active ? s.job : null;
    const hasRoute = Boolean(nav && nav.active);

    const badge = $('nav-state');
    if (hasRoute) {
      badge.textContent = 'GPS ACTIF';
      badge.className = 'badge badge-live';
    } else {
      badge.textContent = 'GPS INACTIF';
      badge.className = 'badge badge-off';
    }

    $('nav-route').hidden = !hasRoute;
    $('nav-noroute').hidden = hasRoute;

    if (hasRoute) {
      let destCity = null;
      let destCompany = null;
      if (job) {
        destCity = job.destCity || null;
        destCompany = job.destCompany || null;
      }
      setVal($('nav-dest'), destCity, 'Destination non communiquée');
      setVal($('nav-dest-company'), destCompany || null, 'Destinataire indisponible');
      setVal($('nav-distance'), formatDistance(nav.distanceM), 'Indisponible');
      setVal($('nav-eta'), formatDuration(nav.etaSec), 'Indisponible');
    } else {
      if (job) {
        $('nav-noroute-title').textContent = "Itinéraire indisponible";
        $('nav-noroute-sub').textContent = "Le jeu ne fournit pas de trajet actif vers la destination.";
      } else {
        $('nav-noroute-title').textContent = 'Aucun itinéraire actif';
        $('nav-noroute-sub').textContent = "La navigation s'affiche dès qu'une livraison est en cours.";
      }
    }
  }

  function renderJob(s) {
    const job = s.live && s.job && s.job.active ? s.job : null;
    $('job-body').hidden = !job;
    $('job-empty').hidden = Boolean(job);
    $('job-badge').hidden = !job;
    if (!job) return;

    const nav = s.navigation || {};
    setVal($('job-cargo'), job.cargo, 'Cargaison indisponible');
    const routeParts = [];
    if (job.sourceCity) routeParts.push(job.sourceCity);
    if (job.destCity) routeParts.push(job.destCity);
    setVal($('job-route'), routeParts.length ? routeParts.join('  →  ') : null, 'Trajet indisponible');
    setVal($('job-company'), job.destCompany, 'Indisponible');
    setVal($('job-remaining'), nav.active ? formatDistance(nav.distanceM) : null, 'Indisponible');
    setVal($('job-eta'), nav.active ? formatDuration(nav.etaSec) : null, 'Indisponible');
    setVal($('job-deadline'), job.deadlineLabel, 'Indisponible');
    const leftEl = $('job-deadline-left');
    if (job.remainingInGameLabel != null) {
      leftEl.textContent = job.late ? `EN RETARD · ${job.remainingInGameLabel}` : job.remainingInGameLabel;
      leftEl.classList.toggle('late', Boolean(job.late));
      leftEl.classList.remove('na');
    } else {
      leftEl.textContent = 'Indisponible';
      leftEl.classList.add('na');
      leftEl.classList.remove('late');
    }
    setVal($('job-reward'), formatMoney(job.income), 'Indisponible');
    setVal($('job-mass'), formatMass(job.cargoMassKg), 'Indisponible');
    setVal($('job-planned'), job.plannedDistanceKm != null && job.plannedDistanceKm > 0 ? `${nf0.format(job.plannedDistanceKm)} km` : null, 'Indisponible');
    setVal($('job-damage'), job.cargoDamagePct != null ? `${nf1.format(job.cargoDamagePct)} %` : null, 'Indisponible');
    const source = [job.sourceCompany, job.sourceCity].filter(Boolean).join(' · ');
    setVal($('job-source'), source || null, 'Indisponible');
  }

  // Resume affiche dans l'en-tete de la feuille "Details" sur telephone (portrait) : donnees reelles uniquement.
  function renderSheetSummary(s) {
    const head = document.querySelector('.sheet-head');
    if (!head) return;
    const status = STATUS_META[s.status] ? s.status : 'offline';
    const live = s.live;
    const job = live && s.job && s.job.active ? s.job : null;
    const nav = live ? s.navigation : null;
    const active = Boolean(job && nav && nav.active);
    const destEl = $('phone-dest');
    const timeEl = $('phone-time');
    const subEl = $('phone-sub');
    head.classList.toggle('is-active', active);
    if (!active) {
      destEl.textContent = job && job.destCity ? `→ ${job.destCity}` : 'Aucune livraison en cours';
      timeEl.textContent = '--';
      subEl.textContent = job ? `Itinéraire indisponible · ${STATUS_META[status].chip}` : STATUS_META[status].chip;
      return;
    }
    destEl.textContent = job.destCity ? `→ ${job.destCity}` : 'Livraison en cours';
    timeEl.textContent = formatDuration(nav.etaSec) || '--';
    const parts = [];
    const dist = formatDistance(nav.distanceM);
    if (dist) parts.push(dist);
    if (nav.etaSec != null && s.game && s.game.timeMinutes != null) {
      // Heure d'arrivee estimee = heure du jeu + temps de trajet restant estime par le jeu.
      const total = (((Math.round(s.game.timeMinutes) + Math.round(nav.etaSec / 60)) % 1440) + 1440) % 1440;
      parts.push(`arrivée ~${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`);
    }
    subEl.textContent = parts.length ? parts.join(' · ') : 'Distance indisponible';
  }

  function renderTruck(s) {
    const t = s.live ? s.truck : null;
    const trailer = s.live ? s.trailer : null;
    if (!t) {
      $('truck-name').textContent = '—';
      $('truck-plate').textContent = '';
      setVal($('truck-engine'), null, '—');
      $('truck-engine').className = 'chip chip-neutral';
      $('truck-fuel-bar').style.width = '0%';
      $('truck-fuel-text').textContent = '—';
      for (const id of ['truck-rpm', 'truck-gear', 'truck-cc', 'truck-trailer', 'truck-odometer', 'truck-speed']) {
        $(id).textContent = '—';
      }
      $('truck-extra').hidden = true;
      return;
    }
    const name = [t.make, t.model].filter(Boolean).join(' ');
    $('truck-name').textContent = name || 'Camion (modèle indisponible)';
    $('truck-plate').textContent = t.licensePlate || '';

    const eng = $('truck-engine');
    eng.textContent = t.engineOn ? 'MOTEUR EN MARCHE' : 'MOTEUR ARRÊTÉ';
    eng.className = `chip ${t.engineOn ? 'chip-on' : 'chip-off'}`;

    const fuelBar = $('truck-fuel-bar');
    if (t.fuelPct != null) {
      fuelBar.style.width = `${Math.max(0, Math.min(100, t.fuelPct))}%`;
      fuelBar.parentElement.classList.toggle('low', t.fuelPct < 15);
    } else {
      fuelBar.style.width = '0%';
    }
    $('truck-fuel-text').textContent = t.fuelPct != null
      ? `${Math.round(t.fuelPct)} % · ${nf0.format(t.fuelL)} / ${nf0.format(t.fuelCapacityL)} L`
      : 'Indisponible';

    $('truck-rpm').textContent = t.rpm != null ? `${nf0.format(t.rpm)} tr/min` : '—';
    $('truck-gear').textContent = formatGear(t.gear) || '—';
    $('truck-cc').textContent = t.cruiseControlOn
      ? (t.cruiseControlSpeedKph != null ? `${t.cruiseControlSpeedKph} km/h` : 'Activé')
      : 'Désactivé';
    $('truck-trailer').textContent = s.trailerAttached
      ? (trailer && (trailer.name || trailer.brand) ? (trailer.name || trailer.brand) : 'Attachée')
      : 'Aucune';
    $('truck-odometer').textContent = t.odometerKm != null ? `${nf0.format(t.odometerKm)} km` : '—';
    $('truck-speed').textContent = t.speedKph != null ? `${Math.round(t.speedKph)} km/h` : '—';

    const extra = $('truck-extra');
    const extraParts = [];
    if (trailer) {
      if (trailer.brand && trailer.name && trailer.brand !== trailer.name) extraParts.push(trailer.brand);
      if (trailer.licensePlate) extraParts.push(`immat. ${trailer.licensePlate}`);
      if (trailer.cargoDamagePct != null) extraParts.push(`dommages cargaison ${nf1.format(trailer.cargoDamagePct)} %`);
    }
    if (extraParts.length) {
      extra.hidden = false;
      extra.textContent = `Remorque : ${extraParts.join(' · ')}`;
    } else {
      extra.hidden = true;
    }
  }

  function renderOverlay(s) {
    const status = STATUS_META[s.status] ? s.status : 'offline';
    const overlay = $('overlay');
    const meta = OVERLAY_META[status];
    if (!meta) {
      overlay.hidden = true;
      return;
    }
    overlay.hidden = false;
    $('overlay-title').textContent = meta.title;
    $('overlay-text').textContent = meta.text;
    $('overlay-hint').textContent = meta.hint;
  }

  function renderEvent(s) {
    const ev = s.event;
    if (!ev || ev.id === lastEventId) return;
    lastEventId = ev.id;
    const toast = $('toast');
    let html = '';
    if (ev.type === 'delivered') {
      const parts = ['Livraison terminée'];
      if (ev.revenue != null && ev.revenue > 0) parts.push(`+${formatMoney(ev.revenue)}`);
      if (ev.distanceKm != null) parts.push(`${nf1.format(ev.distanceKm)} km`);
      if (ev.cargoDamagePct != null) parts.push(`dommages ${nf1.format(ev.cargoDamagePct)} %`);
      html = `<b>${escapeHtml(parts[0])}</b> · ${escapeHtml(parts.slice(1).join(' · '))}`;
    } else if (ev.type === 'cancelled') {
      const parts = ['Livraison annulée'];
      if (ev.penalty != null && ev.penalty > 0) parts.push(`pénalité ${formatMoney(ev.penalty)}`);
      html = `<b>${escapeHtml(parts[0])}</b> · ${escapeHtml(parts.slice(1).join(' · '))}`;
    }
    if (!html) return;
    toast.innerHTML = html;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toast.hidden = true; }, 8000);
  }

  /* ===================== Liaison temps reel ===================== */

  let ws = null;
  let wsTimer = null;
  let lastMsgAt = 0;
  let tokenAsked = false;
  // Passe a true quand le serveur exige un jeton (401) : on arrete les boucles
  // REST/WebSocket en attendant que l'utilisateur saisisse le jeton, sinon les
  // requetes sans jeton s'accumulent et declenchent le blocage 429 du serveur.
  let authNeeded = false;

  let lastRenderSig = '';
  function applyState(next) {
    if (!next || typeof next !== 'object') return;
    state = next;
    // Ne redessine l'interface que si une donnee affichee a change (pas de travail inutile pendant qu'on deplace la carte).
    const sig = JSON.stringify([
      next.status, next.live,
      next.game && next.game.timeLabel,
      next.position, next.navigation, next.job, next.truck, next.trailer, next.trailerAttached, next.event,
      next.routeVersion, next.trailVersion, next.trailCount, next.trailSegments, next.trailLast,
    ]);
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;
    render();
  }

  function apiHeaders() {
    return token ? { 'X-Gps-Token': token } : {};
  }

  async function apiGet(path) {
    const res = await fetch(path, { headers: apiHeaders(), cache: 'no-store' });
    if (res.status === 401) { authNeeded = true; askToken(); return null; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  async function fetchState() {
    try {
      const data = await apiGet('/api/state');
      if (data) {
        lastMsgAt = Date.now();
        applyState(data);
      }
    } catch (_) { /* le serveur repondra au prochain cycle */ }
  }

  function wsUrl() {
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${scheme}//${location.host}/ws${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  }

  function connectWs() {
    if (authNeeded) return;
    if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
    let sock;
    try {
      sock = new WebSocket(wsUrl());
    } catch (_) {
      scheduleReconnect();
      return;
    }
    ws = sock;
    sock.onopen = () => { lastMsgAt = Date.now(); };
    sock.onmessage = (ev) => {
      lastMsgAt = Date.now();
      try { applyState(JSON.parse(ev.data)); } catch (_) { /* trame ignoree */ }
    };
    sock.onclose = () => {
      if (ws === sock) ws = null;
      scheduleReconnect();
    };
    sock.onerror = () => {
      try { sock.close(); } catch (_) { /* deja ferme */ }
    };
  }

  function scheduleReconnect() {
    clearTimeout(wsTimer);
    if (authNeeded) return;
    wsTimer = setTimeout(connectWs, 1200);
  }

  // Chien de garde : si le WebSocket n'a rien envoye depuis 2,5 s, on interroge REST.
  setInterval(() => {
    if (authNeeded) return;
    if (Date.now() - lastMsgAt > 2500) {
      fetchState();
      if (!ws) connectWs();
    }
  }, 1000);

  /* ===================== Jeton d'acces ===================== */

  function askToken() {
    if (tokenAsked) return;
    tokenAsked = true;
    $('token-dialog').hidden = false;
    setTimeout(() => $('token-input').focus(), 50);
  }

  $('token-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const value = $('token-input').value.trim();
    if (!value) return;
    token = value;
    try { localStorage.setItem(TOKEN_KEY, token); } catch (_) { /* rien */ }
    location.reload();
  });

  /* ===================== Commandes de l'interface ===================== */

  // Telephone (portrait) : une seule feuille "Details". Fermee, seul son en-tete
  // (resume) depasse en bas ; en glissant cet en-tete, la meme feuille monte avec
  // le doigt et decouvre les cartes, sans deuxieme panneau ni resume duplique.
  // Le glissement de la feuille ne deplace jamais la carte.
  const panelsEl = $('panels');
  const sheetGripEl = $('sheet-grip');
  const sheetHeadEl = document.querySelector('.sheet-head');
  let sheetDrag = null;
  let suppressHeadClick = false;

  function syncSheetPeek() {
    if (!panelsEl || !sheetHeadEl) return;
    panelsEl.style.setProperty('--sheet-peek', `${sheetHeadEl.offsetHeight}px`);
  }
  function sheetTravel() {
    if (!panelsEl || !sheetHeadEl) return 0;
    return Math.max(0, panelsEl.offsetHeight - sheetHeadEl.offsetHeight);
  }
  function setSheetState(open) {
    document.body.classList.toggle('sheet-open', open);
    if (sheetGripEl) {
      sheetGripEl.setAttribute('aria-expanded', String(open));
      sheetGripEl.setAttribute('aria-label', open ? 'Fermer les détails' : 'Ouvrir les détails');
      sheetGripEl.title = open ? 'Fermer' : 'Détails';
    }
  }
  function openSheet() {
    if (!panelsEl) return;
    panelsEl.classList.remove('is-dragging');
    panelsEl.style.transform = '';
    document.body.classList.remove('sheet-dragging');
    setSheetState(true);
  }
  function closeSheet() {
    if (!panelsEl) return;
    panelsEl.classList.remove('is-dragging');
    panelsEl.style.transform = '';
    document.body.classList.remove('sheet-dragging');
    setSheetState(false);
  }
  function moveSheetTo(offset, travel) {
    if (!panelsEl) return offset;
    const clamped = Math.max(0, Math.min(travel, offset));
    panelsEl.classList.add('is-dragging');
    document.body.classList.add('sheet-dragging');
    panelsEl.style.transform = `translateY(${clamped}px)`;
    return clamped;
  }
  function settleSheet(wasOpen, offset, velocity) {
    if (!panelsEl) return;
    const travel = sheetTravel();
    let shouldOpen;
    if (wasOpen) shouldOpen = !(offset > travel * 0.25 || velocity > 0.45);
    else shouldOpen = (travel - offset) > travel * 0.25 || velocity < -0.45;
    panelsEl.classList.remove('is-dragging');
    void panelsEl.offsetHeight; // reactive la transition avant de deplacer la feuille
    panelsEl.style.transform = '';
    document.body.classList.remove('sheet-dragging');
    setSheetState(shouldOpen);
  }
  function startSheetDrag(ev) {
    if (!panelsEl || !sheetHeadEl) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    const travel = sheetTravel();
    if (!travel) return;
    const wasOpen = document.body.classList.contains('sheet-open');
    sheetDrag = {
      id: ev.pointerId, wasOpen, travel, el: ev.currentTarget,
      startY: ev.clientY, lastY: ev.clientY, lastT: performance.now(),
      offset: wasOpen ? 0 : travel, moved: false, velocity: 0,
    };
    try { ev.currentTarget.setPointerCapture(ev.pointerId); } catch (_) { /* rien */ }
  }
  function moveSheetDrag(ev) {
    const d = sheetDrag;
    if (!d || ev.pointerId !== d.id) return;
    const dy = ev.clientY - d.startY;
    if (!d.moved && Math.abs(dy) < 3) return;
    d.moved = true;
    const now = performance.now();
    const dt = Math.max(1, now - d.lastT);
    d.velocity = (ev.clientY - d.lastY) / dt;
    d.lastY = ev.clientY;
    d.lastT = now;
    d.offset = moveSheetTo(d.wasOpen ? dy : d.travel + dy, d.travel);
    ev.preventDefault();
    ev.stopPropagation();
  }
  function endSheetDrag(ev) {
    const d = sheetDrag;
    if (!d || ev.pointerId !== d.id) return;
    sheetDrag = null;
    if (!d.moved) return; // simple toucher : le clic gere l'ouverture / fermeture
    suppressHeadClick = true;
    setTimeout(() => { suppressHeadClick = false; }, 260);
    settleSheet(d.wasOpen, d.offset, ev.type === 'pointercancel' ? 0 : d.velocity);
    ev.preventDefault();
    ev.stopPropagation();
  }
  if (sheetHeadEl) {
    sheetHeadEl.addEventListener('pointerdown', startSheetDrag);
    sheetHeadEl.addEventListener('pointermove', moveSheetDrag);
    sheetHeadEl.addEventListener('pointerup', endSheetDrag);
    sheetHeadEl.addEventListener('pointercancel', endSheetDrag);
    sheetHeadEl.addEventListener('click', (ev) => {
      if (suppressHeadClick) { suppressHeadClick = false; return; }
      const open = document.body.classList.contains('sheet-open');
      const onGrip = sheetGripEl && ev.target.closest && ev.target.closest('#sheet-grip');
      if (!open) openSheet();
      else if (onGrip) closeSheet();
    });
  }
  syncSheetPeek();
  window.addEventListener('resize', syncSheetPeek);
  if (window.ResizeObserver && sheetHeadEl) new ResizeObserver(syncSheetPeek).observe(sheetHeadEl);

  $('zoom-in').addEventListener('click', () => map && map.zoomIn());
  $('zoom-out').addEventListener('click', () => map && map.zoomOut());
  $('recenter').addEventListener('click', () => setFollow(true));
  const compassEl = $('compass');
  if (compassEl) compassEl.addEventListener('click', () => cycleRotateMode());
  $('overlay-retry').addEventListener('click', () => { fetchState(); connectWs(); });

  // Installation automatique : trouve le jeu, copie le plugin, lance la telemetrie.
  $('overlay-setup').addEventListener('click', async () => {
    const btn = $('overlay-setup');
    const box = $('overlay-setup-result');
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Installation en cours…';
    box.hidden = false;
    box.innerHTML = '<div class="step">Recherche du jeu, copie du plugin et lancement du serveur de télémétrie…</div>';
    try {
      const res = await fetch('/api/setup', { method: 'POST', headers: apiHeaders() });
      if (res.status === 401) { askToken(); return; }
      const data = await res.json();
      box.innerHTML = '';
      for (const st of data.steps || []) {
        const div = document.createElement('div');
        div.className = `step ${st.ok ? 'ok' : 'ko'}`;
        div.textContent = `${st.ok ? '✓' : '✗'} ${st.label} — ${st.detail}`;
        box.appendChild(div);
      }
      if (!data.steps || !data.steps.length) {
        box.innerHTML = '<div class="step ko">✗ Installation impossible pour le moment.</div>';
      }
      await fetchState();
      connectWs();
    } catch (_) {
      box.innerHTML = '<div class="step ko">✗ Installation impossible : serveur injoignable.</div>';
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  $('btn-panels').addEventListener('click', () => {
    const hidden = document.body.classList.toggle('panels-hidden');
    $('btn-panels').classList.toggle('is-active', !hidden);
    $('btn-panels').setAttribute('aria-pressed', String(!hidden));
    setTimeout(() => map && map.invalidateSize(), 60);
  });
  $('btn-panels').classList.add('is-active');

  const fsBtn = $('btn-fullscreen');
  if (!document.documentElement.requestFullscreen) {
    fsBtn.hidden = true;
  } else {
    fsBtn.addEventListener('click', async () => {
      try {
        if (document.fullscreenElement) await document.exitFullscreen();
        else await document.documentElement.requestFullscreen();
      } catch (_) { /* refuse par le navigateur */ }
    });
    document.addEventListener('fullscreenchange', () => {
      fsBtn.classList.toggle('is-active', Boolean(document.fullscreenElement));
      setTimeout(() => map && map.invalidateSize(), 120);
    });
  }

  /* ===================== Preferences d'affichage ===================== */

  function applyPrefs() {
    document.body.classList.toggle('hide-job', !prefs.showJob);
    document.body.classList.toggle('hide-truck', !prefs.showTruck);
    if (mapReady) updateCityLabels(true);
  }

  /* ===================== Vue 3D (suivi) / vue 2D (deplacement ou dezoom) ===================== */

  const ROTATE_MODES = ['auto', 'north', 'south'];
  const COMPASS_LABELS = {
    auto: ['CAP', 'cap du camion (navigation)'],
    north: ['NORD', 'nord en haut'],
    south: ['SUD', 'sud en haut'],
  };

  function shortestAngle(from, to) {
    return ((((to - from) % 360) + 540) % 360) - 180;
  }

  function cycleRotateMode() {
    const idx = ROTATE_MODES.indexOf(prefs.rotate);
    prefs.rotate = ROTATE_MODES[(idx + 1) % ROTATE_MODES.length];
    manualBearing = null;
    savePrefs();
    // Choisir NORD ou SUD avec la boussole quitte le suivi du camion (la camera
    // garde cette orientation) ; Recentrer remet le suivi en CAP.
    if (follow && prefs.rotate !== 'auto') {
      setFollow(false);
      return;
    }
    if (!follow && prefs.rotate === 'auto') {
      // Retour au mode CAP hors suivi : on aligne sur le cap courant sans relancer le suivi.
      const h = currentHeadingDeg();
      bearingTarget = h != null ? -h : 0;
    }
    applyViewMode();
    scheduleCityLabels(0);
  }

  function currentHeadingDeg() {
    return state && state.live && state.position && Number.isFinite(state.position.headingDeg) ? state.position.headingDeg : null;
  }

  function normalizeDeg(deg) {
    return ((deg % 360) + 360) % 360;
  }

  // En suivi sur telephone, la cible suit le cap du camion a chaque trame (nez du
  // vehicule vers le haut). Sur bureau, la carte reste nord en haut (ou SUD si choisi).
  // Hors suivi, une rotation libre (deux doigts) ou un mode NORD/SUD fixe la cible.
  function refreshRotationTarget() {
    if (follow) {
      if (IS_PHONE) {
        const h = currentHeadingDeg();
        bearingTarget = h != null ? -h : 0;
      } else {
        bearingTarget = prefs.rotate === 'south' ? 180 : 0;
      }
    } else if (manualBearing != null) {
      bearingTarget = manualBearing;
    } else if (prefs.rotate === 'north') {
      bearingTarget = 0;
    } else if (prefs.rotate === 'south') {
      bearingTarget = 180;
    }
  }

  function syncCompass(angleDeg) {
    const needle = $('compass-needle');
    const btn = $('compass');
    const modeEl = $('compass-mode');
    if (!btn || !needle) return;
    const free = Boolean(!follow && manualBearing != null);
    const info = free ? ['LIBRE', 'rotation libre (toucher pour changer)'] : (COMPASS_LABELS[prefs.rotate] || COMPASS_LABELS.auto);
    const angle = angleDeg != null ? angleDeg : bearing;
    needle.style.transform = `rotate(${Math.round(angle * 10) / 10}deg)`;
    if (modeEl) modeEl.textContent = info[0];
    btn.setAttribute('aria-label', `Rotation de la carte : ${info[1]} (toucher pour changer)`);
    btn.title = `Rotation : ${info[1]}`;
  }

  function updateTruckIconRotation() {
    if (!truckIconEl) return;
    const h = currentHeadingDeg();
    if (follow && IS_PHONE) {
      // Suivi telephone : le nez du camion reste toujours vers le haut de l'ecran.
      // La carte est tournee par --map-rot (bearing), on compense dans le repere local.
      truckIconEl.style.transform = `rotate(${(-bearing).toFixed(2)}deg)`;
    } else if (h != null) {
      // Hors suivi (ou bureau) : la fleche indique le cap reel dans le repere de la carte.
      truckIconEl.style.transform = `rotate(${h}deg)`;
    } else {
      truckIconEl.style.transform = `rotate(${(-bearing).toFixed(2)}deg)`;
    }
  }

  function updateRotSouthClass() {
    const south = !follow && manualBearing == null && prefs.rotate === 'south';
    document.body.classList.toggle('rot-south', south);
  }

  function applyBearingVisual() {
    const mapEl = $('map');
    if (mapEl) mapEl.style.setProperty('--map-rot', `${bearing.toFixed(2)}deg`);
    updateTruckIconRotation();
    syncCompass(bearing);
  }

  function startBearingLoop() {
    if (bearingRaf) return;
    const tick = () => {
      const diff = shortestAngle(bearing, bearingTarget);
      if (Math.abs(diff) > 0.05) {
        bearing = normalizeDeg(bearing + diff * 0.16);
        applyBearingVisual();
      }
      bearingRaf = requestAnimationFrame(tick);
    };
    bearingRaf = requestAnimationFrame(tick);
  }

  // 3D inclinee sur telephone tant qu'on est assez zoome, en suivi comme apres un
  // deplacement au doigt : la vue et l'orientation restent les memes pendant le
  // glissement. Seul le dezoom sous 6 repasse en 2D vue du dessus.
  function computeView3d() {
    if (!IS_PHONE || !mapReady || !map) return false;
    if (gestureActive) return view3d;
    return map.getZoom() >= 6;
  }

  function applyMapHandlers() {
    if (!map) return;
    if (map.dragging && map.dragging.enabled()) map.dragging.disable();
    if (map.touchZoom && map.touchZoom.enabled()) map.touchZoom.disable();
    if (map.doubleClickZoom && map.doubleClickZoom.enabled()) map.doubleClickZoom.disable();
  }

  function applyViewMode() {
    const on = computeView3d();
    view3d = on;
    document.body.classList.toggle('view-3d', on);
    document.body.classList.toggle('is-following', follow);
    updateRotSouthClass();
    const mapEl = $('map');
    if (mapEl) mapEl.classList.toggle('smooth-follow', follow);
    if (mapReady && map) {
      applyMapHandlers();
      map.invalidateSize();
      refreshRotationTarget();
      applyBearingVisual();
    } else {
      updateTruckIconRotation();
      syncCompass(bearing);
    }
    startBearingLoop();
    const recenter = $('recenter');
    if (recenter) recenter.classList.toggle('is-on', follow);
    updateGuidance();
  }

  // Deplace la carte a partir d'un mouvement du doigt en pixels ecran.
  // En 3D la carte est inclinee (rotateX 44deg), tournee (rotateZ bearing) et vue
  // avec de la perspective (1400px) : on inverse cette transformation pour que le
  // contenu reste sous le doigt. En 2D, on inverse la rotation CSS.
  function panMapFromScreenDelta(dx, dy) {
    if (!map || (!dx && !dy)) return;
    const theta = (bearing * Math.PI) / 180;
    const c = Math.cos(theta);
    const s = Math.sin(theta);
    if (view3d) {
      // Memes valeurs que la vue 3D CSS (styles.css) : rotateX 44deg, perspective 1400px.
      const tilt = (44 * Math.PI) / 180;
      const k = Math.cos(tilt) + (0.32 * window.innerHeight * Math.sin(tilt)) / 1400;
      const lx = c * dx + (s * dy) / k;
      const ly = -s * dx + (c * dy) / k;
      map.panBy([-lx, -ly], { animate: false });
    } else {
      const lx = c * dx + s * dy;
      const ly = -s * dx + c * dy;
      map.panBy([-lx, -ly], { animate: false });
    }
  }

  // Gestes sur la carte : un doigt (ou la souris) = deplacer, deux doigts = pincer
  // pour zoomer et tourner la carte. Les evenements sont captures avant Leaflet pour
  // que ses gestionnaires natifs (penses pour une carte non tournee) ne s'y melangent pas.
  function bindCustomMapPan() {
    const el = $('map');
    if (!el) return;
    const pointers = new Map();
    let pan = null;
    let pinch = null;

    const beginPan = (id) => {
      const p = pointers.get(id);
      if (!p) return;
      pan = { id, startX: p.x, startY: p.y, lastX: p.x, lastY: p.y, started: false };
    };
    const beginPinch = () => {
      const pts = [...pointers.values()].slice(0, 2);
      if (pts.length < 2 || !map) return;
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const angle = (Math.atan2(pts[1].y - pts[0].y, pts[1].x - pts[0].x) * 180) / Math.PI;
      pinch = {
        ids: [pts[0].id, pts[1].id],
        dist0: Math.max(1, dist),
        angle0: angle,
        zoom0: map.getZoom(),
        center: map.getSize().divideBy(2),
        rotating: false,
        bearing0: bearing,
      };
      pan = null;
      gestureActive = true;
      // Pas de transition pendant le pincement : la carte et le marqueur suivent les doigts en direct.
      const mapEl = $('map');
      if (mapEl) mapEl.classList.remove('smooth-follow');
    };

    const onMove = (ev) => {
      const p = pointers.get(ev.pointerId);
      if (!p) return;
      p.x = ev.clientX;
      p.y = ev.clientY;
      if (pinch && pinch.ids.includes(ev.pointerId) && pointers.size >= 2) {
        const a = pointers.get(pinch.ids[0]);
        const b = pointers.get(pinch.ids[1]);
        if (!a || !b) return;
        const dist = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const zoom = pinch.zoom0 + Math.log2(dist / pinch.dist0);
        if (map && Number.isFinite(zoom)) {
          const z = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom));
          map.setZoomAround(pinch.center, z, { animate: false });
        }
        const angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
        if (!pinch.rotating && Math.abs(shortestAngle(pinch.angle0, angle)) > 8) {
          pinch.rotating = true;
          pinch.bearing0 = bearing;
          if (follow) setFollow(false);
          manualBearing = normalizeDeg(bearing);
        }
        if (pinch.rotating) {
          // L'ecart est mesure depuis l'angle initial du pincement : les deux doigts
          // ne bougent jamais exactement en meme temps, sans cela on perdrait une partie
          // de la rotation.
          const delta = shortestAngle(pinch.angle0, angle);
          manualBearing = normalizeDeg(pinch.bearing0 + delta);
          bearing = manualBearing;
          bearingTarget = manualBearing;
          updateRotSouthClass();
          applyBearingVisual();
        }
        ev.preventDefault();
        ev.stopImmediatePropagation();
        return;
      }
      if (pan && pan.id === ev.pointerId && !pinch) {
        if (!pan.started) {
          if (Math.hypot(p.x - pan.startX, p.y - pan.startY) < 8) return;
          pan.started = true;
          if (follow) setFollow(false);
          pan.lastX = pan.startX;
          pan.lastY = pan.startY;
        }
        const dx = p.x - pan.lastX;
        const dy = p.y - pan.lastY;
        pan.lastX = p.x;
        pan.lastY = p.y;
        if (dx || dy) {
          panMapFromScreenDelta(dx, dy);
          ev.preventDefault();
          ev.stopImmediatePropagation();
        }
      }
    };

    const onDown = (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      if (ev.target && ev.target.closest && ev.target.closest('button, a, input, select, textarea, .leaflet-control')) return;
      if (pointers.size >= 2) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      pointers.set(ev.pointerId, { id: ev.pointerId, x: ev.clientX, y: ev.clientY });
      try { el.setPointerCapture(ev.pointerId); } catch (_) { /* rien */ }
      if (pointers.size === 1) {
        gestureActive = false;
        beginPan(ev.pointerId);
      } else if (pointers.size === 2) {
        beginPinch();
      }
    };

    const onUp = (ev) => {
      if (!pointers.has(ev.pointerId)) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      pointers.delete(ev.pointerId);
      try { el.releasePointerCapture(ev.pointerId); } catch (_) { /* rien */ }
      // Un pincement peut avoir change le zoom (donc la vue 3D/2D) : on garde la vue
      // en cours tant qu'un doigt reste pose, puis on l'applique quand tout est leve.
      if (pinch) pinch = null;
      if (pointers.size === 1) {
        beginPan([...pointers.keys()][0]);
        return;
      }
      if (pan && pan.id === ev.pointerId) pan = null;
      if (pointers.size === 0) {
        const afterPinch = gestureActive;
        gestureActive = false;
        if (afterPinch && mapReady) applyViewMode();
      }
    };

    el.addEventListener('pointerdown', onDown, { capture: true, passive: false });
    el.addEventListener('pointermove', onMove, { capture: true, passive: false });
    el.addEventListener('pointerup', onUp, { capture: true, passive: false });
    el.addEventListener('pointercancel', onUp, { capture: true, passive: false });
  }

  /* ===================== Ecran maintenu allume (telephone) ===================== */

  // But : empecher la mise en veille du telephone pendant la navigation.
  // 1) Wake Lock natif (HTTPS ou localhost). 2) Repli : petite video silencieuse en
  //    boucle (fonctionne aussi en HTTP sur Android/iOS). 3) Sinon : message pour
  //    regler la mise en veille du telephone.
  let wakeLock = null;
  let awakeMode = 'off'; // 'off' | 'wakelock' | 'video' | 'none'
  let awakeBusy = false;

  function isPortrait() {
    try { return window.matchMedia('(orientation: portrait)').matches; } catch (_) { return false; }
  }

  function updateAwakeUi() {
    const chip = $('awake-chip');
    if (!chip) return;
    const show = IS_PHONE && isPortrait() && prefs.keepAwake;
    chip.hidden = !show;
    if (!show) return;
    if (awakeMode === 'wakelock' || awakeMode === 'video') {
      chip.className = 'awake-chip is-on';
      chip.innerHTML = '<span class="awake-dot" aria-hidden="true"></span>ÉCRAN MAINTENU ALLUMÉ';
      chip.title = 'Le téléphone ne se met pas en veille';
      chip.setAttribute('aria-label', 'Écran maintenu allumé');
    } else if (awakeMode === 'none') {
      chip.className = 'awake-chip is-warn';
      chip.innerHTML = '<span class="awake-ico" aria-hidden="true">!</span>RÉGLER LA MISE EN VEILLE';
      chip.title = 'Voir comment empêcher la mise en veille';
      chip.setAttribute('aria-label', 'Régler la mise en veille du téléphone');
    } else {
      chip.className = 'awake-chip is-off';
      chip.innerHTML = '<span class="awake-ico" aria-hidden="true">☀</span>EMPÊCHER LA MISE EN VEILLE';
      chip.title = 'Toucher pour garder l\'écran allumé';
      chip.setAttribute('aria-label', 'Empêcher la mise en veille du téléphone');
    }
  }

  function stopAwakeVideo() {
    const v = $('awake-video');
    if (!v) return;
    try { if (!v.paused) v.pause(); } catch (_) { /* rien */ }
  }

  async function startAwakeVideo() {
    const v = $('awake-video');
    if (!v) return false;
    try {
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      // Si la video a echoue ou est terminee, on repart du debut.
      try { if (v.error) v.load(); } catch (_) { /* rien */ }
      if (v.ended) { try { v.currentTime = 0; } catch (_) { /* rien */ } }
      // Appel synchrone : sur iOS, la lecture doit demarrer pendant le geste utilisateur.
      const p = v.play();
      if (p && typeof p.then === 'function') await p;
      return !v.paused && !v.ended;
    } catch (_) {
      return false;
    }
  }

  // Relance la video si le systeme l'a mise en pause (frequent sur iOS).
  function watchAwakeVideo() {
    if (!IS_PHONE || document.visibilityState !== 'visible' || awakeMode !== 'video') return;
    const v = $('awake-video');
    if (!v || (!v.paused && !v.ended)) return;
    startAwakeVideo().then((ok) => {
      if (!ok && awakeMode === 'video' && document.visibilityState === 'visible') {
        awakeMode = 'off';
        updateAwakeUi();
      }
    });
  }

  async function requestAwakeLock() {
    if (!('wakeLock' in navigator) || !window.isSecureContext) return false;
    try {
      const lock = await navigator.wakeLock.request('screen');
      wakeLock = lock;
      lock.addEventListener('release', () => {
        if (wakeLock === lock) wakeLock = null;
        if (awakeMode === 'wakelock') {
          awakeMode = 'off';
          updateAwakeUi();
          setTimeout(() => { if (document.visibilityState === 'visible') enableKeepAwake(false); }, 1500);
        }
      });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function enableKeepAwake(fromGesture) {
    if (!prefs.keepAwake || document.visibilityState !== 'visible') return;
    if (awakeMode === 'wakelock' || awakeMode === 'video') return;
    if (awakeBusy) return;
    awakeBusy = true;
    try {
      // Video et Wake Lock lances en parallele. La lecture video demarre tout de suite,
      // sans await : sur iPhone, Safari la bloque si elle n'est pas lancee dans le geste.
      // Si le Wake Lock natif reussit, la video est arretee ; sinon la video prend le relais.
      const videoPromise = startAwakeVideo();
      const lockPromise = requestAwakeLock();
      const [videoOk, lockOk] = await Promise.all([videoPromise, lockPromise]);
      if (awakeMode === 'wakelock' || awakeMode === 'video') return;
      // Sur iOS, le Wake Lock peut etre accorde sans empecher l'ecran de s'eteindre :
      // on garde alors la video allumee en plus (elle a une piste audio silencieuse).
      if (lockOk && wakeLock && (!IS_IOS || !videoOk)) {
        awakeMode = 'wakelock';
        stopAwakeVideo();
        updateAwakeUi();
        return;
      }
      if (videoOk) {
        awakeMode = 'video';
        updateAwakeUi();
        return;
      }
      // Echec : message de reglage (surtout apres un geste de l'utilisateur).
      if (fromGesture) {
        awakeMode = 'none';
        updateAwakeUi();
        const help = $('awake-help');
        if (help) help.hidden = false;
      } else {
        updateAwakeUi();
      }
    } finally {
      awakeBusy = false;
    }
  }

  function initAwake() {
    updateAwakeUi();
    if (!IS_PHONE || !prefs.keepAwake) return;
    enableKeepAwake(false);
    // Sur iOS la video exige un geste : on reessaie a chaque interaction tant que
    // l'ecran n'est pas maintenu allume.
    for (const evt of ['pointerdown', 'touchstart', 'touchend', 'click', 'keydown']) {
      window.addEventListener(evt, () => {
        if (!prefs.keepAwake) return;
        // Sur iOS, si seul le Wake Lock tourne, on essaie aussi la video pendant le geste.
        if (IS_IOS && awakeMode === 'wakelock') {
          const v = $('awake-video');
          if (v && v.paused) {
            startAwakeVideo().then((ok) => {
              if (ok && awakeMode === 'wakelock') { awakeMode = 'video'; updateAwakeUi(); }
            });
          }
          return;
        }
        if (awakeMode !== 'wakelock' && awakeMode !== 'video') enableKeepAwake(true);
      }, { passive: true });
    }
  }

  const awakeVideoEl = $('awake-video');
  if (awakeVideoEl) {
    awakeVideoEl.addEventListener('pause', () => {
      if (awakeMode === 'video' && document.visibilityState === 'visible') {
        awakeMode = 'off';
        updateAwakeUi();
      }
    });
    awakeVideoEl.addEventListener('ended', watchAwakeVideo);
    awakeVideoEl.addEventListener('stalled', watchAwakeVideo);
  }
  setInterval(watchAwakeVideo, 2000);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (awakeMode === 'video') {
      startAwakeVideo().then((ok) => {
        if (!ok && document.visibilityState === 'visible' && awakeMode === 'video') {
          awakeMode = 'off';
          updateAwakeUi();
        }
      });
    } else if (awakeMode === 'off' || awakeMode === 'none') {
      awakeMode = 'off';
      enableKeepAwake(false);
    }
  });

  const awakeChipEl = $('awake-chip');
  if (awakeChipEl) {
    awakeChipEl.addEventListener('click', () => {
      if (awakeMode === 'wakelock' || awakeMode === 'video') return;
      if (awakeMode === 'none') {
        const help = $('awake-help');
        if (help) help.hidden = false;
        return;
      }
      enableKeepAwake(true);
    });
  }
  const awakeHelpCloseEl = $('awake-help-close');
  if (awakeHelpCloseEl) awakeHelpCloseEl.addEventListener('click', () => { $('awake-help').hidden = true; });

  // Texte d'aide adapte au telephone (reglages iPhone differents, HTTPS, mode economie d'energie).
  (function updateAwakeHelpText() {
    const el = $('awake-help-text');
    const steps = $('awake-help-steps');
    if (steps) {
      if (IS_IOS) {
        steps.innerHTML = "Réglage iPhone : <b>Réglages → Affichage et luminosité → Verrouillage automatique → Jamais</b>. Désactivez aussi le <b>mode Économie d'énergie</b>. Gardez cette page ouverte et, si possible, branchez le téléphone sur secteur.";
      } else {
        steps.innerHTML = "Réglage : <b>Paramètres du téléphone → Écran → Mise en veille → Jamais</b> (ou la durée la plus longue). Gardez cette page ouverte et, si possible, branchez le téléphone sur secteur.";
      }
    }
    if (!el) return;
    if (IS_IOS) {
      el.textContent = "Le maintien allumé n'a pas pu démarrer sur cet iPhone. Touchez « RÉGLER LA MISE EN VEILLE » pour réessayer après avoir désactivé le mode Économie d'énergie.";
    } else if ('wakeLock' in navigator && window.isSecureContext) {
      el.textContent = "Le maintien allumé a été refusé par le navigateur. Touchez « EMPÊCHER LA MISE EN VEILLE » pour réessayer.";
    } else {
      el.textContent = "Cette page ne peut pas garder l'écran allumé automatiquement sur ce téléphone (accès par adresse IP, sans HTTPS).";
    }
  })();

  /* ===================== Redimensionnement ===================== */

  let resizeTimer = null;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (map) map.invalidateSize();
      updateCityLabels(true);
      updateAwakeUi();
      syncPhoneTopLayout();
    }, 150);
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  /* ===================== Notification d'installation (PWA) ===================== */

  // Sur telephone, si l'application n'est pas installee : petite notification avec
  // le bouton « Installer » quand le navigateur fournit son invite native, sinon
  // l'instruction du menu (Partager sur iPhone, menu du navigateur ailleurs).
  // « Plus tard » la masque 7 jours ; elle disparait definitivement apres installation.
  (function initInstallNotice() {
    const box = $('install-notice');
    if (!box || !IS_PHONE) return;
    const isStandalone = () => {
      try {
        return window.matchMedia('(display-mode: standalone)').matches ||
          window.matchMedia('(display-mode: fullscreen)').matches ||
          window.navigator.standalone === true;
      } catch (_) { return false; }
    };
    if (isStandalone()) return;
    const KEY = 'routesync:install-notice';
    const WEEK = 7 * 24 * 60 * 60 * 1000;
    try {
      const saved = localStorage.getItem(KEY);
      if (saved === 'installed') return;
      const t = Number(saved || 0);
      if (t && Date.now() - t < WEEK) return;
    } catch (_) { /* stockage indisponible */ }
    const btn = $('install-notice-btn');
    const detail = $('install-notice-detail');
    const closeBtn = $('install-notice-close');
    const ua = navigator.userAgent || '';
    const isIOS = IS_IOS;
    let deferredPrompt = null;
    let hiddenByUser = false;
    const hide = (remember) => {
      box.hidden = true;
      hiddenByUser = true;
      if (remember) { try { localStorage.setItem(KEY, String(Date.now())); } catch (_) { /* stockage indisponible */ } }
    };
    const show = () => {
      if (hiddenByUser || isStandalone()) return;
      box.hidden = false;
    };
    if (closeBtn) closeBtn.addEventListener('click', () => hide(true));
    if (btn) btn.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      const ev = deferredPrompt;
      deferredPrompt = null;
      hide(true);
      try { ev.prompt(); await ev.userChoice; } catch (_) { /* invite refusee */ }
    });
    window.addEventListener('beforeinstallprompt', (ev) => {
      ev.preventDefault();
      deferredPrompt = ev;
      if (hiddenByUser) return;
      if (detail) detail.textContent = "Ajoutez l'application à l'écran d'accueil.";
      if (btn) btn.hidden = false;
      show();
    });
    window.addEventListener('appinstalled', () => {
      box.hidden = true;
      hiddenByUser = true;
      try { localStorage.setItem(KEY, 'installed'); } catch (_) { /* stockage indisponible */ }
    });
    window.setTimeout(() => {
      if (hiddenByUser || deferredPrompt) return;
      if (detail) {
        if (isIOS) detail.textContent = 'Touchez Partager puis « Sur l’écran d’accueil ».';
        else if (/Android/.test(ua)) detail.textContent = 'Menu ⋮ puis « Installer l’application ».';
        else detail.textContent = 'Menu du navigateur puis « Installer l’application ».';
      }
      if (btn) btn.hidden = true;
      show();
    }, 1800);
  })();

  /* ===================== Service worker (PWA) ===================== */

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* PWA facultative */ });
    });
  }

  /* ===================== Demarrage ===================== */

  async function boot() {
    // Version du serveur affichee dans l'ecran de connexion (ex. RouteSync v1.4.0).
    fetch('/api/ping', { cache: 'no-store', headers: apiHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        if (info && info.serverVersion) {
          if ($('app-version')) $('app-version').textContent = `· RouteSync v${info.serverVersion}`;
          const badge = $('version-badge');
          if (badge) {
            badge.textContent = `v${info.serverVersion}`;
            badge.title = `RouteSync v${info.serverVersion}`;
            badge.hidden = false;
          }
        }
      })
      .catch(() => { /* version masquee */ });
    applyPrefs();
    document.body.classList.toggle('is-following', follow);
    $('recenter').classList.toggle('is-on', follow);
    try {
      const geo = await apiGet('/api/cities');
      if (geo) {
        if (geo.info) info = geo.info;
        if (Array.isArray(geo.cities)) cities = geo.cities;
        if (geo.background && Array.isArray(geo.background.bounds)) mapBackground = geo.background;
        if (Array.isArray(geo.sectors)) mapDlcSectors = geo.sectors;
        if (geo.dlcs && Array.isArray(geo.dlcs.owned)) mapOwnedDlcs = new Set(geo.dlcs.owned);
      }
    } catch (_) { /* carte avec les limites par defaut */ }
    buildMap();
    applyViewMode();
    if (follow && state && state.live && state.position) {
      map.setView(toLatLng(state.position.x, state.position.z), 7);
    }
    updateLegend();
    fetchTrail();
    initAwake();
    await fetchState();
    connectWs();
  }

  boot();
})();
