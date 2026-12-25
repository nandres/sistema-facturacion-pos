import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VentaInput } from '../../shared/types/ventas';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// La sesión del cajero dura una hora y la renueva la librería. Si le toca durante
// un corte no puede, y al volver internet sigue un rato sin intentarlo: los
// pedidos salen con la clave pública y la base los rechaza. Hasta por un minuto,
// F12 daba «Error al registrar la venta.» y «Apertura y arqueo» decía que la caja
// estaba cerrada.
//
// Usa la librería de verdad, porque el problema sale de ella. Lo único fingido es
// lo que contesta Supabase.

const MINUTO = 60 * 1000;

let internet: boolean;
/** Qué contesta el servicio de ingreso cuando le piden renovar la sesión, si no es una nueva. */
let alRenovar: () => unknown;
/** Qué pasa entre que la base recibe un pedido y lo contesta. */
let antesDeContestar: () => unknown;
/** Cuándo vence cada sesión que dio. */
const vence = new Map<string, number>();
/** Con qué clave o sesión salió cada pedido a la base. */
let enviadas: (string | undefined)[];
/** Lo que se pidió, sin la sesión. */
let pedidos: unknown[];
let renovaciones: number;
let cajeroPuedeVender: boolean;

const contesta = (status: number, cuerpo: unknown) =>
  new globalThis.Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });

const sinPermiso = { code: '42501', message: 'permission denied for function registrar_venta_sesion' };
const revocada = { error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' };

function sesionNueva() {
  const n = vence.size + 1;
  vence.set(`sesion-${n}`, Date.now() + 60 * MINUTO);
  return {
    access_token: `sesion-${n}`, refresh_token: `clave-${n}`, token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'ana', app_metadata: { rol: 'cajero', id_usuario: 7 }, user_metadata: {} },
  };
}

async function supabase(direccion: string, pedido?: Parameters<typeof fetch>[1]) {
  pedido?.signal?.throwIfAborted();
  if (!internet) throw new TypeError('fetch failed');
  if (direccion.endsWith('grant_type=password')) return contesta(200, sesionNueva());
  if (direccion.endsWith('grant_type=refresh_token')) {
    renovaciones += 1;
    return (await alRenovar()) ?? contesta(200, sesionNueva());
  }
  const { authorization, ...cabeceras } = Object.fromEntries(new globalThis.Headers(pedido?.headers));
  const con = authorization?.replace('Bearer ', '');
  enviadas.push(con);
  pedidos.push({ ...pedido, direccion, headers: cabeceras });
  await antesDeContestar();
  if ((vence.get(con ?? '') ?? 0) <= Date.now()) return contesta(401, sinPermiso);
  return cajeroPuedeVender ? contesta(200, { venta: { id_venta: 7 } }) : contesta(403, sinPermiso);
}

vi.mock('electron', () => ({ safeStorage: {} }));
vi.mock('electron-store', () => ({ default: class StoreFalso { get(): unknown[] { return []; } set(): void {} } }));
vi.mock('./logger', () => ({ log: { info: () => undefined, warn: () => undefined } }));
vi.mock('./configService', () => ({
  obtenerConexion: () => ({ url: 'https://base.de.prueba', anonKey: 'clave-publica', serviceRoleKey: 'clave-de-servicio' }),
}));

const { iniciarSesion, obtenerClienteSupabase, reiniciarClientes } = await import('./supabaseClient');
const { registrarVenta } = await import('./ventaService');
const { conLimite, verificarConexion } = await import('./offlineService');

const venta: VentaInput = {
  cabecera: {
    total_pagado: 25000, monto_recibido: 25000, tipo_pago: 'efectivo',
    pagos: [{ medio_pago: 'efectivo', monto: 25000 }], referencia_externa: 'ref-1',
  },
  lineas: [{ codigo_barras: '7790001', cantidad: 1, precio_unitario: 25000 }],
};

const registrada = { venta: { id_venta: 7 } };
const cobrar = () => conLimite((corte) => registrarVenta(venta, corte));

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', supabase);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  internet = true;
  alRenovar = () => undefined;
  antesDeContestar = () => undefined;
  vence.clear();
  enviadas = [];
  pedidos = [];
  renovaciones = 0;
  cajeroPuedeVender = true;
  reiniciarClientes();
  await verificarConexion();
  enviadas = [];
  pedidos = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('cobrar con la sesión vencida', () => {
  it('si venció durante un corte, al volver internet la renueva y cobra', async () => {
    await iniciarSesion('ANA', 'x');
    internet = false;
    await vi.advanceTimersByTimeAsync(60.5 * MINUTO);
    internet = true;
    // Por su cuenta la librería todavía no la renueva. Si esto deja de fallar es
    // que cambió, y `renovarSesion` ya no tiene que borrarle nada.
    expect((await obtenerClienteSupabase().auth.getSession()).data.session).toBeNull();

    expect(await cobrar()).toEqual(registrada);
    expect(enviadas[0]).toBe('clave-publica');
    expect(enviadas[1]).toMatch(/^sesion-/);
    expect(enviadas).toHaveLength(2);
  });

  it('también si la caja cree que todavía vale, por tener el reloj atrasado', async () => {
    await iniciarSesion('ANA', 'x');
    vence.set('sesion-1', 0);
    expect(await cobrar()).toEqual(registrada);
    expect(enviadas[0]).toBe('sesion-1');
    expect(enviadas).toHaveLength(2);
  });

  it('si no se puede renovar contesta como si no hubiera internet, para que la caja la guarde', async () => {
    await iniciarSesion('ANA', 'x');
    vence.set('sesion-1', 0);
    alRenovar = () => contesta(400, revocada);
    await expect(cobrar()).rejects.toMatchObject({ codigo: 'SIN_RESPUESTA' });
    expect(enviadas).toHaveLength(1);
  });

  it('si renovarla tarda, a los diez segundos la caja la guarda, y después no la manda', async () => {
    await iniciarSesion('ANA', 'x');
    vence.set('sesion-1', 0);
    let terminar = () => {};
    alRenovar = () => new Promise<void>((listo) => { terminar = listo; });
    const pedido = expect(cobrar()).rejects.toMatchObject({ codigo: 'SIN_RESPUESTA' });
    await vi.advanceTimersByTimeAsync(10 * 1000);
    await pedido;

    alRenovar = () => undefined;
    terminar();
    await vi.advanceTimersByTimeAsync(MINUTO);
    expect((await obtenerClienteSupabase().rpc('otra_consulta')).status).toBe(200);
    expect(enviadas).toHaveLength(2);
  });

  it('un cajero sin permiso se entera, y no se renueva nada', async () => {
    await iniciarSesion('ANA', 'x');
    cajeroPuedeVender = false;
    await expect(cobrar()).rejects.toMatchObject({ codigo: '42501' });
    expect(enviadas).toHaveLength(1);
    expect(renovaciones).toBe(0);
  });

  it('sin sesión iniciada, una clave de servicio que no vale se muestra como siempre', async () => {
    await expect(cobrar()).rejects.toMatchObject({ codigo: '42501' });
    expect(enviadas).toEqual(['clave-de-servicio']);
  });
});

describe('cualquier otro pedido con la sesión vencida', () => {
  const anotarCliente = () => obtenerClienteSupabase().from('clientes').insert({ nombre: 'ROSA' }).select().single();

  it.each([
    ['se cortó internet', async () => { throw new TypeError('fetch failed'); }],
    ['se cayó Supabase', async () => contesta(521, {})],
  ])('si venció mientras %s, al volver la renueva y pide lo mismo, una vez más', async (_, caida) => {
    await iniciarSesion('ANA', 'x');
    vi.stubGlobal('fetch', caida);
    await vi.advanceTimersByTimeAsync(60.5 * MINUTO);
    vi.stubGlobal('fetch', supabase);
    expect(await anotarCliente()).toMatchObject({ data: registrada, error: null });
    expect(enviadas).toEqual(['clave-publica', 'sesion-2']);
    expect(pedidos[1]).toEqual(pedidos[0]);
  });

  it('si son varios a la vez, la renueva una sola vez', async () => {
    await iniciarSesion('ANA', 'x');
    vence.set('sesion-1', 0);
    // A uno le contestan tarde, cuando los otros ya la renovaron.
    let contestar = () => {};
    antesDeContestar = () => (enviadas.length === 1 ? new Promise<void>((listo) => { contestar = listo; }) : undefined);
    const tarde = anotarCliente().then((r) => r.status);
    await vi.advanceTimersByTimeAsync(0);
    const otros = await Promise.all([anotarCliente(), anotarCliente(), anotarCliente()]);
    contestar();
    expect([await tarde, ...otros.map((r) => r.status)]).toEqual([200, 200, 200, 200]);
    expect(renovaciones).toBe(1);
    expect(enviadas).toHaveLength(8);
  });

  it('si no se puede renovar sale el error, sin insistir', async () => {
    await iniciarSesion('ANA', 'x');
    alRenovar = () => contesta(401, revocada);
    await vi.advanceTimersByTimeAsync(61 * MINUTO);
    expect(await anotarCliente()).toMatchObject({ status: 401, error: sinPermiso });
    expect(enviadas).toEqual(['clave-publica']);
  });

  it('si la red se corta justo al renovarla, el pedido siguiente lo vuelve a intentar', async () => {
    await iniciarSesion('ANA', 'x');
    vence.set('sesion-1', 0);
    alRenovar = () => { throw new TypeError('fetch failed'); };
    const primero = anotarCliente().then((r) => r.status);
    await vi.advanceTimersByTimeAsync(MINUTO / 2);
    expect(await primero).toBe(401);

    alRenovar = () => undefined;
    expect((await anotarCliente()).status).toBe(200);
  });

  it('con el servicio de ingreso caído no lo intenta en cada pedido, y cuando vuelve la renueva', async () => {
    await iniciarSesion('ANA', 'x');
    vence.set('sesion-1', 0);
    alRenovar = () => contesta(503, {});
    const primero = anotarCliente().then((r) => r.status);
    await vi.advanceTimersByTimeAsync(MINUTO / 2);
    expect(await primero).toBe(401);
    const intentos = renovaciones;
    expect((await anotarCliente()).status).toBe(401);
    expect(renovaciones).toBe(intentos);

    alRenovar = () => undefined;
    await vi.advanceTimersByTimeAsync(MINUTO);
    expect((await anotarCliente()).status).toBe(200);

    // Y en un corte de más tarde ya no se acuerda.
    internet = false;
    await vi.advanceTimersByTimeAsync(60.5 * MINUTO);
    internet = true;
    expect((await anotarCliente()).status).toBe(200);
  });

  it('si la base tampoco acepta la nueva, no sigue probando', async () => {
    await iniciarSesion('ANA', 'x');
    antesDeContestar = () => { vence.forEach((_, sesion) => vence.set(sesion, 0)); };
    expect((await anotarCliente()).status).toBe(401);
    expect(enviadas).toEqual(['sesion-1', 'sesion-2']);
  });

  it('lo que pidió un cajero no sale con la sesión del que entró después', async () => {
    await iniciarSesion('ANA', 'x');
    const deAna = obtenerClienteSupabase();
    await iniciarSesion('BETO', 'x');
    vence.set('sesion-1', 0);
    expect((await deAna.rpc('cerrar_caja')).status).toBe(200);
    expect(enviadas).toEqual(['sesion-1', 'sesion-3']);
  });
});
