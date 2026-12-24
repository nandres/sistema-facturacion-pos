/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import { useUnaALaVez } from './useUnaALaVez';

afterEach(cleanup);

/** Una acción que queda en camino hasta que la prueba la termina. */
function enCamino() {
  let terminar = () => {};
  let fallar = () => {};
  const accion = vi.fn(() => new Promise<void>((resolver, rechazar) => {
    terminar = resolver;
    fallar = () => rechazar(new Error('se cortó'));
  }));
  return { accion, terminar: () => terminar(), fallar: () => fallar() };
}

describe('useUnaALaVez', () => {
  it('con una en camino ignora las demás, y avisa que está ocupado', async () => {
    const { result } = renderHook(() => useUnaALaVez());
    const { accion, terminar } = enCamino();

    act(() => { void result.current.unaALaVez(accion); });
    expect(result.current.enCurso).toBe(true);
    await act(() => result.current.unaALaVez(accion));
    expect(accion).toHaveBeenCalledTimes(1);

    await act(async () => { terminar(); });
    expect(result.current.enCurso).toBe(false);
  });

  it('cuando termina se puede de nuevo', async () => {
    const { result } = renderHook(() => useUnaALaVez());
    const accion = vi.fn(async () => {});
    await act(() => result.current.unaALaVez(accion));
    await act(() => result.current.unaALaVez(accion));
    expect(accion).toHaveBeenCalledTimes(2);
  });

  it('si la acción falla, no queda trabado', async () => {
    const { result } = renderHook(() => useUnaALaVez());
    const { accion, fallar } = enCamino();
    let primera: Promise<void> = Promise.resolve();
    act(() => { primera = result.current.unaALaVez(accion); });
    await act(async () => {
      fallar();
      await expect(primera).rejects.toThrow('se cortó');
    });

    act(() => { void result.current.unaALaVez(accion); });
    expect(accion).toHaveBeenCalledTimes(2);
  });

  // Dentro de un mismo `act` React no dibuja: es el momento entre que la acción
  // terminó y que la pantalla lo muestra, con el formulario todavía lleno.
  it('no se suelta hasta que el resultado está dibujado', async () => {
    const { result } = renderHook(() => useUnaALaVez());
    const accion = vi.fn(async () => {});
    await act(async () => {
      await result.current.unaALaVez(accion);
      await result.current.unaALaVez(accion);
    });
    expect(accion).toHaveBeenCalledTimes(1);

    await act(() => result.current.unaALaVez(accion));
    expect(accion).toHaveBeenCalledTimes(2);
  });
});
