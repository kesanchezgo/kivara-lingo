// Build the open-root copy of dist the QA rows run against.
//
//   node qa/netflix/make-dist-open.mjs
//
// Copies the production `dist/` into <QA dir>/dist-open and patches EVERY
// `attachShadow({mode:"closed"})` occurrence to `"open"`, so the harness can
// read inside the shadow roots. Everything else is the shipped bundle.
//
// TODAS las apariciones, no la primera: `shadow-host.ts` crea DOS roots (panel
// y vídeo) y un cambio de chunks puede dejarlos en el mismo fichero — con un
// `replace` de la primera, el segundo seguía cerrado y el arnés leía `null`
// (pasó el 2026-12-14: no se podía inspeccionar ni el panel ni el vídeo).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const QA = process.env.KIVARA_QA_DIR ?? path.join(os.tmpdir(), 'kivara-qa');
const repo = path.resolve(import.meta.dirname, '..', '..');
const SRC = path.join(repo, 'dist');
const DEST = path.join(QA, 'dist-open');

if (!fs.existsSync(path.join(SRC, 'manifest.json'))) {
  console.error('no dist/manifest.json — run `pnpm build` first');
  process.exit(1);
}
// Copia LIMPIA: `cpSync` sobre un dist-open existente deja los chunks viejos
// (nombres con hash distinto) y este directorio se lee entero, así que un
// parche sobre un fichero obsoleto no arregla nada y confunde la medición.
fs.rmSync(DEST, { recursive: true, force: true });
fs.cpSync(SRC, DEST, { recursive: true });

const CERRADO = 'attachShadow({mode:"closed"}';
const ABIERTO = 'attachShadow({mode:"open"}';
let ficheros = 0;
let roots = 0;
const walk = (dir) => {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isDirectory()) { walk(p); continue; }
    if (!name.endsWith('.js')) continue;
    const body = fs.readFileSync(p, 'utf8');
    const cuantos = body.split(CERRADO).length - 1;
    if (cuantos === 0) continue;
    fs.writeFileSync(p, body.split(CERRADO).join(ABIERTO));
    ficheros += 1;
    roots += cuantos;
    console.log('patched', path.relative(DEST, p), `(${cuantos} root${cuantos === 1 ? '' : 's'})`);
  }
};
walk(DEST);
if (roots === 0) {
  console.error('AVISO: no se abrió ningún root — el arnés leería null; ¿cambió la forma del bundle?');
  process.exit(1);
}
console.log(`dist-open ready (${roots} shadow root${roots === 1 ? '' : 's'} opened in ${ficheros} file${ficheros === 1 ? '' : 's'})`);
