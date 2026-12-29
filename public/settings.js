/* RouteSync — page Parametres : diagnostic, test telephone, preferences, demarrage auto, journal. */
(() => {
  'use strict';

  const PREFS_KEY = 'routesync:prefs';
  const TOKEN_KEY = 'routesync:token';
  const DEFAULT_PREFS = { showJob: true, showTruck: true, follow: true, keepAwake: true, showCities: true, view3d: null };
  const $ = (id) => document.getElementById(id);

  let prefs = { ...DEFAULT_PREFS };
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || 'null');
    if (saved && typeof saved === 'object') {
      for (const key of Object.keys(DEFAULT_PREFS)) {
        if (typeof saved[key] === 'boolean') prefs[key] = saved[key];
      }
    }
  } catch (_) { /* defauts */ }
  if (typeof prefs.view3d !== 'boolean') delete prefs.view3d;

  let token = '';
  try { token = localStorage.getItem(TOKEN_KEY) || ''; } catch (_) { /* rien */ }

  const PREF_IDS = {
    'pref-showJob': 'showJob',
    'pref-showTruck': 'showTruck',
    'pref-follow': 'follow',
    'pref-keepAwake': 'keepAwake',
    'pref-showCities': 'showCities',
  };

  for (const [id, key] of Object.entries(PREF_IDS)) {
    const el = $(id);
    el.checked = prefs[key];
    el.addEventListener('change', () => {
      prefs[key] = el.checked;
      try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (_) { /* rien */ }
      if (key === 'keepAwake') {
        // Repli : indique si l'ecran peut vraiment etre maintenu allume ici.
        updateInstallNote();
      }
    });
  }

  function updateInstallNote() {
    const notes = [];
    if ('wakeLock' in navigator && window.isSecureContext) notes.push('Écran maintenu allumé : disponible (et repli vidéo sur téléphone).');
    else notes.push("Écran maintenu allumé sur téléphone : hors HTTPS, la page utilise une petite vidéo en boucle, sinon elle indique le réglage de mise en veille à faire. Installation PWA : nécessite HTTPS (ou localhost).");
    $('install-note').textContent = notes.join(' ');
  }
  updateInstallNote();

  function headers() {
    return token ? { 'X-Gps-Token': token } : {};
  }

  let tokenShown = false;
  async function api(path, options = {}) {
    const res = await fetch(path, {
      ...options,
      headers: { ...headers(), ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
      cache: 'no-store',
    });
    if (res.status === 401) {
      if (!tokenShown) {
        tokenShown = true;
        $('token-box').hidden = false;
        setTimeout(() => mapFocus('token-input'), 60);
      }
      throw new Error('token_required');
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error((data && data.message) || `HTTP ${res.status}`);
    return data;
  }
  function mapFocus(id) { const el = $(id); if (el) el.focus(); }

  $('token-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    token = $('token-input').value.trim();
    if (!token) return;
    try { localStorage.setItem(TOKEN_KEY, token); } catch (_) { /* rien */ }
    tokenShown = false;
    $('token-box').hidden = true;
    refreshDiag();
  });

  function setClassVal(el, text, cls) {
    el.textContent = text;
    el.className = `v ${cls || ''}`.trim();
  }

  function formatAgo(seconds) {
    if (seconds == null) return '';
    if (seconds < 60) return `${seconds} s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
    const h = Math.floor(seconds / 3600);
    return `${h} h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, '0')}`;
  }

  function formatClock(ts) {
    const d = new Date(ts);
    return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
  }

  const statusLabels = {
    connected: 'CONNECTÉ',
    paused: 'JEU EN PAUSE',
    waiting: 'JEU DÉCONNECTÉ',
    stale: 'DONNÉES INDISPONIBLES',
    offline: 'DONNÉES INDISPONIBLES',
  };

  let ursRendered = '';
  function renderUrls(diag) {
    const tokenSuffix = accessInfo && accessInfo.token ? `/?token=${encodeURIComponent(accessInfo.token)}` : '/';
    const urls = (Array.isArray(diag.urls) ? diag.urls : []).map((u) => `${u}${tokenSuffix}`);
    const key = urls.join('|');
    const box = $('urls');
    if (key === ursRendered) {
      if (!urls.length && !box.dataset.emptyShown) {
        box.dataset.emptyShown = '1';
        box.innerHTML = '<span class="muted">Aucune adresse réseau privée détectée. Vérifiez la connexion Wi-Fi / Ethernet du PC.</span>';
      }
      return;
    }
    ursRendered = key;
    box.dataset.emptyShown = '';
    if (!urls.length) {
      box.innerHTML = '<span class="muted">Aucune adresse réseau privée détectée. Vérifiez la connexion Wi-Fi / Ethernet du PC.</span>';
      return;
    }
    box.innerHTML = '';
    for (const url of urls) {
      const row = document.createElement('div');
      row.className = 'url-item';
      const text = document.createElement('span');
      text.className = 'url-text';
      text.textContent = url;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-small btn-ghost';
      copy.textContent = 'Copier';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(url);
          copy.textContent = 'Copié ✓';
        } catch (_) {
          const range = document.createRange();
          range.selectNodeContents(text);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          copy.textContent = 'Sélectionné';
        }
        setTimeout(() => { copy.textContent = 'Copier'; }, 1800);
      });
      row.appendChild(text);
      row.appendChild(copy);
      box.appendChild(row);
    }
  }

  let lastDiag = null;
  let autostartBusy = false;
  let accessInfo = null;

  function renderDiag(diag) {
    lastDiag = diag;
    const status = statusLabels[diag.status] ? diag.status : 'offline';
    document.body.dataset.status = status;
    $('set-status-text').textContent = statusLabels[status];
    $('diag-updated').textContent = `maj ${formatClock(Date.now())}`;

    // Connexion
    const g = diag.game || {};
    if (g.connected) {
      setClassVal($('d-game'), g.paused ? 'En pause' : 'Connecté', g.paused ? 'warn' : 'ok');
    } else {
      setClassVal($('d-game'), 'Déconnecté (jeu fermé ou partie non chargée)', 'ko');
    }
    setClassVal($('d-gamever'), g.version ? `${g.version}${g.name ? ` (${g.name})` : ''}` : 'Indisponible', g.version ? '' : 'ko');
    setClassVal($('d-plugin'), g.pluginVersion && g.pluginVersion !== '0' ? `révision ${g.pluginVersion}` : 'Non détecté', g.pluginVersion && g.pluginVersion !== '0' ? 'ok' : 'ko');

    const t = diag.telemetry || {};
    if (t.reachable) setClassVal($('d-telem'), `Joignable${t.latencyMs != null ? ` · ${t.latencyMs} ms` : ''}`, 'ok');
    else setClassVal($('d-telem'), `Injoignable${t.lastError ? ` (${t.lastError})` : ''}`, 'ko');
    $('d-telemurl').textContent = t.url || '—';
    setClassVal($('d-err'), t.lastError || 'Aucune', t.lastError ? 'ko' : '');

    // Reseau routier ETS2 (calcul du trace bleu) et trace parcouru (jaune)
    const rd = diag.roads || {};
    if (rd.loaded) setClassVal($('d-roads'), `Prêt · ${(rd.edges || 0).toLocaleString('fr-FR')} routes`, 'ok');
    else if (rd.downloading) setClassVal($('d-roads'), `Téléchargement…${rd.progress != null ? ` ${rd.progress} %` : ''}`, 'warn');
    else if (rd.error) setClassVal($('d-roads'), `Indisponible (${rd.error}) — nouvel essai automatique`, 'ko');
    else setClassVal($('d-roads'), 'En attente de chargement', 'warn');
    const tr = diag.trail || {};
    $('trail-note').textContent = tr.count ? `${tr.count} points enregistrés.` : 'Aucun trajet enregistré pour le moment.';

    // Tunnel ngrok (acces Internet + HTTPS pour installer sur le telephone avec Chrome)
    const h = diag.https || {};
    if (h.active && h.url) setClassVal($('d-https'), 'Actif (ngrok)', 'ok');
    else if (h.running) setClassVal($('d-https'), 'Démarrage…', 'warn');
    else if (h.error) setClassVal($('d-https'), `Erreur : ${h.error}`, 'ko');
    else if (!h.installed) setClassVal($('d-https'), 'ngrok non installé (installation auto au démarrage)', 'warn');
    else if (!h.configured) setClassVal($('d-https'), 'Authtoken requis (compte ngrok gratuit)', 'warn');
    else setClassVal($('d-https'), 'Arrêté', 'warn');
    $('d-httpsurl').textContent = h.urlWithToken || h.url || '—';
    if (!ngrokFormInit && h.domain && $('ngrok-domain')) { $('ngrok-domain').value = h.domain; }
    ngrokFormInit = true;

    // Reseau
    renderUrls(diag);
    $('d-port').textContent = String(diag.port);
    $('d-proto').textContent = diag.protocol === 'https' ? 'HTTPS (TLS actif)' : 'HTTP (réseau local)';
    const sec = diag.security || {};
    const lanOnly = sec.lanOnly !== false;
    setClassVal($('d-lan'), lanOnly ? 'Réseau local uniquement (adresses privées)' : 'Ouvert depuis Internet (IP de la box, jeton obligatoire)', lanOnly ? 'ok' : 'warn');
    setClassVal($('d-token'), sec.tokenRequired ? "Requis (accès public ou ROUTESYNC_TOKEN)" : 'Non requis (réseau local)', sec.tokenRequired ? 'ok' : '');
    $('d-ws').textContent = String(diag.wsClients ?? 0);

    // Serveur
    $('d-version').textContent = diag.version || '—';
    setClassVal($('d-exe'), t.serverExeFound ? (t.running ? 'Oui (actif)' : 'Oui (arrêté)') : 'Non trouvé (réinstallez RouteSync)', t.serverExeFound ? 'ok' : 'warn');
    setClassVal($('d-telemauto'), t.autostartEnabled ? 'Activé' : 'Désactivé (ROUTESYNC_TELEM_AUTOSTART=0)', t.autostartEnabled ? 'ok' : '');
    $('d-uptime').textContent = formatAgo(diag.uptimeS);

    const auto = diag.autostart || {};
    const autoEl = $('pref-autostart');
    if (!autostartBusy) {
      autoEl.checked = Boolean(auto.enabled);
      autoEl.disabled = !auto.supported;
    }
    $('autostart-msg').textContent = auto.supported
      ? (auto.enabled ? 'Le serveur compagnon démarre à l\'ouverture de session Windows.' : 'Désactivé : lancez « npm start » (ou « node server.js ») après avoir démarré le PC.')
      : "Disponible uniquement lorsque le serveur compagnon tourne sous Windows.";

    // Journal
    renderLogs(diag.logs || []);
  }

  let logsKey = '';
  function renderLogs(logs) {
    const key = logs.map((l) => `${l.t}${l.message}`).join('|');
    if (key === logsKey) return;
    logsKey = key;
    const pre = $('logs');
    pre.textContent = '';
    if (!logs.length) { pre.textContent = 'Aucune entrée.'; return; }
    for (const entry of logs) {
      const line = document.createElement('div');
      line.className = entry.level === 'error' ? 'l-error' : 'l-info';
      line.textContent = `${formatClock(entry.t)}  ${entry.level === 'error' ? 'ERREUR' : 'INFO  '}  ${entry.message}`;
      pre.appendChild(line);
    }
    pre.scrollTop = pre.scrollHeight;
  }

  let ngrokFormInit = false;
  let diagBusy = false;
  async function refreshDiag() {
    if (diagBusy) return;
    diagBusy = true;
    try {
      const diag = await api('/api/diag');
      renderDiag(diag);
    } catch (err) {
      if (err.message !== 'token_required') {
        $('set-status-text').textContent = 'SERVEUR INJOIGNABLE';
        document.body.dataset.status = 'offline';
      }
    } finally {
      diagBusy = false;
    }
  }

  $('btn-refresh').addEventListener('click', () => { logsKey = ''; refreshDiag(); });

  // Installation automatique : trouve le jeu, copie le plugin, configure et lance la telemetrie.
  function renderSetup(data) {
    const list = $('setup-steps');
    const sum = $('setup-summary');
    list.hidden = false;
    list.innerHTML = '';
    for (const st of data.steps || []) {
      const li = document.createElement('li');
      li.className = `step ${st.ok ? 'ok' : 'ko'}`;
      li.textContent = `${st.ok ? '✓' : '✗'} ${st.label} — ${st.detail}`;
      list.appendChild(li);
    }
    if (!data.steps || !data.steps.length) {
      const li = document.createElement('li');
      li.className = 'step ko';
      li.textContent = '✗ Installation impossible pour le moment.';
      list.appendChild(li);
    }
    sum.textContent = data.ok
      ? (data.needsGameRestart ? 'Installation terminée. Relancez le jeu pour charger le plugin.' : 'Tout est en place.')
      : 'Un point reste à corriger (voir ci-dessous).';
    sum.className = data.ok ? 'v ok' : 'v warn';
  }

  $('btn-setup').addEventListener('click', async () => {
    const btn = $('btn-setup');
    const list = $('setup-steps');
    const sum = $('setup-summary');
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Installation en cours…';
    sum.textContent = '';
    list.hidden = false;
    list.innerHTML = '<li class="step">Recherche du jeu, copie du plugin, lancement du serveur de télémétrie…</li>';
    try {
      const data = await api('/api/setup', { method: 'POST', body: '{}' });
      renderSetup(data);
      logsKey = '';
      refreshDiag();
    } catch (err) {
      list.innerHTML = '';
      const li = document.createElement('li');
      li.className = 'step ko';
      li.textContent = `✗ ${err.message === 'token_required' ? "Jeton d'accès requis : renseignez-le ci-dessous." : `Installation impossible : ${err.message}`}`;
      list.appendChild(li);
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  // Test de communication avec le telephone (ou le PC) qui affiche la page.
  $('btn-ping').addEventListener('click', async () => {
    const out = $('ping-result');
    out.textContent = 'Test en cours…';
    const started = performance.now();
    try {
      const res = await api('/api/ping', { method: 'POST', body: '{}' });
      const ms = Math.round(performance.now() - started);
      out.textContent = `Communication OK en ${ms} ms — le serveur compagnon voit cet appareil (${res.clientIp}).`;
      out.className = 'v ok';
    } catch (err) {
      out.textContent = err.message === 'token_required'
        ? "Jeton d'accès requis : renseignez-le ci-dessous."
        : `Échec de la communication : ${err.message}`;
      out.className = 'v ko';
    }
  });

  // Demarrer le tunnel ngrok (acces Internet + HTTPS pour installer l'application sur le telephone).
  function appendLink(el, href, label) {
    const a = document.createElement('a');
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = label;
    el.appendChild(a);
  }
  $('btn-https').addEventListener('click', async () => {
    const btn = $('btn-https');
    const msg = $('https-msg');
    const old = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Démarrage du tunnel…';
    msg.textContent = 'Démarrage du tunnel ngrok…';
    msg.className = 'set-dim';
    try {
      const body = { authtoken: ($('ngrok-token').value || '').trim(), domain: ($('ngrok-domain').value || '').trim() };
      const r = await api('/api/https/setup', { method: 'POST', body: JSON.stringify(body) });
      msg.textContent = '';
      if (r.ok) {
        $('ngrok-token').value = '';
        msg.textContent = `Tunnel actif : ouvrez ${r.url} sur le téléphone (Chrome). Sur le plan gratuit, si ngrok affiche une page d'avertissement, cliquez sur « Visit Site », puis menu ⋮ → « Installer l'application ».`;
        msg.className = 'v ok';
      } else if (r.reason === 'need_token') {
        msg.appendChild(document.createTextNode("Compte ngrok gratuit : "));
        appendLink(msg, r.signupUrl || 'https://dashboard.ngrok.com/signup', 'créer un compte');
        msg.appendChild(document.createTextNode(' · '));
        appendLink(msg, r.tokenUrl || 'https://dashboard.ngrok.com/get-started/your-authtoken', "copier l'authtoken");
        msg.appendChild(document.createTextNode(', collez-le ci-dessus puis cliquez à nouveau sur « Démarrer le tunnel ngrok ».'));
        msg.className = 'v warn';
      } else {
        msg.textContent = `${r.message || 'Démarrage impossible'}${r.help ? ` ${r.help}` : ''}`;
        msg.className = 'v ko';
      }
      logsKey = '';
      refreshDiag();
    } catch (err) {
      msg.textContent = err.message === 'token_required' ? "Jeton d'accès requis : renseignez-le ci-dessous." : `Démarrage impossible : ${err.message}`;
      msg.className = 'v ko';
    } finally {
      btn.disabled = false;
      btn.textContent = old;
    }
  });

  $('btn-https-stop').addEventListener('click', async () => {
    const msg = $('https-msg');
    try {
      await api('/api/https/stop', { method: 'POST', body: '{}' });
      msg.textContent = 'Tunnel ngrok arrêté.';
      msg.className = 'set-dim';
      logsKey = '';
      refreshDiag();
    } catch (err) {
      msg.textContent = `Arrêt impossible : ${err.message}`;
      msg.className = 'v ko';
    }
  });

  // Effacer le trace jaune (chemin deja parcouru).
  $('btn-clear-trail').addEventListener('click', async () => {
    const note = $('trail-note');
    const btn = $('btn-clear-trail');
    btn.disabled = true;
    try {
      await api('/api/trail/clear', { method: 'POST', body: '{}' });
      note.textContent = 'Tracé parcouru effacé.';
      note.className = 'v ok';
      logsKey = '';
      refreshDiag();
    } catch (err) {
      note.textContent = `Effacement impossible : ${err.message}`;
      note.className = 'v ko';
    } finally {
      btn.disabled = false;
    }
  });

  // Demarrage automatique avec Windows.
  $('pref-autostart').addEventListener('change', async (ev) => {
    const enabled = ev.target.checked;
    autostartBusy = true;
    try {
      await api('/api/autostart', { method: 'POST', body: JSON.stringify({ enabled }) });
      autostartBusy = false;
      logsKey = '';
      await refreshDiag();
    } catch (err) {
      autostartBusy = false;
      ev.target.checked = !enabled;
      $('autostart-msg').textContent = `Modification impossible : ${err.message}`;
    }
  });

  // Installation PWA (si le navigateur propose l'invite).
  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    installPrompt = ev;
    $('btn-install').hidden = false;
  });
  $('btn-install').addEventListener('click', async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    try { await installPrompt.userChoice; } catch (_) { /* rien */ }
    installPrompt = null;
    $('btn-install').hidden = true;
  });

  // Mise a jour automatique (GitHub Releases).
  const updateStatusLabels = {
    idle: 'En attente de vérification',
    checking: 'Vérification en cours…',
    'up-to-date': 'À jour',
    'no-release': 'Aucune version publiée',
    available: 'Mise à jour disponible',
    downloading: 'Téléchargement de la mise à jour…',
    extracting: 'Installation de la mise à jour…',
    applying: 'Redémarrage pour terminer la mise à jour…',
    error: 'Vérification impossible',
  };
  let updateBusy = false;

  function renderUpdate(info) {
    if (!info) return;
    $('upd-current').textContent = info.current ? `v${info.current}` : '—';
    $('upd-latest').textContent = info.latest ? `v${info.latest}` : '—';
    let label = updateStatusLabels[info.status] || info.status || '—';
    if (info.updateAvailable && info.status === 'available') label = `Mise à jour disponible : v${info.latest}`;
    const st = $('upd-status');
    st.textContent = label;
    let cls = '';
    if (info.status === 'error') cls = 'ko';
    else if (info.applying || info.updateAvailable) cls = 'warn';
    else if (info.status === 'up-to-date') cls = 'ok';
    st.className = `v ${cls}`.trim();
    $('upd-last').textContent = info.lastCheck ? formatClock(info.lastCheck) : '—';
    const applyBtn = $('btn-update-apply');
    applyBtn.hidden = !(info.updateAvailable && !info.applying);
    applyBtn.disabled = Boolean(info.applying);
    applyBtn.textContent = info.latest ? `Installer la version v${info.latest}` : 'Installer la mise à jour';
    const msg = $('upd-message');
    if (info.applying) {
      msg.textContent = 'Mise à jour en cours : le serveur redémarre dans quelques secondes. Cette page se reconnecte automatiquement.';
      msg.className = 'v warn';
    } else if (info.lastError) {
      msg.textContent = `Dernière erreur : ${info.lastError}`;
      msg.className = 'v ko';
    } else if (info.updateAvailable) {
      msg.textContent = info.autoUpdate
        ? "La mise à jour s'installe automatiquement quand le serveur démarre. Vous pouvez aussi l'installer tout de suite avec le bouton."
        : 'Mise à jour automatique désactivée (ROUTESYNC_AUTO_UPDATE=0) : utilisez le bouton pour installer.';
      msg.className = 'set-dim';
    } else {
      msg.textContent = info.autoUpdate ? 'Recherche automatique activée.' : 'Recherche automatique désactivée (ROUTESYNC_AUTO_UPDATE=0).';
      msg.className = 'set-dim';
    }
    $('btn-update-check').disabled = Boolean(updateBusy || info.applying || info.status === 'checking');
  }

  async function refreshUpdate() {
    try {
      renderUpdate(await api('/api/update'));
    } catch (err) {
      if (err.message !== 'token_required') {
        const st = $('upd-status');
        st.textContent = 'Serveur injoignable';
        st.className = 'v ko';
      }
    }
  }

  $('btn-update-check').addEventListener('click', async () => {
    updateBusy = true;
    const btn = $('btn-update-check');
    btn.disabled = true;
    $('upd-message').textContent = 'Vérification de la dernière version sur GitHub…';
    try {
      renderUpdate(await api('/api/update/check', { method: 'POST', body: '{}' }));
      logsKey = '';
      refreshDiag();
    } catch (err) {
      $('upd-message').textContent = `Vérification impossible : ${err.message}`;
      $('upd-message').className = 'v ko';
    } finally {
      updateBusy = false;
      btn.disabled = false;
    }
  });

  $('btn-update-apply').addEventListener('click', async () => {
    const btn = $('btn-update-apply');
    btn.disabled = true;
    btn.textContent = 'Téléchargement…';
    const msg = $('upd-message');
    msg.textContent = 'Téléchargement et installation de la mise à jour…';
    msg.className = 'v warn';
    try {
      const info = await api('/api/update/apply', { method: 'POST', body: '{}' });
      renderUpdate(info);
      $('upd-status').textContent = 'Redémarrage pour terminer la mise à jour…';
      msg.textContent = 'Le serveur redémarre pour terminer la mise à jour. Cette page se reconnecte automatiquement.';
      // Attendre le retour du nouveau serveur puis rafraichir.
      setTimeout(refreshUpdate, 2500);
      setTimeout(refreshUpdate, 6000);
      setTimeout(() => { logsKey = ''; refreshDiag(); }, 6000);
    } catch (err) {
      msg.textContent = `Mise à jour impossible : ${err.message}`;
      msg.className = 'v ko';
      btn.disabled = false;
    }
  });

  // Acces depuis Internet (IP publique de la box + redirection de port).
  function renderPublicUrls(urls) {
    const box = $('public-urls');
    box.innerHTML = '';
    if (!urls.length) {
      const span = document.createElement('span');
      span.className = 'muted';
      span.textContent = "IP publique introuvable pour le moment (connexion Internet du PC ?). Cliquez « Actualiser l'IP publique ».";
      box.appendChild(span);
      return;
    }
    for (const url of urls) {
      const row = document.createElement('div');
      row.className = 'url-item';
      const text = document.createElement('span');
      text.className = 'url-text';
      text.textContent = url;
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-small btn-ghost';
      copy.textContent = 'Copier';
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(url);
          copy.textContent = 'Copié ✓';
        } catch (_) {
          const range = document.createRange();
          range.selectNodeContents(text);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
          copy.textContent = 'Sélectionné';
        }
        setTimeout(() => { copy.textContent = 'Copier'; }, 1800);
      });
      row.appendChild(text);
      row.appendChild(copy);
      box.appendChild(row);
    }
  }

  function renderAccess(info) {
    accessInfo = info;
    const el = $('pref-public');
    el.checked = Boolean(info.publicAccess);
    el.disabled = Boolean(info.forcedByEnv);
    $('public-box').hidden = !info.publicAccess;
    $('pub-ip').textContent = info.publicIp || 'Indisponible';
    const portInput = $('pub-port');
    if (document.activeElement !== portInput) portInput.value = String(info.publicPort || info.serverPort || 2000);
    renderPublicUrls(info.publicUrl ? [info.publicUrl] : []);
    // Les adresses locales affichent aussi le jeton d'acces.
    ursRendered = '';
    if (lastDiag) renderUrls(lastDiag);
  }

  let accessBusy = false;
  async function refreshAccess(force) {
    if (accessBusy) return;
    accessBusy = true;
    try {
      renderAccess(await api(`/api/access${force ? '?refresh=1' : ''}`));
    } catch (_) { /* jeton requis : le cadre jeton s'affiche deja */ } finally {
      accessBusy = false;
    }
  }

  $('pref-public').addEventListener('change', async (ev) => {
    const wanted = ev.target.checked;
    const msg = $('public-msg');
    ev.target.disabled = true;
    try {
      const info = await api('/api/access', { method: 'POST', body: JSON.stringify({ publicAccess: wanted }) });
      renderAccess(info);
      msg.textContent = info.publicAccess
        ? "Accès depuis Internet activé. Créez la redirection de port sur la box, puis ouvrez l'adresse ci-dessus sur le téléphone."
        : 'Accès depuis Internet désactivé.';
      msg.className = 'v ok';
      logsKey = '';
      refreshDiag();
    } catch (err) {
      ev.target.checked = !wanted;
      ev.target.disabled = false;
      msg.textContent = `Modification impossible : ${err.message}`;
      msg.className = 'v ko';
    }
  });

  $('btn-public-refresh').addEventListener('click', async () => {
    const msg = $('public-msg');
    msg.textContent = 'Recherche de l’IP publique…';
    msg.className = 'set-dim';
    await refreshAccess(true);
    if (accessInfo && accessInfo.publicIp) {
      msg.textContent = `IP publique : ${accessInfo.publicIp}`;
      msg.className = 'v ok';
    } else {
      msg.textContent = 'IP publique introuvable.';
      msg.className = 'v ko';
    }
  });

  $('btn-public-port').addEventListener('click', async () => {
    const port = Number($('pub-port').value);
    const msg = $('public-msg');
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      msg.textContent = 'Port invalide (1 à 65535).';
      msg.className = 'v ko';
      return;
    }
    try {
      const info = await api('/api/access', { method: 'POST', body: JSON.stringify({ publicPort: port }) });
      renderAccess(info);
      msg.textContent = `Port externe enregistré : ${port}.`;
      if (port !== info.serverPort) msg.textContent += ` Sur la box, redirigez le port ${port} vers le port ${info.serverPort} de ce PC.`;
      msg.className = 'v ok';
    } catch (err) {
      msg.textContent = `Enregistrement impossible : ${err.message}`;
      msg.className = 'v ko';
    }
  });

  refreshDiag();
  setInterval(refreshDiag, 2000);
  refreshUpdate();
  setInterval(refreshUpdate, 5000);
  refreshAccess();
  setInterval(refreshAccess, 20000);
})();
