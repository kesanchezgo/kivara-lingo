/**
 * El subtítulo que el usuario SUBE a mano en el reproductor del sitio.
 *
 * Medido en mapple.fun: «Subir subtítulo» monta un panel con un
 * `input[type=file]` para `.srt`. Ese archivo es el que el usuario quiere para
 * ESE vídeo, así que manda sobre lo que traiga el addon — pero sólo si de verdad
 * es un subtítulo: un archivo cualquiera no puede sustituir a la pista buena.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cuesFromCapturedSubtitle,
  onCapturedSubtitle,
  publishCapturedSubtitle,
} from '../../src/content/platform-adapters/captured-subtitle';

const SRT = [
  '1', '00:00:02,000 --> 00:00:04,500', 'Hola, mundo', '',
  '2', '00:00:06,000 --> 00:00:08,000', 'Segunda línea', '',
].join('\n');

afterEach(() => {
  // El módulo guarda suscriptores: se limpian publicando y desuscribiendo.
  vi.restoreAllMocks();
});

describe('subtítulo subido por el usuario', () => {
  it('un SRT real se convierte en sus cues, ordenadas', () => {
    const cues = cuesFromCapturedSubtitle({ name: 'prueba.srt', text: SRT });
    expect(cues).not.toBeNull();
    expect(cues).toHaveLength(2);
    expect(cues?.[0]).toEqual({ start: 2000, end: 4500, text: 'Hola, mundo' });
    expect(cues?.[1].start).toBe(6000);
  });

  it('un VTT también vale (el usuario no siempre tiene .srt)', () => {
    const vtt = ['WEBVTT', '', '00:00:01.000 --> 00:00:03.000', 'Una línea', ''].join('\n');
    const cues = cuesFromCapturedSubtitle({ name: 'prueba.vtt', text: vtt });
    expect(cues).toHaveLength(1);
    expect(cues?.[0].start).toBe(1000);
  });

  it('un archivo que NO es un subtítulo se descarta (no pisa la pista buena)', () => {
    expect(cuesFromCapturedSubtitle({ name: 'foto.png', text: '\u0089PNG...' })).toBeNull();
    expect(cuesFromCapturedSubtitle({ name: 'notas.txt', text: 'la lista de la compra' })).toBeNull();
    expect(cuesFromCapturedSubtitle({ name: 'vacio.srt', text: '   ' })).toBeNull();
  });

  it('un SRT sin tiempos válidos tampoco sustituye nada', () => {
    expect(cuesFromCapturedSubtitle({ name: 'roto.srt', text: '1\nsin tiempos\nHola\n' })).toBeNull();
  });

  it('el aviso llega a todos los suscriptores, y deja de llegar al desuscribirse', () => {
    const first = vi.fn();
    const second = vi.fn();
    const offFirst = onCapturedSubtitle(first);
    const offSecond = onCapturedSubtitle(second);
    publishCapturedSubtitle({ name: 'a.srt', text: SRT });
    expect(first).toHaveBeenCalledWith({ name: 'a.srt', text: SRT });
    expect(second).toHaveBeenCalledTimes(1);
    offFirst();
    publishCapturedSubtitle({ name: 'b.srt', text: SRT });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    offSecond();
  });

  it('un suscriptor roto no impide avisar a los demás', () => {
    const broken = vi.fn(() => { throw new Error('boom'); });
    const ok = vi.fn();
    const offBroken = onCapturedSubtitle(broken);
    const offOk = onCapturedSubtitle(ok);
    expect(() => publishCapturedSubtitle({ name: 'a.srt', text: SRT })).not.toThrow();
    expect(ok).toHaveBeenCalledTimes(1);
    offBroken();
    offOk();
  });
});
