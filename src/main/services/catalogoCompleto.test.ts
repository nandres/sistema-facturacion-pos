import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// La API de Supabase entrega hasta 1.000 filas por consulta y no avisa que
// cortó. Con más productos activos que eso:
//
//  * «Rubros» mostraba solo los primeros 1.000 por orden alfabético, y lo que se
//    vende por peso entraba únicamente por ahí;
//  * el catálogo guardado se quedaba en 1.000: sin conexión, los demás no
//    existían para la caja.
//
// La base de mentira de abajo corta en `TOPE_API` filas, que es lo que lo causaba.

type Fila = Record<string, unknown>;

let TOPE_API = 1000;
let productos: Fila[] = [];
let consultas = 0;
let fallarEnConsulta = 0;

/** Lo que usan estos servicios de PostgREST, sobre la tabla de productos. Sin `order`, vienen en cualquier orden. */
function consultar() {
  let filas = [...productos].reverse();
  let limite = Infinity;
  const filtrar = (ok: (f: Fila) => boolean) => { filas = filas.filter(ok); return q; };
  const q = {
    select: () => q,
    eq: (c: string, v: unknown) => filtrar((f) => f[c] === v),
    gt: (c: string, v: string) => filtrar((f) => String(f[c]) > v),
    order: (c: string) => {
      filas = [...filas].sort((a, b) => (String(a[c]) < String(b[c]) ? -1 : 1));
      return q;
    },
    limit: (n: number) => { limite = n; return q; },
    then: (bien: (r: unknown) => unknown, mal?: (e: unknown) => unknown) => {
      consultas += 1;
      const r = consultas === fallarEnConsulta
        ? { data: null, error: { message: 'se cortó la conexión' } }
        : { data: filas.slice(0, Math.min(limite, TOPE_API)), error: null };
      return Promise.resolve(r).then(bien, mal);
    },
  };
  return q;
}

const guardado: Record<string, unknown> = {};

vi.mock('electron', () => ({ safeStorage: {} }));
vi.mock('./supabaseClient', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));
vi.mock('electron-store', () => ({
  default: class StoreFalso {
    constructor(opciones: { defaults?: Record<string, unknown> }) {
      Object.assign(guardado, { ...opciones.defaults, ...guardado });
    }
    get(clave: string): unknown { return guardado[clave]; }
    set(clave: string, valor: unknown): void { guardado[clave] = valor; }
  },
}));

const { cacheProductos, getProductoCache, buscarProductosCache } = await import('./offlineService');
const { listarProductosPorCategoria } = await import('./productoService');

const FIAMBRES = 5;
const LACTEOS = 6;
const codigo = (i: number) => String(7840000000000 + i);

/** Los nombres van al revés que los códigos: por el orden se nota con cuál se armó la lista. */
function cargar(cuantos: number, id_categoria = FIAMBRES) {
  const desde = productos.length;
  for (let i = 0; i < cuantos; i += 1) {
    productos.push({
      codigo_barras: codigo(desde + i), nombre: `Producto ${String(90000 - i)}`, id_categoria, activo: true,
    });
  }
}

beforeEach(() => {
  TOPE_API = 1000;
  productos = [];
  consultas = 0;
  fallarEnConsulta = 0;
  guardado.productos = [];
  guardado.ultimaActualizacion = null;
  vi.restoreAllMocks();
});

describe('el catálogo para vender sin conexión', () => {
  it('guarda todos los productos activos, no los primeros 1.000', async () => {
    cargar(2345);
    productos.push({ codigo_barras: '999', nombre: 'Dado de baja', id_categoria: FIAMBRES, activo: false });
    await cacheProductos(true);

    expect(guardado.productos).toHaveLength(2345);
    expect(getProductoCache(codigo(2344))).toMatchObject({ nombre: 'Producto 87656' });
    expect(buscarProductosCache('87656')).toHaveLength(1);
    expect(getProductoCache('999')).toBeNull();
  });

  it('no depende de que el tope del proyecto sea 1.000', async () => {
    cargar(250);
    TOPE_API = 100;
    await cacheProductos(true);
    expect(guardado.productos).toHaveLength(250);
  });

  it('si se corta a la mitad se queda con el que tenía, en vez de guardar una parte', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    cargar(1500);
    await cacheProductos(true);
    expect(guardado.productos).toHaveLength(1500);
    const antes = { ...guardado };

    cargar(300);
    fallarEnConsulta = consultas + 2;
    await cacheProductos(true);
    expect(guardado).toEqual(antes);
  });
});

describe('los productos de un rubro', () => {
  it('vienen todos, y solo los activos de ese rubro', async () => {
    cargar(1300, LACTEOS);
    cargar(1200, FIAMBRES);
    productos.push({ codigo_barras: '999', nombre: 'Dado de baja', id_categoria: FIAMBRES, activo: false });

    expect(await listarProductosPorCategoria(LACTEOS)).toHaveLength(1300);
    const fiambres = await listarProductosPorCategoria(FIAMBRES);
    expect(fiambres).toHaveLength(1200);
    expect(fiambres.every((p) => p.id_categoria === FIAMBRES)).toBe(true);
    expect(fiambres.some((p) => p.codigo_barras === '999')).toBe(false);
  });

  it('van por nombre, como se leen en castellano', async () => {
    const nombres = ['Azúcar', 'ácido cítrico', 'Ñoquis', 'nuez', 'Oliva', 'Banana'];
    productos = nombres.map((nombre, i) => ({ codigo_barras: codigo(i), nombre, id_categoria: FIAMBRES, activo: true }));
    expect((await listarProductosPorCategoria(FIAMBRES)).map((p) => p.nombre))
      .toEqual(['ácido cítrico', 'Azúcar', 'Banana', 'nuez', 'Ñoquis', 'Oliva']);
  });

  it('si se corta a la mitad falla, en vez de mostrar una parte', async () => {
    cargar(1500);
    fallarEnConsulta = 2;
    await expect(listarProductosPorCategoria(FIAMBRES)).rejects.toThrow('se cortó la conexión');
  });
});
