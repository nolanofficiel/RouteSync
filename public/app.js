/*
 * RouteSync — interface de navigation (donnees 100 % reelles)
 * ---------------------------------------------------------------------------
 * Toutes les valeurs affichees viennent de /api/state (WebSocket /ws + REST).
 * Aucune valeur par defaut : un champ absent vaut "--", "—" ou "Indisponible".
 */
(() => {
  'use strict';

  const PREFS_KEY = 'routesync:prefs';
  const TOKEN_KEY = 'routesync:token';
  const DEFAULT_PREFS = { showJob: true, showTruck: true, follow: true, keepAwake: true, showCities: true };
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
  let follow = prefs.follow;
  let firstFixDone = false;
  let mapReady = false;
  let routeLine = null;
  let trailLine = null;
  const trailData = { version: 0, count: 0, segments: [] };
  let routeViewVersion = -1;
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

    cityLabelLayer = L.layerGroup().addTo(map);
    // Trace jaune (deja parcouru) puis trace bleu (itineraire) : sous les marqueurs.
    trailLine = L.polyline([], {
      color: '#ffd23f', weight: 5, opacity: 0.85, lineJoin: 'round', lineCap: 'round', interactive: false, className: 'trail-line',
    }).addTo(map);
    routeLine = L.polyline([], {
      color: '#3da5ff', weight: 6, opacity: 0.95, lineJoin: 'round', lineCap: 'round', interactive: false, className: 'route-line',
    }).addTo(map);
    map.setView([-250, 256], 5);

    map.on('dragstart', () => { if (follow) setFollow(false); });
    map.on('zoomend', () => scheduleCityLabels(60));
    map.on('moveend', () => scheduleCityLabels(350));
    $('map').classList.toggle('smooth-follow', follow);
    mapReady = true;
  }

  function setFollow(on) {
    follow = Boolean(on);
    if (prefs.follow !== follow) {
      prefs.follow = follow;
      savePrefs();
    }
    $('map').classList.toggle('smooth-follow', follow);
    $('recenter').classList.toggle('is-on', follow);
    if (follow && state && state.live && state.position && map) {
      map.panTo(toLatLng(state.position.x, state.position.z), { animate: false });
    }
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
    if (truckIconEl && s.position.headingDeg != null) {
      truckIconEl.style.transform = `rotate(${s.position.headingDeg}deg)`;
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
          html: `<div class="dest-pin"><svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true"><path d="M5 21V4h11l-2.2 4L16 12H5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/></svg><span id="dest-pin-text"></span></div>`,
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

  /* ===================== Trace bleu (itineraire) et jaune (parcouru) ===================== */

  // Les deux traces viennent du serveur : positions reelles enregistrees (jaune) et
  // itineraire routier calcule sur le reseau ETS2 (bleu). Rien n'est invente ici.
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
        if (routeLine) {
          if (Array.isArray(data.points) && data.points.length >= 2) {
            routeLine.setLatLngs(data.points.map((p) => toLatLng(p[0], p[1])));
          } else {
            routeLine.setLatLngs([]);
          }
        }
        updateLegend();
      }
    } catch (_) {
      routeRetryAt = Date.now() + 3000;
    } finally {
      routeFetching = false;
    }
  }

  // Synchronise les deux traces avec l'etat recu (WebSocket / REST).
  function syncTracks(s) {
    // --- Jaune : chemin deja parcouru (enregistre par le serveur a partir des positions reelles)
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

    // --- Bleu : itineraire calcule vers la destination (uniquement pendant une livraison active)
    const jobActive = Boolean(s.live && s.job && s.job.active && s.job.destX != null && s.job.destZ != null);
    if (s.routeVersion != null && s.routeVersion !== routeViewVersion && Date.now() >= routeRetryAt) {
      if (!jobActive) {
        routeViewVersion = s.routeVersion;
        if (routeLine) routeLine.setLatLngs([]);
        updateLegend();
      } else {
        fetchRoute();
      }
    }
    if (routeLine && !jobActive && routeLine.getLatLngs().length) {
      routeLine.setLatLngs([]);
      updateLegend();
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
      text: 'Le serveur de télémétrie TruckSim GPS (port 31377) ne répond pas.',
      hint: "Démarrez la télémétrie dans l'application RouteSync (bouton « Démarrer la télémétrie »), vérifiez « TruckSim GPS Telemetry Server » dans la barre système, ou ouvrez les paramètres.",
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

  // Telephone (portrait) : la barre du bas ouvre la feuille "Details", le bouton X la referme.
  $('phone-bar').addEventListener('click', () => document.body.classList.add('sheet-open'));
  $('sheet-close').addEventListener('click', () => document.body.classList.remove('sheet-open'));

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

  /* ===================== Ecran maintenu allume (Wake Lock) ===================== */

  let wakeLock = null;
  async function requestWakeLock() {
    if (!prefs.keepAwake || !('wakeLock' in navigator) || document.visibilityState !== 'visible') return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (_) { /* refuse ou non disponible (HTTP local) */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && prefs.keepAwake) requestWakeLock();
  });
  for (const evt of ['pointerdown', 'keydown']) {
    window.addEventListener(evt, () => requestWakeLock(), { once: true, passive: true });
  }

  /* ===================== Redimensionnement ===================== */

  let resizeTimer = null;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (map) map.invalidateSize();
      updateCityLabels(true);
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
    $('recenter').classList.toggle('is-on', follow);
    try {
      const geo = await apiGet('/api/cities');
      if (geo) {
        if (geo.info) info = geo.info;
        if (Array.isArray(geo.cities)) cities = geo.cities;
      }
    } catch (_) { /* carte avec les limites par defaut */ }
    buildMap();
    if (follow && state && state.live && state.position) {
      map.setView(toLatLng(state.position.x, state.position.z), 7);
    }
    updateLegend();
    fetchTrail();
    await fetchState();
    connectWs();
  }

  boot();
})();
