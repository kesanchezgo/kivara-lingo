# Privacidad — Kivara Lingo

Documento interno + base para la ficha de la Chrome Web Store. Describe qué
datos salen del navegador del usuario, adónde van y qué NO se hace con ellos.

## Qué guarda la extensión

| Dato | Dónde | Notas |
|---|---|---|
| Ajustes de la app | `chrome.storage.sync` | Sincronizado con la cuenta Chrome del usuario. Los campos de secreto (API keys) van SIEMPRE en blanco en este blob. |
| API keys del usuario (DeepL, Google, OpenAI, Anthropic, Gemini, ElevenLabs, Unsplash, Pixabay, AnkiConnect) | `chrome.storage.local`, cifradas (`enc:v1:`) | Solo las lee este dispositivo. Se borran por completo al pulsar «Quitar» (se escribe una tumba `__cleared__`, no un campo vacío, para que no reaparezcan). Si el cifrado no está disponible (WebCrypto bloqueado o roto), la clave NO se guarda en ningún sitio —`chrome.storage.sync` no recibe el blob— y la extensión avisa en el panel y en Ajustes, en lugar de escribirla en texto plano. |
| LibreTranslate (URL y key del usuario) | `chrome.storage.sync` (los campos de ajuste, con la key VACÍA — encrypted secrets live in local) | La URL se configura en Ajustes y se usa tal cual, sin validación de host público (es lo que permite una instancia propia en la LAN). |
| Caché de diccionarios, traducciones, enriquecimiento, media | `chrome.storage.local` / IndexedDB | Datos locales derivados de consultas públicas. `vip_cache` se poda. |
| Notas ya creadas (ledger de idempotencia) | IndexedDB local | Evita tarjetas duplicadas. |
| Estado de palabras por idioma (nueva / aprendiendo / conocida) | `chrome.storage.local`, clave `kvl:wordStatus:<idioma>` | Por dispositivo en la v2.0 (decisión D8). Crece con el uso: por eso no va a `sync`, que tiene 8 KB por ítem y 120 escrituras/minuto. Anki ya sincroniza lo que se guarda como tarjeta. |
| Perfil de nivel por idioma (autoevaluación y prueba) | `chrome.storage.local`, clave `kvl:levelProfile:<idioma>` | Derivado del estado de palabras; nunca sale del navegador. |
| Lista de frecuencias | Empaquetada en `src/assets/frequency/` | Se distribuye offline con la extensión; no se pide a ningún servidor y no registra qué palabras miras. |
| Explicaciones de frase (IA) | IndexedDB local (`explain_cache`) | Se guardan para no repetir la llamada; TTL de `ai.cacheTtlDays`. Se borran con la caché desde Ajustes. |
| Contadores de telemetría (opt-in, DESACTIVADA por defecto) | Local; nunca se envían a servidores ajenos | Ver abajo. |

## Qué sale del navegador

Solo cuando el usuario dispara una función concreta:

1. **Traducción** — el texto de la frase a la API del proveedor elegido
   (DeepL / Google / Lingva / MyMemory / LibreTranslate…). Nunca se envía el
   vídeo completo ni las pulsaciones: solo la frase capturada.
2. **Enriquecimiento** — la PALABRA a consultar a cada fuente habilitada
   (Cambridge, Merriam-Webster, WordReference, Tatoeba, Forvo, Wikimedia…).
3. **IA (opt-in)** — palabra + frase al proveedor elegido (OpenAI /
   Anthropic / Gemini). Apagado por defecto. **Explicar frase** (F7) usa la
   misma vía: envía la línea del subtítulo y sus vecinas (`prev`, `line`,
   `next`) al proveedor de IA **del usuario**, nunca a nosotros. Va en modo
   JSON, con temperatura 0,3 y timeout de 30 s; la respuesta se cachea en
   local. Ver «Explicar frase» más abajo.
4. **Anki** — las tarjetas a `http://127.0.0.1`, `http://localhost` o
   `http://[::1]` (AnkiConnect), solo en el puerto configurado. La URL se
   comprueba en el punto de uso (después de normalizarla, así una entrada sin
   esquema como `127.0.0.1:8765` sigue siendo válida) y se rechaza si no
   apunta a esta máquina.
5. **Imagen / audio** — las URLs que esas mismas respuestas devuelven, para
   incrustarlas en la tarjeta. Todo con `credentials: 'omit'`: las cookies
   del usuario NO viajan, con DOS salvedades que conviene conocer:
   `wordreference.com`, que exige poner su propia cookie de paso para que
   responda (por eso está el permiso `cookies`), y `youtube.com`, cuyos
   ficheros de subtítulos se piden con `credentials: 'include'` porque sin
   cookie YouTube responde 404 a la pista de subtítulos.
   Los subtítulos externos de respaldo se solicitan a los catálogos públicos
   de Stremio (`v3-cinemeta.strem.io` / `opensubtitles-v3.strem.io`) solo
   cuando la plataforma no entrega una pista propia.
   La extensión también se inyecta en `*.mapple.fun` y expone sus fuentes
   locales (`web_accessible_resources`) a los mismos dominios de reproducción
   donde corre el content script.
6. **TTS (opt-in), dos rutas distintas:**
   - **Frase y tarjeta completa** — se envía la frase a **OpenAI** o a
     **ElevenLabs**, con la API key que el usuario introduce en Ajustes.
     Si esas fallan, el botón reproduce un error; Google TTS no se
     sustituye aquí (sí es un error audible y explicable, no un silencio).
   - **Pronunciación de la palabra suelta** — cuando diccionarios y
     ElevenLabs no devuelven una grabación humana, la extensión pide a
     `translate.google.com/translate_tts` un MP3 de esa palabra. En la
     pronunciación es la única petición a Google, y lleva solo la palabra,
     nunca la frase (la traducción usa otros proveedores).

## Explicar frase (IA) y endpoints compatibles

«Explicar frase» solo aparece cuando el usuario tiene la IA configurada. Al pulsarlo:

- Se envían **tres líneas de subtítulo** —la anterior, la actual y la siguiente—,
  el idioma del vídeo y los idiomas de la interfaz y nativo. Nada más: ni el
  vídeo, ni el audio, ni la URL, ni el email de la cuenta.
- El destino es el proveedor que el usuario eligió en Ajustes. Si es un
  endpoint **compatible con OpenAI**, la lista es cerrada y cada origen se
  concede en ejecución (no hay comodín HTTPS):

  | Endpoint | Origen |
  |---|---|
  | OpenRouter | `https://openrouter.ai/*` |
  | Groq | `https://api.groq.com/*` |
  | DeepSeek | `https://api.deepseek.com/*` |
  | Mistral | `https://api.mistral.ai/*` |
  | Together | `https://api.together.xyz/*` |
  | xAI | `https://api.x.ai/*` |
  | Ollama / LM Studio (local) | `http://localhost/*`, `http://127.0.0.1/*` |

- Kivara no hace de intermediario: la petición sale del navegador del usuario
  con su propia clave y va directa al proveedor. No hay servidores propios.
- La respuesta se guarda en caché local para no repetir la llamada; el botón
  de limpiar caché de Ajustes la borra junto con el resto.

## Qué NO hace

- Sin servidores propios. No existe backend de Kivara: nada se recopila ni se envía a
  kivara.dev ni a ningún dominio del autor.
- Sin analítica de terceros, sin píxeles, sin reporte de errores remoto.
- Sin `credentials: 'include'` salvo en `youtube.com` (los ficheros de
  subtítulos los exigen así) y en la cookie de paso de WordReference. Las
  cookies del usuario no salen del navegador en ningún otro caso.
- Sin descargas remotas sin límites donde importa: los medios que entran en
  las tarjetas (imagen, audio de palabra) y los paquetes de diccionario se
  descargan dentro del service worker con
  - destino limitado a HTTPS público (nada de `http`, ni loopback, ni LAN, ni
    `169.254.169.254`);
  - validación de CADA redirección (un `302` hacia localhost se rechaza);
  - tope de tiempo y de bytes, comprobado contra el `Content-Length` y contra
    lo realmente leído.
  Las APIs de traducción, IA y TTS usan HTTP directo con timeout pero sin esa
  puerta de destinos, porque el host lo fija el usuario al elegir proveedor.
- Sin inyección de scripts remotos en páginas de extensión: la CSP de MV3 lo
  prohíbe, y esa es la razón por la que la transcripción on-device se retiró en
  lugar de empaquetarse (issue #30): un glue remoto no puede cargar jamás desde
  una página de la extensión. La CSP declara además `'wasm-unsafe-eval'` para
  que cualquier módulo WASM futuro siga compilable sin relajar el resto.
- **Anki remoto no soportado**: el permiso cubre `127.0.0.1`, `localhost` y
  `[::1]` (loopback IPv6, en `http://[::1]:8765/*` y `http://[::1]/*`) en
  cualquier puerto; un Anki en otra máquina queda fuera a propósito (ver
  `IMPLEMENTATION.md` §11.0).

## Límites conocidos

- **DNS rebinding**: la puerta de destinos mira el nombre de host escrito en
  la URL. Un dominio propio del atacante que responde con una A record en
  `127.0.0.1` o en la LAN — y cuyo TTL permite cambiarla entre la validación y
  la conexión — no se puede detectar desde un service worker sin resolución
  propia. Lo que sí queda cerrado: URLs privadas literales, redirecciones a
  privado, y toda la ruta de paquetes de diccionario. Mitigarlo del todo
  exigiría un proxy de resolución; no está en el alcance.
- **Lista de hosts**: el manifest declara 18 hosts fijos (streaming + Anki en
  loopback, incluido `http://[::1]:8765/*` y `http://[::1]/*`) y los de
  diccionarios/APIs viven en `optional_host_permissions`
  (78 entradas, una por origen): no se solicitan hasta que el usuario activa la
  fuente o pulsa «Conceder» en Ajustes → Permisos, y se pueden revocar igual.
  Las URL de Anki se restringen además a loopback (ver más abajo).
- **Telemetría**: DESACTIVADA por defecto (`enabled: false` en el store). Si la
  activas, se contabiliza en local (porcentaje de enriquecimiento que funciona
  requirió red, fallos de proveedores). Nunca se envía fuera del dispositivo.

## Permisos que pide y por qué

| Permiso | Por qué |
|---|---|
| `storage` | Ajustes, claves cifradas y cachés. |
| `cookies` | Solo para poner la cookie de paso de WordReference. |
| `tabCapture` | Capturar el audio de la pestaña para los clips de las tarjetas. |
| `activeTab` | Autorizar la captura de audio de la pestaña cuando el usuario invoca la extensión (atajo de teclado o clic en el icono). El audio se lee con `chrome.tabCapture.getMediaStreamId`; sin este permiso la extensión no puede acceder al stream de la pestaña. |
| `offscreen` | Decodificar/recortar audio sin bloquear el service worker. |
| `alarms` | Dos trabajos en segundo plano: reintentar tarjetas pendientes y el keepalive del documento offscreen (para que Chrome no lo cierre a los 30 s mientras se graba audio). |
| `tts` | Pronunciación cuando la API de audio falla. |
| `declarativeNetRequestWithHostAccess` | Reescribir el origen de AnkiConnect en un puerto propio. La regla solo modifica peticiones iniciadas por la propia extensión (`initiatorDomains`), así que ninguna página puede aprovecharla; y el destino se limita a loopback. |
| `host_permissions` (18) | Streaming (subtítulos) y AnkiConnect en loopback, incluido `[::1]` (IPv6 loopback, `http://[::1]:8765/*` y `http://[::1]/*`). Los diccionarios y las APIs de traducción NO están aquí: son `optional_host_permissions` concedidos a demanda. |

## Contacto

Incidencia legal o de privacidad: abre un issue en
`https://github.com/kesanchezgo/kivara-lingo/issues` con la etiqueta
`privacy`.
