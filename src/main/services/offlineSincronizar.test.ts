import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { VentaInput, VentaPendiente, VentaFallida } from '../../shared/types/ventas';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Lo que se cobra sin conexión se envía después, a veces en otro turno y a veces
// en otro día. En ese camino la venta perdía la hora del cobro, el cliente al
// que se le había fiado y la referencia con la que ya se la había intentado
// registrar. El resultado era plata reclamada al turno equivocado, deudas que
// no quedaban en ningún lado y ventas repetidas.
//
// Acá se mira lo que sale hacia la base. Lo que la base hace con eso lo prueba
// `supabase/tests/venta_offline.sql`.

const datos: Record<string, unknown> = {};

vi.mock('electron-store', () => ({
  default: class StoreFalso {
    get(clave: string): unknown { return datos[clave]; }
    set(clave: string, valor: unknown): void { datos[clave] = valor; }
    delete(clave: string): void { delete datos[clave]; }
  },
}));

// Ninguna de estas pruebas sale a la red ni necesita a Electron.
vi.mock('./supabaseClient', () => ({ obtenerClienteSupabase: vi.fn() }));
vi.mock('./configService', () => ({ obtenerConexion: () => ({ url: '' }) }));

const { guardarVentaOffline, getVentasPendientes, getVentasFallidas, sincronizarVentasPendientes } =
  await import('./offlineService');

const contado: VentaInput = {
  cabecera: {
    total_pagado: 25000,
    monto_recibido: 25000,
    tipo_pago: 'efectivo',
    pagos: [{ medio_pago: 'efectivo', monto: 25000 }],
    id_usuario: 7,
  },
  lineas: [{ codigo_barras: '7790001', cantidad: 1, precio_unitario: 25000 }],
};

const fiada: VentaInput = {
  ...contado,
  cabecera: {
    ...contado.cabecera,
    tipo_pago: 'credito',
    pagos: [{ medio_pago: 'credito', monto: 25000 }],
    id_cliente: 42,
  },
};

/** Una venta que quedó en el disco de la caja antes de este cambio. */
function encoladaPorLaVersionAnterior(payload: VentaInput, idTemp: string): VentaPendiente {
  return { idTemp, payload, fecha: '2026-11-03T14:20:00.000Z', intentos: 0 };
}

/** La base con la migración aplicada: avisa si cargó la deuda. */
const registrar = vi.fn(async (input: VentaInput): Promise<unknown> => {
  const { tipo_pago, id_cliente, total_pagado } = input.cabecera;
  return {
    venta: { id_venta: 1 },
    lineas: [],
    fiado: tipo_pago === 'credito' && id_cliente ? { id_cliente, monto: total_pagado } : null,
  };
});

const enviada = (n = 0) => registrar.mock.calls[n][0].cabecera;

beforeEach(() => {
  datos.ventasPendientes = [] as VentaPendiente[];
  datos.ventasFallidas = [] as VentaFallida[];
  registrar.mockClear();
});

describe('la fecha del cobro', () => {
  it('viaja con la venta', async () => {
    const pendiente = guardarVentaOffline(contado);
    await sincronizarVentasPendientes(registrar);
    expect(enviada().fecha_hora).toBe(pendiente.fecha);
  });

  // La cola siempre guardó la fecha; lo que faltaba era mandarla. Por eso
  // también se recupera en las ventas que ya estaban esperando.
  it('se recupera en las que encoló la versión anterior', async () => {
    datos.ventasPendientes = [encoladaPorLaVersionAnterior(contado, 'vieja-1')];
    await sincronizarVentasPendientes(registrar);
    expect(enviada().fecha_hora).toBe('2026-11-03T14:20:00.000Z');
  });
});

describe('el cliente de la fiada', () => {
  it('viaja con la venta, y la venta sale de la cola', async () => {
    guardarVentaOffline(fiada);
    expect(await sincronizarVentasPendientes(registrar)).toEqual({ sincronizadas: 1, fallaron: 0 });
    expect(enviada().id_cliente).toBe(42);
    expect(getVentasPendientes()).toHaveLength(0);
    expect(getVentasFallidas()).toHaveLength(0);
  });

  // Mandarla sería registrar una venta a crédito que no le debe nadie.
  it('si la versión anterior no lo guardó, la venta no se manda: se carga a mano', async () => {
    const sinCliente = { ...fiada, cabecera: { ...fiada.cabecera, id_cliente: undefined } };
    datos.ventasPendientes = [
      encoladaPorLaVersionAnterior(sinCliente, 'fiada-vieja'),
      encoladaPorLaVersionAnterior(contado, 'contado-vieja'),
    ];

    expect(await sincronizarVentasPendientes(registrar)).toEqual({ sincronizadas: 1, fallaron: 1 });

    // La de atrás entra igual, y la apartada conserva todo para poder cargarla.
    expect(registrar).toHaveBeenCalledTimes(1);
    expect(enviada().tipo_pago).toBe('efectivo');
    expect(getVentasPendientes()).toHaveLength(0);
    expect(getVentasFallidas()).toHaveLength(1);
    expect(getVentasFallidas()[0]).toMatchObject({
      idTemp: 'fiada-vieja', fecha: '2026-11-03T14:20:00.000Z', payload: sinCliente,
    });
    expect(getVentasFallidas()[0].ultimoError).toMatch(/fiada sin cliente/i);
  });

  // Una caja nueva contra una base sin la migración: la venta entra y la deuda
  // no. Reintentar no la carga, así que se avisa en vez de darla por buena.
  it('si la base no cargó la deuda, queda a la vista', async () => {
    guardarVentaOffline(fiada);
    registrar.mockResolvedValueOnce({ venta: { id_venta: 9 }, lineas: [] });

    expect(await sincronizarVentasPendientes(registrar)).toEqual({ sincronizadas: 0, fallaron: 1 });
    expect(getVentasPendientes()).toHaveLength(0);
    expect(getVentasFallidas()[0].ultimoError).toMatch(/falta la deuda/i);
  });
});

// La lista se carga a mano: una venta repetida ahí se cobra dos veces.
it('dos envíos superpuestos no apartan la misma venta dos veces', async () => {
  const sinCliente = { ...fiada, cabecera: { ...fiada.cabecera, id_cliente: undefined } };
  datos.ventasPendientes = [
    encoladaPorLaVersionAnterior(contado, 'contado-vieja'),
    encoladaPorLaVersionAnterior(sinCliente, 'fiada-vieja'),
  ];
  await Promise.all([sincronizarVentasPendientes(registrar), sincronizarVentasPendientes(registrar)]);
  expect(getVentasFallidas().map((v) => v.idTemp)).toEqual(['fiada-vieja']);
});

// A quién se le suma la venta lo decide la base, que solo le cree a la caja si la
// venta viene de la cola: para eso tienen que viajar los dos datos juntos.
describe('el vendedor', () => {
  it('viaja el que la cobró, con la fecha que la marca como venta de la cola', async () => {
    guardarVentaOffline(contado);
    await sincronizarVentasPendientes(registrar);
    expect(enviada()).toMatchObject({ id_usuario: 7, fecha_hora: expect.any(String) });
  });

  it('una encolada sin vendedor se manda igual', async () => {
    const sinVendedor = { ...contado, cabecera: { ...contado.cabecera, id_usuario: undefined } };
    datos.ventasPendientes = [encoladaPorLaVersionAnterior(sinVendedor, 'sin-vendedor')];
    expect(await sincronizarVentasPendientes(registrar)).toEqual({ sincronizadas: 1, fallaron: 0 });
    expect(enviada().id_usuario).toBeUndefined();
  });
});

describe('la referencia', () => {
  // Si la base confirmó la venta y lo que se perdió fue la respuesta, la
  // referencia repetida es lo único que le permite reconocerla.
  it('la del primer intento en línea se conserva al encolar', async () => {
    const intentada = { ...contado, cabecera: { ...contado.cabecera, referencia_externa: 'intento-1' } };
    expect(guardarVentaOffline(intentada).idTemp).toBe('intento-1');
    await sincronizarVentasPendientes(registrar);
    expect(enviada().referencia_externa).toBe('intento-1');
  });

  it('una venta encolada sin referencia usa su identificador de la cola', async () => {
    datos.ventasPendientes = [encoladaPorLaVersionAnterior(contado, 'vieja-2')];
    await sincronizarVentasPendientes(registrar);
    expect(enviada().referencia_externa).toBe('vieja-2');
  });
});
