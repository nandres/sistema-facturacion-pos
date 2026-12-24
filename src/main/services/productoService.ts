import { obtenerClienteSupabase } from './baseService';
import { buscarProductosCache, conRespaldo, getProductoCache, getProductosDeCategoriaCache } from './offlineService';
import { FILAS_POR_CONSULTA, leerTodas } from './ventaHistorialService';
import type {
  Producto,
  CrearProductoInput,
  ActualizarProductoInput,
} from '../../shared/types/productos';

export type { Producto, CrearProductoInput, ActualizarProductoInput };

const TABLA = 'productos';

export class ProductoNoEncontradoError extends Error {
  constructor(public readonly codigoBarras: string) {
    super(`Producto no encontrado: ${codigoBarras}`);
    this.name = 'ProductoNoEncontradoError';
  }
}

async function leerProducto(codigoBarras: string, corte: AbortSignal): Promise<Producto | null> {
  const supabase = obtenerClienteSupabase();
  const { data, error } = await supabase
    .from(TABLA)
    .select('*')
    .eq('codigo_barras', codigoBarras)
    .retry(false)
    .abortSignal(corte)
    .maybeSingle();

  if (error) {
    throw new Error(`Error al consultar producto ${codigoBarras}: ${error.message}`);
  }
  return (data as Producto | null) ?? null;
}

/** El producto que se escanea. Sin conexión, el del catálogo guardado. */
export async function obtenerProducto(codigoBarras: string): Promise<Producto | null> {
  return conRespaldo((corte) => leerProducto(codigoBarras, corte), () => getProductoCache(codigoBarras));
}

/**
 * El producto como está ahora en la base, para corregir el precio al cobrar. Sin
 * conexión falla: el catálogo guardado puede ser de antes de que el precio
 * cambiara, y se cobraría el viejo.
 */
export async function releerProducto(codigoBarras: string): Promise<Producto | null> {
  return conRespaldo((corte) => leerProducto(codigoBarras, corte), () => null);
}

// Variante que tira ProductoNoEncontradoError si no existe. Útil en
// contextos donde el caller ya validó upstream y la ausencia es invariant
// violation, no un caso de UX (p. ej., revalidación previa al cobro).
export async function obtenerProductoObligatorio(
  codigoBarras: string,
): Promise<Producto> {
  const producto = await obtenerProducto(codigoBarras);
  if (!producto) {
    throw new ProductoNoEncontradoError(codigoBarras);
  }
  return producto;
}

export async function actualizarCodigoBarras(codigoActual: string, nuevoCodigo: string): Promise<void> {
  const supabase = obtenerClienteSupabase();
  const { error } = await supabase
    .from(TABLA)
    .update({ codigo_barras: nuevoCodigo })
    .eq('codigo_barras', codigoActual);
  if (error) {
    throw new Error(`Error al actualizar código de barras: ${error.message}`);
  }
}

// PostgREST trata la coma, el parentesis y el punto como separadores dentro de
// un filtro `or`. Encerramos el patron entre comillas y escapamos lo que rompa
// la sintaxis, para que un nombre como "Coca 2,25 L" no parta la consulta.
function patronBusqueda(termino: string): string {
  return `"%${termino.replace(/[\\"]/g, '\\$&')}%"`;
}

export async function listarProductos(termino?: string): Promise<Producto[]> {
  const supabase = obtenerClienteSupabase();
  let query = supabase.from(TABLA).select('*').eq('activo', true).order('nombre', { ascending: true });
  if (termino && termino.trim()) {
    const patron = patronBusqueda(termino.trim());
    query = query.or(`nombre.ilike.${patron},codigo_barras.ilike.${patron}`);
  }
  const { data, error } = await query;
  if (error) throw new Error(`Error al listar productos: ${error.message}`);
  return (data ?? []) as Producto[];
}

/**
 * Los productos activos de un rubro. Todos: `listarProductos` corta en 1.000.
 * Sin conexión, los del catálogo guardado.
 */
export async function listarProductosPorCategoria(idCategoria: number): Promise<Producto[]> {
  const productos = await conRespaldo(async (corte) => {
    const supabase = obtenerClienteSupabase();
    return leerTodas<Producto, string>('los productos del rubro', (p) => p.codigo_barras, (despuesDe) =>
      supabase
        .from(TABLA)
        .select('*')
        .eq('activo', true)
        .eq('id_categoria', idCategoria)
        .gt('codigo_barras', despuesDe)
        .order('codigo_barras', { ascending: true })
        .limit(FILAS_POR_CONSULTA)
        .retry(false)
        .abortSignal(corte), '');
  }, () => getProductosDeCategoriaCache(idCategoria));
  return productos.sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

// Busqueda para el desplegable de caja. Va contra la base para que el precio y
// el stock sean los de este momento: el cajero puede agregar la linea desde
// aca, y una lectura vieja se cobra mal. Sin conexion, el catalogo guardado.
export async function buscarProductos(termino: string, limite = 8): Promise<Producto[]> {
  const t = termino.trim();
  if (t === '') return [];
  return conRespaldo(async (corte) => {
    const supabase = obtenerClienteSupabase();
    const patron = patronBusqueda(t);
    const { data, error } = await supabase
      .from(TABLA)
      .select('*')
      .eq('activo', true)
      .or(`nombre.ilike.${patron},codigo_barras.ilike.${patron}`)
      .order('nombre', { ascending: true })
      .limit(limite)
      .retry(false)
      .abortSignal(corte);
    if (error) throw new Error(`Error al buscar productos: ${error.message}`);
    return (data ?? []) as Producto[];
  }, () => buscarProductosCache(t));
}

export async function eliminarProducto(codigoBarras: string): Promise<void> {
  const supabase = obtenerClienteSupabase();
  const { error } = await supabase
    .from(TABLA)
    .update({ activo: false })
    .eq('codigo_barras', codigoBarras);
  if (error) throw new Error(`Error al eliminar producto: ${error.message}`);
}

export async function actualizarProducto(codigoBarras: string, cambios: ActualizarProductoInput): Promise<void> {
  const supabase = obtenerClienteSupabase();
  const { error } = await supabase.from(TABLA).update(cambios).eq('codigo_barras', codigoBarras);
  if (error) throw new Error(`Error al actualizar producto: ${error.message}`);
}

export async function crearProducto(input: CrearProductoInput): Promise<Producto> {
  const supabase = obtenerClienteSupabase();
  const { data, error } = await supabase.from(TABLA).insert(input).select().maybeSingle();
  if (error) throw new Error(`Error al crear producto: ${error.message}`);
  if (!data) throw new Error('No se pudo crear el producto');
  return data as Producto;
}
