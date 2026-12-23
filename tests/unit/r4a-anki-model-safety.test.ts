import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildKivaraModel, KIVARA_MODEL_FIELDS, KIVARA_MODEL_NAME } from '../../src/shared/anki-model';
import { KNOWN_OFFICIAL_KIVARA_VERSIONS } from '../../src/shared/anki-model-versions';

const CANONICAL_18 = [...KIVARA_MODEL_FIELDS];
const LEGACY_SHELL = KNOWN_OFFICIAL_KIVARA_VERSIONS.find((v) => v.id === 'v2-kvl-shell-v1')!;
const LEGACY_CARD = KNOWN_OFFICIAL_KIVARA_VERSIONS.find((v) => v.id === 'v1-9fc2077')!;

function modelMocks(opts: {
  fields?: string[];
  templates?: Record<string, { Front: string; Back: string }>;
  css?: string;
  missingFieldsApi?: boolean;
  fieldReadThrows?: boolean;
  templateReadThrows?: boolean;
  missingCss?: boolean;
  cssReadThrows?: boolean;
}) {
  const canonical = buildKivaraModel();
  const templates = opts.templates ?? {
    'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back },
  };
  const modelNames = vi.fn(async () => [KIVARA_MODEL_NAME]);
  const modelFieldNames = opts.missingFieldsApi
    ? undefined
    : vi.fn(async () => {
      if (opts.fieldReadThrows) throw new Error('field read failed');
      return opts.fields ?? CANONICAL_18;
    });
  const modelFieldAdd = vi.fn(async () => null);
  const modelTemplates = vi.fn(async () => {
    if (opts.templateReadThrows) throw new Error('template read failed');
    return templates;
  });
  const modelStyling = opts.missingCss
    ? undefined
    : vi.fn(async () => {
      if (opts.cssReadThrows) throw new Error('css read failed');
      return { css: opts.css ?? canonical.css };
    });
  const updateModelTemplates = vi.fn(async () => null);
  const updateModelStyling = vi.fn(async () => null);
  const createModel = vi.fn(async () => null);
  vi.doMock('../../src/background/anki-connect', () => ({
    ankiConnect: {
      modelNames, modelFieldNames, modelFieldAdd, modelTemplates, modelStyling,
      updateModelTemplates, updateModelStyling, createModel,
    },
  }));
  return {
    canonical, modelFieldNames, modelFieldAdd, modelTemplates, modelStyling,
    updateModelTemplates, updateModelStyling, createModel,
  };
}

beforeEach(() => vi.resetModules());

describe('R4A Bloque 8 — migración segura de versiones oficiales Anki', () => {
  it('modelo instalado real v2-kvl-shell-v1 (sin tabindex/focus) se reconoce y migra en sitio', async () => {
    const m = modelMocks({
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
    const written = (m.updateModelTemplates.mock.calls[0] as unknown as [string, Record<string, { Front: string; Back: string }>])[1];
    expect(written['Card 1']!.Front).toContain('tabindex="0"');
    expect(written['Card 1']!.Back.match(/tabindex="0"/g)?.length).toBe(2);
    const css = (m.updateModelStyling.mock.calls[0] as unknown as [string, string])[1];
    expect(css).toContain('.kvl-peek:focus-visible');
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
  });

  it('versión oficial .kvl-card v1-9fc2077 también se reconoce exactamente', async () => {
    const m = modelMocks({
      templates: { 'Card 1': { Front: LEGACY_CARD.front, Back: LEGACY_CARD.back } },
      css: LEGACY_CARD.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
  });

  it('plantilla oficial antigua + CSS personalizado → migra plantilla y PRESERVA CSS', async () => {
    const m = modelMocks({
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: '.card { background: #123456; } /* mi estilo */',
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('plantilla canónica + CSS oficial antiguo → migra solo CSS', async () => {
    const canonical = buildKivaraModel();
    const m = modelMocks({
      templates: { 'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
  });

  it('plantilla casi-canónica modificada por el usuario se PRESERVA (no hay includes laxo)', async () => {
    const canonical = buildKivaraModel();
    const m = modelMocks({
      templates: {
        'Card 1': {
          Front: canonical.cardTemplates[0]!.Front.replace('TARGET', 'TARGET <!-- custom -->'),
          Back: canonical.cardTemplates[0]!.Back,
        },
      },
      css: canonical.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('plantilla adicional del usuario → no se toca nada', async () => {
    const canonical = buildKivaraModel();
    const m = modelMocks({
      templates: {
        'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back },
        'Card 2 (custom)': { Front: '{{word}}', Back: '{{Back}}' },
      },
      css: canonical.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('modelo ajeno que solo comparte campos genéricos word/sentence → NO se identifica como propio', async () => {
    const m = modelMocks({
      fields: ['word', 'sentence', 'source', 'Front', 'Back'],
      templates: { 'Card 1': { Front: '{{Front}}', Back: '{{Back}}' } },
      css: '.card { color: red; }',
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('campos extra y orden existente se preservan; solo añade canónicos ausentes', async () => {
    const fields = [...CANONICAL_18.filter((f) => f !== 'mnemonic'), 'MiCampoExtra'];
    const m = modelMocks({
      fields,
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd.mock.calls.map((c) => (c as unknown as [string, string])[1])).toEqual(['mnemonic']);
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
  });

  it('idempotente tras migrar v2-kvl-shell-v1; restore explícito sí sobrescribe', async () => {
    const m = modelMocks({
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel, restoreKivaraModel } = await import('../../src/background/anki-model');
    await ensureKivaraModel('http://127.0.0.1:8765');
    const canonical = buildKivaraModel();
    m.modelTemplates.mockResolvedValue({
      'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back },
    });
    m.modelStyling!.mockResolvedValue({ css: canonical.css });
    await ensureKivaraModel('http://127.0.0.1:8765');
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
    await restoreKivaraModel('http://127.0.0.1:8765');
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(2);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(2);
  });

  it('field-read-throws: fail-closed, no writes', async () => {
    const m = modelMocks({
      fieldReadThrows: true,
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    expect(await ensureKivaraModel('http://127.0.0.1:8765')).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('missing-fields-api: fail-closed, no writes', async () => {
    const m = modelMocks({
      missingFieldsApi: true,
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    expect(await ensureKivaraModel('http://127.0.0.1:8765')).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('missing-css: migrates template but NEVER calls updateModelStyling', async () => {
    const m = modelMocks({
      missingCss: true,
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    expect(await ensureKivaraModel('http://127.0.0.1:8765')).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('css-read-throws: fail-closed, never calls updateModelStyling', async () => {
    const m = modelMocks({
      cssReadThrows: true,
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    expect(await ensureKivaraModel('http://127.0.0.1:8765')).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('template-read-throws: no partial field/template/css writes', async () => {
    const fields = [...CANONICAL_18.filter((f) => f !== 'mnemonic')];
    const m = modelMocks({
      fields,
      templateReadThrows: true,
      templates: { 'Card 1': { Front: LEGACY_SHELL.front, Back: LEGACY_SHELL.back } },
      css: LEGACY_SHELL.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    expect(await ensureKivaraModel('http://127.0.0.1:8765')).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('helpers de repair usan firma exacta, no includes', async () => {
    const { needsKivaraTemplateRepair, needsKivaraStylingRepair } = await import('../../src/shared/anki-model');
    expect(needsKivaraTemplateRepair(LEGACY_SHELL.back, LEGACY_SHELL.front)).toBe(true);
    expect(needsKivaraStylingRepair(LEGACY_SHELL.css)).toBe(true);
    expect(needsKivaraStylingRepair('<div class="kvl-shell"></div>')).toBe(true);
  });
});
