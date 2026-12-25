import Store from 'electron-store';
import { obtenerClienteSupabase } from './supabaseClient';
import { obtenerConexion } from './configService';
import { FILAS_POR_CONSULTA, leerTodas } from './ventaHistorialService';
import { VentaError } from './ventaService';
import { SIN_RESPUESTA } from '../../shared/types/api';
import type { Categoria, Producto } from '../../shared/types/productos';
import type { VentaInput, VentaConLineas, VentaPendiente, VentaFallida } from '../../shared/types/ventas';

// Los dos tipos viven en shared porque el renderer también los consume: la
// pantalla de ventas fallidas los muestra. Estaban declarados acá y otra vez
// en shared, y dos copias de la misma forma terminan divergiendo.
export type { VentaPendiente, VentaFallida };

interface CacheData {
  productos: Producto[];
  categorias: Categoria[];
  ultimaActualizacion: string | null;
  ventasPendientes: VentaPendiente[];
  /**
   * Las que agotaron los reintentos. NO se borran: son ventas que el comercio
   * ya cobró y cuya mercadería ya salió del local. Quedan acá para poder
   * cargarlas a mano.
   */
  ventasFallidas: VentaFallida[];
  carrito_recuperacion?: Record<string, unknown>;
}

const store = new Store<CacheData>({
  name: 'offline-cache',
  defaults: {
    productos: [],
    categorias: [],
    ultimaActualizacion: null,
    ventasPendientes: [],
    ventasFallidas: [],
  },
});

const TIMEOUT_CONEXION = 5000;
const TIMEOUT_SIN_CONEXION = 1000;
// Una venta espera más que una lectura: si se corta de más, el cliente se va sin
// ticket.
const TIMEOUT_VENTA = 10000;
const TIMEOUT_VENTA_SIN_CONEXION = 3000;
const MAX_INTENTOS = 5;

// Con estos códigos la base rechaza la venta misma: lo dice la función (P0), un dato
// que no va (22) o una regla de la tabla (23). Con cualquier otro el problema no es ella.
const RECHAZO_DE_LA_VENTA = /^(P0|22|23)/;

// Cada cuanto se refresca el catalogo local. El cache es el respaldo para
// trabajar sin conexion: si nunca se refresca, la caja termina operando con
// precios y stock del dia que se instalo el sistema.
const TTL_CACHE_MS = 10 * 60 * 1000;

// Lo último que se supo: por la revisión que la app hace cada 30 segundos, o
// porque una consulta se quedó sin respuesta.
let hayConexion = true;

// Las consultas que están esperando respuesta.
const esperando = new Set<AbortController>();

// Si a una se le pasó el tiempo, a las que salieron después tampoco les van a
// contestar. Se cortan juntas: así lo escaneado entra en el orden en que se
// escaneó.
function nadieContesta(): void {
  hayConexion = false;
  esperando.forEach((corte) => corte.abort());
}

export async function verificarConexion(): Promise<boolean> {
  hayConexion = await contestaLaBase();
  return hayConexion;
}

/**
 * Lo que conteste `pedir`, hasta que se dispare el corte.
 *
 * `pedir` lo recibe para soltar el pedido, pero no se depende de eso: con la
 * sesión vencida, la librería la renueva antes de mandarlo y ahí no lo mira.
 */
function hastaElCorte<T>(corte: AbortController, pedir: (corte: AbortSignal) => Promise<T>): Promise<T> {
  const cortado = new Promise<never>((_listo, fallar) => {
    corte.signal.addEventListener('abort', () => fallar(new Error('La base de datos no contesta.')));
  });
  return Promise.race([pedir(corte.signal), cortado]);
}

/**
 * Lee de la base y, si no contesta, usa lo guardado. Si no hay nada guardado,
 * el error sale igual: «no se pudo leer» no es lo mismo que «no hay».
 *
 * Tiene un límite: con la red en pie pero sin internet, una consulta puede no
 * contestar nunca. Si ya se sabía que no hay conexión, es más corto.
 */
export async function conRespaldo<T>(leer: (corte: AbortSignal) => Promise<T>, guardado: () => T | null): Promise<T> {
  const corte = new AbortController();
  const reloj = setTimeout(nadieContesta, hayConexion ? TIMEOUT_CONEXION : TIMEOUT_SIN_CONEXION);
  esperando.add(corte);
  try {
    return await hastaElCorte(corte, leer);
  } catch (err) {
    const copia = guardado();
    if (copia === null) throw err;
    console.warn('[offlineService.conRespaldo] sin base, respondo con lo guardado', err);
    return copia;
  } finally {
    clearTimeout(reloj);
    esperando.delete(corte);
  }
}

/**
 * Registra una venta sin esperar para siempre: si nadie contesta a tiempo, falla
 * con `SIN_RESPUESTA`. Puede haber entrado igual; volver a mandarla no la repite
 * porque lleva la referencia con la que la base la reconoce.
 *
 * No se corta junto con las lecturas de `esperando`: que una se quede sin
 * respuesta no alcanza para dejar al cliente sin ticket.
 */
export async function conLimite<T>(registrar: (corte: AbortSignal) => Promise<T>): Promise<T> {
  const corte = new AbortController();
  const reloj = setTimeout(() => {
    corte.abort();
    nadieContesta();
  }, hayConexion ? TIMEOUT_VENTA : TIMEOUT_VENTA_SIN_CONEXION);
  try {
    return await hastaElCorte(corte, registrar);
  } catch (err) {
    if (!corte.signal.aborted) throw err;
    throw new VentaError(SIN_RESPUESTA, 'La base de datos no contesta.', 'Se cumplió el límite de espera.');
  } finally {
    clearTimeout(reloj);
  }
}

// La direccion sale de donde la saca `supabaseClient`: la conexion guardada en
// esta instalacion. Leerla del entorno solo andaba en desarrollo --el instalador
// no lleva `.env` desde la 1.1.0-- y en una caja real contestaba siempre que no.
//
// Va adentro del `try` porque leer la configuracion toca el disco. Si lanzara,
// `VentaPOS` no encolaria la venta: solo encola ante un `false`.
async function contestaLaBase(): Promise<boolean> {
  try {
    const { url } = obtenerConexion();
    if (!url) return false;
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), TIMEOUT_CONEXION);
    const res = await fetch(`${url}/rest/v1/`, {
      method: 'HEAD',
      signal: controller.signal,
    });
    clearTimeout(id);
    // Un 5xx significa que Supabase esta caido: hay red, pero no hay servicio,
    // y la venta tiene que irse a la cola offline igual. 401/404 en cambio son
    // respuestas validas del endpoint (no mandamos apikey en el HEAD).
    return res.status < 500;
  } catch {
    return false;
  }
}

export function cacheVencido(): boolean {
  if (store.get('productos').length === 0) return true;
  const ultima = store.get('ultimaActualizacion');
  if (!ultima) return true;
  const edad = Date.now() - new Date(ultima).getTime();
  return !Number.isFinite(edad) || edad > TTL_CACHE_MS;
}

export async function cacheProductos(force = false): Promise<void> {
  if (!force && !cacheVencido()) return;
  try {
    const supabase = obtenerClienteSupabase();
    // Solo productos activos: los dados de baja no deben aparecer en caja. Pero
    // todos: sin conexion, el que no este aca no se puede vender.
    const productos = await leerTodas<Producto, string>('los productos', (p) => p.codigo_barras, (despuesDe) =>
      supabase
        .from('productos')
        .select('*')
        .eq('activo', true)
        .gt('codigo_barras', despuesDe)
        .order('codigo_barras', { ascending: true })
        .limit(FILAS_POR_CONSULTA), '');
    store.set('productos', productos);
    store.set('ultimaActualizacion', new Date().toISOString());
  } catch (err) {
    console.error('[offlineService.cacheProductos]', err);
  }
}

export function getProductoCache(codigoBarras: string): Producto | null {
  return store.get('productos').find((p) => p.codigo_barras === codigoBarras) ?? null;
}

/** Los de un rubro, o `null` si todavía no se guardó ningún catálogo. */
export function getProductosDeCategoriaCache(idCategoria: number): Producto[] | null {
  const productos = store.get('productos');
  return productos.length > 0 ? productos.filter((p) => p.id_categoria === idCategoria) : null;
}

/** Es una copia para después: si no se puede escribir, se trabaja igual. */
export function guardarCategoriasCache(categorias: Categoria[]): void {
  try {
    store.set('categorias', categorias);
  } catch (err) {
    console.error('[offlineService.guardarCategoriasCache]', err);
  }
}

export function getCategoriasCache(): Categoria[] | null {
  const categorias = store.get('categorias');
  return categorias.length > 0 ? categorias : null;
}

// Busqueda dentro del cache local. Es el respaldo cuando no hay conexion; la
// busqueda normal de caja va contra la base (productoService.buscarProductos).
export function buscarProductosCache(query: string): Producto[] {
  const q = query.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return store.get('productos')
    .filter((p) => {
      const nombre = p.nombre.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      return nombre.includes(q) || p.codigo_barras.includes(q);
    })
    .slice(0, 5);
}

export function guardarVentaOffline(input: VentaInput): VentaPendiente {
  // La referencia es la del intento en línea que falló. Poner una nueva acá
  // dejaba afuera justo a ese intento: si la base lo había confirmado y lo que
  // se perdió fue la respuesta, la venta de la cola entraba como otra.
  const idTemp = input.cabecera.referencia_externa || crypto.randomUUID();
  const pendiente: VentaPendiente = {
    idTemp,
    payload: {
      ...input,
      // Queda estampada al encolar, no al sincronizar: así viaja igual en el
      // primer intento y en el quinto. Es lo que impide que una respuesta
      // perdida --la transacción se confirmó, la respuesta no volvió-- termine
      // registrando la venta dos veces.
      // Ver 20260901000001_venta_idempotente.sql.
      cabecera: { ...input.cabecera, referencia_externa: idTemp },
    },
    fecha: new Date().toISOString(),
    intentos: 0,
  };
  // Lista nueva en vez de empujar sobre la que devuelve el store, como ya
  // hacen `olvidarVentaFallida` y `eliminarVentaPendiente`. Si el `set` falla
  // --disco lleno, permisos, el antivirus con el archivo tomado-- la cola tiene
  // que quedar exactamente como estaba: una venta a medias, viva en memoria y
  // ausente del disco, es peor que no haberla encolado, porque el llamador se
  // entera del error mientras el estado dice otra cosa.
  store.set('ventasPendientes', [...store.get('ventasPendientes'), pendiente]);
  return pendiente;
}

export function getVentasPendientes(): VentaPendiente[] {
  return store.get('ventasPendientes');
}

export function hayVentasPendientes(): boolean {
  return store.get('ventasPendientes').length > 0;
}

/** Las que agotaron reintentos y hay que cargar a mano. */
export function getVentasFallidas(): VentaFallida[] {
  return store.get('ventasFallidas');
}

/** Para descartarlas una vez cargadas a mano. */
export function olvidarVentaFallida(idTemp: string): void {
  store.set('ventasFallidas', store.get('ventasFallidas').filter((v) => v.idTemp !== idTemp));
}

export async function eliminarVentaPendiente(idTemp: string): Promise<void> {
  const pendientes = store.get('ventasPendientes').filter((v) => v.idTemp !== idTemp);
  store.set('ventasPendientes', pendientes);
}

/**
 * Lo que se manda a la base: la venta más la hora en que se cobró.
 *
 * Se arma al enviar y no al encolar para que también valga para las ventas que
 * ya estaban en la cola: `fecha` e `idTemp` se guardaron siempre, lo que
 * faltaba era mandarlos.
 */
function payloadParaEnviar({ payload, fecha, idTemp }: VentaPendiente): VentaInput {
  return {
    ...payload,
    cabecera: {
      ...payload.cabecera,
      fecha_hora: fecha,
      referencia_externa: payload.cabecera.referencia_externa || idTemp,
    },
  };
}

/** Saca la venta de la cola y la deja en la lista de carga manual, con el motivo. */
async function apartarVenta(pendiente: VentaPendiente, motivo: string): Promise<void> {
  const fallida: VentaFallida = {
    ...pendiente,
    ultimoError: motivo,
    descartadaEn: new Date().toISOString(),
  };
  // Dos envíos pueden superponerse y llegar los dos hasta acá con la misma
  // venta. Repetida en la lista, alguien la cargaría a mano dos veces.
  const otras = store.get('ventasFallidas').filter((v) => v.idTemp !== pendiente.idTemp);
  store.set('ventasFallidas', [...otras, fallida]);
  await eliminarVentaPendiente(pendiente.idTemp);
}

export async function sincronizarVentasPendientes(registrarVentaFn: (input: VentaInput) => Promise<unknown>): Promise<{ sincronizadas: number; fallaron: number }> {
  const pendientes = store.get('ventasPendientes');
  let sincronizadas = 0;
  let fallaron = 0;

  for (const pendiente of pendientes) {
    const { tipo_pago, id_cliente } = pendiente.payload.cabecera;

    // Las fiadas que encoló la 1.1.0 no dicen a quién se le fió. Mandarlas
    // sería registrar un crédito que no le debe nadie, así que no se intenta.
    if (tipo_pago === 'credito' && !id_cliente) {
      await apartarVenta(
        pendiente,
        'Fiada sin cliente: volvé a cargarla eligiendo al cliente. ' +
        'La versión anterior de la caja no guardaba a quién se le fió.',
      );
      fallaron++;
      continue;
    }

    try {
      const registrada = await registrarVentaFn(payloadParaEnviar(pendiente)) as Partial<VentaConLineas> | undefined;

      // La base no tiene la migración 20261222000001: la venta entró y la deuda
      // no. Reintentar no la carga, porque la venta ya existe.
      if (tipo_pago === 'credito' && !registrada?.fiado) {
        await apartarVenta(
          pendiente,
          `Falta la deuda: la venta ${registrada?.venta?.id_venta ?? ''} ya está registrada. ` +
          'No la cobres de nuevo: anotala a mano en Cuenta corriente.',
        );
        fallaron++;
        continue;
      }

      await eliminarVentaPendiente(pendiente.idTemp);
      sincronizadas++;
    } catch (err) {
      // Si se cortó la red, la venta no tiene nada malo: se corta la pasada sin
      // gastarle un intento, y la cola sigue cuando vuelva. Los intentos son
      // para lo que la base rechaza; una conexión que va y viene los agotaría
      // y mandaría ventas buenas a la lista de carga manual. Reintentarla es
      // seguro: lleva la referencia que impide registrarla dos veces.
      if (!(await verificarConexion())) {
        console.error('[offlineService] se cortó la conexión; la cola queda para cuando vuelva', err);
        break;
      }

      // Tampoco tiene nada malo si falta la sesión, la base está arrancando o la red
      // falló un instante y ya volvió. Queda para el envío siguiente.
      if (err instanceof VentaError && !RECHAZO_DE_LA_VENTA.test(err.codigo)) {
        console.error(`[offlineService] la venta ${pendiente.idTemp} queda para el envío siguiente`, err);
        continue;
      }

      pendiente.intentos++;
      console.error(`[offlineService] venta ${pendiente.idTemp} falló (intento ${pendiente.intentos})`, err);
      const todas = store.get('ventasPendientes');
      const idx = todas.findIndex((v) => v.idTemp === pendiente.idTemp);
      if (idx >= 0) {
        todas[idx].intentos = pendiente.intentos;
        store.set('ventasPendientes', todas);
      }
      if (pendiente.intentos >= MAX_INTENTOS) {
        // Sale de la cola, pero NO se borra: se archiva con el motivo.
        //
        // Antes se eliminaba y se perdía para siempre. Es una venta que el
        // comercio ya cobró y cuya mercadería ya salió del local; que el
        // sistema la descarte en silencio porque la base no contestó cinco
        // veces es la peor forma de resolverlo. Muchos de estos fallos son
        // permanentes --stock que otra caja ya vendió, un producto dado de
        // baja--, y reintentar no los arregla: hay que mirarlos.
        await apartarVenta(pendiente, err instanceof Error ? err.message : String(err));
        fallaron++;
      }
    }
  }

  return { sincronizadas, fallaron };
}

const CARRITO_KEY = 'carrito_recuperacion';

export function guardarCarritoUI(data: unknown): void {
  store.set(CARRITO_KEY, { ...(data as Record<string, unknown>), timestamp: Date.now() });
}

export function recuperarCarritoUI(): unknown | null {
  const saved = store.get(CARRITO_KEY);
  if (!saved) return null;
  const s = saved as { timestamp?: number };
  if (s.timestamp && Date.now() - s.timestamp > 86400000) {
    store.delete(CARRITO_KEY);
    return null;
  }
  // No se borra al leer: si la app vuelve a cerrarse durante la recuperacion,
  // el carrito tiene que seguir ahi. Se limpia cuando la venta se cobra o se
  // cancela, que es cuando el renderer guarda un carrito vacio.
  return saved;
}
