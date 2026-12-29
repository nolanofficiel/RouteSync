# tools/telemetry-reader — lecteur de télémétrie intégré à RouteSync

Ce dossier contient le **lecteur de télémétrie intégré** de RouteSync. Il remplace le serveur
externe « TruckSim GPS Telemetry Server » : **aucun programme séparé n'est installé sur le PC**.

| Élément | Rôle |
| --- | --- |
| `RouteSyncTelemetry.exe` | Lecteur compilé (.NET Framework 4.x, 100 Ko). Lancé par `server.js` (processus enfant caché). |
| `Newtonsoft.Json.dll` | Dépendance du lecteur (sérialisation JSON), placée à côté de l'exécutable. |
| `Program.cs`, `src/` | Code source du lecteur (voir licences ci-dessous). |
| `LICENSE-GPL-3.0.txt` | Licence GPL-3.0 des sources reprises de TruckSim GPS Telemetry Server. |

## Fonctionnement

1. Le plugin du jeu (`trucksim-gps-telemetry.dll`, dossier `tools/trucksim/plugins`) écrit l'état
   complet du SDK SCS dans la mémoire partagée `Local\TSGPSTelemetry`.
2. `RouteSyncTelemetry.exe` lit cette mémoire partagée (classes `SCSSdkClient` / `ScsTelemetryDataReader`
   reprises du serveur open source) et écrit **une ligne JSON par rafraîchissement** sur la sortie
   standard (toutes les 100 ms par défaut, argument optionnel en millisecondes).
3. `server.js` lance l'exécutable au démarrage (et le relance s'il s'arrête), lit les lignes JSON,
   puis normalise et diffuse l'état (WebSocket + REST). Arrêter RouteSync ou la télémétrie arrête le lecteur.

Aucune socket, aucun port réseau et aucun droit administrateur : uniquement un tube standard entre
RouteSync et son lecteur. Le format JSON est identique à celui de TruckSim GPS Telemetry Server 1.2.0
(vérifié champ par champ : 329 valeurs identiques sur une session réelle ETS2).

## Recompiler le lecteur

Le binaire est déjà fourni dans le dépôt. Pour le reconstruire :

1. Télécharger `Microsoft.Net.Compilers.Toolset` 4.8.0 (NuGet) et le décompresser dans `%TEMP%\roslyn`.
2. Lancer `node tools/build-telemetry-reader.js` (utilise `csc.exe` de Roslyn, .NET Framework 4.x et
   `lib/Newtonsoft.Json.dll`).

## Licences et crédits

- `src/SCSSdkClient/`, `src/Data/ScsTelemetryDataReader.cs`, `src/Data/TelemetryV1.cs` : repris de
  [Jonesyj83/trucksim-gps-server](https://github.com/Jonesyj83/trucksim-gps-server) v1.2.0,
  **GPL-3.0** (voir `LICENSE-GPL-3.0.txt`). Ce lecteur est un programme distinct, distribué à côté de
  RouteSync, sous la même licence GPL-3.0.
- `Program.cs`, `src/Helpers/NamespaceStub.cs` : spécifiques à RouteSync (même licence GPL-3.0 pour
  rester compatible avec les sources reprises).
- Plugin : [TruckSim-GPS/trucksim-gps-plugin](https://github.com/TruckSim-GPS/trucksim-gps-plugin), MIT.
