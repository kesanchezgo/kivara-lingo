import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  applyQaCleanup,
  createQaRunManifest,
  deckNameForRun,
  diffCreatedNoteIds,
  makeRunId,
  previewQaCleanup,
  type AnkiTransport,
} from '../helpers/anki-qa-safety';

function transport(over: Partial<Record<string, (params: any) => any>> = {}) {
  const calls: Array<{ action: string; params: any }> = [];
  const t: AnkiTransport = {
    request: vi.fn(async (action: string, params: any) => {
      calls.push({ action, params });
      const fn = over[action];
      if (fn) return fn(params);
      if (action === 'findNotes') return [1, 2, 3];
      if (action === 'notesInfo') {
        return params.notes.map((id: number) => ({
          noteId: id,
          tags: ['kivara-lingo', 'kivara::sense::x'],
          fields: {},
        }));
      }
      if (action === 'deleteNotes') return null;
      throw new Error(`unexpected ${action}`);
    }),
  };
  return { t, calls };
}

describe('R4A Bloque 0 — seguridad de datos Anki en QA', () => {
  it('runId y mazo son únicos y aislados por ejecución', () => {
    const a = makeRunId(1_700_000_000_000, () => 0.1);
    const b = makeRunId(1_700_000_000_000, () => 0.9);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^r4a-[0-9]+-[a-z0-9]+$/i);
    expect(deckNameForRun('r4a-123-abc')).toBe('Kivara QA R4A r4a-123-abc');
    expect(deckNameForRun('r4a-123-abc')).not.toBe('Kivara QA R3');
  });

  it('diffCreatedNoteIds solo devuelve IDs nuevos de esta corrida', () => {
    expect(diffCreatedNoteIds([1, 2], [1, 2, 3, 4])).toEqual([3, 4]);
    expect(diffCreatedNoteIds([], [])).toEqual([]);
  });

  it('createQaRunManifest normaliza IDs únicos y rechaza runId vacío', () => {
    const m = createQaRunManifest('r4a-1-ab', [9, 9, 3], '2026-01-01T00:00:00Z');
    expect(m).toEqual({
      version: 1, runId: 'r4a-1-ab', deckName: 'Kivara QA R4A r4a-1-ab',
      createdAt: '2026-01-01T00:00:00Z', noteIds: [3, 9],
    });
    expect(() => createQaRunManifest('', [1])).toThrow();
  });

  it('preview no borra y separa propias de ajenas en el mismo mazo', async () => {
    const { t, calls } = transport();
    const manifest = createQaRunManifest('r4a-1-ab', [2, 3, 99]);
    const preview = await previewQaCleanup(t, manifest);
    expect(preview.owned).toEqual([2, 3]);
    expect(preview.foreign).toEqual([1]);
    expect(preview.missing).toEqual([99]);
    expect(preview.unsafe).toEqual([]);
    expect(calls.some((c) => c.action === 'deleteNotes')).toBe(false);
  });

  it('una nota ajena con tag no-kivara nunca se considera propia aunque figure en el manifiesto', async () => {
    const { t, calls } = transport({
      notesInfo: (p) => p.notes.map((id: number) => ({
        noteId: id,
        tags: id === 3 ? ['usuario::importante'] : ['kivara-lingo'],
        fields: {},
      })),
    });
    const manifest = createQaRunManifest('r4a-1-ab', [2, 3]);
    const preview = await previewQaCleanup(t, manifest);
    expect(preview.owned).toEqual([2]);
    expect(preview.unsafe).toEqual([3]);
    const applied = await applyQaCleanup(t, manifest, { apply: true, confirmRunId: 'r4a-1-ab' });
    expect(applied.deleted).toEqual([2]);
    const del = calls.filter((c) => c.action === 'deleteNotes');
    expect(del).toHaveLength(1);
    expect(del[0]!.params).toEqual({ notes: [2] });
  });

  it('requires confirmRunId exacto y apply=true para borrar', async () => {
    const { t, calls } = transport();
    const manifest = createQaRunManifest('r4a-1-ab', [2]);
    const noApply = await applyQaCleanup(t, manifest, { apply: false, confirmRunId: 'r4a-1-ab' });
    expect(noApply.deleted).toEqual([]);
    await expect(applyQaCleanup(t, manifest, { apply: true, confirmRunId: 'otro' }))
      .rejects.toThrow(/confirmRunId/);
    expect(calls.some((c) => c.action === 'deleteNotes')).toBe(false);
  });

  it('rechaza manifiestos con mazo que no corresponde al runId o IDs inválidos', async () => {
    const { t, calls } = transport();
    await expect(previewQaCleanup(t, {
      version: 1, runId: 'r4a-1-ab', deckName: 'Kivara QA R3',
      createdAt: '', noteIds: [2],
    })).rejects.toThrow(/deck/i);
    await expect(previewQaCleanup(t, {
      version: 1, runId: 'r4a-1-ab', deckName: deckNameForRun('r4a-1-ab'),
      createdAt: '', noteIds: [-1],
    })).rejects.toThrow(/noteId/i);
    expect(calls.some((c) => c.action === 'deleteNotes')).toBe(false);
  });

  it('fallo parcial o timeout en consulta no borra ni reintenta', async () => {
    const { t, calls } = transport({ findNotes: () => { throw new Error('timeout'); } });
    const manifest = createQaRunManifest('r4a-1-ab', [2]);
    await expect(previewQaCleanup(t, manifest)).rejects.toThrow(/timeout/);
    await expect(applyQaCleanup(t, manifest, { apply: true, confirmRunId: 'r4a-1-ab' })).rejects.toThrow(/timeout/);
    expect(calls.some((c) => c.action === 'deleteNotes')).toBe(false);
  });

  it('un fallo de deleteNotes no se reintenta', async () => {
    let deletes = 0;
    const { t, calls } = transport({ deleteNotes: () => { deletes += 1; throw new Error('anki caído'); } });
    const manifest = createQaRunManifest('r4a-1-ab', [2]);
    const res = await applyQaCleanup(t, manifest, { apply: true, confirmRunId: 'r4a-1-ab' });
    expect(res.deleted).toEqual([]);
    expect(res.error).toMatch(/anki caído/);
    expect(deletes).toBe(1);
    expect(calls.filter((c) => c.action === 'deleteNotes')).toHaveLength(1);
  });

  it('el spec E2E no contiene borrado masivo por nombre de mazo y usa runId', () => {
    const spec = fs.readFileSync(path.resolve(__dirname, '../../tests/e2e/r3-deck.spec.ts'), 'utf8');
    expect(spec).not.toMatch(/action\s*:\s*['"]deleteNotes['"]/);
    expect(spec).not.toMatch(/['"]deleteNotes['"]\s*:/);
    expect(spec).not.toContain('R3SAME-SENSE');
    expect(spec).toMatch(/makeRunId|createQaRunManifest|deckNameForRun/);
    expect(spec).toMatch(/notesInfo/);
    expect(spec).toMatch(/kivara::sense::/);
  });
});
