import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Dos cuentas salían mal sin avisar:
//
//  * «Vendido hoy», en el inicio, daba siempre 0: pedía las ventas entre
//    '2026-12-23' y '2026-12-23', que para la base son el mismo instante.
//  * El Excel del historial traía las 500 ventas más nuevas y nada decía que
//    faltaban las demás.
//
// Subir el límite no alcanza: la API de Supabase entrega hasta 1.000 filas por
// consulta, se pida lo que se pida. La base de mentira de abajo hace ese mismo
// corte (`TOPE_API`), así que una lectura sin páginas falla acá.

type Fila = Record<string, string | number>;

let TOPE_API = 1000;
let tablas: Record<string, Fila[]> = {};
let consultas: string[] = [];
let falla: { tabla: string; enConsulta: number } | null = null;

/** Lo que usa el servicio de PostgREST: filtros, orden, límite y el tope. */
function consultar(tabla: string) {
  let filas = [...(tablas[tabla] ?? [])];
  let limite = Infinity;
  const valor = (f: Fila, c: string) => (c === 'fecha_hora' ? Date.parse(String(f[c])) : f[c]);
  const contra = (c: string, v: string | number) => (c === 'fecha_hora' ? Date.parse(String(v)) : v);
  const filtrar = (ok: (f: Fila) => boolean) => { filas = filas.filter(ok); return q; };
  const resolver = () => {
    consultas.push(tabla);
    const n = consultas.filter((t) => t === tabla).length;
    if (falla?.tabla === tabla && falla.enConsulta === n) return { data: null, error: { message: 'se cortó la conexión' } };
    return { data: filas.slice(0, Math.min(limite, TOPE_API)), error: null };
  };
  const q = {
    select: () => q,
    eq: (c: string, v: string | number) => filtrar((f) => f[c] === v),
    in: (c: string, vs: (string | number)[]) => filtrar((f) => vs.includes(f[c])),
    gt: (c: string, v: string | number) => filtrar((f) => valor(f, c) > contra(c, v)),
    gte: (c: string, v: string | number) => filtrar((f) => valor(f, c) >= contra(c, v)),
    lt: (c: string, v: string | number) => filtrar((f) => valor(f, c) < contra(c, v)),
    lte: (c: string, v: string | number) => filtrar((f) => valor(f, c) <= contra(c, v)),
    order: (c: string, o?: { ascending?: boolean }) => {
      const signo = o?.ascending === false ? -1 : 1;
      filas.sort((a, b) => (valor(a, c) < valor(b, c) ? -signo : valor(a, c) > valor(b, c) ? signo : 0));
      return q;
    },
    limit: (n: number) => { limite = n; return q; },
    maybeSingle: () => { const r = resolver(); return Promise.resolve({ ...r, data: r.data?.[0] ?? null }); },
    then: (bien: (r: unknown) => unknown, mal?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(bien, mal),
  };
  return q;
}

vi.mock('./baseService', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));
vi.mock('./logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { listarVentas, listarTodasLasVentas, totalVendidoHoy } = await import('./ventaHistorialService');
const { construirLibroVentas } = await import('./exportacionService');

const venta = (id: number, fecha: string, extra: Fila = {}): Fila => ({
  id_venta: id, fecha_hora: fecha, total_pagado: 10000, monto_recibido: 10000, vuelto: 0,
  tipo_pago: 'efectivo', estado: 'activa', id_usuario: 1, ...extra,
});

/** `n` ventas, una por minuto, cada una con `lineas` productos. */
function cargar(n: number, lineas: number) {
  const inicio = Date.parse('2026-12-01T12:00:00Z');
  tablas = {
    ventas: Array.from({ length: n }, (_, i) => venta(i + 1, new Date(inicio + i * 60000).toISOString())),
    detalle_ventas: Array.from({ length: n * lineas }, (_, i) => ({
      id_detalle: i + 1, id_venta: Math.floor(i / lineas) + 1, codigo_barras: `P${i % 3}`, cantidad: 2, precio_unitario: 1000,
    })),
    productos: [{ codigo_barras: 'P0', nombre: 'Yerba' }, { codigo_barras: 'P1', nombre: 'Azúcar' }],
  };
}

async function leerLibro(...args: Parameters<typeof construirLibroVentas>) {
  const { buffer, ventas } = await construirLibroVentas(...args);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  return { wb, ventas };
}

beforeEach(() => {
  TOPE_API = 1000;
  tablas = {};
  consultas = [];
  falla = null;
});

describe('totalVendidoHoy', () => {
  // Paraguay está tres horas detrás de la hora universal: el 23 va de las
  // 03:00Z del 23 a las 03:00Z del 24.
  const mediodia = new Date('2026-12-23T15:00:00Z');

  it('suma lo del día y deja afuera ayer y mañana', async () => {
    tablas.ventas = [
      venta(1, '2026-12-23T02:59:59Z', { total_pagado: 1 }),
      venta(2, '2026-12-23T03:00:00Z', { total_pagado: 20 }),
      venta(3, '2026-12-23T14:00:00Z', { total_pagado: 300 }),
      venta(4, '2026-12-24T02:59:59.999Z', { total_pagado: 4000 }),
      venta(5, '2026-12-24T03:00:00Z', { total_pagado: 50000 }),
    ];
    expect(await totalVendidoHoy(1, mediodia)).toBe(4320);
  });

  it('a la noche sigue siendo hoy, aunque en hora universal ya sea mañana', async () => {
    tablas.ventas = [
      venta(1, '2026-12-23T14:00:00Z', { total_pagado: 300 }),
      venta(2, '2026-12-24T01:30:00Z', { total_pagado: 7 }),
    ];
    expect(await totalVendidoHoy(1, new Date('2026-12-24T02:00:00Z'))).toBe(307);
  });

  it('no cuenta las anuladas ni las de otro cajero, igual que el turno', async () => {
    tablas.ventas = [
      venta(1, '2026-12-23T14:00:00Z', { total_pagado: 300 }),
      venta(2, '2026-12-23T14:01:00Z', { total_pagado: 5000, estado: 'anulada' }),
      venta(3, '2026-12-23T14:02:00Z', { total_pagado: 60000, id_usuario: 2 }),
    ];
    expect(await totalVendidoHoy(1, mediodia)).toBe(300);
  });

  it('no se queda corto en un día de más de 1.000 ventas', async () => {
    tablas.ventas = Array.from({ length: 1001 }, (_, i) => venta(i + 1, '2026-12-23T14:00:00Z'));
    expect(await totalVendidoHoy(1, mediodia)).toBe(10010000);
  });

  it('sin ventas da 0, y si la base falla lo dice', async () => {
    tablas.ventas = [];
    expect(await totalVendidoHoy(1, mediodia)).toBe(0);
    consultas = [];
    falla = { tabla: 'ventas', enConsulta: 1 };
    await expect(totalVendidoHoy(1, mediodia)).rejects.toThrow('se cortó la conexión');
  });
});

describe('listarTodasLasVentas', () => {
  it('trae todas, de la más nueva a la más vieja y sin repetir', async () => {
    cargar(2500, 0);
    const todas = await listarTodasLasVentas();
    expect(todas.map((v) => v.id_venta)).toEqual(Array.from({ length: 2500 }, (_, i) => 2500 - i));
  });

  it('ordena por fecha aunque la venta sin conexión haya entrado después', async () => {
    tablas.ventas = [
      venta(1, '2026-12-23T10:00:00Z'), venta(2, '2026-12-23T12:00:00Z'), venta(3, '2026-12-23T11:00:00Z'),
    ];
    expect((await listarTodasLasVentas()).map((v) => v.id_venta)).toEqual([2, 3, 1]);
  });

  it('respeta el período y el cajero', async () => {
    tablas.ventas = [
      venta(1, '2026-12-22T10:00:00Z'), venta(2, '2026-12-23T10:00:00Z'),
      venta(3, '2026-12-23T11:00:00Z', { id_usuario: 2 }), venta(4, '2026-12-25T10:00:00Z'),
    ];
    const r = await listarTodasLasVentas('2026-12-23T00:00:00Z', '2026-12-24T00:00:00Z', 1);
    expect(r.map((v) => v.id_venta)).toEqual([2]);
  });

  it('no depende de que el tope del proyecto sea 1.000', async () => {
    cargar(250, 0);
    TOPE_API = 100;
    expect(await listarTodasLasVentas()).toHaveLength(250);
  });

  it('la lista de la pantalla sigue trayendo 500', async () => {
    cargar(700, 0);
    expect(await listarVentas()).toHaveLength(500);
  });
});

describe('construirLibroVentas', () => {
  it('exporta todas las ventas con todas sus líneas', async () => {
    cargar(1201, 2);
    const { wb, ventas } = await leerLibro();
    expect(ventas).toBe(1201);

    const h1 = wb.getWorksheet('Resumen')!;
    expect(h1.getCell('A3').value).toContain('1201 ventas');
    expect(h1.getCell(7, 1).value).toBe(1201);
    expect(h1.getCell(7 + 1200, 1).value).toBe(1);
    expect(h1.getCell(7 + 1201, 1).value).toBe('TOTALES');

    const h2 = wb.getWorksheet('Detalle')!;
    expect(h2.getCell('A3').value).toBe('2402 líneas · 4804 artículos');
    expect(h2.getCell(7, 1).value).toBe(1201);
    expect(h2.getCell(7 + 2401, 1).value).toBe(1);
    expect(h2.getCell(7 + 2402, 1).value).toBe('TOTALES');

    const h3 = wb.getWorksheet('Resumen Financiero')!;
    expect(h3.getCell('B4').value).toBe(1201);
    expect(h3.getCell('B5').value).toBe(4804);
    expect(h3.getCell('B6').value).toBe(12010000);
  });

  it('cada línea va con su venta, y un producto borrado muestra su código', async () => {
    cargar(2, 3);
    const { wb } = await leerLibro();
    const h2 = wb.getWorksheet('Detalle')!;
    const filas = [7, 8, 9, 10, 11, 12].map((f) => [h2.getCell(f, 1).value, h2.getCell(f, 4).value]);
    expect(filas).toEqual([[2, 'Yerba'], [2, 'Azúcar'], [2, 'P2'], [1, 'Yerba'], [1, 'Azúcar'], [1, 'P2']]);
  });

  it('lista las anuladas, pero no las suma en ningún total', async () => {
    cargar(3, 2);
    Object.assign(tablas.ventas[1], { estado: 'anulada', total_pagado: 500000, monto_recibido: 600000, vuelto: 100000, tipo_pago: 'tarjeta' });
    Object.assign(tablas.ventas[2], { monto_recibido: 12000, vuelto: 2000 });
    const { wb, ventas } = await leerLibro();
    expect(ventas).toBe(3);

    const h1 = wb.getWorksheet('Resumen')!;
    expect(h1.getCell('A3').value).toContain('— 2 ventas y 1 anulada');
    expect([7, 8, 9].map((f) => [h1.getCell(f, 1).value, h1.getCell(f, 7).value])).toEqual([[3, 'activa'], [2, 'anulada'], [1, 'activa']]);
    expect(h1.getCell(10, 1).value).toBe('TOTALES');
    expect(['B', 'C', 'D', 'E'].map((c) => h1.getCell(`${c}10`).formula)).toEqual([
      'COUNTIF(G7:G9,"activa")',
      'SUMIF($G7:$G9,"activa",C7:C9)', 'SUMIF($G7:$G9,"activa",D7:D9)', 'SUMIF($G7:$G9,"activa",E7:E9)',
    ]);

    const h2 = wb.getWorksheet('Detalle')!;
    expect(h2.getCell('A3').value).toBe('4 líneas · 8 artículos');
    expect([7, 8, 9, 10, 11].map((f) => h2.getCell(f, 1).value)).toEqual([3, 3, 1, 1, 'TOTALES']);

    const h3 = wb.getWorksheet('Resumen Financiero')!;
    expect([4, 5, 6, 7, 8].map((f) => h3.getCell(f, 2).value)).toEqual([2, 8, 20000, 22000, 2000]);
    expect([h3.getCell('A11').value, h3.getCell('B11').value]).toEqual(['  efectivo (2)', 20000]);
    expect(h3.getCell('A12').value).toBeNull();
  });

  it('si todas están anuladas, las lista y los totales dan cero', async () => {
    cargar(2, 1);
    for (const v of tablas.ventas) v.estado = 'anulada';
    const { wb, ventas } = await leerLibro();
    expect(ventas).toBe(2);
    expect(wb.getWorksheet('Resumen')!.getCell('A3').value).toContain('— 0 ventas y 2 anuladas');
    expect(wb.getWorksheet('Detalle')).toBeUndefined();
    expect(wb.getWorksheet('Resumen Financiero')!.getCell('B6').value).toBe(0);
  });

  it('no consulta venta por venta', async () => {
    cargar(1201, 2);
    await construirLibroVentas();
    expect(consultas.length).toBeLessThan(40);
  });

  it('si se corta a la mitad falla, en vez de guardar un Excel incompleto', async () => {
    cargar(1201, 2);
    falla = { tabla: 'ventas', enConsulta: 2 };
    await expect(construirLibroVentas()).rejects.toThrow('se cortó la conexión');
    consultas = [];
    falla = { tabla: 'detalle_ventas', enConsulta: 3 };
    await expect(construirLibroVentas()).rejects.toThrow('se cortó la conexión');
  });
});
