#!/usr/bin/env tsx
/**
 * R4A Bloque 0 — herramienta OPCIONAL de limpieza de artefactos QA.
 *
 * Separada del spec E2E, desactivada por defecto (solo vista previa):
 *
 *   pnpm exec tsx tests/e2e/anki-qa-cleanup.ts --manifest <ruta.json>
 *       → muestra propias/ajenas/ausentes/inseguras; NO borra nada.
 *
 *   pnpm exec tsx tests/e2e/anki-qa-cleanup.ts --manifest <ruta.json> \
 *       --apply --confirm-run-id <runId>
 *       → borra SOLO los noteIds propios verificados del manifiesto.
 *
 * Nunca borra notas por nombre de mazo, nunca toca notas ajenas, no reintenta
 * fallos y no se ejecuta automáticamente al terminar un test.
 */
import fs from 'node:fs';
import http from 'node:http';
import { applyQaCleanup, previewQaCleanup, type AnkiTransport, type QaRunManifest } from '../helpers/anki-qa-safety';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function transportFor(url: string): AnkiTransport {
  const u = new URL(url);
  return {
    request(action, params) {
      return new Promise((resolve, reject) => {
        const body = JSON.stringify({ action, version: 6, params });
        const req = http.request({
          hostname: u.hostname,
          port: Number(u.port || 80),
          path: u.pathname || '/',
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          timeout: 15_000,
        }, (res) => {
          let text = '';
          res.on('data', (c) => { text += c; });
          res.on('end', () => {
            try {
              const env = JSON.parse(text) as { result?: unknown; error?: unknown };
              if (env.error) reject(new Error(String(env.error)));
              else resolve(env.result);
            } catch (err) {
              reject(new Error(`respuesta AnkiConnect inválida: ${err instanceof Error ? err.message : String(err)}`));
            }
          });
        });
        req.on('error', reject);
        req.on('timeout', () => { req.destroy(new Error('timeout AnkiConnect')); });
        req.end(body);
      });
    },
  };
}

async function main(): Promise<void> {
  const manifestPath = arg('--manifest');
  const apply = process.argv.includes('--apply');
  const confirmRunId = arg('--confirm-run-id');
  if (!manifestPath) {
    console.error('Uso: anki-qa-cleanup.ts --manifest <ruta.json> [--apply --confirm-run-id <runId>]');
    process.exitCode = 2;
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as QaRunManifest;
  const transport = transportFor(process.env.KIVARA_ANKI_URL || 'http://127.0.0.1:8765');
  const preview = await previewQaCleanup(transport, manifest);
  console.log('PREVIEW', JSON.stringify(preview, null, 2));
  if (!apply) {
    console.log('Modo vista previa: no se borró nada. Use --apply --confirm-run-id <runId> para limpiar SOLO owned.');
    return;
  }
  const result = await applyQaCleanup(transport, manifest, { apply: true, confirmRunId });
  console.log('RESULT', JSON.stringify(result, null, 2));
  if (result.error) process.exitCode = 1;
}

void main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
