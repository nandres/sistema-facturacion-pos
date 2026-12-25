import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { VentaInput } from '../../shared/types/ventas';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// `VentaPOS` encolaba la venta sin mirar si se había guardado: llamaba a
// `guardarVenta`, descartaba el `Resultado`, anunciaba «Venta guardada
// localmente» y limpiaba el carrito. Si la escritura fallaba, la plata ya
// estaba cobrada, la mercadería afuera, y la venta en ningún lado.
//
// La pantalla ya mira el resultado. Lo que se fija acá es lo que hace posible
// que se entere: que un fallo al escribir **salga** de este servicio en vez de
// quedar tragado adentro. Si alguien envuelve `guardarVentaOffline` en un
// try/catch silencioso, la corrección de la pantalla se vuelve decorativa y
// nada lo delataría hasta el próximo corte de internet.
//
// De paso queda fijado el sello de idempotencia, que es la otra mitad de la
// protección: sin él, un reintento registra la misma venta dos veces.

// Un electron-store en memoria: alcanza para leer lo guardado y, sobre todo,
// para hacer fallar la escritura a propósito. El disco lleno, los permisos y el
// antivirus con el archivo tomado llegan acá todos con la misma forma.
//
// Lo comparten los dos stores que hay en juego, `offline-cache` y `config`: no
// repiten ninguna clave.
const datos: Record<string, unknown> = {};
const storesCreados: string[] = [];
let fallarEscritura = false;
let fallarLectura = false;

vi.mock('electron-store', () => ({
  default: class StoreFalso {
    constructor(opciones: { name: string; defaults?: Record<string, unknown> }) {
      storesCreados.push(opciones.name);
      // Como el de verdad: los valores por defecto no pisan lo ya guardado.
      Object.assign(datos, { ...opciones.defaults, ...datos });
    }
    get(clave: string): unknown {
      if (fallarLectura) throw new SyntaxError('Unexpected end of JSON input');
      return datos[clave];
    }
    set(clave: string, valor: unknown): void {
      if (fallarEscritura) throw new Error('EACCES: permission denied, open cache.json');
      datos[clave] = valor;
    }
  },
}));

// No se consulta la base en ninguna de estas pruebas.
vi.mock('./supabaseClient', () => ({
  obtenerClienteSupabase: () => {
    throw new Error('las pruebas de offlineService no hablan con la base');
  },
}));

// El cifrado de Windows, de juguete: alcanza para guardar una conexión y volver
// a leerla como lo hace la caja, sin Electron.
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (texto: string) => Buffer.from(`cifrado:${texto}`),
    decryptString: (dato: Buffer) => dato.toString().replace('cifrado:', ''),
  },
}));

const {
  guardarVentaOffline, getVentasPendientes, getVentasFallidas, hayVentasPendientes,
  sincronizarVentasPendientes, verificarConexion,
} = await import('./offlineService');
const storesAlImportar = [...storesCreados];
const { VentaError } = await import('./ventaService');
const { guardarConexion } = await import('./configService');

const venta: VentaInput = {
  cabecera: {
    total_pagado: 13000,
    monto_recibido: 20000,
    tipo_pago: 'efectivo',
    pagos: [{ medio_pago: 'efectivo', monto: 13000 }],
  },
  lineas: [{ codigo_barras: '7840001', cantidad: 2, precio_unitario: 6500 }],
};

beforeEach(() => {
  datos.ventasPendientes = [];
  datos.ventasFallidas = [];
  fallarEscritura = false;
  fallarLectura = false;
});

describe('guardarVentaOffline', () => {
  it('deja la venta en la cola de pendientes', () => {
    guardarVentaOffline(venta);
    expect(getVentasPendientes()).toHaveLength(1);
    expect(hayVentasPendientes()).toBe(true);
  });

  it('conserva la venta tal cual se cobró', () => {
    const pendiente = guardarVentaOffline(venta);
    expect(pendiente.payload.lineas).toEqual(venta.lineas);
    expect(pendiente.payload.cabecera.total_pagado).toBe(13000);
    expect(pendiente.payload.cabecera.pagos).toEqual(venta.cabecera.pagos);
  });

  // Sin esto, una respuesta perdida --la transacción se confirmó del lado de la
  // base pero la respuesta no volvió-- hace que el reintento registre la misma
  // venta otra vez. Ver 20260901000001_venta_idempotente.sql.
  it('estampa la referencia de idempotencia al encolar, no al sincronizar', () => {
    const pendiente = guardarVentaOffline(venta);
    expect(pendiente.payload.cabecera.referencia_externa).toBe(pendiente.idTemp);
    expect(pendiente.idTemp).toBeTruthy();
  });

  it('le da una referencia distinta a cada venta', () => {
    const a = guardarVentaOffline(venta);
    const b = guardarVentaOffline(venta);
    expect(a.idTemp).not.toBe(b.idTemp);
  });

  it('arranca con cero intentos', () => {
    expect(guardarVentaOffline(venta).intentos).toBe(0);
  });

  // El caso que importa: es lo que le permite a la pantalla no mentirle al
  // cajero.
  it('propaga el fallo de escritura en vez de tragárselo', () => {
    fallarEscritura = true;
    expect(() => guardarVentaOffline(venta)).toThrow(/EACCES/);
  });

  it('si la escritura falla, la venta no queda a medias en la cola', () => {
    fallarEscritura = true;
    expect(() => guardarVentaOffline(venta)).toThrow();
    fallarEscritura = false;
    expect(getVentasPendientes()).toHaveLength(0);
  });
});

// ── LA CONEXIÓN SE BUSCABA DONDE YA NO ESTÁ ────────────────────────────────
//
// Desde la 1.1.0 el instalador no lleva `.env`: la dirección de la base se
// carga por pantalla y queda en `electron-store`. `verificarConexion` siguió
// leyendo `process.env.SUPABASE_URL`, así que en una caja instalada respondía
// siempre «sin conexión». Dos consecuencias, las dos con plata de por medio: la
// cola offline no se enviaba nunca, y una venta rechazada por la base --stock
// insuficiente, por ejemplo-- se encolaba como si se hubiera cortado internet.
//
// En desarrollo no se notaba, porque ahí el `.env` sí existe. Por eso estas
// pruebas sacan la variable del entorno antes de empezar.
describe('verificarConexion', () => {
  const URL_GUARDADA = 'https://caja-de-prueba.supabase.co';
  const pedir = vi.fn<typeof fetch>();

  const responder = (status: number): void => {
    pedir.mockResolvedValue({ status } as Awaited<ReturnType<typeof fetch>>);
  };

  beforeEach(() => {
    vi.stubEnv('SUPABASE_URL', undefined);
    vi.stubGlobal('fetch', pedir);
    pedir.mockReset();
    guardarConexion({ url: URL_GUARDADA, serviceRoleKey: 'clave-de-prueba', anonKey: '' });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('sin SUPABASE_URL en el entorno, consulta la dirección guardada', async () => {
    // 401 es lo que contesta Supabase a un pedido sin clave: hay servicio.
    responder(401);
    expect(await verificarConexion()).toBe(true);
    expect(pedir).toHaveBeenCalledTimes(1);
    expect(pedir.mock.calls[0][0]).toBe(`${URL_GUARDADA}/rest/v1/`);
  });

  // La misma prioridad que `supabaseClient`: preguntarle a una base si está viva
  // y venderle a otra no sirve.
  it('la dirección guardada manda sobre la del entorno', async () => {
    vi.stubEnv('SUPABASE_URL', 'https://otra-base.supabase.co');
    responder(401);
    await verificarConexion();
    expect(pedir.mock.calls[0][0]).toBe(`${URL_GUARDADA}/rest/v1/`);
  });

  it('con la base caída (5xx) responde que no hay conexión', async () => {
    responder(503);
    expect(await verificarConexion()).toBe(false);
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it('sin red responde que no hay conexión', async () => {
    pedir.mockRejectedValue(new TypeError('fetch failed'));
    expect(await verificarConexion()).toBe(false);
    expect(pedir).toHaveBeenCalledTimes(1);
  });

  it('sin conexión configurada responde que no, sin salir a la red', async () => {
    guardarConexion({ url: '', serviceRoleKey: '', anonKey: '' });
    expect(await verificarConexion()).toBe(false);
    expect(pedir).not.toHaveBeenCalled();
  });

  // Si lanzara, la caja no encolaría la venta: solo encola cuando la respuesta
  // es un «no» claro.
  it('si la configuración no se puede leer, responde que no en vez de lanzar', async () => {
    responder(401);
    fallarLectura = true;
    await expect(verificarConexion()).resolves.toBe(false);
  });

  // `new Store()` necesita a Electron vivo. El de la cola se crea al importar;
  // el de la configuración tiene que esperar al primer uso (ver `store()` en
  // configService.ts).
  it('importar el servicio no crea el store de la configuración', () => {
    expect(storesAlImportar).toEqual(['offline-cache']);
  });
});

// ── UN CORTE DE RED NO ES UN RECHAZO ───────────────────────────────────────
//
// Los cinco intentos existen para apartar lo que la base rechaza. Como la cola
// ahora también se envía cada vez que vuelve la red, una conexión que va y
// viene los agotaría con ventas que no tienen nada malo, y terminarían en la
// lista de carga manual.
describe('sincronizarVentasPendientes', () => {
  const pedir = vi.fn<typeof fetch>();

  const conRed = (): void => {
    pedir.mockResolvedValue({ status: 401 } as Awaited<ReturnType<typeof fetch>>);
  };
  const sinRed = (): void => {
    pedir.mockRejectedValue(new TypeError('fetch failed'));
  };

  beforeEach(() => {
    vi.stubGlobal('fetch', pedir);
    pedir.mockReset();
    guardarConexion({
      url: 'https://caja-de-prueba.supabase.co', serviceRoleKey: 'clave-de-prueba', anonKey: '',
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('si se corta la red, para ahí y no gasta intentos', async () => {
    guardarVentaOffline(venta);
    guardarVentaOffline(venta);
    sinRed();
    const registrar = vi.fn().mockRejectedValue(new TypeError('fetch failed'));

    for (let i = 0; i < 6; i++) await sincronizarVentasPendientes(registrar);

    // Una llamada por pasada: sin red no tiene sentido probar con la segunda.
    expect(registrar).toHaveBeenCalledTimes(6);
    expect(getVentasPendientes().map((v) => v.intentos)).toEqual([0, 0]);
    expect(getVentasFallidas()).toHaveLength(0);
  });

  it('lo que la base rechaza con red sí gasta intentos, y al quinto se aparta', async () => {
    guardarVentaOffline(venta);
    conRed();
    const registrar = vi.fn().mockRejectedValue(new Error('Stock insuficiente (P0004)'));

    for (let i = 0; i < 4; i++) await sincronizarVentasPendientes(registrar);
    expect(getVentasPendientes()[0].intentos).toBe(4);

    expect(await sincronizarVentasPendientes(registrar)).toEqual({ sincronizadas: 0, fallaron: 1 });
    expect(getVentasPendientes()).toHaveLength(0);
    expect(getVentasFallidas()[0].ultimoError).toContain('P0004');
  });

  it.each(['P0004', '22P02', '23514'])('eso es un rechazo de la venta misma (%s)', async (codigo) => {
    guardarVentaOffline(venta);
    conRed();
    const registrar = vi.fn().mockRejectedValue(new VentaError(codigo, 'Error al registrar la venta.', 'motivo'));

    for (let i = 0; i < 5; i++) await sincronizarVentasPendientes(registrar);

    expect(getVentasPendientes()).toHaveLength(0);
    expect(getVentasFallidas()[0].ultimoError).toContain('motivo');
  });

  // La red falló un instante, falta la sesión o la base está arrancando: la venta no
  // tiene nada malo. Cinco de estos la mandaban a la lista de carga manual.
  it.each(['', 'UNKNOWN', '42501', 'PGRST002', 'PGRST301', 'PGRST303'])('si el problema no es la venta (%j) no gasta intentos, ni frena a las de atrás', async (codigo) => {
    guardarVentaOffline(venta);
    guardarVentaOffline(venta);
    conRed();
    const error = new VentaError(codigo, 'Error al registrar la venta.', 'motivo');
    const registrar = vi.fn().mockRejectedValueOnce(error).mockResolvedValueOnce({}).mockRejectedValue(error);

    expect((await sincronizarVentasPendientes(registrar)).sincronizadas).toBe(1);
    for (let i = 0; i < 5; i++) await sincronizarVentasPendientes(registrar);

    expect(getVentasPendientes().map((v) => v.intentos)).toEqual([0]);
    expect(getVentasFallidas()).toHaveLength(0);
  });

  it('una venta rechazada no frena a las que vienen atrás', async () => {
    guardarVentaOffline(venta);
    guardarVentaOffline(venta);
    conRed();
    const registrar = vi.fn()
      .mockRejectedValueOnce(new Error('Stock insuficiente (P0004)'))
      .mockResolvedValue({});

    expect(await sincronizarVentasPendientes(registrar)).toEqual({ sincronizadas: 1, fallaron: 0 });
    expect(getVentasPendientes()).toHaveLength(1);
  });
});
