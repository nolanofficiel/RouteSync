# Audit technique — RouteSync (GPS compagnon ETS2)

Date de l'audit : 29 décembre 2026. Version d'ETS2 testée sur le poste : **1.62.4.2** (Steam, win_x64).

## 1. Dépôts étudiés

| Dépôt | Licence | Dernière activité | Ce qu'il fournit | Décision |
| --- | --- | --- | --- | --- |
| [Jonesyj83/trucksim-gps-server](https://github.com/Jonesyj83/trucksim-gps-server) | GPL-3.0 | push déc. 2026, release v1.2.0 | Serveur Windows (.NET 4.8) qui lit la mémoire partagée du plugin et expose `GET /api/ets2/telemetry` (JSON complet : jeu, camion, remorques, **job**, navigation, gameplay) sur le port **31377** ; installeur Inno (pare-feu, démarrage Windows) ; DLL de plugin précompilées `TruckSimGPSPlugins/win_x64|win_x86`. | **Réutilisé tel quel** comme étage de télémétrie (binaire officiel, maintenu). |
| [TruckSim-GPS/trucksim-gps-plugin](https://github.com/TruckSim-GPS/trucksim-gps-plugin) | MIT | push déc. 2026, révision 17 | Plugin C++ (fork maintenu de RenCloud/scs-sdk-plugin) : mémoire partagée `Local\TSGPSTelemetry` (32 Ko), structure SDK complète (job, cargaison, navigation, vitesses, remorques, événements). | **Réutilisé** : `trucksim-gps-telemetry.dll` (x64 + x86) installé dans le jeu. |
| [CyberSys/scs-sdk-plugin](https://github.com/CyberSys/scs-sdk-plugin) | MIT | 2021 (ancien) | Plugin SDK historique, sans les champs job/cargaison récents. | Non retenu (remplacé par le fork maintenu ci-dessus). |
| [ETS2LA/telemetry](https://github.com/ETS2LA/telemetry) | GPL-3.0 | push déc. 2026 | Bibliothèque/plugin C++ moderne pour ETS2LA (framework externe). | Non retenu : pas d'API REST prête, nécessite l'écosystème ETS2LA. |
| [Funbit/ets2-telemetry-server](https://github.com/Funbit/ets2-telemetry-server) | GPL-3.0 | 2022 (code de 2016) | Serveur JSON + plugin d'origine. Structure sans nom de cargaison, masse, distance prévue ni événements de livraison. | Non retenu pour la version finale (utilisé pendant le prototype initial, remplacé). |

Documentation officielle SCS : [A look on the technical side – Telemetry SDK](https://blog.scssoft.com/2015/02/a-look-on-technical-side-telemetry-sdk.html).

## 2. Compatibilité vérifiée sur une session réelle

- Plugin chargé par ETS2 1.62.4.2 : ligne dans `game.log.txt` :
  `loading 'trucksim-gps-telemetry' 'D:/SteamLibrary/steamapps/common/Euro Truck Simulator 2/bin/win_x64/plugins/trucksim-gps-telemetry.dll'`.
- Serveur de télémétrie : `GET http://127.0.0.1:31377/api/ets2/telemetry` → `game.connected = true`, `telemetryPluginVersion = 12`.
- Données réelles observées et vérifiées : position du camion (x, y, z, cap), vitesse, rapport, régime, carburant/capacité, compteur, marque/modèle/immatriculation (Volvo FH6, DAF XF), remorque attachée + dommages cargaison, mission active complète (Köln / RT Log → Duisburg / Container port, « Batteries de camion », 7 261,8 kg, 15 unités, 126 km prévus, 1 153 €, échéance Jour 8 09:52, 6 h 53 restantes), navigation (125 184 m, 8 300 s, limitation 0 = pas de panneau à cet instant), état pause.
- Fuseau/horloge jeu : dates encodées en l'an 1 (`0001-01-08T09:52:00Z`), durées encodées de la même façon (`0001-01-01T02:18:20.616` = 2 h 18 min 20 s).

## 3. Données réellement accessibles par le SDK (via le plugin TruckSim GPS)

| Besoin du cahier des charges | Disponible | Source JSON |
| --- | --- | --- |
| Position X/Y/Z, orientation | Oui | `truck.placement.{x,y,z,heading}` (heading en tours [0,1), 0 = nord, sens anti-horaire) |
| Vitesse actuelle | Oui | `truck.speed` (km/h) |
| Limitation de vitesse | Oui, si le jeu en affiche une | `navigation.speedLimit` (km/h, 0 = aucune) |
| Distance restante / temps estimé | Oui quand un itinéraire est actif | `navigation.estimatedDistance` (m), `navigation.estimatedTime` (durée encodée) |
| État GPS | Déduit honnêtement : « GPS ACTIF » si distance de navigation > 0 | `navigation.estimatedDistance` |
| État du jeu (pause, version) | Oui | `game.connected`, `game.paused`, `game.gameName`, `game.version`, `game.telemetryPluginVersion` |
| Livraison : villes, entreprises | Oui | `job.sourceCity`, `sourceCompany`, `destinationCity`, `destinationCompany` |
| Type de cargaison, masse, unités | Oui | `job.cargo`, `job.cargoMass` (kg), `job.unitCount` |
| Distance prévue, récompense | Oui | `job.plannedDistanceKm`, `job.income` |
| Échéance | Oui | `job.deadlineTime` (date/heure jeu), `job.remainingTime` (durée restante) |
| État de la livraison | Oui | `gameplay.onJob`, drapeaux `jobDelivered`, `jobCancelled`, `jobFinished`, `jobDeliveredDetails` |
| Dommages cargaison | Oui | `trailers[].cargoDamage` de la remorque attachée (0..1) |
| Camion : marque, modèle, vitesse, régime, rapport | Oui | `truck.make/model/speed/engineRpm/gear/displayedGear` |
| Carburant, capacité, régulateur, moteur | Oui | `truck.fuel`, `truck.fuelCapacity`, `truck.cruiseControlOn/Speed`, `truck.engineOn` |
| Remorque attachée | Oui (nom/marque souvent vides selon la remorque) | `trailers[].attached/name/brand/licensePlate/cargoDamage` |
| **Prochaine instruction de virage** | **Non : absente du SDK** | — (affiché « indisponible ») |
| **Tracé complet de l'itinéraire (polyligne)** | **Non : absent du SDK** → **calculé par nos soins** | Tracé bleu clair calculé sur le réseau routier réel d'ETS2 (`roads.js`, graphe `TruckNav-Maps`, A* du camion à la ville de destination) ; tracé orange = positions réelles déjà parcourues, enregistrées par le serveur. La destination est placée aux coordonnées réelles de la ville (données ETS2). |

## 4. Carte ETS2

- Source : **nulijiazaizhong/ETS2-map-toolkit** (`data/maps/1.62/ETS2/Europe/{z}/{x}/{y}.png`) : rendu de la carte officielle du jeu (routes, autoroutes, villes, intersections, icônes d'entreprises), découpage en tuiles 512 px compatible Leaflet `CRS.Simple` (monde `[-512..0] × [0..512]`).
- Fond de carte : **fond officiel du jeu terre / mer / côtes** (`public/media/map-background.svg`, contours vectoriels extraits de `Background.png` = assemblage des `map0–3.dds` officiels par ETS2-map-toolkit, placé aux bornes `data/ets2/Background.json`). Le jeu étire légèrement le nord du Royaume-Uni : la pointe nord de l'Écosse dépasse un peu de la côte, comme sur la carte officielle.
- Projection identique à l'outil : `lat = (y1 − z)·512/(y2 − y1)`, `lng = (x − x1)·512/(x2 − x1)` avec les bornes de `TileMapInfo.json` ; nord = Z négatif (vérifié : Tromsø z ≈ −111 825, Palerme z ≈ +71 112).
- Villes : `data/ets2/Cities.json` (388 villes, noms localisés) pour les étiquettes et la position de destination.
- Les tuiles sont téléchargées à la demande puis mises en cache dans `.cache/tiles`.

## 5. Limites et choix assumés

1. **Itinéraire calculé, pas celui du GPS du jeu** : le SDK ne donne pas la polyligne suivie par le GPS interne. Le tracé bleu clair est calculé sur le réseau routier réel d'ETS2 (routes, bretelles, carrefours du jeu) : il suit les routes mais peut différer légèrement du choix du GPS du jeu. Aucune ligne « à vol d'oiseau » n'est présentée comme l'itinéraire. Le tracé orange est la trace réelle des positions déjà parcourues (aucune position inventée, aucun point en pause). Si le réseau routier n'est pas disponible, aucun tracé bleu clair n'est dessiné.
2. **Pas de prochaine instruction** : mention honnête « indisponible (non fournie par le jeu) ».
3. **PWA / écran maintenu allumé sur téléphone** : les navigateurs exigent HTTPS (ou localhost) pour le service worker, l'invite d'installation et l'API Screen Wake Lock. En HTTP local, l'application reste pleinement utilisable (plein écran, ajout à l'écran d'accueil selon le navigateur) ; HTTPS est disponible via `TLS_CERT`/`TLS_KEY` ou un reverse proxy.
4. **Détection « Données indisponibles »** : le jeu est considéré figé si aucune donnée ne change pendant plus de 2,5 minutes de jeu (min. 10 s réelles) hors pause ; l'état « Jeu en pause » reste prioritaire.
5. **Serveur de télémétrie tiers** : binaire GPL-3.0 non modifié, installé dans `Program Files` via son installeur officiel ; le serveur compagnon le relance s'il s'arrête et ne l'expose pas sur Internet (port 31377 limité au sous-réseau local par le pare-feu).
