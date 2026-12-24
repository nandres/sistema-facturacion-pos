import { obtenerClienteSupabase } from './baseService';
import type { Venta } from '../../shared/types/ventas';

export interface VentaResumen {
  id_venta: number;
  fecha_hora: string;
  total_pagado: number;
  monto_recibido: number;
  vuelto: number;
  tipo_pago: string;
  estado: string;
}

export interface VentaDetalleLinea {
  id_detalle: number;
  codigo_barras: string;
  nombre: string;
  cantidad: number;
  precio_unitario: number;
}

export interface VentaDetalle {
  venta: VentaResumen;
  lineas: VentaDetalleLinea[];
}

const TABLA_VENTAS = 'ventas';

// La API de Supabase entrega hasta 1.000 filas por consulta, se pida lo que se
// pida, y no avisa que cortó.
export const FILAS_POR_CONSULTA = 1000;
// Los ids viajan en la dirección de la consulta, que tiene un largo máximo.
const IDS_POR_CONSULTA = 200;

type Respuesta = { data: unknown; error: { message: string } | null };

/**
 * Lee todas las filas de una consulta, de a tandas y por clave creciente.
 *
 * Avanza desde la última clave leída y no por posición: si mientras tanto entra
 * una venta, las posiciones se corren y una fila saldría repetida. Termina con
 * una tanda vacía, no con una incompleta, porque el tope de filas se configura
 * en cada proyecto y puede ser menor que el pedido.
 *
 * Si la clave es un texto, como el código de barras, `desde` va vacío: ''.
 */
export async function leerTodas<F, C extends number | string = number>(
  que: string,
  claveDe: (fila: F) => C,
  pedir: (despuesDe: C) => PromiseLike<Respuesta>,
  desde: C = 0 as C,
): Promise<F[]> {
  const filas: F[] = [];
  let ultima = desde;
  for (;;) {
    const { data, error } = await pedir(ultima);
    if (error) throw new Error(`Error al leer ${que}: ${error.message}`);
    const tanda = (data ?? []) as F[];
    if (tanda.length === 0) return filas;
    for (const fila of tanda) filas.push(fila);
    ultima = claveDe(tanda[tanda.length - 1]);
  }
}

function enTandas<T>(lista: T[], largo: number): T[][] {
  const tandas: T[][] = [];
  for (let i = 0; i < lista.length; i += largo) tandas.push(lista.slice(i, i + largo));
  return tandas;
}

export async function listarVentas(desde?: string, hasta?: string, idUsuario?: number, limite = 500): Promise<VentaResumen[]> {
  const supabase = obtenerClienteSupabase();
  let query = supabase
    .from(TABLA_VENTAS)
    .select('id_venta, fecha_hora, total_pagado, monto_recibido, vuelto, tipo_pago, estado')
    .order('fecha_hora', { ascending: false })
    .limit(limite);

  if (desde) query = query.gte('fecha_hora', desde);
  if (hasta) query = query.lte('fecha_hora', hasta);
  if (idUsuario) query = query.eq('id_usuario', idUsuario);

  const { data, error } = await query;
  if (error) throw new Error(`Error al listar ventas: ${error.message}`);

  return (data ?? []) as VentaResumen[];
}

/** Como `listarVentas`, pero sin tope: para exportar, no para una pantalla. */
export async function listarTodasLasVentas(desde?: string, hasta?: string, idUsuario?: number): Promise<VentaResumen[]> {
  const supabase = obtenerClienteSupabase();
  const ventas = await leerTodas<VentaResumen>('las ventas', (v) => v.id_venta, (despuesDe) => {
    let query = supabase
      .from(TABLA_VENTAS)
      .select('id_venta, fecha_hora, total_pagado, monto_recibido, vuelto, tipo_pago, estado')
      .gt('id_venta', despuesDe);
    if (desde) query = query.gte('fecha_hora', desde);
    if (hasta) query = query.lte('fecha_hora', hasta);
    if (idUsuario) query = query.eq('id_usuario', idUsuario);
    return query.order('id_venta', { ascending: true }).limit(FILAS_POR_CONSULTA);
  });

  // Por fecha y no por id: una venta sin conexión entra después, con la fecha
  // en que se cobró.
  return ventas.sort((a, b) => Date.parse(b.fecha_hora) - Date.parse(a.fecha_hora) || b.id_venta - a.id_venta);
}

/**
 * Las líneas de muchas ventas, agrupadas por venta. `obtenerDetalleVenta` hace
 * tres consultas por venta: en un historial de miles, el Excel no terminaría.
 */
export async function listarLineasDeVentas(idsVenta: number[]): Promise<Map<number, VentaDetalleLinea[]>> {
  const supabase = obtenerClienteSupabase();
  type Linea = Omit<VentaDetalleLinea, 'nombre'> & { id_venta: number };

  const lineas: Linea[] = [];
  for (const ids of enTandas(idsVenta, IDS_POR_CONSULTA)) {
    const tanda = await leerTodas<Linea>('el detalle de las ventas', (l) => l.id_detalle, (despuesDe) =>
      supabase
        .from('detalle_ventas')
        .select('id_detalle, id_venta, codigo_barras, cantidad, precio_unitario')
        .in('id_venta', ids)
        .gt('id_detalle', despuesDe)
        .order('id_detalle', { ascending: true })
        .limit(FILAS_POR_CONSULTA));
    for (const linea of tanda) lineas.push(linea);
  }

  const nombres = new Map<string, string>();
  for (const codigos of enTandas([...new Set(lineas.map((l) => l.codigo_barras))], IDS_POR_CONSULTA)) {
    const { data, error } = await supabase
      .from('productos')
      .select('codigo_barras, nombre')
      .in('codigo_barras', codigos);
    if (error) throw new Error(`Error al leer los productos: ${error.message}`);
    for (const p of data ?? []) nombres.set(p.codigo_barras, p.nombre);
  }

  const porVenta = new Map<number, VentaDetalleLinea[]>();
  for (const { id_venta, ...linea } of lineas) {
    const deLaVenta = porVenta.get(id_venta) ?? [];
    deLaVenta.push({ ...linea, nombre: nombres.get(linea.codigo_barras) ?? linea.codigo_barras });
    porVenta.set(id_venta, deLaVenta);
  }
  return porVenta;
}

/**
 * Lo que vendió un cajero en el día de hoy, según el reloj de la caja.
 *
 * Cuenta lo mismo que `total_ventas` en el turno: las ventas activas, sin las
 * anuladas y sin restar las devoluciones.
 */
export async function totalVendidoHoy(idUsuario: number, ahora = new Date()): Promise<number> {
  const supabase = obtenerClienteSupabase();
  const inicio = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  const fin = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate() + 1);

  const ventas = await leerTodas<Pick<VentaResumen, 'id_venta' | 'total_pagado'>>('las ventas de hoy', (v) => v.id_venta, (despuesDe) =>
    supabase
      .from(TABLA_VENTAS)
      .select('id_venta, total_pagado')
      .eq('id_usuario', idUsuario)
      .eq('estado', 'activa')
      .gte('fecha_hora', inicio.toISOString())
      .lt('fecha_hora', fin.toISOString())
      .gt('id_venta', despuesDe)
      .order('id_venta', { ascending: true })
      .limit(FILAS_POR_CONSULTA));

  return ventas.reduce((suma, v) => suma + v.total_pagado, 0);
}

export async function obtenerDetalleVenta(idVenta: number): Promise<VentaDetalle | null> {
  const supabase = obtenerClienteSupabase();

  const { data: venta, error: errV } = await supabase
    .from(TABLA_VENTAS)
    .select('id_venta, fecha_hora, total_pagado, monto_recibido, vuelto, tipo_pago, estado')
    .eq('id_venta', idVenta)
    .maybeSingle();

  if (errV) throw new Error(`Error al obtener venta: ${errV.message}`);
  if (!venta) return null;

  const { data: lineas, error: errL } = await supabase
    .from('detalle_ventas')
    .select('id_detalle, codigo_barras, cantidad, precio_unitario')
    .eq('id_venta', idVenta);

  if (errL) throw new Error(`Error al obtener detalle: ${errL.message}`);

  // Obtener nombres de productos
  const codigos = [...new Set((lineas ?? []).map((l) => l.codigo_barras))];
  const { data: productos } = await supabase
    .from('productos')
    .select('codigo_barras, nombre')
    .in('codigo_barras', codigos);

  const mapaNombres: Record<string, string> = {};
  for (const p of productos ?? []) {
    mapaNombres[p.codigo_barras] = p.nombre;
  }

  return {
    venta: venta as VentaResumen,
    lineas: (lineas ?? []).map((l) => ({
      id_detalle: l.id_detalle,
      codigo_barras: l.codigo_barras,
      nombre: mapaNombres[l.codigo_barras] ?? l.codigo_barras,
      cantidad: l.cantidad,
      precio_unitario: l.precio_unitario,
    })),
  };
}

export async function anularVenta(idVenta: number): Promise<Venta> {
  const supabase = obtenerClienteSupabase();
  // `_sesion`: anular es operación de administrador cuando hay token.
  const { data, error } = await supabase.rpc('anular_venta_sesion', { p_id_venta: idVenta });

  if (error) {
    throw new Error(`Error al anular venta: ${error.message}`);
  }

  return data as Venta;
}
