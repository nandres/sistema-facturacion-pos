import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Informes y el panel daban números equivocados sin avisar:
//
//  * sumaban hasta 1.000 filas, que es donde corta la API de Supabase;
//  * contaban las ventas anuladas;
//  * el período iba en hora universal: el día empezaba y terminaba a las 21:00
//    de Paraguay, y en Informes el último día quedaba afuera.
//
// La base de mentira de abajo hace las dos cosas que lo causaban: corta en
// `TOPE_API` filas, y toma una fecha sin zona como hora universal, que es lo
// que hace Postgres en Supabase.

type Fila = Record<string, unknown>;

let TOPE_API = 1000;
let tablas: Record<string, Fila[]> = {};
let consultas: string[] = [];
let falla: { tabla: string; enConsulta: number } | null = null;

function instante(texto: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(texto)) return Date.parse(`${texto}T00:00:00Z`);
  return Date.parse(/(Z|[+-]\d{2}:?\d{2})$/.test(texto) ? texto : `${texto}Z`);
}

/** Lo que usa el servicio de PostgREST, con `ventas!inner` y `productos!inner`. */
function consultar(tabla: string) {
  const uno = (t: string, clave: string, f: Fila) => (tablas[t] ?? []).find((x) => x[clave] === f[clave]);
  let filas: Fila[] = (tablas[tabla] ?? []).map((f) =>
    tabla === 'ventas' ? f : { ...f, ventas: uno('ventas', 'id_venta', f), productos: uno('productos', 'codigo_barras', f) });
  let limite = Infinity;
  const leer = (f: Fila, c: string) => c.split('.').reduce<unknown>((o, k) => (o as Fila)?.[k], f);
  const valor = (c: string, v: unknown) => (c.endsWith('fecha_hora') ? instante(String(v)) : (v as number));
  const filtrar = (ok: (f: Fila) => boolean) => { filas = filas.filter(ok); return q; };
  const comparar = (c: string, v: unknown, ok: (a: number, b: number) => boolean) =>
    filtrar((f) => ok(valor(c, leer(f, c)), valor(c, v)));
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => filtrar((f) => leer(f, c) === v),
    gt: (c: string, v: unknown) => comparar(c, v, (a, b) => a > b),
    gte: (c: string, v: unknown) => comparar(c, v, (a, b) => a >= b),
    lt: (c: string, v: unknown) => comparar(c, v, (a, b) => a < b),
    lte: (c: string, v: unknown) => comparar(c, v, (a, b) => a <= b),
    order: (c: string, o?: { ascending?: boolean }) => {
      const signo = o?.ascending === false ? -1 : 1;
      filas = [...filas].sort((a, b) => signo * (valor(c, leer(a, c)) - valor(c, leer(b, c))));
      return q;
    },
    limit: (n: number) => { limite = n; return q; },
    then: (bien: (r: unknown) => unknown, mal?: (e: unknown) => unknown) => {
      consultas.push(tabla);
      const n = consultas.filter((t) => t === tabla).length;
      const r = falla?.tabla === tabla && falla.enConsulta === n
        ? { data: null, error: { message: 'se cortó la conexión' } }
        : { data: filas.slice(0, Math.min(limite, TOPE_API)), error: null };
      return Promise.resolve(r).then(bien, mal);
    },
  };
  return q;
}

vi.mock('./baseService', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));

const {
  obtenerGanancias, obtenerGananciaTotal, obtenerGananciaTotalNeta,
  obtenerReporteEnvases, obtenerTopProductos, obtenerVentasPorHora,
} = await import('./informeService');

/** Cada venta: una yerba a 1.500 que costó 1.000 (gana 500) y un envase de 200. */
function cargar(ventas: Fila[]) {
  tablas = {
    ventas: ventas.map((v, i) => ({ id_venta: i + 1, total_pagado: 1500, estado: 'activa', id_usuario: 1, ...v })),
    detalle_ventas: ventas.map((_, i) => ({
      id_detalle: i + 1, id_venta: i + 1, codigo_barras: 'Y', cantidad: 1, precio_unitario: 1500,
    })),
    detalle_envases_venta: ventas.map((_, i) => ({
      id_detalle: i + 1, id_venta: i + 1, id_envase: 1, cantidad: 1, precio_unitario: 200,
    })),
    productos: [{ codigo_barras: 'Y', nombre: 'Yerba', precio_costo: 1000 }],
  };
}

const MEDIODIA = '2026-12-10T15:00:00Z'; // 12:00 en Paraguay

/** Los números de las dos pantallas para un período, en una sola lectura. */
async function numeros(desde?: string, hasta?: string, idUsuario?: number) {
  const horas = await obtenerVentasPorHora(desde, hasta, idUsuario);
  return {
    lineas: (await obtenerGanancias(desde, hasta, idUsuario)).length,
    ganancia: await obtenerGananciaTotal(desde, hasta, idUsuario),
    gananciaPanel: await obtenerGananciaTotalNeta(desde, hasta, idUsuario),
    envases: (await obtenerReporteEnvases(desde, hasta, idUsuario))[0]?.cantidad_total ?? 0,
    masVendido: (await obtenerTopProductos(desde, hasta, idUsuario))[0]?.cantidad_total ?? 0,
    ventas: horas.reduce((s, h) => s + h.cantidad, 0),
    monto: horas.reduce((s, h) => s + h.monto, 0),
  };
}

const deVentas = (n: number) => ({
  lineas: n, ganancia: n * 500, gananciaPanel: n * 500, envases: n, masVendido: n, ventas: n, monto: n * 1500,
});

beforeEach(() => {
  TOPE_API = 1000;
  tablas = {};
  consultas = [];
  falla = null;
});

describe('los informes leen todo el período', () => {
  it('no se quedan en 1.000 filas', async () => {
    cargar(Array.from({ length: 1500 }, () => ({ fecha_hora: MEDIODIA })));
    expect(await numeros('2026-12-01', '2026-12-31')).toEqual(deVentas(1500));
  });

  it('no dependen de que el tope del proyecto sea 1.000', async () => {
    cargar(Array.from({ length: 250 }, () => ({ fecha_hora: MEDIODIA })));
    TOPE_API = 100;
    expect(await numeros()).toEqual(deVentas(250));
  });

  it('si se corta a la mitad fallan, en vez de dar una suma incompleta', async () => {
    cargar(Array.from({ length: 1500 }, () => ({ fecha_hora: MEDIODIA })));
    falla = { tabla: 'detalle_ventas', enConsulta: 2 };
    await expect(obtenerGananciaTotal()).rejects.toThrow('se cortó la conexión');
    consultas = [];
    falla = { tabla: 'ventas', enConsulta: 2 };
    await expect(obtenerVentasPorHora()).rejects.toThrow('se cortó la conexión');
    consultas = [];
    falla = { tabla: 'detalle_envases_venta', enConsulta: 2 };
    await expect(obtenerReporteEnvases()).rejects.toThrow('se cortó la conexión');
  });
});

describe('qué ventas cuentan', () => {
  it('las anuladas no, igual que en el cierre de caja', async () => {
    cargar([{ fecha_hora: MEDIODIA }, { fecha_hora: MEDIODIA, estado: 'anulada' }]);
    expect(await numeros()).toEqual(deVentas(1));
  });

  it('las de otro usuario tampoco', async () => {
    cargar([{ fecha_hora: MEDIODIA }, { fecha_hora: MEDIODIA, id_usuario: 2 }]);
    expect(await numeros(undefined, undefined, 1)).toEqual(deVentas(1));
  });
});

describe('el período son días enteros de Paraguay', () => {
  // El 23 va de las 03:00Z del 23 a las 03:00Z del 24.
  it('incluye el último día, desde la medianoche hasta la medianoche', async () => {
    cargar([
      { fecha_hora: '2026-12-23T02:59:59.999Z' }, // 23:59 del 22
      { fecha_hora: '2026-12-23T03:00:00Z' },     // 00:00 del 23
      { fecha_hora: '2026-12-23T15:00:00Z' },     // mediodía
      { fecha_hora: '2026-12-24T01:00:00Z' },     // 22:00 del 23
      { fecha_hora: '2026-12-24T02:59:59.999Z' }, // 23:59 del 23
      { fecha_hora: '2026-12-24T03:00:00Z' },     // 00:00 del 24
    ]);
    expect(await numeros('2026-12-23', '2026-12-23')).toEqual(deVentas(4));
  });

  it('sin fechas trae todo, y con una sola corta de ese lado', async () => {
    cargar([{ fecha_hora: '2026-12-22T15:00:00Z' }, { fecha_hora: '2026-12-23T15:00:00Z' }, { fecha_hora: '2026-12-24T15:00:00Z' }]);
    expect((await numeros()).lineas).toBe(3);
    expect((await numeros('2026-12-23')).lineas).toBe(2);
    expect((await numeros(undefined, '2026-12-22')).lineas).toBe(1);
    // El campo de fecha vacío llega como texto vacío.
    expect((await numeros('', '')).lineas).toBe(3);
  });

  it('las ventas por hora caen en la hora de la caja', async () => {
    cargar([{ fecha_hora: '2026-12-24T01:30:00Z' }]);
    expect((await obtenerVentasPorHora('2026-12-23', '2026-12-23'))[22]).toEqual({ hora: 22, cantidad: 1, monto: 1500 });
  });
});

describe('obtenerGanancias', () => {
  it('va de la venta más nueva a la más vieja, con las líneas en su orden', async () => {
    cargar([{ fecha_hora: MEDIODIA }, { fecha_hora: MEDIODIA }]);
    tablas.detalle_ventas = [
      { id_detalle: 1, id_venta: 1, codigo_barras: 'Y', cantidad: 1, precio_unitario: 1500 },
      { id_detalle: 2, id_venta: 2, codigo_barras: 'Y', cantidad: 2, precio_unitario: 1500 },
      { id_detalle: 3, id_venta: 2, codigo_barras: 'Y', cantidad: 3, precio_unitario: 900 },
    ];
    expect(await obtenerGanancias()).toEqual([
      { id_venta: 2, fecha_hora: MEDIODIA, codigo_barras: 'Y', nombre: 'Yerba', cantidad: 2, precio_venta: 1500, precio_costo: 1000, ganancia: 500 },
      { id_venta: 2, fecha_hora: MEDIODIA, codigo_barras: 'Y', nombre: 'Yerba', cantidad: 3, precio_venta: 900, precio_costo: 1000, ganancia: -100 },
      { id_venta: 1, fecha_hora: MEDIODIA, codigo_barras: 'Y', nombre: 'Yerba', cantidad: 1, precio_venta: 1500, precio_costo: 1000, ganancia: 500 },
    ]);
    expect(await obtenerGananciaTotal()).toBe(500 + 1000 - 300);
  });
});
