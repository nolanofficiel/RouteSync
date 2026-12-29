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

  const PREFS_KEY = 'routesync:prefs';
  const TOKEN_KEY = 'routesync:token';
  const DEFAULT_PREFS = { showJob: true, showTruck: true, follow: true, keepAwake: true, showCities: true, view3d: null };
  const FALLBACK_INFO = { x1: -113177.305, x2: 97925.63, y1: -122648.086, y2: 88454.85, minZoom: 0, maxZoom: 8 };

  const $ = (id) => document.getElementById(id);

  /* ===================== Preferences locales ===================== */

  let prefs = { ...DEFAULT_PREFS };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const key of Object.keys(DEFAULT_PREFS)) {
        if (typeof saved[key] === 'boolean') prefs[key] = saved[key];
      }
    }
  } catch (_) { /* preferences par defaut */ }
  if (typeof prefs.view3d !== 'boolean') prefs.view3d = IS_PHONE;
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
  let mapDlcRegions = [];
  let mapOwnedDlcs = null;
  let dlcMaskLayer = null;
  let follow = prefs.follow;
  let view3d = false;
  let bearing = 0; // rotation appliquee a la carte en vue 3D (degres CSS)
  let bearingTarget = 0; // cap vise : -cap du camion (cap en haut, facon GPS)
  let bearingRaf = null;
  let firstFixDone = false;
  let mapReady = false;
  let routeLine = null;
  let trailLine = null;
  const trailData = { version: 0, count: 0, segments: [] };
  let routeViewVersion = -1;
  let routePoints = [];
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

  // Masque sombre sur les DLC de carte non possedes (scannes dans le jeu).
  function renderDlcMask() {
    if (!mapReady || !dlcMaskLayer) return;
    dlcMaskLayer.clearLayers();
    if (!mapOwnedDlcs || !mapDlcRegions.length) return;
    for (const region of mapDlcRegions) {
      if (!region || mapOwnedDlcs.has(region.Archive)) continue;
      for (const ring of region.Polygons || []) {
        if (!Array.isArray(ring) || ring.length < 3) continue;
        const latlngs = ring.map((p) => toLatLng(Number(p[0]), Number(p[1])));
        L.polygon(latlngs, {
          pane: 'dlc-mask', interactive: false, className: 'dlc-locked',
          color: '#5d7891', weight: 1, opacity: 0.35,
          fillColor: '#070c12', fillOpacity: 0.86,
        }).addTo(dlcMaskLayer);
      }
    }
  }

  function buildMap() {
    const worldBounds = L.latLngBounds([-512, 0], [0, 512]);
    map = L.map('map', {
      crs: L.CRS.Simple,
      minZoom: info.minZoom,
      maxZoom: info.maxZoom,
      zoomControl: false,
      attributionControl: false,
      zoomSnap: 1,
      zoomDelta: 1,
      maxBounds: worldBounds.pad(0.08),
      maxBoundsViscosity: 0.9,
      keyboard: false,
      tap: true,
    });

    // Fond de carte officiel (terre / mer / cotes) sous les tuiles de routes transparentes.
    map.createPane('map-bg');
    map.getPane('map-bg').style.zIndex = '150';
    map.getPane('map-bg').style.pointerEvents = 'none';
    map.createPane('dlc-mask');
    map.getPane('dlc-mask').style.zIndex = '450';
    map.getPane('dlc-mask').style.pointerEvents = 'none';
    if (mapBackground && Array.isArray(mapBackground.bounds)) {
      L.imageOverlay(mapBackground.image || '/media/map-background.jpg', L.latLngBounds(mapBackground.bounds), {
        pane: 'map-bg', interactive: false, className: 'map-bg', alt: '',
      }).addTo(map);
    }

    L.tileLayer('/tiles/{z}/{x}/{y}.png', {
      tileSize: 512,
      bounds: worldBounds,
      minZoom: info.minZoom,
      maxZoom: info.maxZoom,
      noWrap: true,
      keepBuffer: 4,
      updateWhenIdle: false,
      fadeAnimation: false,
    }).addTo(map);
    dlcMaskLayer = L.layerGroup().addTo(map);
    mapReady = true;
    renderDlcMask();

    cityLabelLayer = L.layerGroup().addTo(map);
    // Exploration (gris-bleu discret) puis itineraire (jaune, comme le GPS du jeu) : sous les marqueurs.
    trailLine = L.polyline([], {
      color: '#8fa9c4', weight: 3.5, opacity: 0.62, lineJoin: 'round', lineCap: 'round', interactive: false, className: 'trail-line',
    }).addTo(map);
    routeLine = L.polyline([], {
      color: '#ffc533', weight: 6, opacity: 0.96, lineJoin: 'round', lineCap: 'round', interactive: false, className: 'route-line',
    }).addTo(map);
    map.setView([-250, 256], 5);

    map.on('dragstart', () => { if (follow) setFollow(false); });
    map.on('zoomend', () => { applyViewMode(); scheduleCityLabels(60); });
    map.on('moveend', () => scheduleCityLabels(350));
    $('map').classList.toggle('smooth-follow', follow);
  }

  function setFollow(on) {
    follow = Boolean(on);
    if (prefs.follow !== follow) {
      prefs.follow = follow;
      savePrefs();
    }
    $('map').classList.toggle('smooth-follow', follow);
    document.body.classList.toggle('is-following', follow);
    $('recenter').classList.toggle('is-on', follow);
    if (!mapReady) return;
    if (follow) {
      if (map.getZoom() < 6) map.setZoom(7);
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
          .setContent(escapeHtml(city.n)),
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
    if (view3d && s.live && s.position.headingDeg != null) bearingTarget = -s.position.headingDeg;
    if (truckIconEl) {
      if (view3d) {
        // Cap en haut : la carte tourne, la fleche reste dirigee vers le haut.
        truckIconEl.style.transform = `rotate(${-bearing}deg)`;
      } else if (s.position.headingDeg != null) {
        truckIconEl.style.transform = `rotate(${s.position.headingDeg}deg)`;
      }
    }
    if (!firstFixDone) {
      firstFixDone = true;
      map.setView(ll, Math.max(6, Math.min(7, info.maxZoom)));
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
          html: `<div class="dest-pin"><span class="dest-label" id="dest-pin-text"></span><svg class="dest-flag" viewBox="0 0 32 40" width="34" height="42" aria-hidden="true"><path d="M16 1C8.3 1 2 7.2 2 14.8 2 25.2 16 39 16 39s14-13.8 14-24.2C30 7.2 23.7 1 16 1Z" fill="#ff5a5f" stroke="#fff" stroke-width="2"/><path d="M11.5 20.5V10.5h8.2l-1.8 2.8 1.8 2.8h-8.2" fill="none" stroke="#fff" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg></div>`,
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

  /* ===================== Trace d'exploration (parcouru) et trace jaune (itineraire) ===================== */

  // Les deux traces viennent du serveur : positions reelles enregistrees (exploration,
  // gris-bleu) et itineraire routier calcule sur le reseau ETS2 (jaune). Rien n'est invente ici.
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
        } else {
          routePoints = [];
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

    // --- Jaune : itineraire calcule vers la destination (uniquement pendant une livraison active)
    const jobActive = Boolean(s.live && s.job && s.job.active && s.job.destX != null && s.job.destZ != null);
    if (s.routeVersion != null && s.routeVersion !== routeViewVersion && Date.now() >= routeRetryAt) {
      if (!jobActive) {
        routeViewVersion = s.routeVersion;
        routePoints = [];
        if (routeLine) routeLine.setLatLngs([]);
        updateLegend();
        updateGuidance();
      } else {
        fetchRoute();
      }
    }
    if (!jobActive && routePoints.length) {
      routePoints = [];
    }
    if (routeLine && !jobActive && routeLine.getLatLngs().length) {
      routeLine.setLatLngs([]);
      updateLegend();
      updateGuidance();
    }
  }

  /* ===================== Guidage : prochaine direction / puis ===================== */

  // Les manoeuvres sont deduites du trace reel de l'itineraire (reseau routier ETS2)
  // et de la position reelle du camion. Les distances sont converties en metres avec
  // l'echelle deduite de la distance restante du jeu. Aucune donnee inventee.
  const GUIDANCE_ARROW_PATHS = {
    straight: 'M24 43V9M14 19L24 9L34 19',
    right: 'M15 43V23c0-4.4 3.6-8 8-8h13M29 8l7 7-7 7',
    left: 'M33 43V23c0-4.4-3.6-8-8-8H12M19 8l-7 7 7 7',
    'slight-right': 'M19 43L29 9M20 18L29 9L36 20',
    'slight-left': 'M29 43L19 9M28 18L19 9L12 20',
    uturn: 'M32 43V21a8 8 0 0 0-16 0v11M9 25l7 7 7-7',
    arrival: 'M15 43V8M15 10h19l-5 6 5 6H15',
  };
  const GUIDANCE_LABELS = {
    right: 'Tournez à droite', left: 'Tournez à gauche',
    'slight-right': 'Légèrement à droite', 'slight-left': 'Légèrement à gauche',
    uturn: 'Faites demi-tour', arrival: 'Arrivée à destination',
  };
  const GUIDANCE_SHORT = {
    right: 'à droite', left: 'à gauche',
    'slight-right': 'légèrement à droite', 'slight-left': 'légèrement à gauche',
    uturn: 'demi-tour', arrival: 'arrivée',
  };

  function guidanceArrow(type) {
    const d = GUIDANCE_ARROW_PATHS[type] || GUIDANCE_ARROW_PATHS.straight;
    return `<svg viewBox="0 0 48 48" width="46" height="46" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }

  function computeGuidanceData(s) {
    if (!s || !s.live || !s.navigation || !s.navigation.active || routePoints.length < 2) return null;
    const pos = s.position;
    if (!pos || pos.x == null || pos.z == null) return null;
    const px0 = Number(pos.x);
    const pz0 = Number(pos.z);
    if (!Number.isFinite(px0) || !Number.isFinite(pz0)) return null;

    // Point le plus proche du camion sur le trace jaune de l'itineraire (projection sur chaque segment).
    // Le premier segment n'est qu'un raccord entre le camion et le noeud du reseau :
    // s'il fait un aller-retour vers ce noeud, on prefere le segment suivant proche.
    let best = null;
    let bestAfter = null;
    for (let i = 0; i < routePoints.length - 1; i++) {
      const ax = routePoints[i][0];
      const az = routePoints[i][1];
      const bx = routePoints[i + 1][0];
      const bz = routePoints[i + 1][1];
      const dx = bx - ax;
      const dz = bz - az;
      const len2 = dx * dx + dz * dz;
      let t = len2 > 1e-9 ? ((px0 - ax) * dx + (pz0 - az) * dz) / len2 : 0;
      t = Math.max(0, Math.min(1, t));
      const qx = ax + t * dx;
      const qz = az + t * dz;
      const dist2 = (px0 - qx) * (px0 - qx) + (pz0 - qz) * (pz0 - qz);
      const cand = { seg: i, qx, qz, dist2 };
      if (!best || dist2 < best.dist2) best = cand;
      if (i >= 1 && (!bestAfter || dist2 < bestAfter.dist2)) bestAfter = cand;
    }
    if (!best) return null;
    if (best.seg === 0 && bestAfter && bestAfter.dist2 <= 64) best = bestAfter;
    if (Math.sqrt(best.dist2) > 600) return null; // trop loin de l'itineraire : guidage masque

    const path = [[best.qx, best.qz]];
    for (let i = best.seg + 1; i < routePoints.length; i++) {
      const p = routePoints[i];
      const last = path[path.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > 0.4) path.push(p);
    }
    if (path.length < 2) return null;
    const cum = new Array(path.length).fill(0);
    for (let i = 1; i < path.length; i++) {
      cum[i] = cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
    }
    const total = cum[cum.length - 1];
    if (!(total > 1)) return null;

    const pointAt = (d) => {
      const dist = Math.max(0, Math.min(total, d));
      let lo = 0;
      let hi = path.length - 1;
      while (lo + 1 < hi) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= dist) lo = mid; else hi = mid;
      }
      const span = cum[hi] - cum[lo];
      const f = span > 1e-9 ? (dist - cum[lo]) / span : 0;
      return [path[lo][0] + (path[hi][0] - path[lo][0]) * f, path[lo][1] + (path[hi][1] - path[lo][1]) * f];
    };
    const dirAt = (d1, d2) => {
      const a = pointAt(d1);
      const b = pointAt(d2);
      const dx = b[0] - a[0];
      const dz = b[1] - a[1];
      const len = Math.hypot(dx, dz);
      return len > 1e-6 ? [dx / len, dz / len] : null;
    };

    // Echelle monde -> metres : le trace geometrique et la distance restante du jeu
    // decrivent le meme trajet. Repli : 24,13 m par unite (echelle ETS2 constatee).
    let scale = 24.13;
    const navDist = Number.isFinite(s.navigation.distanceM) && s.navigation.distanceM > 0 ? s.navigation.distanceM : null;
    if (navDist) {
      const ratio = navDist / total;
      if (ratio > 4 && ratio < 120) scale = ratio;
    }

    // Detection des virages : angle entre la direction avant et la direction apres,
    // sur une fenetre de 12 unites de route de chaque cote.
    const win = 12;
    const maneuvers = [];
    let nextAt = 10;
    for (let d = 15; d < total - 8; d += 3) {
      if (d < nextAt) continue;
      const a = dirAt(Math.max(0, d - win), d);
      const b = dirAt(d, Math.min(total, d + win));
      if (!a || !b) continue;
      const cross = a[0] * b[1] - a[1] * b[0];
      const dot = a[0] * b[0] + a[1] * b[1];
      const angDeg = (Math.atan2(cross, dot) * 180) / Math.PI;
      if (Math.abs(angDeg) < 25) continue;
      let type;
      if (Math.abs(angDeg) >= 150) type = 'uturn';
      else if (Math.abs(angDeg) >= 50) type = angDeg > 0 ? 'right' : 'left';
      else type = angDeg > 0 ? 'slight-right' : 'slight-left';
      maneuvers.push({ d, type });
      nextAt = d + 22;
    }

    const distM = (units) => Math.max(0, units * scale);
    let next = null;
    let after = null;
    if (maneuvers.length) {
      const first = maneuvers[0];
      const firstDist = distM(first.d);
      if (navDist && firstDist > navDist - 40) {
        next = { type: 'arrival', distM: navDist };
      } else {
        next = { type: first.type, distM: firstDist };
        after = maneuvers[1] ? { type: maneuvers[1].type } : { type: 'arrival' };
      }
    } else {
      next = { type: 'arrival', distM: navDist || distM(total) };
    }
    return { next, after };
  }

  let guidanceSig = '';
  function updateGuidance(nextState) {
    const s = nextState || state;
    const data = computeGuidanceData(s);

    // Details (feuille ou panneau) : meme prochaine direction, en texte.
    const detailEl = $('nav-instr-text');
    if (detailEl) {
      if (data) {
        const d = formatDistance(data.next.distM) || '—';
        let txt = `${GUIDANCE_LABELS[data.next.type] || ''} dans ${d}`;
        if (data.after) txt += `, puis ${GUIDANCE_SHORT[data.after.type] || ''}`;
        detailEl.textContent = txt;
      } else {
        detailEl.textContent = "Prochaine direction : en attente de l'itinéraire";
      }
    }

    const g = $('guidance');
    if (!g || !IS_PHONE || !data) {
      if (g) g.hidden = true;
      document.body.classList.remove('has-guidance');
      guidanceSig = '';
      return;
    }
    g.hidden = false;
    document.body.classList.add('has-guidance');
    const distTxt = formatDistance(data.next.distM) || '—';
    const instr = GUIDANCE_LABELS[data.next.type] || '';
    const nextType = data.after ? data.after.type : '';
    const sig = `${data.next.type}|${distTxt}|${nextType}`;
    if (sig === guidanceSig) return;
    guidanceSig = sig;
    $('gd-arrow').innerHTML = guidanceArrow(data.next.type);
    $('gd-dist').textContent = distTxt;
    $('gd-instr').textContent = instr;
    const nextRow = $('gd-next');
    nextRow.hidden = !data.after;
    if (data.after) {
      $('gd-next-arrow').innerHTML = guidanceArrow(nextType);
      $('gd-next-text').textContent = GUIDANCE_SHORT[nextType] || '';
    }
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
    renderPhoneBar(s);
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

  // Resume affiche dans la barre du bas sur telephone (portrait) : donnees reelles uniquement.
  function renderPhoneBar(s) {
    const bar = $('phone-bar');
    if (!bar) return;
    const status = STATUS_META[s.status] ? s.status : 'offline';
    const live = s.live;
    const job = live && s.job && s.job.active ? s.job : null;
    const nav = live ? s.navigation : null;
    const active = Boolean(job && nav && nav.active);
    const destEl = $('phone-dest');
    const timeEl = $('phone-time');
    const subEl = $('phone-sub');
    bar.classList.toggle('is-active', active);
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
    if (res.status === 401) { askToken(); return null; }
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
    wsTimer = setTimeout(connectWs, 1200);
  }

  // Chien de garde : si le WebSocket n'a rien envoye depuis 2,5 s, on interroge REST.
  setInterval(() => {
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

  // Telephone (portrait) : la feuille du bas s'ouvre et se ferme avec le petit trait,
  // au toucher ou en glissant le doigt vers le haut / le bas.
  const phoneBarEl = $('phone-bar');
  function openSheet() { document.body.classList.add('sheet-open'); }
  function closeSheet() { document.body.classList.remove('sheet-open'); }
  function bindSheetSwipe(el, onDone) {
    if (!el) return;
    let start = null;
    el.addEventListener('pointerdown', (ev) => {
      if (ev.pointerType === 'mouse' && ev.button !== 0) return;
      start = { id: ev.pointerId, y: ev.clientY };
      try { el.setPointerCapture(ev.pointerId); } catch (_) { /* rien */ }
    });
    el.addEventListener('pointerup', (ev) => {
      if (!start || ev.pointerId !== start.id) return;
      const dy = ev.clientY - start.y;
      start = null;
      if (Math.abs(dy) >= 28) onDone(dy);
    });
    el.addEventListener('pointercancel', () => { start = null; });
  }
  if (phoneBarEl) {
    phoneBarEl.addEventListener('click', openSheet);
    phoneBarEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openSheet(); }
    });
    bindSheetSwipe(phoneBarEl, (dy) => { if (dy < 0) openSheet(); });
  }
  const sheetGripEl = $('sheet-grip');
  if (sheetGripEl) sheetGripEl.addEventListener('click', closeSheet);
  const sheetHeadEl = document.querySelector('.sheet-head');
  bindSheetSwipe(sheetHeadEl, (dy) => { if (dy > 0) closeSheet(); });
  const panelsEl = $('panels');
  if (panelsEl) {
    let startDown = null;
    panelsEl.addEventListener('pointerdown', (ev) => {
      if (!document.body.classList.contains('sheet-open') || panelsEl.scrollTop > 0) return;
      if (ev.target.closest('button, a, input, select, textarea')) return;
      startDown = { id: ev.pointerId, y: ev.clientY };
    });
    panelsEl.addEventListener('pointerup', (ev) => {
      if (!startDown || ev.pointerId !== startDown.id) return;
      const dy = ev.clientY - startDown.y;
      startDown = null;
      if (dy > 55) closeSheet();
    });
    panelsEl.addEventListener('pointercancel', () => { startDown = null; });
  }

  $('zoom-in').addEventListener('click', () => map && map.zoomIn());
  $('zoom-out').addEventListener('click', () => map && map.zoomOut());
  $('recenter').addEventListener('click', () => setFollow(true));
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

  function shortestAngle(from, to) {
    return ((((to - from) % 360) + 540) % 360) - 180;
  }

  function startBearingLoop() {
    if (bearingRaf) return;
    const tick = () => {
      const mapEl = $('map');
      if (!view3d || !mapEl) { bearingRaf = null; return; }
      const diff = shortestAngle(bearing, bearingTarget);
      if (Math.abs(diff) > 0.05) {
        bearing += diff * 0.16;
        mapEl.style.setProperty('--map-rot', `${bearing.toFixed(2)}deg`);
        if (truckIconEl) truckIconEl.style.transform = `rotate(${-bearing}deg)`;
      }
      bearingRaf = requestAnimationFrame(tick);
    };
    bearingRaf = requestAnimationFrame(tick);
  }

  function stopBearingLoop() {
    if (bearingRaf) cancelAnimationFrame(bearingRaf);
    bearingRaf = null;
    bearing = 0;
    bearingTarget = 0;
    const mapEl = $('map');
    if (mapEl) mapEl.style.removeProperty('--map-rot');
  }

  // 3D inclinee uniquement en suivi rapproche sur telephone. Des qu'on deplace la carte
  // avec le doigt ou qu'on dezoome, la carte repasse en 2D vue du dessus (nord en haut).
  function computeView3d() {
    if (!IS_PHONE || !follow || !mapReady || !map) return false;
    return map.getZoom() >= 6;
  }

  function applyViewMode() {
    const on = computeView3d();
    view3d = on;
    document.body.classList.toggle('view-3d', on);
    document.body.classList.toggle('is-following', follow);
    const mapEl = $('map');
    if (mapEl) mapEl.classList.toggle('smooth-follow', follow);
    if (mapReady && map) {
      if (map.dragging && !map.dragging.enabled()) map.dragging.enable();
      map.invalidateSize();
    }
    if (on) {
      if (state && state.live && state.position && state.position.headingDeg != null) bearingTarget = -state.position.headingDeg;
      startBearingLoop();
    } else {
      stopBearingLoop();
      if (truckIconEl) {
        truckIconEl.style.transform = (state && state.live && state.position && state.position.headingDeg != null)
          ? `rotate(${state.position.headingDeg}deg)`
          : '';
      }
    }
    const recenter = $('recenter');
    if (recenter) recenter.classList.toggle('is-on', follow);
    updateGuidance();
  }

  /* ===================== Ecran maintenu allume (telephone) ===================== */

  // But : empecher la mise en veille du telephone pendant la navigation.
  // 1) Wake Lock natif (HTTPS ou localhost). 2) Repli : petite video silencieuse en
  //    boucle (fonctionne aussi en HTTP sur Android/iOS). 3) Sinon : message pour
  //    regler la mise en veille du telephone.
  let wakeLock = null;
  let awakeMode = 'off'; // 'off' | 'wakelock' | 'video' | 'none'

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

  async function startAwakeVideo() {
    const v = $('awake-video');
    if (!v) return false;
    try {
      v.muted = true;
      v.loop = true;
      v.playsInline = true;
      const p = v.play();
      if (p && typeof p.then === 'function') await p;
      return !v.paused;
    } catch (_) {
      return false;
    }
  }

  async function enableKeepAwake(fromGesture) {
    if (!prefs.keepAwake || document.visibilityState !== 'visible') return;
    if (awakeMode === 'wakelock' || awakeMode === 'video') return;
    // 1) Wake Lock natif (contexte securise : HTTPS ou localhost).
    if ('wakeLock' in navigator && window.isSecureContext) {
      try {
        wakeLock = await navigator.wakeLock.request('screen');
        awakeMode = 'wakelock';
        updateAwakeUi();
        wakeLock.addEventListener('release', () => {
          wakeLock = null;
          if (awakeMode === 'wakelock') {
            awakeMode = 'off';
            updateAwakeUi();
            setTimeout(() => { if (document.visibilityState === 'visible') enableKeepAwake(false); }, 1500);
          }
        });
        return;
      } catch (_) { /* refuse : on tente la video */ }
    }
    // 2) Repli : video silencieuse en boucle (acces HTTP par adresse IP, Android, iOS).
    if (await startAwakeVideo()) {
      awakeMode = 'video';
      updateAwakeUi();
      return;
    }
    // 3) Echec : message de reglage (surtout apres un geste de l'utilisateur).
    if (fromGesture) {
      awakeMode = 'none';
      updateAwakeUi();
      const help = $('awake-help');
      if (help) help.hidden = false;
    } else {
      updateAwakeUi();
    }
  }

  function initAwake() {
    updateAwakeUi();
    if (!IS_PHONE || !prefs.keepAwake) return;
    enableKeepAwake(false);
    for (const evt of ['pointerdown', 'keydown', 'touchstart']) {
      window.addEventListener(evt, () => {
        if (prefs.keepAwake && awakeMode !== 'wakelock' && awakeMode !== 'video') enableKeepAwake(true);
      }, { once: true, passive: true });
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    if (awakeMode === 'video') {
      startAwakeVideo();
    } else if (awakeMode === 'off' || awakeMode === 'none') {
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

  // Texte d'aide adapte : sans HTTPS (adresse IP), le Wake Lock natif n'existe pas.
  (function updateAwakeHelpText() {
    const el = $('awake-help-text');
    if (!el) return;
    if ('wakeLock' in navigator && window.isSecureContext) {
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
    }, 150);
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', onResize);

  /* ===================== Service worker (PWA) ===================== */

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* PWA facultative */ });
    });
  }

  /* ===================== Demarrage ===================== */

  async function boot() {
    // Version du serveur affichee dans l'ecran de connexion (ex. RouteSync v1.4.0).
    fetch('/api/ping', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((info) => {
        if (info && info.serverVersion && $('app-version')) $('app-version').textContent = `· RouteSync v${info.serverVersion}`;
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
        if (Array.isArray(geo.regions)) mapDlcRegions = geo.regions;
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
