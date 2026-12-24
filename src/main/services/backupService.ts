import { app } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import { rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { diaLocal } from '../../shared/formato/fecha';
import { obtenerClienteSupabase } from './baseService';
import { log } from './logger';
import { FILAS_POR_CONSULTA } from './ventaHistorialService';

const BACKUP_DIR = 'SistemaFacturacionBackups';

const comprimir = promisify(gzip);

// En cuántos tramos se lee a la vez una tabla grande. De a uno, con un año de
// ventas, el respaldo del cierre no llegaría a terminar.
const TRAMOS = 6;

// Cuánto espera la app al respaldo para irse. Si la base no contesta, sin este
// tope quedaría corriendo sin ventana.
const TOPE_AL_CERRAR_MS = 15_000;

type Clave = number | string;
type Fila = Record<string, unknown>;

interface Tabla {
  nombre: string;
  /** La clave primaria: por ella se avanza al leer. */
  clave: string;
  columnas?: string;
}

// Todas las de la base. La prueba compara esta lista con las migraciones, para
// que una tabla nueva no se quede afuera del respaldo.
const TABLAS: Tabla[] = [
  { nombre: 'productos', clave: 'codigo_barras' },
  { nombre: 'categorias', clave: 'id_categoria' },
  { nombre: 'envases', clave: 'id_envase' },
  { nombre: 'proveedores', clave: 'id_proveedor' },
  { nombre: 'clientes', clave: 'id_cliente' },
  // Sin la contraseña: el archivo queda en Documentos, y con la sesión de un
  // cajero la base no deja leerla.
  { nombre: 'usuarios', clave: 'id_usuario', columnas: 'id_usuario, nombre_empleado, rol, activo, creado_en' },
  { nombre: 'ventas', clave: 'id_venta' },
  { nombre: 'detalle_ventas', clave: 'id_detalle' },
  { nombre: 'pagos_venta', clave: 'id_pago' },
  { nombre: 'detalle_envases_venta', clave: 'id_detalle' },
  { nombre: 'devoluciones', clave: 'id_devolucion' },
  { nombre: 'detalle_devoluciones', clave: 'id_detalle_devolucion' },
  { nombre: 'arqueos_caja', clave: 'id_arqueo' },
  { nombre: 'movimientos_caja', clave: 'id_movimiento' },
  { nombre: 'compras', clave: 'id_compra' },
  { nombre: 'detalle_compras', clave: 'id_detalle' },
  { nombre: 'cuentas_pagar', clave: 'id_cuenta' },
  { nombre: 'cuentas_recibir', clave: 'id_cuenta' },
  { nombre: 'pagos_cliente', clave: 'id_pago' },
];

function getBackupPath(): string {
  const docs = app.getPath('documents');
  const dir = join(docs, BACKUP_DIR);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Las filas con la clave entre `despuesDe` y `hasta`, de a tandas.
 *
 * Avanza como `leerTodas`, pero la clave puede ser texto y la primera tanda del
 * primer tramo va sin filtro, para no saltear ninguna.
 */
async function leerTramo(
  supabase: SupabaseClient,
  { nombre, clave, columnas = '*' }: Tabla,
  despuesDe?: Clave,
  hasta?: Clave,
): Promise<Fila[]> {
  const filas: Fila[] = [];
  let ultima = despuesDe;
  for (;;) {
    let consulta = supabase.from(nombre).select(columnas);
    if (ultima !== undefined) consulta = consulta.gt(clave, ultima);
    if (hasta !== undefined) consulta = consulta.lte(clave, hasta);
    const { data, error } = await consulta.order(clave, { ascending: true }).limit(FILAS_POR_CONSULTA);
    if (error) throw new Error(`Error al leer ${nombre}: ${error.message}`);
    const tanda = (data ?? []) as unknown as Fila[];
    if (tanda.length === 0) return filas;
    for (const fila of tanda) filas.push(fila);
    ultima = tanda[tanda.length - 1][clave] as Clave;
  }
}

/** Una tabla entera. Falla si vienen menos filas de las que la base dice tener. */
async function leerTabla(supabase: SupabaseClient, tabla: Tabla): Promise<Fila[]> {
  const { nombre, clave } = tabla;
  const { data, count, error } = await supabase
    .from(nombre)
    .select(clave, { count: 'exact' })
    .order(clave, { ascending: false })
    .limit(1);
  if (error) throw new Error(`Error al leer ${nombre}: ${error.message}`);
  if (count === 0) return [];

  const ultima = (data as unknown as Fila[])[0]?.[clave];
  const cuantos = typeof ultima === 'number'
    ? Math.max(1, Math.min(TRAMOS, Math.ceil(ultima / FILAS_POR_CONSULTA)))
    : 1;
  const ancho = Math.ceil(Number(ultima) / cuantos);
  const tramos = await Promise.all(Array.from({ length: cuantos }, (_, i) => leerTramo(
    supabase,
    tabla,
    i === 0 ? undefined : i * ancho,
    // El último no tiene final: lo que se venda mientras tanto también entra.
    i === cuantos - 1 ? undefined : (i + 1) * ancho,
  )));

  const filas = tramos.flat();
  if (filas.length < (count ?? 0)) throw new Error(`${nombre} vino incompleta: ${filas.length} de ${count} filas`);
  return filas;
}

/**
 * Escribe aparte y cambia el nombre al final. Si se corta la luz o se llena el
 * disco por la mitad, el respaldo anterior sigue entero.
 */
async function reemplazar(archivo: string, contenido: Buffer): Promise<void> {
  const temporal = join(getBackupPath(), 'backup_en_curso.tmp');
  try {
    await writeFile(temporal, contenido, { flush: true });
    await rename(temporal, archivo);
  } catch (err) {
    await rm(temporal, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function respaldar(): Promise<string | null> {
  try {
    // Un solo cliente para todo el respaldo: cuando el cajero entra, cambia.
    const supabase = obtenerClienteSupabase();
    const ahora = new Date();
    const archivo = join(getBackupPath(), `backup_${diaLocal(ahora)}.json.gz`);

    const leidas = await Promise.all(TABLAS.map((tabla) => leerTabla(supabase, tabla)));
    const data = {
      fecha: ahora.toISOString(),
      version: app.getVersion(),
      ...Object.fromEntries(TABLAS.map(({ nombre }, i) => [nombre, leidas[i]])),
    };

    // Comprimido: hay uno por día, y con un año de ventas pesaría 38 MB en vez de 4.
    await reemplazar(archivo, await comprimir(JSON.stringify(data)));
    const filas = leidas.reduce((suma, tabla) => suma + tabla.length, 0);
    log.info(`[backup] Backup guardado: ${archivo} (${TABLAS.length} tablas, ${filas} filas)`);
    return archivo;
  } catch (err) {
    log.error('[backup] No se pudo hacer el backup; queda el anterior:', err);
    return null;
  }
}

let enCurso: Promise<string | null> | null = null;

/**
 * Guarda una copia de toda la base en Documentos. O sale completa, o no toca la
 * que ya estaba.
 *
 * Si hay uno en curso, espera a ese en lugar de empezar otro.
 */
export function realizarBackup(): Promise<string | null> {
  enCurso ??= respaldar().finally(() => { enCurso = null; });
  return enCurso;
}

/** El respaldo del cierre, con un tope: si no llega, queda el de la apertura. */
export async function respaldarAlCerrar(topeMs = TOPE_AL_CERRAR_MS): Promise<void> {
  let reloj: ReturnType<typeof setTimeout> | undefined;
  const tope = new Promise<void>((listo) => {
    reloj = setTimeout(() => {
      log.warn('[backup] El backup del cierre no terminó a tiempo; queda el anterior');
      listo();
    }, topeMs);
  });
  await Promise.race([realizarBackup(), tope]);
  clearTimeout(reloj);
}
