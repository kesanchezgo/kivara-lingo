# Ronda 3 — Rendimiento por etapas (medido, no aspiracional)

Instrumentación añadida: `EnrichmentTimings` en `runEnrichment`
(`gateMs`, `fanoutMs`, `mergeMs`, `exampleBackfillMs`, `totalMs`,
`perSourceMs`, `cached`). No se persiste en caché. El probe
`tests/probes/r3-modes.probe.ts` guarda `timings` por caso; los datos de esta
ficha salen de `docs/reports/r3-mode-vip-all.json` (200 casos, red real,
`bypassCache: true`, `purpose: 'card'`) y de una medición directa de etapas
locales.

## Etapas medidas (p50 / p95, ms)

| # | Etapa | Medición | p50 | p95 | Fuente |
|---|---|---|---|---|---|
| 1 | Hover → primer render local (tokenize + lookup + POS + cloze) | ~8 ms total (tokenize 6,8; lookup 0,08; POS+cloze 1,97) | <10 | <10 | medición directa en Node (200 casos local p50 0 ms, p95 0 ms redondeado) |
| 2 | Resolución local (bundle / Yomitan) | modo local 200 casos: p50 0 ms, p95 0 ms | 0 | 0 | `r3-mode-local-all.json` |
| 3 | Primera traducción útil local (bundle) | modo bundled offline 200 casos: p50 2 ms, p95 3 ms | 2 | 3 | `r3-mode-bundled-all.json` |
| 4 | Resolución contextual (merge + ranking + ResolvedSense) | `mergeMs` | 10 | 33 | `r3-mode-vip-all.json` (Standard 4/14) |
| 5 | Definición (incluida en merge) | — | — | — | misma etapa 4 |
| 6 | Enriquecimiento complementario (fan-out de fuentes) | `fanoutMs` | 2194 | 4016 | `r3-mode-vip-all.json` (presupuesto duro de 4 s/fuente) |
| 7 | Traducción de ejemplos (backfill) | `exampleBackfillMs` | 804 | 814 | `r3-mode-vip-all.json` (presupuesto duro 0,8 s) |
| 8 | Resolución de imagen | incluida en fan-out; bingImages 363/618 ms, duckduckgoImages 310/682, pixabay 352/687, openverse 225/495, wikimediaCommons 111/477 | — | — | `perSourceMs` (VIP final) |
| 9 | Resolución de audio | incluida en fan-out; `linguaLibre` p50 112 / p95 451 ms, `forvo` 267 / 508 ms, `googleTtsFallback` 4 / 7 ms | — | — | `perSourceMs` (VIP final) |
| 10 | Interacción de guardado (clic → toast "Guardando") | inmediato (<100 ms, toast optimista) | <100 | <100 | UI (toast síncrono al clic) |
| 11 | Captura audiovisual | no instrumentada por separado en esta sesión; depende de la ruta de video | n/d | n/d | declarado no medido |
| 12 | Persistencia Anki (addNote + medios) | en R3 real, toast final "Tarjeta guardada" ~6–12 s tras clic (incluye enriquecimiento completo + descarga de imagen/audio + addNote) | ~6–12 s | — | observación E2E R3 (15 tarjetas) |
| 13 | Confirmación real de guardado | toast final tras `addNote` real; en el E2E R3 se esperó la respuesta de AnkiConnect | n/d | n/d | E2E R3 |
| 14 | Caché caliente (mismo token+frase+fuentes) | `totalMs = 0 ms` (`cached: true`) en Standard; el hit se sirve de IndexedDB/memoria | 0 | 0 | medición directa |

## Cuellos de botella identificados y corregidos

1. **Backfill de traducción de ejemplos bloqueante (6–8 s en la línea base)**:
   traducía TODOS los ejemplos rankeados antes de devolver el resultado.
   Corrección: solo los 4 primeros (los que se publican) y presupuesto duro de
   800 ms con `Promise.race` (incluida la búsqueda de glosa para reparar
   Tatoeba). Resultado medido: `exampleBackfillMs` p50 804 ms (antes ~6–8 s);
   total VIP p50 3005 ms / p95 4830 ms en los 200 casos.
2. **Fuentes sin presupuesto duro (wiktionaryHtml/promtContext llegaban a 8 s)**:
   ahora cada fuente tiene `AbortController` + timer duro de `timeoutMs + 150 ms`
   con `AbortSignal.any`. Resultado: `fanoutMs` p95 4024 ms con `timeoutMs`
   4000; ninguna fuente supera 4,1 s.
3. **Caché sin `cached`/timings**: se añadió `cached: true` y timings de hit;
   la clave ya incluye `nativeHintKind` y versión `v6` (invalida cachés viejas).

## Cuellos de botella que permanecen (honestos)

- **Fan-out de cola ~4 s** en modo card/VIP: 40+ fuentes en paralelo con
  presupuesto 4 s; la mediana es ~2,2 s y el p95 ~4,0 s porque alguna fuente
  agota el presupuesto. En hover (`purpose: 'popover'`)
  el presupuesto es 2,5 s y se omiten imágenes; no se ha medido aparte aquí
  porque el probe usa `card` (mismo camino que guardado). Reducir más exigiría
  recortar fuentes o bajar timeouts (no se hace sin evidencia).
- **Caché fría en Node**: IndexedDB no existe en Node, por lo que las pruebas de
  probe no ejercitan la caché persistente; el hit caliente se verificó con la
  caché en memoria (0 ms). En la extensión la caché es IndexedDB con TTL.
- **No hay cancelación de petición obsoleta al mover el cursor**: el puerto
  `kvl-resolve-word` marca `cancelled` al desconectar y deja de emitir, pero no
  aborta las fuentes en vuelo (`runEnrichment` no recibe `signal` desde el
  port). Es una optimización pendiente; no se implementó para no tocar el
  protocolo sin pruebas de carga.
- **No se reutiliza el sentido entre contextos distintos**: la clave de caché
  incluye token + frase + nativeHint + nativeHintKind + fuentes + tier, de modo
  que `ring` telefónico y `ring` anillo no comparten entrada. Verificado por
  diseño de `makeCacheKey` y por la prueba de `orchestrator-exports` (10 partes).
- **Primera respuesta no depende de la cadena VIP**: el popover emite
  `local` (bundle) antes de lanzar el fan-out; el guardado usa el mismo
  orquestador con `purpose: 'card'` y el toast es optimista.

## Objetivos aspiracionales vs medidos

| Objetivo | Medido | ¿Cumple? |
|---|---|---|
| Primer render hover <100 ms | tokenize+lookup+POS+cloze ~8 ms; local p50 0 ms | Sí (local) |
| Info local útil <150 ms | bundled p50 2 ms / p95 3 ms | Sí |
| Primera traducción local <300 ms | bundled p50 2 ms | Sí |
| Resolución online contextual habitual <1500 ms | Standard p50 3,0 s / p95 4,81 s; VIP p50 3,0 s / p95 4,83 s (presupuesto 4 s/fuente) | **No** |
| Feedback visual inicial de guardado <100 ms | toast "Guardando" inmediato al clic | Sí |
| Enriquecimiento progresivo | fases local → translation → enrichment → ai (AI opcional) | Sí |
| Confirmación real de Anki | toast final tras `addNote` real (~6–12 s en R3) | Sí, pero no confundir con feedback inicial |

## Frío vs caliente

- Frío Standard: 4,37 s en `ring` (fanout 3,50 s + merge 0,06 s + backfill
  0,80 s); en los 200 casos, VIP p50 3,0 s / p95 4,83 s.
- Caliente (misma clave, memoria): 0 ms y `cached: true`.
- En extensión real la caché es IndexedDB; la clave incluye propósito
  (`popover`/`card`), tier, firma de fuentes activas, idiomas, token, frase,
  nativeHint y nativeHintKind; TTL configurable (14 días por defecto).

## Con/sin subtítulo nativo y con/sin red

- Sin red: modo `bundled` (2 ms) y `local` (0 ms); no hay llamadas de red
  (backfill omitido con `skipExampleBackfill`).
- Con red: Standard/VIP (p50 ~3,0 s, p95 ~4,83 s, acotado por 4 s/fuente).
- Con subtítulo nativo humano: no cambia la latencia; cambia la selección de
  sentido (ver Fase 4/7). En la ruta de guardado real de R3 el `nativeHint` no
  se propaga porque su procedencia es MT/sistema (decisión de Fase 7).
