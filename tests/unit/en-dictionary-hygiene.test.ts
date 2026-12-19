/**
 * Bloque 3 — Higiene léxica de los diccionarios empaquetados.
 *
 * Prohíbe:
 *  (a) `translation` con artículo determinante suelto al inicio en lemas
 *      nominales (`el banco`, `La pareja`, `una hija`…);
 *  (b) `translation` vacía / `—` / `-` en las top 500 palabras de F5
 *      presentes en el bundle;
 *  (c) regresiones en las glosas críticas (look, wait, the, right, bank, ring,
 *      be, us).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { lookupDictionary } from '../../src/content/nlp/dictionary';
import en from '../../src/assets/dictionaries/en.json';
import enExtensions from '../../src/assets/dictionaries/en-extensions.json';
import freq from '../../src/assets/frequency/en-rank.json';

type DictEntry = { translation?: string; bilingual?: string; type?: string };
const EN = en as unknown as Record<string, DictEntry>;
const EXT = enExtensions as unknown as Record<string, DictEntry>;
const FREQ = freq as unknown as Record<string, number | { count?: number }>;

const ARTICLE_RE = /^(?:el|la|los|las|un|una)\s+/i;
const NOUN_BI_RE = /^\((?:sust|noun|sust\.\/|sust\/)/i;

function isRealTranslation(value: string | undefined): boolean {
  const t = (value ?? '').trim();
  return t !== '' && t !== '—' && t !== '-' && t !== '.';
}

describe('Bloque 3 — higiene de en.json / en-extensions.json', () => {
  it('(a) ningún lema nominal con artículo determinante suelto al inicio de translation', () => {
    const offenders: string[] = [];
    for (const [source, dict] of [['en.json', EN], ['en-extensions.json', EXT]] as const) {
      for (const [key, entry] of Object.entries(dict)) {
        if (!entry || typeof entry !== 'object') continue;
        const tr = (entry.translation ?? '').trim();
        if (ARTICLE_RE.test(tr) && NOUN_BI_RE.test(entry.bilingual ?? '')) {
          offenders.push(`${source}:${key}: ${tr}`);
        }
      }
    }
    expect(offenders, `glosas con artículo inicial: ${offenders.join(' | ')}`).toEqual([]);
  });

  it('(b) las top 500 de F5 presentes en el bundle tienen translation real', () => {
    const top = Object.entries(FREQ)
      .filter(([key, value]) => key !== '_meta' && typeof value === 'number')
      .sort((a, b) => (a[1] as number) - (b[1] as number))
      .slice(0, 500)
      .map(([key]) => key);
    const empty: string[] = [];
    for (const word of top) {
      const entry = lookupDictionary(word);
      if (!entry) continue; // no está en el bundle (ni CEFR siquiera)
      if (!isRealTranslation(entry.translation)) empty.push(word);
    }
    expect(empty, `top 500 sin translation real: ${empty.join(', ')}`).toEqual([]);
  });

  it('(c) glosas críticas sin regresión', () => {
    const look = lookupDictionary('look');
    expect(look?.translation).toContain('mirar');
    expect(look?.translation).toContain('parecer');
    expect(look?.translation).not.toContain('lana');

    const wait = lookupDictionary('wait');
    expect(wait?.translation).toContain('esperar');
    expect(wait?.translation).not.toContain('camarero');

    const the = lookupDictionary('the');
    expect(the?.translation).toContain('el');
    expect(the?.translation).toContain('la');
    expect(the?.translation).not.toContain('día');

    const right = lookupDictionary('right');
    expect(right?.translation).toContain('correcto');
    expect(right?.translation).toContain('derecha');

    const bank = lookupDictionary('bank');
    expect(bank?.translation).toContain('banco');
    expect(bank?.translation).toContain('orilla');
    expect(bank?.translation).not.toMatch(/^el /i);

    const ring = lookupDictionary('ring');
    expect(ring?.translation).toContain('anillo');
    expect(ring?.translation).toContain('llamada');

    const be = lookupDictionary('be');
    expect(be?.translation).toContain('ser');
    expect(be?.translation).toContain('estar');

    const us = lookupDictionary('us');
    expect(us?.translation).toContain('nosotros');
    expect(us?.translation).toContain('nos');
  });

  it('entradas clave de subtítulos tienen glosa limpia', () => {
    for (const [word, expected] of [
      ['catch', 'atrapar'],
      ['match', 'partido'],
      ['light', 'luz'],
      ['fair', 'justo'],
      ['fine', 'bien'],
      ['mean', 'significar'],
      ['deal', 'trato'],
      ['mind', 'mente'],
      ['matter', 'asunto'],
      ['point', 'punto'],
      ['pull', 'tirar'],
      ['push', 'empujar'],
      ['going', 'yendo'],
    ] as const) {
      const entry = lookupDictionary(word);
      expect(entry?.translation, `${word}`).toContain(expected);
    }
  });
});
