/**
 * SRT: el formato de los subtítulos que reparten los addons libres
 * (OpenSubtitles vía Stremio). Antes no lo leíamos — `detectSubtitleKind`
 * devolvía `null` y `parseAny` una lista vacía —, así que una plataforma sin
 * pista propia (mapple.fun) no tenía de dónde sacar texto.
 */
import { describe, expect, it } from 'vitest';
import { detectSubtitleKind, parseAny, parseSRT } from '../../src/content/platform-adapters/parsers';

const SRT = [
  '1',
  '00:00:10,666 --> 00:00:14,958',
  '"Encontrad la senda"',
  '',
  '2',
  '00:01:11,666 --> 00:01:13,083',
  'Otro bonito día.',
  '',
  '3',
  '00:01:15,000 --> 00:01:16,000',
  '<i>Dos</i> líneas<br>en la misma',
  '',
].join('\r\n');

describe('SRT', () => {
  it('se detecta sin cabecera WEBVTT', () => {
    expect(detectSubtitleKind('https://subs5.strem.io/en/download/3', SRT)).toBe('srt');
    // Una respuesta JSON o HTML no se confunde con subtítulos.
    expect(detectSubtitleKind('https://x/api', '{"a":1}')).toBeNull();
    expect(detectSubtitleKind('https://x/index.html', '<html><body>hola</body></html>')).toBeNull();
  });

  it('parsea los tiempos en milisegundos y limpia el marcado', () => {
    const cues = parseSRT(SRT);
    expect(cues).toHaveLength(3);
    expect(cues[0]).toEqual({ start: 10_666, end: 14_958, text: '"Encontrad la senda"' });
    expect(cues[1].text).toBe('Otro bonito día.');
    // `<i>` fuera, `<br>` como salto real.
    expect(cues[2].text).toBe('Dos líneas\nen la misma');
  });

  it('parseAny lo usa', () => {
    expect(parseAny('https://subs5.strem.io/en/download/3', SRT)).toHaveLength(3);
  });

  it('un fin ausente o anterior al inicio no rompe la línea', () => {
    const cues = parseSRT('1\n00:00:05,000 --> 00:00:05,000\nHola\n');
    expect(cues[0].start).toBe(5_000);
    expect(cues[0].end).toBe(7_000);
  });

  it('ignora bloques sin texto o sin tiempos', () => {
    expect(parseSRT('WEBVTT\n\n1\n00:00:01,000 --> 00:00:02,000\n\n')).toHaveLength(0);
  });
});
