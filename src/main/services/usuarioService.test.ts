import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { CLAVE_RECHAZADA } from '../../shared/types/api';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Cuando alguien deja de trabajar en el local se apaga `usuarios.activo` en la
// base. Ninguno de los dos caminos del ingreso lo miraba: con su clave de siempre
// entraba igual.
//
// Usa la librería de verdad. Lo único fingido es lo que contesta Supabase.

const CLAVE = 'la-de-siempre';
const INACTIVO = 'Este usuario está inactivo. Consultá con el administrador.';

const ana = { id_usuario: 7, nombre_empleado: 'ANA', rol: 'cajero', activo: true };

/** Lo que hay en la tabla `usuarios`. */
let tabla: (typeof ana)[];
/** Las identidades del ingreso nuevo. Borrar al empleado de la tabla no borra la suya. */
let identidades: (typeof ana)[];
/** Sin la migración 20261221000002, el ingreso nuevo contesta 500 a todos. */
let ingresoNuevo: boolean;
let sePuedeConsultar: boolean;
/** Lo que contesta la base a los pedidos con la clave de servicio, si algo anda mal. */
let conLaClaveDeServicio: [status: number, cuerpo: unknown] | null;
/** Las sesiones que se cerraron en Supabase. */
let cerradas: (string | undefined)[];

const contesta = (status: number, cuerpo: unknown) =>
  new globalThis.Response(JSON.stringify(cuerpo), { status, headers: { 'Content-Type': 'application/json' } });

function sesionDe({ id_usuario, nombre_empleado, rol }: typeof ana) {
  return {
    access_token: `sesion-${id_usuario}`, refresh_token: 'x', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: 'x', app_metadata: { rol, id_usuario }, user_metadata: { nombre_empleado } },
  };
}

async function supabase(direccion: string, pedido?: Parameters<typeof fetch>[1]) {
  const { pathname, searchParams } = new URL(direccion);
  const con = new globalThis.Headers(pedido?.headers).get('Authorization')?.replace('Bearer ', '');
  const cuerpo = pedido?.body ? JSON.parse(String(pedido.body)) : {};

  if (con === 'clave-de-servicio' && conLaClaveDeServicio) return contesta(...conLaClaveDeServicio);
  if (pathname === '/auth/v1/token') {
    if (!ingresoNuevo) return contesta(500, { msg: 'Database error querying schema' });
    const quien = identidades.find((u) => emailDeUsuario(u.nombre_empleado) === cuerpo.email);
    return quien && cuerpo.password === CLAVE
      ? contesta(200, sesionDe(quien))
      : contesta(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
  }
  if (pathname === '/auth/v1/logout') {
    cerradas.push(con);
    return new globalThis.Response(null, { status: 204 });
  }
  if (pathname === '/rest/v1/rpc/verificar_usuario') {
    return contesta(200, tabla.filter((u) => u.nombre_empleado === cuerpo.p_nombre && cuerpo.p_password === CLAVE));
  }
  if (pathname === '/rest/v1/usuarios') {
    if (!sePuedeConsultar) return contesta(500, { message: 'la base no contesta' });
    // La política `leer_usuarios`: a los inactivos los ve solo un administrador.
    const token = identidades.find((u) => `sesion-${u.id_usuario}` === con);
    const veTodo = con === 'clave-de-servicio' || token?.rol === 'admin';
    return contesta(200, tabla
      .filter((u) => `eq.${u.id_usuario}` === searchParams.get('id_usuario') && (u.activo || veTodo))
      .map(({ activo }) => ({ activo })));
  }
  throw new Error(`pedido inesperado: ${direccion}`);
}

vi.mock('./logger', () => ({ log: { info: () => undefined, warn: () => undefined } }));
vi.mock('./configService', () => ({
  obtenerConexion: () => ({ url: 'https://base.de.prueba', anonKey: 'clave-publica', serviceRoleKey: 'clave-de-servicio' }),
}));

const { emailDeUsuario, modoAcceso, reiniciarClientes } = await import('./supabaseClient');
const { autenticar } = await import('./usuarioService');

beforeEach(() => {
  vi.stubGlobal('fetch', supabase);
  tabla = [{ ...ana }];
  identidades = [{ ...ana }];
  ingresoNuevo = true;
  sePuedeConsultar = true;
  conLaClaveDeServicio = null;
  cerradas = [];
  reiniciarClientes();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  { camino: 'por Supabase Auth', conAuth: true },
  { camino: 'por el ingreso anterior', conAuth: false },
])('ingresar $camino', ({ conAuth }) => {
  beforeEach(() => { ingresoNuevo = conAuth; });

  it('deja entrar a quien está activo', async () => {
    expect(await autenticar('ANA', CLAVE)).toEqual({ id_usuario: 7, nombre_empleado: 'ANA', rol: 'cajero' });
    expect(modoAcceso()).toBe(conAuth ? 'sesion' : 'service_role');
    expect(cerradas).toEqual([]);
  });

  it.each(['cajero', 'admin'])('no deja entrar a un %s inactivo, y no queda ninguna sesión abierta', async (rol) => {
    tabla = [{ ...ana, rol, activo: false }];
    identidades = [{ ...ana, rol }];
    await expect(autenticar('ANA', CLAVE)).rejects.toThrow(INACTIVO);
    expect(modoAcceso()).toBe('service_role');
    expect(cerradas).toEqual(conAuth ? ['sesion-7'] : []);
  });

  it('con la clave equivocada no cuenta que está inactivo', async () => {
    tabla = [{ ...ana, activo: false }];
    expect(await autenticar('ANA', 'otra')).toBeNull();
  });

  it('si no se puede saber si está activo, no entra', async () => {
    sePuedeConsultar = false;
    await expect(autenticar('ANA', CLAVE)).rejects.toMatchObject({ message: 'la base no contesta' });
    expect(modoAcceso()).toBe('service_role');
  });
});

it('tampoco entra alguien borrado de la tabla que conserva su identidad', async () => {
  tabla = [];
  await expect(autenticar('ANA', CLAVE)).rejects.toThrow(INACTIVO);
  expect(cerradas).toEqual(['sesion-7']);
});

// La clave se cambia en Configuración, y a Configuración se llega ingresando. La
// pantalla del ingreso necesita saber que el problema es ese para ofrecer otra salida.
describe('con una clave de servicio que la base no acepta', () => {
  beforeEach(() => { ingresoNuevo = false; });

  it.each([
    ['Supabase la retiró', { message: 'Legacy API keys are disabled' }],
    ['la borraron del panel', { message: 'Invalid API key' }],
    ['cargaron la pública en su lugar', { code: '42501', message: 'permission denied for function verificar_usuario' }],
  ])('avisa que es la conexión si %s', async (_, cuerpo) => {
    conLaClaveDeServicio = [401, cuerpo];
    await expect(autenticar('ANA', CLAVE)).rejects.toMatchObject({ codigo: CLAVE_RECHAZADA });
  });

  it('una base que no contesta bien no es una clave rechazada', async () => {
    conLaClaveDeServicio = [503, { message: 'name resolution failed' }];
    await expect(autenticar('ANA', CLAVE)).rejects.toMatchObject({ message: 'name resolution failed' });
  });

  it('por Supabase Auth se entra igual', async () => {
    ingresoNuevo = true;
    conLaClaveDeServicio = [401, { message: 'Legacy API keys are disabled' }];
    expect(await autenticar('ANA', CLAVE)).toMatchObject({ id_usuario: 7 });
  });
});
