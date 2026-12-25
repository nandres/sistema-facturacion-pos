/**
 * @vitest-environment jsdom
 *
 * Que cada pantalla lo use, y qué termina diciendo, se prueba en la de cada una.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useLista } from './useLista';
import type { Resultado } from '../../shared/types/api';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ERROR = 'Error al listar: TypeError: fetch failed';
const fallo: Resultado<string[]> = { ok: false, codigo: 'UNKNOWN', mensaje: ERROR };

/** Una consulta que contesta cuando la prueba lo dice, en el orden que lo diga. */
function enCamino() {
  const contestar: ((r: Resultado<string[]>) => void)[] = [];
  const leer = () => new Promise<Resultado<string[]>>((listo) => { contestar.push(listo); });
  return { leer, contesta: (cual: number, r: Resultado<string[]>) => act(async () => contestar[cual](r)) };
}

describe('useLista', () => {
  it('distingue no haber leído de que no haya nada', async () => {
    const { leer, contesta } = enCamino();
    const { result } = renderHook(() => useLista(leer, 'No contestó.'));
    expect(result.current).toMatchObject({ lista: [], sinLeer: true, aviso: null });

    act(() => { void result.current.cargar(); });
    expect(result.current).toMatchObject({ cargando: true, sinLeer: true, aviso: null });
    await contesta(0, fallo);
    expect(result.current).toMatchObject({ cargando: false, sinLeer: true, aviso: ERROR });

    act(() => { void result.current.cargar(); });
    await contesta(1, { ok: true, data: [] });
    expect(result.current).toMatchObject({ cargando: false, sinLeer: false, aviso: null });
  });

  it('si no vuelve ni con un error, dice lo que le pasaron', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { result } = renderHook(() => useLista(() => Promise.reject(new Error('se cortó')), 'No contestó.'));
    await act(() => result.current.cargar());
    expect(result.current).toMatchObject({ cargando: false, sinLeer: true, aviso: 'No contestó.' });
  });

  it('si falla, la que ya se veía queda, y el aviso dice que es la de antes', async () => {
    const { leer, contesta } = enCamino();
    const { result } = renderHook(() => useLista(leer, 'No contestó.'));
    act(() => { void result.current.cargar(); });
    await contesta(0, { ok: true, data: ['a'] });
    act(() => { void result.current.cargar(); });
    await contesta(1, fallo);

    expect(result.current).toMatchObject({
      lista: ['a'], sinLeer: false,
      aviso: `No se pudo actualizar la lista: sigue con los datos de antes. ${ERROR}`,
    });
  });

  it.each([
    { que: 'falla', r: fallo },
    { que: 'vuelve', r: { ok: true as const, data: ['vieja'] } },
  ])('vale la última que se pidió, aunque la anterior $que después', async ({ r }) => {
    const { leer, contesta } = enCamino();
    const { result } = renderHook(() => useLista(leer, 'No contestó.'));
    act(() => { void result.current.cargar(); void result.current.cargar(); });
    await contesta(1, { ok: true, data: ['nueva'] });
    await contesta(0, r);
    expect(result.current).toMatchObject({ lista: ['nueva'], cargando: false, aviso: null });
  });

  it('y si la anterior contesta antes, se sigue esperando', async () => {
    const { leer, contesta } = enCamino();
    const { result } = renderHook(() => useLista(leer, 'No contestó.'));
    act(() => { void result.current.cargar(); void result.current.cargar(); });
    await contesta(0, fallo);
    expect(result.current).toMatchObject({ cargando: true, sinLeer: true, aviso: null });
  });

  it('lee lo de ahora, aunque `cargar` sea de un dibujo anterior', async () => {
    const leer = vi.fn(async (cual: string): Promise<Resultado<string[]>> => ({ ok: true, data: [cual] }));
    const { result, rerender } = renderHook(({ cual }) => useLista(() => leer(cual), 'No contestó.'), {
      initialProps: { cual: 'pagar' },
    });
    const cargarDeAntes = result.current.cargar;
    rerender({ cual: 'cobrar' });
    await act(() => cargarDeAntes());
    expect(result.current.lista).toEqual(['cobrar']);
  });

  it('vaciarla es no saber qué hay en la otra hasta leerla', async () => {
    const { leer, contesta } = enCamino();
    const { result } = renderHook(() => useLista(leer, 'No contestó.'));
    act(() => { void result.current.cargar(); });
    await contesta(0, { ok: true, data: ['a'] });
    act(() => { void result.current.cargar(); });
    await contesta(1, fallo);

    act(() => { result.current.vaciar(); void result.current.cargar(); });
    expect(result.current).toMatchObject({ lista: [], sinLeer: true, aviso: null });
    await contesta(2, fallo);
    expect(result.current).toMatchObject({ lista: [], sinLeer: true, aviso: ERROR });
  });

  describe('si se le pide insistir', () => {
    const REINTENTO_MS = 30_000;
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });
    const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

    /** Ya pedida una vez, y falló. */
    async function conError(insistir = true) {
      const leer = vi.fn<() => Promise<Resultado<string[]>>>(async () => fallo);
      const hook = renderHook((p: { insistir: boolean }) => useLista(leer, 'No contestó.', p), { initialProps: { insistir } });
      await act(() => hook.result.current.cargar());
      return { leer, ...hook };
    }

    it('la vuelve a pedir sola hasta poder leerla, y ahí termina', async () => {
      const { leer, result } = await conError();
      await pasar(REINTENTO_MS);
      await pasar(REINTENTO_MS);
      expect(leer).toHaveBeenCalledTimes(3);
      expect(result.current.aviso).toBe(ERROR);

      leer.mockImplementation(async () => ({ ok: true, data: ['a'] }));
      await pasar(REINTENTO_MS);
      expect(result.current).toMatchObject({ lista: ['a'], aviso: null });
      await pasar(REINTENTO_MS * 3);
      expect(leer).toHaveBeenCalledTimes(4);
    });

    it.each([
      { cual: 'la que salió sola', aMano: false },
      { cual: 'la que se pidió a mano', aMano: true },
    ])('mientras $cual no contesta, no sale otra', async ({ aMano }) => {
      const { leer, result } = await conError();
      leer.mockImplementation(() => new Promise(() => undefined));
      await pasar(20_000);
      if (aMano) act(() => { void result.current.cargar(); });
      await pasar(REINTENTO_MS * 5);
      expect(leer).toHaveBeenCalledTimes(2);
    });

    it('si se la pide a mano, la espera empieza de nuevo', async () => {
      const { leer, result } = await conError();
      await pasar(20_000);
      await act(() => result.current.cargar());
      await pasar(REINTENTO_MS - 1);
      expect(leer).toHaveBeenCalledTimes(2);
      await pasar(1);
      expect(leer).toHaveBeenCalledTimes(3);
    });

    it.each([
      { cuando: 'enseguida si pasó un rato', sin: REINTENTO_MS * 4, espera: 1 },
      { cuando: 'cuando se cumple la espera si el error es de recién', sin: 10_000, espera: 20_000 },
    ])('deja de pedirla cuando no hay que insistir, y al volver la pide $cuando', async ({ sin, espera }) => {
      const { leer, rerender } = await conError();
      rerender({ insistir: false });
      await pasar(sin);
      rerender({ insistir: true });
      await pasar(espera - 1);
      expect(leer).toHaveBeenCalledTimes(espera === 1 ? 2 : 1);
      await pasar(1);
      expect(leer).toHaveBeenCalledTimes(2);
    });

    it('al irse de la pantalla deja de pedirla', async () => {
      const { leer, unmount } = await conError();
      unmount();
      await pasar(REINTENTO_MS * 3);
      expect(leer).toHaveBeenCalledTimes(1);
    });
  });

  it('si no se lo piden, no insiste', async () => {
    vi.useFakeTimers();
    const leer = vi.fn(async () => fallo);
    const { result } = renderHook(() => useLista(leer, 'No contestó.'));
    await act(() => result.current.cargar());
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(leer).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
