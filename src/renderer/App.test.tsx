/**
 * @vitest-environment jsdom
 *
 * El envío de la cola offline desde la pantalla principal.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * La caja sincronizaba solo cuando cambiaba la cantidad de ventas pendientes.
 * Si se cortaba internet, se cobraba una venta y la red volvía, esa cantidad
 * seguía siendo la misma: la venta quedaba en la cola hasta reabrir la
 * aplicación o encolar otra, mientras la pantalla prometía que se iba a
 * sincronizar sola.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act } from '@testing-library/react';
import App from './App';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

let hayRed: boolean;
let pendientes: number;
const sincronizar = vi.fn();

/** Cada cuánto consulta el estado la aplicación. */
const CONSULTA_MS = 30_000;

const avanzar = (ms: number) =>
  act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__APP_VERSION__', 'prueba');
  hayRed = true;
  pendientes = 0;
  sincronizar.mockReset();
  sincronizar.mockImplementation(() => {
    pendientes = 0;
    return ok({ sincronizadas: 1, fallaron: 0 });
  });
  const api = {
    offline: {
      estado: () => ok({ conectado: hayRed, pendientes, fallidas: 0 }),
      verificarConexion: () => ok(hayRed),
      sincronizar,
    },
    stock: { critico: () => ok([]) },
    actualizar: { check: () => ok(null) },
    config: {
      estadoConexion: () => ok({ configurada: true }),
      obtenerComercio: () => ok({ nombre: 'Prueba', ruc: '80012345-1' }),
    },
  };
  // @ts-expect-error el stub cubre solo lo que se usa antes de iniciar sesión
  window.api = api;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('App — la cola offline', () => {
  it('se envía al abrir si hay red', async () => {
    pendientes = 2;
    render(<App />);
    await avanzar(0);
    expect(sincronizar).toHaveBeenCalledTimes(1);
  });

  it('se envía cuando vuelve la red, sin reabrir la aplicación', async () => {
    hayRed = false;
    pendientes = 1;
    render(<App />);
    await avanzar(CONSULTA_MS * 3);
    expect(sincronizar).not.toHaveBeenCalled();

    hayRed = true;
    await avanzar(CONSULTA_MS);
    expect(sincronizar).toHaveBeenCalledTimes(1);
  });

  // Un envío puede fallar sin que cambien ni la conexión ni la cantidad: falta la
  // sesión, la base está arrancando, la red se cortó un instante. La cola quedaba
  // esperando a que se cobrara otra venta sin internet o se reabriera la caja.
  it('con la red estable reintenta en cada consulta, mientras quede alguna', async () => {
    const ningunaSale = () => ok({ sincronizadas: 0, fallaron: 0 });
    sincronizar.mockImplementationOnce(ningunaSale).mockImplementationOnce(ningunaSale);
    pendientes = 1;
    render(<App />);
    const envios: number[] = [];
    for (const ms of [0, CONSULTA_MS, CONSULTA_MS, CONSULTA_MS, CONSULTA_MS]) {
      await avanzar(ms);
      envios.push(sincronizar.mock.calls.length);
    }
    expect(envios).toEqual([1, 2, 3, 3, 3]);
  });

  // Con la base lenta un envío puede tardar más que la consulta.
  it('no suma otro envío mientras hay uno sin terminar', async () => {
    let terminar = () => {};
    sincronizar.mockImplementationOnce(() => new Promise((listo) => {
      terminar = () => listo({ ok: true, data: { sincronizadas: 0, fallaron: 0 } });
    }));
    pendientes = 1;
    render(<App />);
    for (const ms of [0, CONSULTA_MS, CONSULTA_MS, CONSULTA_MS]) await avanzar(ms);
    expect(sincronizar).toHaveBeenCalledTimes(1);

    terminar();
    await avanzar(CONSULTA_MS);
    expect(sincronizar).toHaveBeenCalledTimes(2);
  });

  it('sin nada pendiente, que vuelva la red no dispara ningún envío', async () => {
    hayRed = false;
    render(<App />);
    await avanzar(CONSULTA_MS);
    hayRed = true;
    await avanzar(CONSULTA_MS * 2);
    expect(sincronizar).not.toHaveBeenCalled();
  });
});
