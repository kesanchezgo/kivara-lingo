/**
 * Fase 4 — auditoría lexicográfica reproducible de los diccionarios EN
 * empaquetados (`en.json`, `en-extensions.json`, `en-cefr.json`).
 *
 * Uso: `pnpm exec tsx scripts/audit-en-lexicon.ts [--write]`
 *  - sin flags: imprime el informe JSON por stdout.
 *  - `--write`: además lo guarda en `docs/reports/lexicon-audit.json`.
 *
 * No es un "fixer": mide y reporta. Separa coberturas que NO deben mezclarse:
 *  - offline bundled (en + extensions + CEFR),
 *  - frecuencia F5 por bandas (top 500 / 1500 / 5000 / resto),
 *  - CEFR por nivel,
 *  - enrichment/proveedores: fuera del alcance offline (se reporta como no
 *    medido aquí, no como 0).
 *
 * Detecta: entradas únicas y solapamientos, stubs, glosas con artículo
 * inicial, glosas multi-sentido, definiciones multi-cláusula, formas
 * flexionadas como clave, variantes ortográficas, IPA ausente/sospechoso,
 * palabras funcionales, falsos amigos conocidos, regionalismos marcados,
 * entradas frecuentes sin definición útil y glosas que mezclan sentidos.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const readJson = <T>(rel: string): T => JSON.parse(readFileSync(resolve(ROOT, rel), 'utf8')) as T;

type Entry = {
  token?: string;
  type?: string;
  translation?: string;
  bilingual?: string;
  monolingual?: string;
  phonetic?: string;
  level?: string;
  examples?: string[];
  synonyms?: string[];
  collocations?: string[];
};

const enRaw = readJson<Record<string, Entry | unknown>>('src/assets/dictionaries/en.json');
const extRaw = readJson<Record<string, Entry | unknown>>('src/assets/dictionaries/en-extensions.json');
const cefrRaw = readJson<Record<string, string | unknown>>('src/assets/dictionaries/en-cefr.json');
const freqRaw = readJson<Record<string, number | { count?: number } | unknown>>('src/assets/frequency/en-rank.json');

const stripMeta = (obj: Record<string, unknown>): Record<string, Entry> => {
  const out: Record<string, Entry> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (key === '_meta' || !value || typeof value !== 'object') continue;
    out[key] = value as Entry;
  }
  return out;
};

const en = stripMeta(enRaw as Record<string, unknown>);
const ext = stripMeta(extRaw as Record<string, unknown>);
const cefr: Record<string, string> = {};
for (const [key, value] of Object.entries(cefrRaw)) {
  if (key === '_meta' || typeof value !== 'string') continue;
  if (/^(A1|A2|B1|B2|C1|C2)$/.test(value)) cefr[key.toLowerCase()] = value;
}

/** Effective offline dictionary, mirroring `dictionary.ts` overlay order:
 * en.json ← en-extensions.json (overlay) + CEFR levels (metadata only). */
const effective: Record<string, Entry> = { ...en };
for (const [key, value] of Object.entries(ext)) effective[key] = { ...(effective[key] ?? {}), ...value };

const enKeys = Object.keys(en);
const extKeys = Object.keys(ext);
const overlap = extKeys.filter((key) => key in en);

const freqEntries = Object.entries(freqRaw)
  .filter(([key, value]) => key !== '_meta' && typeof value === 'number') as Array<[string, number]>;
freqEntries.sort((a, b) => a[1] - b[1]);
const rankOf = new Map(freqEntries.map(([word, rank]) => [word.toLowerCase(), rank]));

const isRealTranslation = (value?: string): boolean => {
  const t = (value ?? '').trim();
  return t !== '' && t !== '—' && t !== '-' && t !== '.';
};
const ARTICLE_RE = /^(?:el|la|los|las|un|una)\s+/i;
const NOUN_BI_RE = /^\((?:sust|noun|sust\.\/|sust\/)/i;

const functionWords = new Set([
  'the', 'a', 'an', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'about', 'as',
  'and', 'or', 'but', 'if', 'so', 'than', 'that', 'this', 'these', 'those', 'it', 'its', 'he',
  'she', 'they', 'we', 'you', 'i', 'me', 'him', 'her', 'them', 'us', 'my', 'your', 'his',
  'their', 'our', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'do', 'does', 'did',
  'have', 'has', 'had', 'will', 'would', 'can', 'could', 'should', 'may', 'might', 'must',
  'not', 'no', 'yes', 'there', 'here', 'up', 'down', 'out', 'off', 'over', 'under', 'into',
]);

const FALSE_FRIENDS = [
  'actually', 'embarrassed', 'library', 'sensible', 'exit', 'success', 'assist', 'carpet',
  'realize', 'fabric', 'sympathetic', 'eventually', 'preservative', 'constipated', 'terrific',
];

const inspect = (key: string, entry: Entry) => {
  const translation = (entry.translation ?? '').trim();
  const monolingual = (entry.monolingual ?? '').trim();
  const phonetic = (entry.phonetic ?? '').trim();
  const issues: string[] = [];
  if (!isRealTranslation(translation)) issues.push('stub-translation');
  if (ARTICLE_RE.test(translation) && NOUN_BI_RE.test(entry.bilingual ?? '')) issues.push('leading-article');
  if (translation.length > 70) issues.push('translation-too-long');
  if (monolingual && /;\s*/.test(monolingual) && monolingual.split(/\s*;\s*/).length >= 3) issues.push('multi-sense-definition');
  if (!monolingual && key.split(' ').length === 1 && !functionWords.has(key)) issues.push('no-monolingual');
  if (phonetic && !/^[/[].*[/\]]$/.test(phonetic)) issues.push('ipa-not-delimited');
  if (phonetic && /\s/.test(phonetic.slice(1, -1))) issues.push('ipa-internal-space');
  if (phonetic && /[A-Z]/.test(phonetic)) issues.push('ipa-uppercase');
  if (/(?:EE\. ?UU\.|Méx\.|Arg\.|Col\.|Esp\.|Rpl\.|Vulg\.)/.test(monolingual + ' ' + translation)) issues.push('regional-label');
  if (/^\w+(?:s|ed|ing)$/.test(key) && (key.slice(0, -1) in effective || key.slice(0, -2) in effective || key.slice(0, -3) in effective)) {
    issues.push('inflected-key-with-base');
  }
  if (/\s/.test(key) && !entry.type) issues.push('phrase-without-type');
  return issues;
};

const issueCounts: Record<string, number> = {};
const issueSamples: Record<string, string[]> = {};
const entriesAudit: Record<string, { issues: string[]; translation: string; monolingual: string }> = {};
for (const [key, entry] of Object.entries(effective)) {
  const issues = inspect(key, entry);
  entriesAudit[key] = {
    issues,
    translation: (entry.translation ?? '').trim(),
    monolingual: (entry.monolingual ?? '').trim(),
  };
  for (const issue of issues) {
    issueCounts[issue] = (issueCounts[issue] ?? 0) + 1;
    (issueSamples[issue] ??= []).push(key);
  }
}
for (const issue of Object.keys(issueSamples)) issueSamples[issue] = issueSamples[issue].slice(0, 20);

const bandCoverage = (limit: number) => {
  const words = freqEntries.slice(0, limit).map(([w]) => w.toLowerCase());
  const present = words.filter((w) => w in effective);
  const withRealTranslation = present.filter((w) => isRealTranslation(effective[w]?.translation));
  return {
    denominator: words.length,
    inBundle: present.length,
    realTranslation: withRealTranslation.length,
    missing: words.filter((w) => !(w in effective)).slice(0, 25),
  };
};

const cefrCoverage: Record<string, { total: number; inBundle: number; realTranslation: number }> = {};
for (const level of ['A1', 'A2', 'B1', 'B2', 'C1', 'C2']) {
  const words = Object.entries(cefr).filter(([, l]) => l === level).map(([w]) => w);
  cefrCoverage[level] = {
    total: words.length,
    inBundle: words.filter((w) => w in effective).length,
    realTranslation: words.filter((w) => isRealTranslation(effective[w]?.translation)).length,
  };
}

const orthographicVariants: Array<[string, string]> = [];
const keys = Object.keys(effective);
const normalizedMap = new Map<string, string>();
for (const key of keys) {
  const norm = key.toLowerCase().replace(/['’]/g, '').replace(/[-_]/g, ' ').replace(/\s+/g, ' ').trim();
  const prev = normalizedMap.get(norm);
  if (prev && prev !== key) orthographicVariants.push([prev, key]);
  else normalizedMap.set(norm, key);
}

const functionalAudit = [...functionWords]
  .filter((word) => word in effective)
  .map((word) => ({ word, translation: effective[word]?.translation ?? '', real: isRealTranslation(effective[word]?.translation) }));

const falseFriendsAudit = FALSE_FRIENDS.map((word) => ({
  word,
  inBundle: word in effective,
  translation: effective[word]?.translation ?? null,
  monolingual: effective[word]?.monolingual ?? null,
}));

const report = {
  generatedAt: new Date().toISOString(),
  methodology: {
    effectiveDictionary: 'en.json overlaid by en-extensions.json (+ CEFR levels); same order as src/content/nlp/dictionary.ts',
    coverageSeparation: {
      offlineBundled: 'measured here',
      offlineWithYomitan: 'NOT MEASURED in this script (Yomitan packs live in IndexedDB at runtime)',
      withEnrichment: 'NOT MEASURED in this script (network sources)',
      withOptionalProviders: 'NOT MEASURED in this script',
    },
    note: 'Cobertura estructural no es precisión semántica. Las glosas multi-sentido son intencionales y se listan para revisión.',
  },
  counts: {
    enEntries: enKeys.length,
    extensionEntries: extKeys.length,
    overlapEntries: overlap.length,
    effectiveEntries: keys.length,
    phrases: Object.values(effective).filter((e) => (e.token ?? '').includes(' ') || e.type === 'phrase').length,
    stubs: Object.values(effective).filter((e) => !isRealTranslation(e.translation)).length,
  },
  overlap: {
    count: overlap.length,
    keys: overlap,
    conflictingTranslation: overlap.filter((key) => {
      const a = (en[key]?.translation ?? '').trim();
      const b = (ext[key]?.translation ?? '').trim();
      return a && b && a !== b;
    }),
  },
  frequency: {
    top500: bandCoverage(500),
    top1500: bandCoverage(1500),
    top5000: bandCoverage(5000),
    all: bandCoverage(freqEntries.length),
  },
  cefr: cefrCoverage,
  issueCounts,
  issueSamples,
  orthographicVariants,
  functionalWords: {
    total: functionWords.size,
    present: functionalAudit.length,
    withoutRealTranslation: functionalAudit.filter((f) => !f.real).map((f) => f.word),
    entries: functionalAudit,
  },
  falseFriends: falseFriendsAudit,
  entries: entriesAudit,
};

const out = JSON.stringify(report, null, 2);
if (process.argv.includes('--write')) {
  const target = resolve(ROOT, 'docs/reports/lexicon-audit.json');
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, out, 'utf8');
  console.error(`wrote ${target}`);
} else {
  process.stdout.write(out + '\n');
}
