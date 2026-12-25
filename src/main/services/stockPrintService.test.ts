import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Si no se podía leer la base, el servicio se guardaba el error y devolvía la
// lista vacía. Con quedarse sin internet, «Lista de compras» le decía «No hay
// productos con stock bajo.» a quien estaba por salir a comprar.

type Fila = { codigo_barras: string; nombre: string; stock: number; activo: boolean };

let productos: Fila[] = [];
let falla: { message: string } | null = null;

/** Lo que usa este servicio de PostgREST: los filtros y el orden. */
function consultar(tabla: string) {
  if (tabla !== 'productos') throw new Error(`La lista de compras no tiene que leer la tabla ${tabla}`);
  let filas = [...productos];
  const q = {
    select: () => q,
    eq: (_columna: 'activo', valor: boolean) => { filas = filas.filter((f) => f.activo === valor); return q; },
    lt: (_columna: 'stock', valor: number) => { filas = filas.filter((f) => f.stock < valor); return q; },
    order: () => {
      filas.sort((a, b) => a.nombre.localeCompare(b.nombre));
      return Promise.resolve(falla ? { data: null, error: falla } : { data: filas, error: null });
    },
  };
  return q;
}

vi.mock('electron', () => ({ BrowserWindow: {} }));
vi.mock('./baseService', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));
vi.mock('./logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { obtenerListaCompras } = await import('./stockPrintService');

const producto = (codigo_barras: string, nombre: string, stock: number, activo = true): Fila =>
  ({ codigo_barras, nombre, stock, activo });

beforeEach(() => {
  falla = null;
  productos = [
    producto('7790001', 'Yerba Kurupí 1kg', 2),
    producto('7790002', 'Aceite de girasol 900ml', 0),
    producto('7790003', 'Arroz 1kg', 5),
    producto('7790004', 'Gaseosa que ya no se vende', 0, false),
  ];
});

describe('obtenerListaCompras', () => {
  it('si no se puede leer la base, da el error y no una lista vacía', async () => {
    falla = { message: 'TypeError: fetch failed' };
    await expect(obtenerListaCompras(5)).rejects.toThrow('Error al generar la lista de compras: TypeError: fetch failed');
  });

  it('trae los activos que están por debajo del mínimo, y cuánto pedir de cada uno', async () => {
    expect(await obtenerListaCompras(5)).toEqual({
      productos: [
        { codigo_barras: '7790002', nombre: 'Aceite de girasol 900ml', stock: 0, stock_minimo: 5, cantidad_necesaria: 5 },
        { codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', stock: 2, stock_minimo: 5, cantidad_necesaria: 3 },
      ],
      total: 2,
    });
  });

  it('si de verdad no falta nada, vuelve vacía', async () => {
    productos = [producto('7790003', 'Arroz 1kg', 5)];
    expect(await obtenerListaCompras(5)).toEqual({ productos: [], total: 0 });
  });
});
