// RouteSync — lecteur de telemetrie ETS2 (integre a RouteSync).
// Lit la memoire partagee "Local\TSGPSTelemetry" ecrite par le plugin du jeu
// (trucksim-gps-telemetry.dll) et ecrit le JSON de telemetrie sur la sortie
// standard, une ligne (un objet JSON) a chaque rafraichissement.
// Remplace le serveur TruckSim GPS externe : pas de fenetre, pas d'icone de
// barre systeme, pas de port reseau, pas d'installation separee.
//
// Le code de lecture (SCSSdkClient + ScsTelemetryDataReader + TelemetryV1)
// provient du serveur open source Jonesyj83/trucksim-gps-server v1.2.0
// (licence GPL-3.0, voir LICENSE-GPL-3.0.txt). Ce lecteur est un programme
// distinct fourni avec RouteSync ; son code source est dans ce dossier.
using System;
using System.IO;
using System.Text;
using System.Threading;
using Funbit.Ets.Telemetry.Server.Data;
using Newtonsoft.Json;
using Newtonsoft.Json.Converters;
using Newtonsoft.Json.Serialization;

namespace RouteSync.TelemetryReader
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            int intervalMs = 100;
            if (args.Length > 0)
            {
                int parsed;
                if (int.TryParse(args[0], out parsed) && parsed >= 20) intervalMs = parsed;
            }

            JsonSerializerSettings settings = new JsonSerializerSettings();
            settings.Converters.Add(new StringEnumConverter());
            settings.ContractResolver = new CamelCasePropertyNamesContractResolver();

            ScsTelemetryDataReader reader = ScsTelemetryDataReader.Instance;
            Stream stdout = Console.OpenStandardOutput();
            UTF8Encoding utf8 = new UTF8Encoding(false);

            while (true)
            {
                try
                {
                    TelemetryV1 telemetry = reader.Read();
                    string json = JsonConvert.SerializeObject(telemetry, settings);
                    byte[] bytes = utf8.GetBytes(json + "\n");
                    stdout.Write(bytes, 0, bytes.Length);
                    stdout.Flush();
                }
                catch (IOException)
                {
                    // Le processus parent (RouteSync) a ferme le tube : on s'arrete.
                    return 0;
                }
                catch (Exception ex)
                {
                    try { Console.Error.WriteLine("[telemetry-reader] " + ex.Message); } catch (Exception) { }
                }
                Thread.Sleep(intervalMs);
            }
        }
    }
}
