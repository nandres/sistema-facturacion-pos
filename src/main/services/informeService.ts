import { obtenerClienteSupabase } from './baseService';
import { FILAS_POR_CONSULTA, leerTodas } from './ventaHistorialService';
import { limitesDelPeriodo } from '../../shared/formato/fecha';

// Los períodos son días 'AAAA-MM-DD' del reloj de la caja, los dos incluidos. Y
// todo cuenta solo las ventas activas, igual que el cierre de caja.

export interface LineaGanancia {
  id_venta: number;
  fecha_hora: string;
  codigo_barras: string;
  nombre: string;
  cantidad: number;
  precio_venta: number;
  precio_costo: number;
  ganancia: number;
}

export interface ResumenEnvase {
  id_envase: number;
  nombre: string;
  cantidad_total: number;
  monto_total: number;
}

interface LineaVendida {
  id_detalle: number;
  id_venta: number;
  codigo_barras: string;
  cantidad: number;
  precio_unitario: number;
  ventas: { fecha_hora: string };
  productos: { nombre: string; precio_costo: number };
}

/** Las líneas de las ventas activas del período, todas. */
function leerLineas(desde?: string, hasta?: string, idUsuario?: number): Promise<LineaVendida[]> {
  const supabase = obtenerClienteSupabase();
  const { inicio, fin } = limitesDelPeriodo(desde, hasta);
  return leerTodas<LineaVendida>('las líneas de venta', (l) => l.id_detalle, (despuesDe) => {
    let query = supabase
      .from('detalle_ventas')
      .select('id_detalle, id_venta, codigo_barras, cantidad, precio_unitario, ventas!inner(fecha_hora), productos!inner(nombre, precio_costo)')
      .eq('ventas.estado', 'activa')
      .gt('id_detalle', despuesDe);
    if (inicio) query = query.gte('ventas.fecha_hora', inicio);
    if (fin) query = query.lt('ventas.fecha_hora', fin);
    if (idUsuario) query = query.eq('ventas.id_usuario', idUsuario);
    return query.order('id_detalle', { ascending: true }).limit(FILAS_POR_CONSULTA);
  });
}

export async function obtenerGanancias(desde?: string, hasta?: string, idUsuario?: number): Promise<LineaGanancia[]> {
  const lineas = await leerLineas(desde, hasta, idUsuario);
  return lineas
    .sort((a, b) => b.id_venta - a.id_venta || a.id_detalle - b.id_detalle)
    .map((l) => ({
      id_venta: l.id_venta,
      fecha_hora: l.ventas.fecha_hora,
      codigo_barras: l.codigo_barras,
      nombre: l.productos.nombre,
      cantidad: l.cantidad,
      precio_venta: l.precio_unitario,
      precio_costo: l.productos.precio_costo,
      ganancia: l.precio_unitario - l.productos.precio_costo,
    }));
}

export async function obtenerGananciaTotal(desde?: string, hasta?: string, idUsuario?: number): Promise<number> {
  const lineas = await obtenerGanancias(desde, hasta, idUsuario);
  return lineas.reduce((acc, l) => acc + l.ganancia * l.cantidad, 0);
}

export async function obtenerReporteEnvases(desde?: string, hasta?: string, idUsuario?: number): Promise<ResumenEnvase[]> {
  const supabase = obtenerClienteSupabase();
  const { inicio, fin } = limitesDelPeriodo(desde, hasta);
  type Fila = { id_detalle: number; id_envase: number; cantidad: number; precio_unitario: number };
  const filas = await leerTodas<Fila>('los envases', (f) => f.id_detalle, (despuesDe) => {
    let query = supabase
      .from('detalle_envases_venta')
      .select('id_detalle, id_envase, cantidad, precio_unitario, ventas!inner(fecha_hora)')
      .eq('ventas.estado', 'activa')
      .gt('id_detalle', despuesDe);
    if (inicio) query = query.gte('ventas.fecha_hora', inicio);
    if (fin) query = query.lt('ventas.fecha_hora', fin);
    if (idUsuario) query = query.eq('ventas.id_usuario', idUsuario);
    return query.order('id_detalle', { ascending: true }).limit(FILAS_POR_CONSULTA);
  });

  const agrupado: Record<number, { nombre: string; cant: number; monto: number }> = {};
  for (const r of filas) {
    if (!agrupado[r.id_envase]) {
      agrupado[r.id_envase] = { nombre: `Envase #${r.id_envase}`, cant: 0, monto: 0 };
    }
    agrupado[r.id_envase].cant += r.cantidad;
    agrupado[r.id_envase].monto += r.cantidad * r.precio_unitario;
  }

  return Object.entries(agrupado).map(([id, v]) => ({
    id_envase: Number(id),
    nombre: v.nombre,
    cantidad_total: v.cant,
    monto_total: v.monto,
  }));
}

interface VentaDelPeriodo {
  id_venta: number;
  fecha_hora: string;
  total_pagado: number;
}

export function listarVentasPorPeriodo(desde?: string, hasta?: string, idUsuario?: number): Promise<VentaDelPeriodo[]> {
  const supabase = obtenerClienteSupabase();
  const { inicio, fin } = limitesDelPeriodo(desde, hasta);
  return leerTodas<VentaDelPeriodo>('las ventas', (v) => v.id_venta, (despuesDe) => {
    let query = supabase
      .from('ventas')
      .select('id_venta, fecha_hora, total_pagado')
      .eq('estado', 'activa')
      .gt('id_venta', despuesDe);
    if (inicio) query = query.gte('fecha_hora', inicio);
    if (fin) query = query.lt('fecha_hora', fin);
    if (idUsuario) query = query.eq('id_usuario', idUsuario);
    return query.order('id_venta', { ascending: true }).limit(FILAS_POR_CONSULTA);
  });
}

export interface TopProducto {
  codigo_barras: string;
  nombre: string;
  cantidad_total: number;
  monto_total: number;
}

export async function obtenerTopProductos(desde?: string, hasta?: string, idUsuario?: number, limite = 5): Promise<TopProducto[]> {
  const agrupado: Record<string, { nombre: string; cant: number; monto: number }> = {};
  for (const l of await leerLineas(desde, hasta, idUsuario)) {
    const cod = l.codigo_barras;
    if (!agrupado[cod]) agrupado[cod] = { nombre: l.productos.nombre, cant: 0, monto: 0 };
    agrupado[cod].cant += Number(l.cantidad);
    agrupado[cod].monto += Number(l.cantidad) * Number(l.precio_unitario);
  }

  return Object.entries(agrupado)
    .map(([codigo_barras, v]) => ({ codigo_barras, nombre: v.nombre, cantidad_total: v.cant, monto_total: v.monto }))
    .sort((a, b) => b.cantidad_total - a.cantidad_total)
    .slice(0, limite);
}

export interface VentaPorHora {
  hora: number;
  cantidad: number;
  monto: number;
}

export async function obtenerVentasPorHora(desde?: string, hasta?: string, idUsuario?: number): Promise<VentaPorHora[]> {
  const ventas = await listarVentasPorPeriodo(desde, hasta, idUsuario);
  const agrupado: Record<number, { cantidad: number; monto: number }> = {};
  for (const v of ventas) {
    const hora = new Date(v.fecha_hora).getHours();
    if (!agrupado[hora]) agrupado[hora] = { cantidad: 0, monto: 0 };
    agrupado[hora].cantidad += 1;
    agrupado[hora].monto += Number(v.total_pagado);
  }
  return Array.from({ length: 24 }, (_, i) => ({
    hora: i,
    cantidad: agrupado[i]?.cantidad ?? 0,
    monto: agrupado[i]?.monto ?? 0,
  }));
}

export async function obtenerGananciaTotalNeta(desde?: string, hasta?: string, idUsuario?: number): Promise<number> {
  const lineas = await obtenerGanancias(desde, hasta, idUsuario);
  return lineas.reduce((acc, l) => acc + l.ganancia * l.cantidad, 0);
}
