/**
 * R4A Bloque 0 — seguridad de datos Anki en pruebas QA.
 *
 * Reglas:
 *  - cada corrida usa un runId y un mazo únicos (`Kivara QA R4A <runId>`);
 *  - nunca se borran notas por nombre de mazo genérico ni notas ajenas;
 *  - la limpieza es una acción manual separada, desactivada por defecto
 *    (preview sin `--apply`), limitada a IDs de un manifiesto propio que
 *    además estén en el mazo de la corrida y tengan etiqueta Kivara;
 *  - un fallo/timeout de consulta o de borrado nunca se reintenta.
 */

export interface AnkiTransport {
  request(action: string, params: Record<string, unknown>): Promise<any>;
}

export interface QaRunManifest {
  version: 1;
  runId: string;
  deckName: string;
  createdAt: string;
  /** Solo IDs creados por ESTA corrida (nunca preexistentes). */
  noteIds: number[];
}

export interface QaCleanupPreview {
  runId: string;
  deckName: string;
  /** IDs del manifiesto verificados: están en el mazo de la corrida y tienen tag Kivara. */
  owned: number[];
  /** Notas presentes en el mazo que NO son propias (se preservan siempre). */
  foreign: number[];
  /** IDs del manifiesto que ya no están en el mazo (p. ej. borrados a mano). */
  missing: number[];
  /** IDs del manifiesto que están en el mazo pero no tienen etiqueta Kivara. */
  unsafe: number[];
}

export interface QaCleanupResult extends QaCleanupPreview {
  deleted: number[];
  error?: string;
}

const RUN_ID_RE = /^r4a-[0-9]+-[a-z0-9]+$/i;

export function makeRunId(nowMs: number = Date.now(), rand: () => number = Math.random): string {
  const stamp = Math.max(0, Math.trunc(nowMs));
  const nonce = Math.floor(Math.max(0, Math.min(0.999999, rand())) * 36 ** 6)
    .toString(36).padStart(6, '0');
  return `r4a-${stamp}-${nonce}`;
}

export function deckNameForRun(runId: string): string {
  if (!RUN_ID_RE.test(runId)) throw new Error(`runId inválido: ${runId}`);
  return `Kivara QA R4A ${runId}`;
}

export function createQaRunManifest(
  runId: string,
  noteIds: readonly number[],
  createdAt: string = new Date().toISOString(),
): QaRunManifest {
  if (!RUN_ID_RE.test(runId)) throw new Error(`runId inválido: ${runId}`);
  const clean = [...new Set(noteIds)].sort((a, b) => a - b);
  for (const id of clean) {
    if (!Number.isInteger(id) || id <= 0) throw new Error(`noteId inválido: ${id}`);
  }
  return {
    version: 1,
    runId,
    deckName: deckNameForRun(runId),
    createdAt,
    noteIds: clean,
  };
}

function validateManifest(manifest: QaRunManifest): void {
  if (!manifest || manifest.version !== 1) throw new Error('manifiesto QA inválido');
  if (!RUN_ID_RE.test(manifest.runId)) throw new Error(`runId inválido: ${manifest.runId}`);
  const expectedDeck = deckNameForRun(manifest.runId);
  if (manifest.deckName !== expectedDeck) {
    throw new Error(`deckName no corresponde al runId: ${manifest.deckName} != ${expectedDeck}`);
  }
  if (!Array.isArray(manifest.noteIds)) throw new Error('noteIds debe ser array');
  for (const id of manifest.noteIds) {
    if (!Number.isInteger(id) || id <= 0) throw new Error(`noteId inválido: ${id}`);
  }
}

export function diffCreatedNoteIds(before: readonly number[], after: readonly number[]): number[] {
  const prior = new Set(before);
  return [...new Set(after)].filter((id) => !prior.has(id)).sort((a, b) => a - b);
}

function isKivaraNote(note: any): boolean {
  const tags = Array.isArray(note?.tags) ? note.tags : [];
  return tags.some((t: unknown) => t === 'kivara-lingo' || (typeof t === 'string' && t.startsWith('kivara::')));
}

export async function fetchDeckNoteIds(transport: AnkiTransport, deckName: string): Promise<number[]> {
  const result = await transport.request('findNotes', { query: `deck:"${deckName}"` });
  if (!Array.isArray(result)) throw new Error('findNotes no devolvió una lista');
  return result.filter((id): id is number => Number.isInteger(id) && id > 0);
}

export async function previewQaCleanup(
  transport: AnkiTransport,
  manifest: QaRunManifest,
): Promise<QaCleanupPreview> {
  validateManifest(manifest);
  const deckNotes = await fetchDeckNoteIds(transport, manifest.deckName);
  const deckSet = new Set(deckNotes);
  const manifestIds = [...new Set(manifest.noteIds)].sort((a, b) => a - b);
  const inDeck = manifestIds.filter((id) => deckSet.has(id));
  const missing = manifestIds.filter((id) => !deckSet.has(id));
  let infos: any[] = [];
  if (inDeck.length > 0) {
    const raw = await transport.request('notesInfo', { notes: inDeck });
    if (!Array.isArray(raw)) throw new Error('notesInfo no devolvió una lista');
    infos = raw.filter(Boolean);
  }
  const infoById = new Map<number, any>(infos.map((n) => [Number(n.noteId), n]));
  const owned: number[] = [];
  const unsafe: number[] = [];
  for (const id of inDeck) {
    const info = infoById.get(id);
    if (info && isKivaraNote(info)) owned.push(id);
    else unsafe.push(id);
  }
  const ownedSet = new Set(owned);
  const foreign = deckNotes.filter((id) => !ownedSet.has(id)).sort((a, b) => a - b);
  return {
    runId: manifest.runId,
    deckName: manifest.deckName,
    owned: owned.sort((a, b) => a - b),
    foreign,
    missing: missing.sort((a, b) => a - b),
    unsafe: unsafe.sort((a, b) => a - b),
  };
}

/**
 * Limpieza explícita. SIN `apply: true` es solo vista previa (no llama a
 * deleteNotes). Con `apply: true` exige `confirmRunId === manifest.runId`,
 * borra exactamente los IDs propios verificados una sola vez y nunca reintenta.
 */
export async function applyQaCleanup(
  transport: AnkiTransport,
  manifest: QaRunManifest,
  options: { apply: boolean; confirmRunId?: string },
): Promise<QaCleanupResult> {
  validateManifest(manifest);
  const preview = await previewQaCleanup(transport, manifest);
  if (!options.apply) return { ...preview, deleted: [] };
  if (options.confirmRunId !== manifest.runId) {
    throw new Error(`confirmRunId no coincide con runId=${manifest.runId}`);
  }
  if (preview.owned.length === 0) return { ...preview, deleted: [] };
  try {
    await transport.request('deleteNotes', { notes: preview.owned });
    return { ...preview, deleted: [...preview.owned] };
  } catch (err) {
    return {
      ...preview,
      deleted: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
