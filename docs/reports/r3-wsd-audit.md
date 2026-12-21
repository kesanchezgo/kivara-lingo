# Ronda 3 — Auditoría WSD y generalización (Fase 7)

## Léxico de dominios

42 dominios bilingües EN/ES en `src/background/enrichment/sense.ts`:
telephone, jewelry, arena, finance, water_edge, motion, manage, operate,
run_out, correct, direction, immediacy, entitlement, device_switch, disgust,
road_exit, illumination, weight_light, calendar_time, romance, food_plant,
sports_event, trust_rely, timepiece, naming, physical_grasp, event,
color_shade, piggy_bank, investigate, recover, wait_patience, sight,
appear_seem, anatomy_body, chemistry, door_close, proximity,
phone_ring_sound, storage_bank, emphasis, identity_document.

Cada dominio es un regex de pistas en inglés y español; no es un léxico de
palabras objetivo. Las pistas se leen **en la cláusula del objetivo** y se
ponderan por proximidad (`clauseAroundTarget` + `domainsNearTarget`): distancia
0-1 gana a dominios lejanos; los dominios estrechos (`NARROW_DOMAINS`) chocan
aunque compartan uno amplio. `gaps`: son heurísticos, no un WSD neuronal;
cubren ~42 conceptos cotidianos, no todo el inglés.

## Frases adversarias construidas (probadas en
`tests/unit/r3-semantic-coherence.test.ts`)

| Oración | Objetivo | Dominios detectados (cláusula/proximidad) | Resultado |
|---|---|---|---|
| She wore a ring while making a phone call. | ring | jewelry | jewelry vence a telephone (otra cláusula) |
| The bank manager walked along the river. | bank | finance, manage (proximidad a bank manager) | finance vence a water_edge lejano |
| He runs a company that makes running shoes. | runs | manage | manage (cláusula de company) |
| He runs a company that makes running shoes. | running | motion | motion (cláusula de running shoes) |
| The light in this room is too bright. | light | illumination | illumination |
| This suitcase is surprisingly light. | light | weight_light | weight_light (sin illumination) |
| He turned off the TV because the show turned him off. | turn off | device_switch | device_switch (cláusula TV; disgust en otra) |
| I saw a saw in the workshop. | saw | sight | sight (limitación: dos ocurrencias; usa la primera) |
| She thought it was a strange thought. | thought | (ninguno) | sin dominio; no mezcla |
| The company is running out of money. | running | run_out | run_out (manage/finance lejanos descartados) |
| He was running when his phone started to ring. | running | motion | motion (no operate) |
| You can bank on me. | bank | trust_rely | trust_rely |
| Wait 'til tomorrow. | wait | calendar_time, wait_patience | ambos |
| I cannot wait any longer. | wait | wait_patience | wait_patience |

## Negación y procedencia

- La negación no invierte el dominio: "She didn't turn off the TV." →
  device_switch; "She didn't run the company." → manage (probado).
- **Procedencia de `nativeHint` verificada en código**: el subtítulo de UI puede
  venir de pista nativa (`nativeAltText` → `native-track`) o de MT
  (`cachedTranslation`/`mtLine` → `machine-translation`); `SubtitleOverlay`,
  `TranscriptRail`, `WordPopover`, `resolve-word`, `stream`, `orchestrator` y
  `sense` propagaron `nativeHintKind`. `collectContextDomains` ignora
  `machine-translation`; `buildResolvedSense` no lo registra como evidencia.
  `capture-orchestrator` dejó de pasar `request.sentenceTranslation` como
  `nativeHint` (procedencia MT/sistema); la clave de caché incluye el kind
  (`v6`). Prueba: `r3-semantic-coherence.test.ts` ("nativeHint de traducción
  automática NO es evidencia...").
- **Señales circulares**: el léxico no usa el propio token como pista en los
  casos de `wait`/`light`/`bank`/`ring` (los cues exigen compañía); los cues
  como `finance`/`sports_event` se ajustaron para no dispararse con la palabra
  objetivo aislada (`match` en "These shoes match your dress." ya no activa
  sports_event; `"me río"` no activa water_edge).
- **Sobreajuste al corpus**: el léxico conserva reglas puntuales heredadas de
  R2 (`DOMAIN_SENSE_RULES` para ring/bank/right/turn off/give/etc. en
  `merge.ts`) y `contextAwareBundleGlosses` incluye expansiones por palabra
  (`ring`, `bank`, `right`, `run`, `hold`, `match`); se mantienen por no romper
  regresiones y se declaran explícitamente como riesgo de sobreajuste. La
  Fase 7 añade mecanismos generales (cláusula/proximidad/dominios estrechos) y
  las pruebas adversariales; el corpus R3 bundled muestra aún 10 `wrong_sense`
  en 119 casos.
- **Coste**: solo regex y sets en memoria; sin dependencias nuevas, sin modelos,
  compatible MV3 y offline.
- **Limitación**: frases con dos ocurrencias del mismo token y sentidos
  distintos no tienen desambiguación por posición (la API no pasa offset al
  resolver); se documenta en limitaciones y riesgos.
