import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';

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
// Y sin conexión, «Rubros» no usaba ese catálogo: dejaba a la vista los
// productos del rubro anterior, y al volver a entrar a la caja no abría.
//
// La base de mentira de abajo corta en `TOPE_API` filas, que es lo que lo causaba.

type Fila = Record<string, unknown>;

let TOPE_API = 1000;
let productos: Fila[] = [];
let rubros: Fila[] = [];
let consultas = 0;
let fallarEnConsulta = 0;
/** Sin internet, o falla enseguida, o hay red y no contesta nadie. */
let conexion: 'bien' | 'cortada' | 'colgada' = 'bien';

/** Lo que usan estos servicios de PostgREST. Sin `order`, las filas vienen en cualquier orden. */
function consultar(tabla: string) {
  let filas = [...(tabla === 'categorias' ? rubros : productos)].reverse();
  let limite = Infinity;
  let insiste = true;
  let corte: AbortSignal | undefined;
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
    retry: (si: boolean) => { insiste = si; return q; },
    abortSignal: (señal: AbortSignal) => { corte = señal; return q; },
    then: (bien: (r: unknown) => unknown, mal?: (e: unknown) => unknown) => {
      consultas += 1;
      const falla = { data: null, error: { message: 'se cortó la conexión' } };
      if (conexion === 'colgada') {
        return new Promise((cortar) => corte?.addEventListener('abort', () => cortar(falla))).then(bien, mal);
      }
      // La librería repite sola las lecturas que fallan: tres veces más, en siete segundos.
      if (conexion === 'cortada' && insiste) consultas += 3;
      const r = conexion === 'cortada' || consultas === fallarEnConsulta
        ? falla
        : { data: filas.slice(0, Math.min(limite, TOPE_API)), error: null };
      return Promise.resolve(r).then(bien, mal);
    },
  };
  return q;
}

const guardado: Record<string, unknown> = {};
let discoLleno = false;

vi.mock('electron', () => ({ safeStorage: {} }));
vi.mock('./configService', () => ({ obtenerConexion: () => ({ url: 'https://base.de.prueba' }) }));
vi.mock('./supabaseClient', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));
vi.mock('electron-store', () => ({
  default: class StoreFalso {
    constructor(opciones: { defaults?: Record<string, unknown> }) {
      Object.assign(guardado, { ...opciones.defaults, ...guardado });
    }
    get(clave: string): unknown { return guardado[clave]; }
    set(clave: string, valor: unknown): void {
      if (discoLleno) throw new Error('ENOSPC: no space left on device');
      guardado[clave] = valor;
    }
  },
}));
vi.stubGlobal('fetch', () => (conexion === 'bien'
  ? Promise.resolve({ status: 401 })
  : Promise.reject(new TypeError('fetch failed'))));
afterAll(() => { vi.unstubAllGlobals(); });

const { cacheProductos, getProductoCache, buscarProductosCache, verificarConexion } = await import('./offlineService');
const { listarProductosPorCategoria } = await import('./productoService');
const { listarCategorias } = await import('./categoriaService');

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

beforeEach(async () => {
  TOPE_API = 1000;
  productos = [];
  rubros = [];
  consultas = 0;
  fallarEnConsulta = 0;
  conexion = 'bien';
  discoLleno = false;
  guardado.productos = [];
  guardado.categorias = [];
  guardado.ultimaActualizacion = null;
  vi.restoreAllMocks();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await verificarConexion();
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

describe('«Rubros» sin conexión', () => {
  const lacteos = { id_categoria: LACTEOS, nombre: 'Lácteos', color: '#888888' };
  const fiambres = { id_categoria: FIAMBRES, nombre: 'Fiambres', color: '#888888' };

  it('muestra los productos del catálogo guardado: todos, y en el mismo orden', async () => {
    cargar(1300, LACTEOS);
    cargar(1200, FIAMBRES);
    await cacheProductos(true);
    const conBase = await listarProductosPorCategoria(LACTEOS);

    conexion = 'cortada';
    expect(await listarProductosPorCategoria(LACTEOS)).toEqual(conBase);
  });

  it('si se corta a la mitad también, y no la parte que llegó a leer', async () => {
    cargar(1500);
    await cacheProductos(true);
    fallarEnConsulta = consultas + 2;
    expect(await listarProductosPorCategoria(FIAMBRES)).toHaveLength(1500);
  });

  it('muestra los rubros de la última vez', async () => {
    rubros = [lacteos, fiambres];
    expect(await listarCategorias()).toEqual([fiambres, lacteos]);

    conexion = 'cortada';
    expect(await listarCategorias()).toEqual([fiambres, lacteos]);
  });

  it('no insiste: cada intento hace esperar al cajero', async () => {
    rubros = [fiambres];
    cargar(30);
    await listarCategorias();
    await cacheProductos(true);

    conexion = 'cortada';
    consultas = 0;
    await listarCategorias();
    await listarProductosPorCategoria(FIAMBRES);
    expect(consultas).toBe(2);
  });

  it('si hay red y nadie contesta, no se queda esperando', async () => {
    rubros = [fiambres];
    cargar(30);
    await listarCategorias();
    await cacheProductos(true);

    conexion = 'colgada';
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const corte = new AbortController();
      setTimeout(() => corte.abort(), 0);
      return corte.signal;
    });
    expect(await listarCategorias()).toEqual([fiambres]);
    expect(await listarProductosPorCategoria(FIAMBRES)).toHaveLength(30);
  });

  it('si la caja ya sabía que no hay conexión, espera menos', async () => {
    const limite = vi.spyOn(AbortSignal, 'timeout');
    await listarProductosPorCategoria(FIAMBRES);

    conexion = 'cortada';
    await verificarConexion();
    // Pregunta igual: puede haber vuelto desde la última revisión.
    conexion = 'bien';
    cargar(30);
    expect(await listarProductosPorCategoria(FIAMBRES)).toHaveLength(30);

    const [[conectada], [cortada]] = limite.mock.calls;
    expect(cortada).toBeLessThan(conectada);
  });

  it('sin nada guardado falla, en vez de decir que no hay', async () => {
    conexion = 'cortada';
    await verificarConexion();
    await expect(listarCategorias()).rejects.toThrow('se cortó la conexión');
    await expect(listarProductosPorCategoria(FIAMBRES)).rejects.toThrow('se cortó la conexión');
  });

  it('que no se puedan guardar los rubros no impide verlos', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    rubros = [fiambres];
    discoLleno = true;
    expect(await listarCategorias()).toEqual([fiambres]);
  });
});
