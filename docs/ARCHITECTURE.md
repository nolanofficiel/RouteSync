# Architecture — RouteSync

> **Application de bureau** : `RouteSync.exe` (WinForms .NET Framework 4.x + WebView2, source `desktop/RouteSync.cs`, compilée par `tools/build-release.ps1`) affiche l'interface GPS du serveur local dans une fenêtre native, avec une barre de contrôle (état et démarrage/arrêt du serveur compagnon et de la télémétrie, installation automatique) et une icône près de l'horloge (la fenêtre fermée, serveur et télémétrie restent actifs ; « Quitter complètement » arrête tout ; démarrage avec Windows via un raccourci `RouteSync.lnk --tray` dans le dossier Démarrage). API utilisées : `/api/ping`, `/api/diag`, `/api/setup`, `/api/telemetry/start`, `/api/telemetry/stop`, `/api/shutdown`. La mise à jour automatique ferme `RouteSync.exe` s'il tourne, copie les fichiers, relance le serveur puis l'application (`--tray`).

## 1. Vue d'ensemble

```
┌──────────────────────── PC (Windows) ────────────────────────┐        ┌── Téléphone / tablette ──┐
│                                                              │        │                           │
│  Euro Truck Simulator 2                                      │        │  Chrome / Firefox         │
│   └─ trucksim-gps-telemetry.dll (plugin, révision 17)        │        │  http://IP-DU-PC:2000     │
│        └─ mémoire partagée Local\TSGPSTelemetry (32 Ko)      │        │  (PWA, plein écran)       │
│                                                              │        │                           │
│  Lecteur intégré RouteSyncTelemetry.exe (GPL-3.0, enfant)    │        │                           │
│   └─ JSON sur stdout, 1 ligne / 100 ms (aucun port réseau)   │        │                           │
│                          │  lecture du tube                 │        │                           │
│                          ▼                                   │        │                           │
│  Serveur compagnon Node.js (server.js, port 2000, 0.0.0.0)   │        │                           │
│   ├─ collecteur + normalisation + machine d'états            │  WS    │                           │
│   ├─ WebSocket /ws  ─────────────────────────────────────────┼───────►│  app.js (vanilla JS)      │
│   ├─ REST /api/state, /api/diag, /api/cities, /api/ping, …   │  REST  │  Leaflet + tuiles ETS2    │
│   ├─ tuiles /tiles/{z}/{x}/{y}.png (cache .cache/tiles)      │◄───────┤  /settings.html           │
│   ├─ fichiers statiques PWA (public/)                        │        │                           │
│   └─ lance / relance le lecteur de télémétrie intégré        │        └───────────────────────────┘
│                                                              │
└──────────────────────────────────────────────────────────────┘
```

- **Un seul programme côté PC** : RouteSync (serveur `server.js` + son lecteur enfant `RouteSyncTelemetry.exe`, livré dans `tools/telemetry-reader/`).
- Seul le plugin du jeu est copié dans le dossier d'ETS2. Aucun serveur de télémétrie externe n'est installé.

## 2. Flux de données

1. **Plugin → mémoire partagée** : à chaque image, le plugin écrit l'état SDK complet dans `Local\TSGPSTelemetry`.
2. **Lecteur intégré → JSON** : `RouteSyncTelemetry.exe` (processus enfant de `server.js`) lit la mémoire partagée et écrit l'état au format `TelemetryV1` (champs `game`, `truck`, `trailers[]`, `job`, `navigation`, `gameplay`) en une ligne JSON toutes les 100 ms sur sa sortie standard.
3. **Serveur compagnon (toutes les 250 ms)** : lit le dernier objet JSON reçu du lecteur (considéré indisponible si aucune ligne depuis plus de 1,5 s) puis `buildState(raw, meta)` produit l'objet normalisé `state` :
   - extrait et convertit les unités (vitesse km/h, distance m, carburant L, masse kg, caps en degrés) ;
   - convertit les dates « an 1 » du jeu en minutes/heures lisibles ;
   - active/désactive la livraison selon `gameplay.onJob` + drapeaux d'événements ;
   - applique la machine d'états ci-dessous.
4. **Diffusion** : l'état est poussé sur `/ws` dès qu'il change (heartbeat max 1 s) et servi à la demande sur `/api/state`. Le client se reconnecte automatiquement (WebSocket) et bascule en polling REST si nécessaire (chien de garde 2,5 s).
5. **Traces (serveur)** : à chaque cycle, si les données sont réelles et actives, `recordTrail(position)` ajoute la position au **tracé d'exploration** orange (point tous les 15 unités monde, nouveau segment après un saut > 800 unités, 30 000 points max, sauvegarde différée dans `.cache/trail.json`). `updateRoute()` calcule le **tracé bleu clair** de l'itinéraire quand une livraison est active : `roads.route(posX, posZ, destX, destZ)` (A* sur le graphe routier ETS2 chargé en mémoire, ~60 ms ; essaie les 6 nœuds de départ et 5 d'arrivée les plus proches et garde le trajet total le plus court, raccords compris, pour ne pas partir derrière le camion), recalculé quand le camion a bougé de 120 unités ou toutes les 15 s ; converti dans le repère `x,z` de la carte et simplifié (Douglas-Peucker, 2 unités).
6. **Affichage** : `app.js` met à jour le DOM (vitesse, navigation, livraison, camion, carte) sans rechargement. Les versions `routeVersion` / `trailVersion` (dans `state`) déclenchent `/api/route` ou `/api/trail` ; un nouveau point orange est d'abord ajouté localement (delta `trailLast`).

### Réseau routier ETS2 (`roads.js`)

- Le SDK ne fournit **aucune polyligne d'itinéraire** : le tracé bleu clair est calculé par nos soins sur le réseau routier réel du jeu.
- Source des données : **Rares-Muntean/TruckNav-Maps** (dossier `ets2` : `roadnetwork/graph.bin` ~18 Mo, `roadnetwork/geometry.bin` ~36 Mo, graphe v2, 364 252 routes, 200 527 carrefours). Téléchargé **une seule fois** (archive ~62 Mo, SHA-256 vérifié via `maps-manifest.json`), seuls les deux fichiers de routes sont extraits dans `.cache/roads/`, puis chargés en mémoire (~60 ms).
- Projection : `lon = x/R·180/π`, `lat = (2·atan(e^(−z/R)) − π/2)·180/π` avec `R = 300 000` (identique à TruckNav) ; conversion inverse pour revenir au repère `x, z` de la carte. Vérifié : la position réelle du camion à Köln tombe à ~20 unités d'un carrefour du graphe ; Köln → Duisburg = 9 475 unités de route, 153 points après simplification.
- Limite : l'itinéraire calculé suit les routes réelles mais peut différer de celui du GPS interne du jeu (que le SDK n'expose pas). Aucune donnée inventée : si le réseau n'est pas disponible, `/api/route` renvoie `points: null` et aucun tracé bleu clair n'est dessiné.

## 3. Machine d'états

| `status` | Condition (dans l'ordre) | Affichage |
| --- | --- | --- |
| `offline` | lecteur de télémétrie intégré absent ou sans réponse (arrêté, plus de ligne JSON depuis 1,5 s) | superposition **DONNÉES INDISPONIBLES**, données effacées |
| `waiting` | `game.connected === false` (jeu fermé, plugin inactif, partie non chargée) | superposition **JEU DÉCONNECTÉ**, données effacées |
| `paused` | `game.paused === true` | bandeau **JEU EN PAUSE**, dernières données réelles figées affichées |
| `stale` | connecté, non paused, aucune donnée ne change depuis > max(10 s, 2,5 min de jeu) | superposition **DONNÉES INDISPONIBLES** (données figées), données effacées |
| `connected` | sinon | tout est affiché et actualisé |

Règles anti-données-périmées : quand `status` n'est pas `connected`/`paused`, le serveur renvoie `position`, `job`,
`truck`, `trailer`, `navigation` à `null` — le téléphone ne peut donc jamais afficher une ancienne position ou une
ancienne livraison comme actuelle.

### Fin de livraison

Les drapeaux `jobDelivered` / `jobCancelled` du SDK sont des bascules : tout changement est détecté, un événement
`{ type: 'delivered' | 'cancelled', revenue, distanceKm, cargoDamagePct, penalty }` est diffusé 10 s (toast), et la
livraison est masquée (`suppressJob`) tant que `gameplay.onJob` n'est pas retombé à `false` puis remonté pour une
nouvelle mission. Après livraison : panneau « Aucune livraison en cours », marqueur destination retiré.

## 4. Objet `state` normalisé

```jsonc
{
  "ts": 1798562785033,
  "status": "connected",              // connected | paused | waiting | stale | offline
  "live": true,                       // true si connected ou paused
  "source": { "url": "…", "reachable": true, "latencyMs": 17, "lastOkAgoS": 0, "lastError": null },
  "game": { "name": "ETS2", "version": "1.22", "pluginVersion": "12", "connected": true,
            "paused": false, "timeMinutes": 10250, "timeText": "02:50", "timeLabel": "Jour 8 · 02:50", "timeScale": 3 },
  "position": { "x": -11802.23, "y": 37.83, "z": -1994.3, "heading": 0.9077, "headingDeg": 33.2 },   // ou null
  "navigation": { "active": true, "distanceM": 125184, "etaSec": 8300, "speedLimitKph": null },      // ou null
  "job": {                            // ou null
    "active": true, "sourceCity": "Köln", "sourceCompany": "RT Log",
    "destCity": "Duisburg", "destCompany": "Container port", "destX": -13801.66, "destZ": -6486.77, "destRadius": 1298,
    "cargo": "Batteries de camion", "cargoId": "truck_batt_c", "cargoMassKg": 7261.8, "unitCount": 15,
    "plannedDistanceKm": 126, "income": 1153, "market": "quick_job",
    "deadlineMinutes": 10672, "deadlineLabel": "Jour 8 · 09:52",
    "remainingInGameMin": 413, "remainingInGameLabel": "6 h 53", "late": false, "cargoDamagePct": 0.2
  },
  "truck": { "make": "DAF", "model": "XF", "licensePlate": "F TQ 33", "speedKph": 0, "gear": 1, "selectedGear": 0,
             "forwardGears": 12, "rpm": 550, "rpmMax": 2200, "fuelL": 781.2, "fuelCapacityL": 1400, "fuelPct": 55.8,
             "cruiseControlOn": false, "cruiseControlSpeedKph": null, "engineOn": true, "odometerKm": 443161.1 },
  "trailerAttached": true,
  "trailer": { "name": null, "brand": null, "licensePlate": "MA NW 517", "cargoDamagePct": 0.2 },    // ou null
  "event": null                       // ou { id, type, at, revenue, distanceKm, cargoDamagePct, earnedXp, penalty }
}
```

Conventions : tous les nombres sont des unités SI usuelles (km/h, m, s, kg, L) ; tout champ sans valeur réelle est `null`.
`headingDeg` est un cap boussole (0 = nord, sens horaire) dérivé du cap SDK en tours [0,1) anti-horaire.
`destX/destZ` sont les coordonnées réelles du centre de la ville de destination (dataset ETS2 `Cities.json`).

## 5. Sécurité

| Mesure | Implémentation |
| --- | --- |
| Limitation réseau | Refus (403) de toute requête ou WebSocket dont l'IP source n'est pas privée (loopback, 10/8, 172.16/12, 192.168/16, IPv6 locales), **sauf si l'accès depuis Internet est activé** (Paramètres → Accès depuis Internet, `POST /api/access`, persisté dans `.cache/config.json` ; ou `ALLOW_PUBLIC=1`). |
| Authentification | Jeton obligatoire pour `/api/*` et `/ws` dès qu'un jeton existe (comparaison à temps constant) : `ROUTESYNC_TOKEN` si défini, sinon généré automatiquement (32 caractères hex) à l'activation de l'accès public. Le jeton peut venir de `X-Gps-Token`, `Authorization: Bearer` ou `?token=` (l'application le retire ensuite de l'URL). Exception : requêtes loopback sans en-tête de proxy (`X-Forwarded-For`, `Forwarded`, `X-Real-IP`) pour ne pas bloquer le PC lui-même. Limite : 40 échecs par IP sur 5 minutes → 429. |
| Ancien accès public (IP de la box, API seule) | `GET/POST /api/access` : jeton, port externe, IP publique détectée via `api.ipify.org` (cache 10 min), URL `http://IP-BOX:port/?token=…` et URL locales avec jeton. La page Paramètres ne propose plus ce mode (elle montre seulement le réseau local et l'accès depuis Internet par Tailscale). |
| Accès depuis Internet (Tailscale Funnel — téléphone 4G/5G) | `POST /api/https/setup` (bouton Paramètres « Activer l'accès Internet (Tailscale) » et étape de `/api/setup`) : lance `tailscale funnel --bg --https=443 <port>` (installe Tailscale par winget s'il manque ; une configuration existante sur le port 8443 est migrée vers 443). Si Funnel n'est pas activé sur le compte, renvoie le lien d'activation `login.tailscale.com/f/funnel`. Une fois actif : `access.publicAccess` et le jeton sont activés automatiquement, l'adresse `https://<PC>.<tailnet>.ts.net/?token=…` (sans numéro de port) est renvoyée. Les requêtes arrivant par le proxy Tailscale portent des en-têtes `X-Forwarded-*` : le jeton y est donc obligatoire (`authOk`), comme pour l'accès public. État exposé dans `/api/diag` (`https`). |
| CORS | Aucune entête `Access-Control-Allow-Origin` par défaut ; liste blanche via `ROUTESYNC_ORIGINS`. |
| En-têtes | `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy`. |
| HTTPS | TLS natif (`TLS_CERT`/`TLS_KEY`) ou reverse proxy Caddy/nginx ; obligatoire pour un accès distant. |
| Surface d'exposition | La télémétrie est lue en interne (tube entre `server.js` et `RouteSyncTelemetry.exe`) : aucun port de télémétrie n'est ouvert. Le téléphone ne parle qu'au serveur compagnon (port 2000). |
| Écritures | Seules mutations : `POST /api/ping` (sans effet) et `POST /api/autostart` (crée/supprime un fichier `.vbs` dans le dossier Démarrage de l'utilisateur). |

## 6. Application web (PWA)

- **Vanilla JS + Leaflet 1.9.4 local** (aucun build, aucune dépendance runtime côté navigateur).
- **Carte** : `CRS.Simple`, bornes du monde `[-512..0] × [0..512]`. Trois calques sous les marqueurs : **fond de carte officiel terre / mer / côtes** (`public/media/map-background.svg`, contours vectoriels simplifiés (Douglas-Peucker 1,2 px : 9 200 points au lieu de 77 000, 128 Ko au lieu de 1 Mo) extraits de `Background.png` du toolkit, assemblage des `map0–3.dds` officiels du jeu, placé dans le pane `map-bg` z-index 150 avec les bornes `data/ets2/Background.json` ; le jeu étire légèrement le nord du Royaume-Uni, la pointe nord de l'Écosse dépasse donc un peu de la côte, comme sur la carte officielle), **tuiles réelles ETS2** 512 px `/tiles/{z}/{x}/{y}.png` (pane `tilePane` 200), **recouvrement des DLC non possédés** (pane `dlc-cover` z-index 300, au-dessus des tuiles et sous les tracés : `buildDlcCover` place une copie du fond de carte découpée par `clip-path` SVG sur les secteurs réels `data/ets2/DlcSectors.json` (cellules de 4000 unités, archives absentes de `dlcs.owned`, fusionnées en rectangles ; couvre les côtes et les îles que les anciens polygones tronqués oubliaient) ; le SVG étant identique au fond dessous, la découpe est invisible et seules les routes des régions indisponibles disparaissent, sans carré sombre ; sont aussi masquées les cellules possédées isolées dans un DLC — 6 voisins sur 8 non possédés, bouts de carte de base perdus comme Oslo, Uppsala ou Kouvola — et leurs villes ne sont plus listées). Zoom limité à `maxZoom` (8) avec `bounceAtZoomLimits: false` sur la carte : le pincement s'arrête net au zoom maximal au lieu de dépasser puis rebondir (le rebond faisait passer `tileZoom` au-delà de 8, la couche de tuiles se vidait et la carte devenait noire). Marqueur camion SVG orienté, marqueur destination réel, étiquettes de villes des DLC possédés uniquement (zoom ≥ 5). L'épingle de destination reste droite à l'écran en 2D comme en 3D inclinée (contre-rotation de `--map-rot` sur `.dest-pin-inner`). **Gestes tactiles** : un gestionnaire unique sur `#map` (pointer events en phase capture, glissement / pincement / double-clic natifs de Leaflet désactivés) gère un doigt = déplacement, deux doigts = pincement (zoom centré, borné) et rotation libre (`--map-rot`) ; la carte est un carré `130vmax` centré pour ne jamais laisser de coin vide en tournant, et les libellés restent à l'endroit en 2D. En suivi, la carte tourne selon `-cap` et la flèche locale est tournée de `-bearing` pour rester vers le haut de l'écran.
- **DLC scannés** : `GET /api/cities` renvoie `dlcs` (`owned` = `base_map.scs` + fichiers `dlc_*.scs` présents dans le dossier du jeu, cache 10 s), `sectors` (secteurs réels des DLC) et `background` (bornes de l'image). Si le jeu est introuvable, aucun recouvrement n'est appliqué (toutes les routes restent visibles) et toutes les villes restent affichées.
- **Mise en page** : priorité paysage (carte plein écran + blocs flottants : vitesse à gauche, navigation en bas à gauche, livraison/camion à droite, outils carte). **Téléphone** : bandeau **prochaine direction** en haut (`#guidance` : flèche SVG, distance, instruction, ligne « Puis » avec le virage suivant) calculé dans `computeGuidanceData` à partir du tracé bleu clair réel (`/api/route`), de la position du camion et de l'échelle déduite de `navigation.distanceM` (12,5 m par unité ETS2 ; si la distance du jeu est doublée, ratio ~25, elle est divisée par deux). Le tracé part de la position du camion (raccord de départ aligné, pour des distances justes depuis le camion) ; un premier raccord qui repart en arrière est ignoré, et le raccord final vers la destination compte pour la distance d'arrivée mais pas pour les virages. Instructions aux intersections : `roads.js` lit sur chaque arête du graphe ETS2 les champs réels `manoeuvre` (1 gauche, 2 droite, 3 rond-point, 4 demi-tour, 5 sortie d'autoroute, 6 garder à gauche, 7 garder à droite) et `exitNumber` (numéro de sortie du rond-point ; `-3` → 1, autres négatifs → valeur absolue) et `buildManeuvers` produit `maneuvers` (position du point de départ réel de l'arête, type `left`/`right`/`uturn`/`straight`/`roundabout`, `exit`), renvoyé par `/api/route`. Une arête sans manoeuvre dont le noeud de départ a au moins 3 sorties : le virage est mesuré sur la géométrie réelle de l'itinéraire (≥ 35° dans les ~45 unités qui suivent → droite ou gauche, ≥ 150° → demi-tour), sinon c'est une intersection franchie **tout droit**. Le tracé brut ETS2 est simplifié avec une tolérance de 0,2 unité (2 unités auparavant), pour suivre les vrais virages sans angles nets. `computeGuidanceData` replace chaque manoeuvre sur le tracé (projection, écart max 15 unités), corrige une instruction « tout droit » quand le tracé affiché tourne d'au moins 35° dans les ~45 unités qui suivent (droite/gauche selon le signe), trie et regroupe les manoeuvres du même noeud ; la **prochaine intersection** donne l'instruction : **« Tout droit »**, **« Tournez à gauche »**, **« Tournez à droite »**, **« Faites demi-tour »** ou **« 1re / 2e / 3e… sortie du rond-point »** (jamais « légèrement »). La ligne « Puis » annonce le prochain virage (hors tout droit) s'il est à moins de 100 unités (environ 1,3 km) après cette intersection. Sans manoeuvre avant l'arrivée : « Tout droit » vers la distance restante, puis « Arrivée à destination » dans les 300 derniers mètres. **Portrait** : bandeau prochaine direction tout en haut (`top: 8px + safe-top`), pastille d'état (`#status-chip`) placée juste en dessous par `syncPhoneTopLayout` (variable CSS `--phone-status-top`, recalculée à chaque changement du bandeau et au redimensionnement), boussole en haut à droite (`.map-tools` décale selon `body.has-guidance`), carte plein écran, pastille vitesse + limitation en bas à gauche, bouton **Recentrer** rond jaune en bas à droite visible seulement hors suivi (`body.is-following`), bouton **Paramètres** rond (`#btn-settings-mobile`, icône engrenage Lucide symétrique) juste au-dessus du bouton Recentrer, pastille **version** (`#version-badge`, texte `v<serverVersion>` rempli par `/api/ping`) en haut à droite sur la même ligne que la pastille d'état (les outils carte se placent dessous via `--phone-status-top`) ; sur téléphone, bouton plein écran et boutons de zoom +/− masqués (`body.is-phone`), feuille unique `.panels` avec en-tête `.sheet-head` (poignée `.sheet-grip-bar`, résumé `#phone-dest` / `#phone-time` / `#phone-sub`, mention « DÉTAILS ») : fermée (`body` sans `sheet-open`), la feuille est décalée de `translateY(calc(100% - var(--sheet-peek)))` et seul son en-tête dépasse en bas ; `--sheet-peek` vaut la hauteur réelle de `.sheet-head` (`syncSheetPeek`, `ResizeObserver` + `resize`). Glisser l'en-tête vers le haut ou le toucher ouvre la feuille (`body.sheet-open`, `translateY(0)`), glisser vers le bas ou toucher la poignée la referme ; il n'y a plus de barre `.phone-bar` séparée, donc pas de deuxième panneau par-dessus le résumé. Pendant le glissement, cette même feuille **suit le doigt en direct** (`body.sheet-dragging`, `.panels.is-dragging`, `transform: translateY(...)` inline mis à jour par `pointermove`, notification d'installation masquée), puis se stabilise à la fin (`settleSheet` : seuil 25 % de la course ou vélocité 0,45 px/ms) ; ces gestes sont capturés par la feuille et ne déplacent jamais la carte. En portrait, `.nav-dest` et `.nav-metrics` sont masqués dans la carte Navigation puisque le résumé est déjà dans l'en-tête (elle garde l'état GPS et la consigne de direction). **Vue** : 3D inclinée en suivi rapproché et pendant un déplacement au doigt (`body.view-3d`, rotation `--map-rot`) ; la vue et l'orientation restent les mêmes quand on déplace la carte (CAP figé sur le cap au moment du glissement, NORD/SUD fixes). Passage en 2D vue du dessus uniquement quand le zoom passe sous 6 (`applyViewMode`, `computeView3d`). La **boussole** (`#compass`, visible sur téléphone dans `.map-tools`) cycle entre trois modes mémorisés (`prefs.rotate`) : `auto` (**CAP**, cap du camion en haut, aiguille = `headingDeg`), `north` (**NORD**, 0°), `south` (**SUD**, 180°) ; l'aiguille `#compass-needle` et le libellé `#compass-mode` suivent le mode. Le suivi du camion est toujours en mode **CAP** (nez du véhicule vers le haut) : au chargement, un ancien réglage NORD / SUD avec `follow` actif est corrigé en `auto` ; le bouton **Recentrer** (`setFollow(true)`) force `prefs.rotate = 'auto'` et `applyViewMode` recalcule immédiatement `bearingTarget = targetBearingFor3d()` (CAP), même si la boussole était sur NORD ou SUD ou si le jeu est en pause. En suivi, `updateTruckMarker` met à jour `bearingTarget = targetBearingFor3d()` à chaque trame ; choisir NORD ou SUD avec la boussole (`cycleRotateMode`) appelle `setFollow(false)` et garde cette orientation hors suivi. En 3D ou en 2D SUD, le glissement Leaflet est désactivé et remplacé par `bindCustomMapPan` (pointer events) : en 3D, le premier mouvement appelle `setFollow(false)` en gardant `view-3d` (aucun changement de vue ni de rotation), puis `panMapFromScreenDelta` inverse l'inclinaison `rotateX(40deg)`, la rotation `bearing` et la perspective (`k = cos(40°) + 0,32 × hauteur × sin(40°) / 1600`) pour convertir le mouvement du doigt en pixels Leaflet : le contenu reste sous le doigt, sans saut vers un autre endroit ; en 2D SUD, la carte est tournée par CSS (`body.rot-south:not(.view-3d) .map { rotate(180deg) }`) et les noms de villes (`.city-label-text`) et le repère de destination (`.dest-pin-inner`) sont contre-tournés pour rester lisibles. L'icône du camion est orientée selon le mode (`headingDeg` en 3D, `headingDeg - 180` en 2D SUD). Plus de bouton 3D/2D manuel. Adaptation aux petits écrans paysage (`max-height: 470px`).
- **Préférences d'affichage** (localStorage, par appareil) : panneaux livraison/camion, suivi camion, noms de villes, écran maintenu allumé, rotation de la carte (`auto` / `north` / `south`).
- **PWA** : `manifest.webmanifest` + `sw.js` (coque en cache, réseau seul pour `/api/*`, `/ws`, `/tiles/*`). Service worker, invite d'installation et Wake Lock ne s'activent qu'en contexte sécurisé (HTTPS/localhost). Sur téléphone hors mode standalone (`display-mode`), une **notification d'installation** (`#install-notice`, `initInstallNotice` dans `app.js`) apparaît 1,8 s après le chargement : elle capture `beforeinstallprompt` pour afficher le bouton **Installer** (invite native du navigateur) ; sans invite native, elle affiche l'instruction du menu (Partager → « Sur l'écran d'accueil » sur iOS, menu du navigateur sur Android/autre). « ✕ » enregistre `routesync:install-notice` et la masque 7 jours ; `appinstalled` la masque définitivement (`installed`). Elle n'est pas affichée en paysage ni quand la feuille Détails est ouverte. **Maintien allumé** (`initAwake`) : Wake Lock natif si disponible ; sinon vidéo muette en boucle (`#awake-video`, 2 px, opaque, dans l'écran, avec une piste audio silencieuse car iOS met en pause une vidéo sans audio), lancée sans `await` pendant le geste utilisateur (obligatoire sur iOS) et en parallèle avec la demande de Wake Lock ; si le Wake Lock réussit, la vidéo est arrêtée, sauf sur iOS où elle reste active en plus du Wake Lock (accordé mais parfois sans effet) ; une surveillance toutes les 2 s relance la vidéo si elle s'arrête, une pause inattendue remet l'état à zéro et le prochain geste réessaie. L'aide affiche les réglages iPhone (Verrouillage automatique → Jamais, désactiver le mode Économie d'énergie) ou Android.
- **Page Paramètres** : interroge `/api/diag` toutes les 2 s, gère jeton, test `/api/ping`, préférences, `/api/autostart`, effacement du tracé d'exploration (`/api/trail/clear`), état du réseau routier, journal. Carte **« Installer l'application — Web App »** : bouton `#btn-install` toujours présent (masqué si l'application est déjà ouverte en mode standalone, désactivé hors HTTPS), capture `beforeinstallprompt` pour lancer l'invite native, sinon affiche la marche à suivre selon l'appareil (iPhone, Android, PC) ; `appinstalled` enregistre `routesync:install-notice = installed` et masque la notification de la carte.
- **Traces sur la carte** : polylignes Leaflet dans `overlayPane` (sous les marqueurs) — exploration en orange `#ff9a1f` (déjà parcouru, épais et opaque, segments multiples, fin, sans légende à l'écran) et itinéraire restant en bleu clair vif `#38bdf8` (plus épais et opaque). L'itinéraire n'est visible que si `state.live` et livraison active ; l'exploration est un historique réel conservé. Marqueur de destination : épingle rouge (SVG) avec drapeau blanc et étiquette sombre.
- **Fluidité de la carte** : aucun filtre CSS sur le calque des tuiles ni flou d'arrière-plan (`backdrop-filter`) sur les panneaux (trop coûteux pour le GPU d'un téléphone pendant un déplacement) ; fondu des tuiles désactivé ; suivi du camion lissé par une transition CSS de 0,3 s sur `.leaflet-map-pane` et `.truck-marker` (même durée et même courbe, classe `smooth-follow` retirée pendant le glissement manuel, le pincement et le zoom animé : la carte et le marqueur glissent ensemble et le camion reste centré) ; zoom de suivi téléphone 8,5 (tuiles natives jusqu'au zoom 8, la carte affiche jusqu'au zoom 9 avec `maxNativeZoom` ; Recentrer remet au moins le zoom de suivi) ; étiquettes de villes reconstruites seulement après un déplacement d'au moins ~1/5 d'écran (débounce 350 ms) ; `applyState` ne redessine l'interface que si une donnée affichée change (signature de rendu).

## 7. Organisation du code

| Fichier | Responsabilité |
| --- | --- |
| `server.js` | Configuration/env, journal, normalisation `buildState`, machine d'états, lancement/lecture du lecteur de télémétrie intégré, collecte 250 ms, WebSocket, sécurité, routes REST, tuiles, statiques, autostart Windows, tracé d'exploration (enregistrement des positions) et cycle de vie du tracé bleu clair de l'itinéraire. |
| `roads.js` | Chargement / téléchargement unique du réseau routier ETS2, graphe en mémoire, A* et conversion géométrie → repère de la carte. |
| `public/app.js` | Carte Leaflet, rendu DOM de `state`, WebSocket + repli REST, événements, préférences, plein écran, Wake Lock, jeton. |
| `public/settings.js` | Diagnostic, test de communication, préférences, autostart, installation PWA, journal. |
| `tools/trucksim/` | DLL du plugin (x64/x86). |
| `tools/telemetry-reader/` | Lecteur de télémétrie intégré `RouteSyncTelemetry.exe` (sources GPL-3.0, `Newtonsoft.Json.dll`, licence). |
| `data/ets2/` | `Cities.json`, `TileMapInfo.json`, `DlcSectors.json` (secteurs réels de chaque archive de carte, grille de 4000 unités), `Background.json` (bornes du fond de carte) — source ETS2-map-toolkit. |

## 8. Tests

- Suite fonctionnelle et visuelle hors-ligne : faux serveur de télémétrie local au format TruckSim GPS + serveur compagnon de test + Chrome headless (CDP). Scénarios : jeu déconnecté, livraison active + conduite (mise à jour temps réel, marqueurs, orientation), pause, fin de livraison (toast + nettoyage), données figées, télémétrie injoignable, reconnexion automatique, page Paramètres, jeton d'accès, CORS, méthodes HTTP, WebSocket refusé/accepté. 114 vérifications.
- Session réelle : ETS2 1.62.4.2 + plugin révision 17 + serveur de télémétrie 1.2.0 (états pause/connecté, mission réelle Köln → Duisburg, navigation, camion, remorque).
