#!/usr/bin/env node
'use strict';

/*
 * RouteSync — compilation du lecteur de telemetrie integre (RouteSyncTelemetry.exe).
 * ---------------------------------------------------------------------------
 * Lit la memoire partagee du plugin ETS2 et ecrit la telemetrie JSON sur la
 * sortie standard. Compile avec le compilateur Roslyn (csc.exe, package NuGet
 * Microsoft.Net.Compilers.Toolset) contre .NET Framework 4.x.
 *
 * Usage : node tools/build-telemetry-reader.js [chemin\vers\csc.exe]
 * Par defaut : %TEMP%\roslyn\tasks\net472\csc.exe
 * Telechargement du compilateur si besoin :
 *   https://www.nuget.org/api/v2/package/Microsoft.Net.Compilers.Toolset/4.8.0
 *   (decompresser dans %TEMP%\roslyn)
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SRC_DIR = path.join(ROOT, 'tools', 'telemetry-reader');
const OUT_EXE = path.join(SRC_DIR, 'RouteSyncTelemetry.exe');
const NEWTONSOFT = path.join(SRC_DIR, 'lib', 'Newtonsoft.Json.dll');
const CSC = process.argv[2] || path.join(process.env.TEMP || process.env.TMP || '.', 'roslyn', 'tasks', 'net472', 'csc.exe');
const FW = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');

if (!fs.existsSync(CSC)) {
  console.error('Compilateur introuvable : ' + CSC);
  console.error('Telechargez Microsoft.Net.Compilers.Toolset 4.8.0 (nuget.org) et decompressez-le dans %TEMP%\\roslyn.');
  process.exit(1);
}

function walk(dir, acc) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'lib' || entry.name === 'bin' || entry.name === 'obj') continue;
      walk(p, acc);
    } else if (entry.name.endsWith('.cs')) {
      acc.push(p);
    }
  }
  return acc;
}

const sources = walk(SRC_DIR, []);
const args = [
  '-nologo', '-target:exe', '-optimize+',
  '-out:' + OUT_EXE,
  '-r:' + path.join(FW, 'mscorlib.dll'),
  '-r:' + path.join(FW, 'System.dll'),
  '-r:' + path.join(FW, 'System.Core.dll'),
  '-r:' + NEWTONSOFT,
].concat(sources);

const res = spawnSync(CSC, args, { encoding: 'utf8' });
if (res.stdout) process.stdout.write(res.stdout);
if (res.stderr) process.stderr.write(res.stderr);
if (res.status !== 0) {
  console.error('Echec de compilation (code ' + res.status + ')');
  process.exit(res.status || 1);
}
// Copie la dependance a cote de l'executable (resolution .NET standard).
fs.copyFileSync(NEWTONSOFT, path.join(SRC_DIR, 'Newtonsoft.Json.dll'));
const size = fs.statSync(OUT_EXE).size;
console.log('Lecteur de telemetrie compile : ' + path.relative(ROOT, OUT_EXE) + ' (' + size + ' octets, ' + sources.length + ' fichiers source)');
