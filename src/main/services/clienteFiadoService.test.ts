import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// A un cliente que debía se lo podía dar de baja, y su deuda desaparecía de la
// lista y de la deuda total sin que nadie la hubiera pagado.
//
// La base de mentira de abajo aplica los filtros de verdad: si la baja no lleva
// el de la deuda, da de baja al que debe y la prueba falla.

interface Cliente { id_cliente: number; nombre: string; saldo_deudor: number; activo: boolean }

let clientes: Cliente[];
let pedidos: string[];
/** Qué pedido falla: el primero es la baja y el segundo, la lectura de la deuda. */
let fallaEl: number;
/** Lo que pasa en otra caja entre un pedido y el siguiente. */
let entreMedio: () => void;

function consultar(tabla: string) {
  let cambios: Partial<Cliente> | null = null;
  let devuelve = false;
  const filtros: ((c: Cliente) => boolean)[] = [];
  const resolver = () => {
    if (tabla !== 'clientes') throw new Error(`No tiene que tocar la tabla ${tabla}`);
    if (pedidos.length > 0) entreMedio();
    pedidos.push(cambios ? 'baja' : 'lectura');
    if (pedidos.length === fallaEl) return { data: null, error: { message: 'TypeError: fetch failed' } };
    const filas = clientes.filter((c) => filtros.every((f) => f(c)));
    if (cambios) for (const c of filas) Object.assign(c, cambios);
    return { data: devuelve ? filas.map((c) => ({ ...c })) : null, error: null };
  };
  const q = {
    update: (c: Partial<Cliente>) => { cambios = c; return q; },
    select: () => { devuelve = true; return q; },
    eq: (campo: keyof Cliente, v: unknown) => { filtros.push((c) => c[campo] === v); return q; },
    lte: (campo: keyof Cliente, v: number) => { filtros.push((c) => Number(c[campo]) <= v); return q; },
    maybeSingle: () => { const r = resolver(); return Promise.resolve({ ...r, data: r.data?.[0] ?? null }); },
    then: (bien: (r: unknown) => unknown, mal?: (e: unknown) => unknown) => Promise.resolve(resolver()).then(bien, mal),
  };
  return q;
}

vi.mock('./baseService', () => ({ obtenerClienteSupabase: () => ({ from: consultar }) }));

const { eliminarCliente } = await import('./clienteFiadoService');

const activos = () => clientes.filter((c) => c.activo).map((c) => c.nombre);

beforeEach(() => {
  clientes = [
    { id_cliente: 1, nombre: 'ALMACÉN ITÁ', saldo_deudor: 240000, activo: true },
    { id_cliente: 2, nombre: 'DESPENSA LUZ', saldo_deudor: 0, activo: true },
    { id_cliente: 3, nombre: 'KIOSCO SOL', saldo_deudor: 1, activo: true },
  ];
  pedidos = [];
  fallaEl = 0;
  entreMedio = () => {};
});

describe('eliminarCliente', () => {
  it('al que no debe nada lo da de baja, y a nadie más', async () => {
    await eliminarCliente(2);
    expect(activos()).toEqual(['ALMACÉN ITÁ', 'KIOSCO SOL']);
  });

  it.each([
    { id: 1, dice: 'No se puede eliminar a "ALMACÉN ITÁ": debe 240.000. Cobrale la deuda primero.' },
    { id: 3, dice: 'No se puede eliminar a "KIOSCO SOL": debe 1. Cobrale la deuda primero.' },
  ])('al que debe no lo da de baja: «$dice»', async ({ id, dice }) => {
    await expect(eliminarCliente(id)).rejects.toThrow(dice);
    expect(activos()).toHaveLength(3);
  });

  it('cuando termina de pagar ya se puede', async () => {
    await expect(eliminarCliente(1)).rejects.toThrow('debe 240.000');
    clientes[0].saldo_deudor = 0;
    await eliminarCliente(1);
    expect(activos()).toEqual(['DESPENSA LUZ', 'KIOSCO SOL']);
  });

  // No haber tocado ninguna fila no es haberlo dado de baja.
  it.each([
    { que: 'pagó en otra caja justo en ese momento', id: 1, pasa: () => { clientes[0].saldo_deudor = 0; } },
    { que: 'no está', id: 99, pasa: () => {} },
  ])('si $que, no dice que salió bien ni que debe', async ({ id, pasa }) => {
    entreMedio = pasa;
    await expect(eliminarCliente(id)).rejects.toThrow('No se pudo eliminar al cliente. Volvé a intentar.');
    expect(activos()).toHaveLength(3);
  });

  it.each([{ que: 'la baja', n: 1 }, { que: 'la lectura de la deuda', n: 2 }])('si falla $que, lo dice', async ({ n }) => {
    fallaEl = n;
    await expect(eliminarCliente(1)).rejects.toThrow('Error al eliminar cliente: TypeError: fetch failed');
    expect(activos()).toHaveLength(3);
  });
});
