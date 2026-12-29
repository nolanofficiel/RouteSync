# tools/trucksim — plugin et serveur de télémétrie

Ce dossier contient les composants tiers réutilisés pour la télémétrie ETS2.

| Élément | Origine | Licence |
| --- | --- | --- |
| `plugins/win_x64/trucksim-gps-telemetry.dll` (MD5 `ad8a04a88e9b35f153facdffef4ecf94`) | [TruckSim-GPS/trucksim-gps-plugin](https://github.com/TruckSim-GPS/trucksim-gps-plugin) via `server/TruckSimGPSPlugins/` de trucksim-gps-server | MIT |
| `plugins/win_x86/trucksim-gps-telemetry.dll` (MD5 `7b37089f5c3d503e73368dfde3f841f1`) | idem | MIT |
| `install-server.ps1` | ce projet | — |
| TruckSim GPS Telemetry Server v1.2.0 | [Jonesyj83/trucksim-gps-server](https://github.com/Jonesyj83/trucksim-gps-server/releases/tag/v1.2.0) (téléchargé par le script) | GPL-3.0 |

## Installation manuelle (si besoin)

1. Copier `plugins/win_x64/trucksim-gps-telemetry.dll` dans `<ETS2>\bin\win_x64\plugins\`
   et `plugins/win_x86/trucksim-gps-telemetry.dll` dans `<ETS2>\bin\win_x86\plugins\`. Relancer le jeu.
2. Exécuter `install-server.ps1` en administrateur (ou lancer l'installeur officiel `TruckSimGPS_Server_Setup_1.2.0.exe`).
3. Vérifier `http://127.0.0.1:31377/api/ets2/telemetry`.

Le serveur de télémétrie vérifie lui-même l'empreinte MD5 des deux DLL dans le dossier du jeu (assistant sinon).
Le serveur compagnon (`server.js`) relance automatiquement `TruckSimGPS_Server.exe` s'il ne répond plus.
