import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// El respaldo automático podía no servir, y nadie se enteraba:
//
//  * sin conexión guardaba todas las tablas vacías, encima del bueno del día;
//  * guardaba hasta 1.000 filas por tabla, que es donde corta la API;
//  * le faltaban doce tablas, entre ellas el detalle de las ventas;
//  * después de las 21:00 llevaba la fecha de mañana.
//
// Los archivos son de verdad, en una carpeta temporal. La base es de mentira y
// corta en `TOPE_API` filas, como la real.

type Fila = Record<string, unknown>;

let TOPE_API = 1000;
let tablas: Record<string, Fila[]> = {};
let consultas: string[] = [];
let falla: { tabla: string; enConsulta: number } | null = null;
let conexion: 'bien' | 'cortada' | 'colgada' = 'bien';
let totalDeMas = 0;

/** Ordena los textos como la base, no como JavaScript: 'a' va antes que 'B'. */
const comparar = (a: unknown, b: unknown) =>
  typeof a === 'string' ? a.localeCompare(String(b), 'en') : Number(a) - Number(b);

/** Lo que usa el servicio de PostgREST, con el total que informa la base. */
function consultar(tabla: string) {
  let filas = [...(tablas[tabla] ?? [])];
  let columnas = '*';
  let conTotal = false;
  let limite = Infinity;
  let desconocida = '';
  const revisar = (c: string) => { if (filas[0] && !(c in filas[0])) desconocida = c; };
  const responder = () => {
    consultas.push(tabla);
    const n = consultas.filter((t) => t === tabla).length;
    if (conexion === 'cortada') return { data: null, count: null, error: { message: 'TypeError: fetch failed' } };
    if (falla?.tabla === tabla && falla.enConsulta === n) return { data: null, count: null, error: { message: 'se cortó la conexión' } };
    if (desconocida) return { data: null, count: null, error: { message: `column ${tabla}.${desconocida} does not exist` } };
    const pedidas = columnas.split(',').map((c) => c.trim());
    const data = filas.slice(0, Math.min(limite, TOPE_API)).map((f) =>
      columnas === '*' ? f : Object.fromEntries(pedidas.map((c) => [c, f[c]])));
    return { data, count: conTotal ? filas.length + totalDeMas : null, error: null };
  };
  const q = {
    select: (c = '*', o?: { count?: string }) => { columnas = c; conTotal = o?.count === 'exact'; return q; },
    gt: (c: string, v: unknown) => { filas = filas.filter((f) => comparar(f[c], v) > 0); return q; },
    lte: (c: string, v: unknown) => { filas = filas.filter((f) => comparar(f[c], v) <= 0); return q; },
    order: (c: string, o?: { ascending?: boolean }) => {
      revisar(c);
      const signo = o?.ascending === false ? -1 : 1;
      filas.sort((a, b) => signo * comparar(a[c], b[c]));
      return q;
    },
    limit: (n: number) => { limite = n; return q; },
    then: (bien: (r: unknown) => unknown, mal?: (e: unknown) => unknown) =>
      (conexion === 'colgada' ? new Promise(() => {}) : Promise.resolve(responder())).then(bien, mal),
  };
  return q;
}

let documentos = '';
let discoLleno = false;
const registro = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

vi.mock('electron', () => ({ app: { getPath: () => documentos, getVersion: () => '9.9.9' } }));
vi.mock('./baseService', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));
vi.mock('./logger', () => ({ log: registro }));
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return {
    ...fs,
    // Un disco que se llena a mitad de camino deja escrito el comienzo.
    writeFile: async (ruta: string, contenido: Buffer, opciones: never) => {
      if (!discoLleno) return fs.writeFile(ruta, contenido, opciones);
      await fs.writeFile(ruta, contenido.slice(0, 20));
      throw new Error('ENOSPC: no queda espacio en el disco');
    },
  };
});

type Servicio = typeof import('./backupService');
let realizarBackup: Servicio['realizarBackup'];
let respaldarAlCerrar: Servicio['respaldarAlCerrar'];

const carpeta = () => join(documentos, 'SistemaFacturacionBackups');
const archivos = () => readdirSync(carpeta());
const texto = (nombre: string) => gunzipSync(readFileSync(join(carpeta(), nombre))).toString('utf8');
const leer = (nombre: string) => JSON.parse(texto(nombre)) as Record<string, Fila[]>;
const HOY = 'backup_2026-12-24.json.gz';

/** El respaldo que dejó la caja al abrir, antes de que algo saliera mal. */
function yaHabiaUnRespaldo() {
  mkdirSync(carpeta(), { recursive: true });
  writeFileSync(join(carpeta(), HOY), gzipSync(JSON.stringify({ ventas: [{ id_venta: 1 }] })));
}
function sigueElAnterior() {
  expect(archivos()).toEqual([HOY]);
  expect(leer(HOY)).toEqual({ ventas: [{ id_venta: 1 }] });
}

/** `n` ventas de tres líneas cada una. */
function cargar(n: number) {
  tablas = {
    ventas: Array.from({ length: n }, (_, i) => ({ id_venta: i + 1, total_pagado: 1500 })),
    detalle_ventas: Array.from({ length: n * 3 }, (_, i) => ({ id_detalle: i + 1, id_venta: Math.floor(i / 3) + 1 })),
  };
}

/** Las tablas que crean las migraciones, con sus columnas y su clave primaria. */
function tablasDeLasMigraciones() {
  const carpetaSql = fileURLToPath(new URL('../../../supabase/migrations/', import.meta.url));
  const sql = readdirSync(carpetaSql).map((f) => readFileSync(join(carpetaSql, f), 'utf8')).join('\n')
    .replace(/--.*$/gm, '').replace(/"/g, '').toLowerCase();
  const columna = /^\s*(\w+)\s+(?:big|small)?(?:int|integer|serial|text|numeric|boolean|date|timestamp|timestamptz|uuid|jsonb)\b(.*)$/gm;

  return [...sql.matchAll(/create table (?:if not exists )?(?:public\.)?(\w+)\s*\(([^;]*)\);/g)].map(([, nombre, cuerpo]) => {
    const columnas = [...cuerpo.matchAll(columna)];
    const clave = columnas.find(([, , resto]) => resto.includes('primary key'))?.[1]
      ?? new RegExp(`\\b${nombre}_pkey primary key \\((\\w+)\\)`).exec(sql)?.[1];
    return { nombre, clave, columnas: columnas.map(([, c]) => c) };
  });
}

const alas = (instante: string) => vi.setSystemTime(new Date(instante));

beforeEach(async () => {
  TOPE_API = 1000;
  tablas = {};
  consultas = [];
  falla = null;
  conexion = 'bien';
  totalDeMas = 0;
  discoLleno = false;
  documentos = mkdtempSync(join(tmpdir(), 'respaldo-'));
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  alas('2026-12-24T15:00:00Z'); // 12:00 en Paraguay
  vi.resetModules();
  ({ realizarBackup, respaldarAlCerrar } = await import('./backupService'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(documentos, { recursive: true, force: true });
});

describe('qué guarda', () => {
  it('guarda todas las filas, aunque la API corte en 1.000', async () => {
    cargar(2500);
    expect(await realizarBackup()).toBe(join(carpeta(), HOY));

    const respaldo = leer(HOY);
    expect(respaldo.ventas.map((v) => v.id_venta)).toEqual(tablas.ventas.map((v) => v.id_venta));
    expect(respaldo.detalle_ventas).toEqual(tablas.detalle_ventas);
  });

  it('también si el proyecto tiene un tope menor que lo que se pide', async () => {
    TOPE_API = 130;
    cargar(700);
    await realizarBackup();
    expect(leer(HOY).ventas).toHaveLength(700);
    expect(leer(HOY).detalle_ventas).toHaveLength(2100);
  });

  it('no pierde filas si los ids tienen huecos', async () => {
    const ids = [0, 1, 2, 900, 40_000, 40_001, 90_000];
    tablas.ventas = ids.map((id_venta) => ({ id_venta }));
    await realizarBackup();
    expect(leer(HOY).ventas.map((v) => v.id_venta)).toEqual(ids);
  });

  // Los productos van por código de barras, que es texto.
  it('lee todos los productos, sea cual sea el código', async () => {
    const codigos = [...Array.from({ length: 2300 }, (_, i) => `${7840000000000 + i}`), '', 'a1', 'B2', 'ñ-3', '10%, x'];
    tablas.productos = codigos.map((codigo_barras) => ({ codigo_barras }));
    await realizarBackup();
    const guardados = leer(HOY).productos.map((p) => p.codigo_barras);
    expect(guardados).toHaveLength(codigos.length);
    expect(new Set(guardados)).toEqual(new Set(codigos));
  });

  // Si una migración crea una tabla y nadie la suma al respaldo, falla acá. De a
  // una fila por consulta: avanzar por algo que no sea la clave perdería filas.
  it('incluye todas las tablas que crean las migraciones', async () => {
    const creadas = tablasDeLasMigraciones();
    expect(creadas.length).toBeGreaterThanOrEqual(19);
    expect(creadas.filter((t) => !t.clave)).toEqual([]);

    TOPE_API = 1;
    for (const { nombre, columnas, clave } of creadas) {
      tablas[nombre] = [1, 2, 3].map((n) => Object.fromEntries(columnas.map((c) => [c, c === clave ? n : 7])));
    }
    await realizarBackup();
    expect(registro.error).not.toHaveBeenCalled();
    const respaldo = leer(HOY);
    expect(creadas.filter((t) => respaldo[t.nombre]?.length !== 3).map((t) => t.nombre)).toEqual([]);
  });

  it('guarda los usuarios sin la contraseña', async () => {
    tablas.usuarios = [{
      id_usuario: 1, nombre_empleado: 'Ana', rol: 'cajero', activo: true, creado_en: '2026-08-01', contrasena_encriptada: '$2a$10$secreto',
    }];
    await realizarBackup();
    expect(leer(HOY).usuarios).toEqual([
      { id_usuario: 1, nombre_empleado: 'Ana', rol: 'cajero', activo: true, creado_en: '2026-08-01' },
    ]);
    expect(texto(HOY)).not.toContain('secreto');
  });
});

describe('con qué fecha', () => {
  it('después de las 21:00 sigue siendo el de hoy', async () => {
    alas('2026-12-25T01:30:00Z'); // 22:30 del 24 en Paraguay
    await realizarBackup();
    expect(archivos()).toEqual([HOY]);
  });

  it('pasada la medianoche es el del día siguiente', async () => {
    alas('2026-12-25T03:30:00Z'); // 00:30 del 25 en Paraguay
    await realizarBackup();
    expect(archivos()).toEqual(['backup_2026-12-25.json.gz']);
  });
});

describe('cuando algo sale mal, queda el anterior', () => {
  beforeEach(() => {
    cargar(2500);
    yaHabiaUnRespaldo();
  });

  it('si todo sale bien, lo reemplaza y no deja nada más', async () => {
    await realizarBackup();
    expect(archivos()).toEqual([HOY]);
    expect(leer(HOY).ventas).toHaveLength(2500);
  });

  it('sin conexión', async () => {
    conexion = 'cortada';
    expect(await realizarBackup()).toBeNull();
    sigueElAnterior();
    expect(registro.info).not.toHaveBeenCalled();
    expect(registro.error).toHaveBeenCalledOnce();
  });

  it('si la conexión se corta por la mitad', async () => {
    falla = { tabla: 'detalle_ventas', enConsulta: 4 };
    expect(await realizarBackup()).toBeNull();
    sigueElAnterior();
    expect(String(registro.error.mock.calls[0])).toContain('Error al leer detalle_ventas: se cortó la conexión');
  });

  it('si vinieron menos filas de las que la base dice tener', async () => {
    totalDeMas = 1;
    expect(await realizarBackup()).toBeNull();
    sigueElAnterior();
  });

  it('si no se termina de escribir', async () => {
    discoLleno = true;
    expect(await realizarBackup()).toBeNull();
    sigueElAnterior();
  });
});

describe('al abrir y al cerrar', () => {
  it('dos pedidos a la vez leen la base una sola vez', async () => {
    cargar(10);
    await realizarBackup();
    const deUno = consultas.length;
    consultas = [];

    const [a, b] = await Promise.all([realizarBackup(), realizarBackup()]);
    expect(consultas).toHaveLength(deUno);
    expect(a).toBe(b);
    expect(archivos()).toEqual([HOY]);
  });

  it('al cerrar espera a que el respaldo quede guardado', async () => {
    cargar(2500);
    await respaldarAlCerrar();
    expect(leer(HOY).ventas).toHaveLength(2500);
  });

  it('si la base no contesta, deja cerrar la caja y queda el anterior', async () => {
    yaHabiaUnRespaldo();
    conexion = 'colgada';
    await respaldarAlCerrar(30);
    sigueElAnterior();
    expect(registro.warn).toHaveBeenCalledOnce();
  });
});
