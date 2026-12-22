/**
 * Fase 8 — protección de personalizaciones de Anki en `ensureKivaraModel`.
 *
 * La ronda anterior reescribía plantillas y CSS siempre que faltara
 * `.kvl-shell` o `.kvl-shell` en el CSS: un usuario que hubiera personalizado
 * su plantilla o su estilo perdía el cambio en el siguiente guardado.
 *
 * Contrato:
 *  - Modelo nuevo → se crea.
 *  - Modelo oficial actual (plantilla y CSS canónicos) → no se toca.
 *  - Modelo oficial antiguo sin personalizar (`.kvl-card` / bug de imagen /
 *    doble cabecera) → se migra en sitio.
 *  - Modelo oficial con CSS personalizado → se PRESERVA el CSS.
 *  - Modelo con plantillas personalizadas → se PRESERVAN las plantillas.
 *  - Modelo ajeno con el mismo nombre (sin campos canónicos) → no se toca.
 *  - Campos adicionales del usuario → se preservan; solo se añaden los
 *    canónicos que falten.
 *  - Campos renombrados → los datos se preservan; no se borra ni renombra nada.
 *  - `restoreKivaraModel()` es la restauración explícita que sí sobrescribe.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildKivaraModel, KIVARA_MODEL_FIELDS, KIVARA_MODEL_NAME } from '../../src/shared/anki-model';
import { KNOWN_OFFICIAL_KIVARA_VERSIONS } from '../../src/shared/anki-model-versions';

const LEGACY_CARD = KNOWN_OFFICIAL_KIVARA_VERSIONS.find((v) => v.id === 'v1-9fc2077')!;

const CANONICAL_18 = [...KIVARA_MODEL_FIELDS];

function modelMocks(opts: {
  exists?: boolean;
  fields?: string[];
  templates?: Record<string, { Front: string; Back: string }>;
  css?: string;
}) {
  const canonical = buildKivaraModel();
  const templates = opts.templates ?? {
    'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back },
  };
  const modelNames = vi.fn(async () => (opts.exists === false ? [] : [KIVARA_MODEL_NAME]));
  const modelFieldNames = vi.fn(async () => opts.fields ?? CANONICAL_18);
  const modelFieldAdd = vi.fn(async () => null);
  const modelTemplates = vi.fn(async () => templates);
  const modelStyling = vi.fn(async () => ({ css: opts.css ?? canonical.css }));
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
    canonical, modelNames, modelFieldNames, modelFieldAdd, modelTemplates, modelStyling,
    updateModelTemplates, updateModelStyling, createModel,
  };
}

beforeEach(() => vi.resetModules());

describe('Fase 8 — protección de personalizaciones', () => {
  it('modelo nuevo → se crea con los 18 campos y la plantilla canónica', async () => {
    const m = modelMocks({ exists: false });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: true });
    expect(m.createModel).toHaveBeenCalledTimes(1);
  });

  it('modelo oficial actual → no se toca', async () => {
    const m = modelMocks({});
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd).not.toHaveBeenCalled();
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('modelo oficial antiguo sin personalizar (firma exacta v1-9fc2077) → se migra en sitio', async () => {
    const m = modelMocks({
      templates: { 'Card 1': { Front: LEGACY_CARD.front, Back: LEGACY_CARD.back } },
      css: LEGACY_CARD.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
    const css = (m.updateModelStyling.mock.calls[0] as unknown as [string, string])[1];
    expect(css).toContain('.kvl-shell');
  });

  it('una plantilla .kvl-card arbitraria (no firma exacta) se PRESERVA', async () => {
    const m = modelMocks({
      templates: {
        'Card 1': {
          Front: '<div class="kvl-card"><div class="kvl-word">{{word}}</div></div>',
          Back: '{{FrontSide}}<hr id="answer">{{#bilingual}}<div class="kvl-meaning">{{bilingual}}</div>{{/bilingual}}',
        },
      },
      css: '.kvl-card { text-align: center; }',
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('modelo con CSS personalizado → se preserva el CSS del usuario', async () => {
    const m = modelMocks({ css: '.card { background: #123456; }' });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('modelo con plantillas personalizadas → se preservan las plantillas', async () => {
    const canonical = buildKivaraModel();
    const m = modelMocks({
      templates: {
        'Card 1': {
          Front: canonical.cardTemplates[0]!.Front + '<!-- my tweak -->',
          Back: canonical.cardTemplates[0]!.Back + '<!-- my tweak -->',
        },
      },
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('modelo ajeno con el mismo nombre (campos no canónicos) → no se toca', async () => {
    const m = modelMocks({
      fields: ['Front', 'Back', 'Extra'],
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

  it('campos adicionales del usuario → se preservan y solo se añaden los canónicos que falten', async () => {
    const withExtra = [...CANONICAL_18.filter((f) => f !== 'mnemonic'), 'MyNote'];
    const m = modelMocks({ fields: withExtra });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd.mock.calls.map((c) => (c as unknown as [string, string])[1])).toEqual(['mnemonic']);
    expect(m.updateModelTemplates).not.toHaveBeenCalled();
    expect(m.updateModelStyling).not.toHaveBeenCalled();
  });

  it('campos renombrados → no se borra ni renombra nada; solo se añade lo que falte', async () => {
    const renamed: string[] = [...CANONICAL_18.filter((f) => f !== 'word'), 'Word'];
    const m = modelMocks({ fields: renamed });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    const res = await ensureKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.modelFieldAdd.mock.calls.map((c) => (c as unknown as [string, string])[1])).toEqual(['word']);
  });

  it('restoreKivaraModel es la restauración explícita que sí sobrescribe', async () => {
    const m = modelMocks({ css: '.card { background: #123456; }' });
    const { restoreKivaraModel } = await import('../../src/background/anki-model');
    const res = await restoreKivaraModel('http://127.0.0.1:8765');
    expect(res).toEqual({ ok: true, created: false });
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
  });

  it('idempotente: tras migrar, una segunda pasada no vuelve a escribir', async () => {
    const m = modelMocks({
      templates: { 'Card 1': { Front: LEGACY_CARD.front, Back: LEGACY_CARD.back } },
      css: LEGACY_CARD.css,
    });
    const { ensureKivaraModel } = await import('../../src/background/anki-model');
    await ensureKivaraModel('http://127.0.0.1:8765');
    const canonical = buildKivaraModel();
    m.modelTemplates.mockResolvedValue({
      'Card 1': { Front: canonical.cardTemplates[0]!.Front, Back: canonical.cardTemplates[0]!.Back },
    });
    m.modelStyling.mockResolvedValue({ css: canonical.css });
    await ensureKivaraModel('http://127.0.0.1:8765');
    expect(m.updateModelTemplates).toHaveBeenCalledTimes(1);
    expect(m.updateModelStyling).toHaveBeenCalledTimes(1);
  });
});
