import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VentaInput } from '../../shared/types/ventas';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Con el router prendido pero sin internet, la venta sale y no contesta nadie.
// Antes de guardarla para después, la caja esperaba 16 segundos con el cliente
// enfrente; y si la conexión llegaba a abrirse, hasta cinco minutos.

/** En cuántos segundos contesta la base, y qué. `null`: no contesta nunca. */
let tarda: number | null = 0;
let respuesta: { data: unknown; error: unknown };
let corte: AbortSignal | undefined;

// Ignora el corte, que es lo que hace la librería cuando la sesión venció: antes
// de mandar nada la renueva, y ahí no lo mira.
const rpc = vi.fn((_funcion: string, _argumentos: unknown) => {
  const pedido = new Promise((contestar) => {
    if (tarda !== null) setTimeout(() => contestar(respuesta), tarda * 1000);
  });
  return Object.assign(pedido, { abortSignal: (señal: AbortSignal) => { corte = señal; return pedido; } });
});

vi.mock('electron', () => ({ safeStorage: {} }));
vi.mock('./configService', () => ({ obtenerConexion: () => ({ url: 'https://base.de.prueba' }) }));
vi.mock('./supabaseClient', () => ({ obtenerClienteSupabase: () => ({ rpc }) }));
vi.mock('electron-store', () => ({ default: class StoreFalso { get(): unknown[] { return []; } set(): void {} } }));

const { registrarVenta } = await import('./ventaService');
const { conLimite, conRespaldo, verificarConexion } = await import('./offlineService');
const { normalizarError } = await import('../ipc/errores');

const venta: VentaInput = {
  cabecera: {
    total_pagado: 25000, monto_recibido: 25000, tipo_pago: 'efectivo',
    pagos: [{ medio_pago: 'efectivo', monto: 25000 }], referencia_externa: 'ref-1',
  },
  lineas: [{ codigo_barras: '7790001', cantidad: 1, precio_unitario: 25000 }],
};

const cobrar = () => conLimite((corte) => registrarVenta(venta, corte));

/** Cómo terminó `pedido` al cabo de esos segundos, tal como lo recibe la pantalla. */
async function alosSegundos(segundos: number, pedido: Promise<unknown>): Promise<unknown> {
  let termino: unknown = 'sigue esperando';
  pedido.then((data) => { termino = { ok: true, data }; }, (err) => { termino = normalizarError(err); });
  await vi.advanceTimersByTimeAsync(segundos * 1000);
  return termino;
}

beforeEach(async () => {
  tarda = 0;
  respuesta = { data: { venta: { id_venta: 7 } }, error: null };
  corte = undefined;
  vi.stubGlobal('fetch', () => Promise.resolve({ status: 401 }));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await verificarConexion();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('registrar una venta con el cliente enfrente', () => {
  it('si nadie contesta espera diez segundos, corta el pedido y lo dice', async () => {
    tarda = null;
    const pedido = cobrar();
    expect(await alosSegundos(9.9, pedido)).toBe('sigue esperando');
    expect(await alosSegundos(0.1, pedido)).toMatchObject({ ok: false, codigo: 'SIN_RESPUESTA' });
    expect(corte?.aborted).toBe(true);
  });

  it('si ya se sabía que no hay conexión, espera tres', async () => {
    tarda = null;
    await alosSegundos(10, cobrar());
    expect(await alosSegundos(3, cobrar())).toMatchObject({ codigo: 'SIN_RESPUESTA' });
  });

  it('y lo que se escanea después tampoco espera de más', async () => {
    tarda = null;
    await alosSegundos(10, cobrar());
    const lectura = conRespaldo(() => new Promise(() => undefined), () => 'el producto guardado');
    expect(await alosSegundos(1, lectura)).toEqual({ ok: true, data: 'el producto guardado' });
  });

  // Con cada cobro salen también las lecturas que revisan los precios.
  it('que una lectura se quede sin respuesta no la corta', async () => {
    tarda = 9;
    const pedido = cobrar();
    conRespaldo(() => new Promise(() => undefined), () => null).catch(() => undefined);
    expect(await alosSegundos(9, pedido)).toEqual({ ok: true, data: respuesta.data });
  });

  it('una base lenta que llega a contestar la registra como siempre', async () => {
    tarda = 9;
    expect(await alosSegundos(9, cobrar())).toEqual({ ok: true, data: respuesta.data });
    await vi.advanceTimersByTimeAsync(5000);
    expect(corte?.aborted).toBe(false);
  });

  it('si la base la rechaza, dice por qué', async () => {
    respuesta = { data: null, error: { code: 'P0004', message: 'Stock insuficiente' } };
    expect(await alosSegundos(0, cobrar())).toMatchObject({ ok: false, codigo: 'P0004' });
  });
});

it('las de la cola van sin límite: ahí no espera nadie', async () => {
  tarda = 60;
  expect(await alosSegundos(60, registrarVenta(venta))).toEqual({ ok: true, data: respuesta.data });
});
