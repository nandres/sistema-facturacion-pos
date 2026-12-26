/**
 * @vitest-environment jsdom
 *
 * El envío de la cola offline desde la pantalla principal, y el stock bajo mínimo
 * que muestra el menú.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * La caja sincronizaba solo cuando cambiaba la cantidad de ventas pendientes.
 * Si se cortaba internet, se cobraba una venta y la red volvía, esa cantidad
 * seguía siendo la misma: la venta quedaba en la cola hasta reabrir la
 * aplicación o encolar otra, mientras la pantalla prometía que se iba a
 * sincronizar sola.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, fireEvent, screen, within } from '@testing-library/react';
import App from './App';
import { CLAVE_RECHAZADA } from '../shared/types/api';
import type { CarritoGuardado } from '../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

let hayRed: boolean;
let pendientes: number;
const sincronizar = vi.fn();

/** Cada cuánto consulta el estado la aplicación. */
const CONSULTA_MS = 30_000;

const avanzar = (ms: number) =>
  act(async () => { await vi.advanceTimersByTimeAsync(ms); });

/** Lo que hace falta para entrar y llegar al menú. */
const sesion = {
  usuarios: {
    autenticar: () => ok({ id_usuario: 1, nombre_empleado: 'Ana', rol: 'admin' }),
    cerrarSesion: () => ok(null),
  },
  caja: { arqueoAbierto: () => ok(null) },
  ventas: { vendidoHoy: () => ok(0) },
};

async function entrar() {
  fireEvent.change(screen.getByLabelText('Usuario'), { target: { value: 'ANA' } });
  fireEvent.change(document.getElementById('login-pass')!, { target: { value: 'clave' } });
  fireEvent.submit(screen.getByLabelText('Usuario').closest('form')!);
  await avanzar(0);
}

/** Solo está en el menú: si aparece, alguien ingresó. */
const recuadroDelStock = () => screen.getByText('Stock bajo mínimo').closest<HTMLElement>('.ui-caja')!;

async function abrirYEntrar() {
  render(<App />);
  await avanzar(0);
  await entrar();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('__APP_VERSION__', 'prueba');
  hayRed = true;
  pendientes = 0;
  sincronizar.mockReset();
  sincronizar.mockImplementation(() => {
    pendientes = 0;
    return ok({ sincronizadas: 1, fallaron: 0 });
  });
  const api = {
    offline: {
      estado: () => ok({ conectado: hayRed, pendientes, fallidas: 0 }),
      verificarConexion: () => ok(hayRed),
      sincronizar,
    },
    stock: { critico: () => ok([]) },
    actualizar: { check: () => ok(null) },
    config: {
      estadoConexion: () => ok({ configurada: true }),
      obtenerComercio: () => ok({ nombre: 'Prueba', ruc: '80012345-1' }),
    },
  };
  // @ts-expect-error el stub cubre solo lo que se usa antes de iniciar sesión
  window.api = api;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('App — la cola offline', () => {
  it('se envía al abrir si hay red', async () => {
    pendientes = 2;
    render(<App />);
    await avanzar(0);
    expect(sincronizar).toHaveBeenCalledTimes(1);
  });

  it('se envía cuando vuelve la red, sin reabrir la aplicación', async () => {
    hayRed = false;
    pendientes = 1;
    render(<App />);
    await avanzar(CONSULTA_MS * 3);
    expect(sincronizar).not.toHaveBeenCalled();

    hayRed = true;
    await avanzar(CONSULTA_MS);
    expect(sincronizar).toHaveBeenCalledTimes(1);
  });

  // Un envío puede fallar sin que cambien ni la conexión ni la cantidad: falta la
  // sesión, la base está arrancando, la red se cortó un instante. La cola quedaba
  // esperando a que se cobrara otra venta sin internet o se reabriera la caja.
  it('con la red estable reintenta en cada consulta, mientras quede alguna', async () => {
    const ningunaSale = () => ok({ sincronizadas: 0, fallaron: 0 });
    sincronizar.mockImplementationOnce(ningunaSale).mockImplementationOnce(ningunaSale);
    pendientes = 1;
    render(<App />);
    const envios: number[] = [];
    for (const ms of [0, CONSULTA_MS, CONSULTA_MS, CONSULTA_MS, CONSULTA_MS]) {
      await avanzar(ms);
      envios.push(sincronizar.mock.calls.length);
    }
    expect(envios).toEqual([1, 2, 3, 3, 3]);
  });

  // Con la base lenta un envío puede tardar más que la consulta.
  it('no suma otro envío mientras hay uno sin terminar', async () => {
    let terminar = () => {};
    sincronizar.mockImplementationOnce(() => new Promise((listo) => {
      terminar = () => listo({ ok: true, data: { sincronizadas: 0, fallaron: 0 } });
    }));
    pendientes = 1;
    render(<App />);
    for (const ms of [0, CONSULTA_MS, CONSULTA_MS, CONSULTA_MS]) await avanzar(ms);
    expect(sincronizar).toHaveBeenCalledTimes(1);

    terminar();
    await avanzar(CONSULTA_MS);
    expect(sincronizar).toHaveBeenCalledTimes(2);
  });

  it('sin nada pendiente, que vuelva la red no dispara ningún envío', async () => {
    hayRed = false;
    render(<App />);
    await avanzar(CONSULTA_MS);
    hayRed = true;
    await avanzar(CONSULTA_MS * 2);
    expect(sincronizar).not.toHaveBeenCalled();
  });
});

// El menú decía «Nada por reponer.» sin haber leído nada, y si la lectura fallaba se
// callaba el error.
describe('App — el stock bajo mínimo', () => {
  const ERROR = 'Error al consultar stock crítico: TypeError: fetch failed';
  type Stock = Awaited<ReturnType<typeof window.api.stock.critico>>;
  const fallo: Stock = { ok: false, codigo: 'UNKNOWN', mensaje: ERROR };
  const faltan = (cuantos: number): Stock => ({
    ok: true,
    data: Array.from({ length: cuantos }, (_, i) => ({ codigo_barras: `${i}`, nombre: `Producto ${i}`, stock: 1, precio_venta: 1000 })),
  });

  const critico = vi.fn<typeof window.api.stock.critico>();

  beforeEach(() => {
    critico.mockReset().mockResolvedValue(faltan(0));
    Object.assign(window.api, sesion, { stock: { critico } });
  });

  const recuadro = () => within(recuadroDelStock());

  it('si no se puede leer muestra el error, y cuando vuelve la conexión se va solo', async () => {
    critico.mockResolvedValue(fallo);
    await abrirYEntrar();
    expect(recuadro().getByText(ERROR)).toHaveClass('text-ui-pel');
    expect(recuadro().queryByText('Nada por reponer.')).not.toBeInTheDocument();

    critico.mockResolvedValue(faltan(0));
    await avanzar(CONSULTA_MS);
    expect(recuadro().queryByText(ERROR)).not.toBeInTheDocument();
    expect(recuadro().getByText('Nada por reponer.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /bajo mínimo$/ })).not.toBeInTheDocument();
  });

  it('tampoco asegura nada si la consulta ni siquiera vuelve con un error', async () => {
    critico.mockRejectedValue(new Error('sin respuesta'));
    await abrirYEntrar();
    expect(recuadro().getByText('Error al cargar el stock.')).toHaveClass('text-ui-pel');
    expect(recuadro().queryByText('Nada por reponer.')).not.toBeInTheDocument();
  });

  it('si falla después, lo que se sabía queda, acá y arriba', async () => {
    critico.mockResolvedValue(faltan(3));
    await abrirYEntrar();
    expect(recuadro().getByText('3')).toBeInTheDocument();

    critico.mockResolvedValue(fallo);
    await avanzar(CONSULTA_MS);
    expect(recuadro().getByText(ERROR)).toBeInTheDocument();
    expect(recuadro().getByText('3')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '3 bajo mínimo' })).toBeInTheDocument();
  });

  // Antes de entrar la base puede no dejar leerlo, o no haber internet todavía: ese
  // error no es de quien entra, y esperar a la consulta siguiente son 30 segundos.
  it('lo lee al entrar, y no arrastra un error de antes', async () => {
    critico.mockResolvedValue(fallo);
    render(<App />);
    await avanzar(CONSULTA_MS);

    critico.mockResolvedValue(faltan(2));
    await entrar();
    expect(recuadro().getByText('2')).toBeInTheDocument();
    expect(recuadro().queryByText(ERROR)).not.toBeInTheDocument();
  });

  // La caja pasa de un cajero a otro sin cerrar la aplicación.
  it('al cambiar de usuario deja de leerlo, y al que entra no le queda nada del anterior', async () => {
    critico.mockResolvedValueOnce(faltan(3));
    await abrirYEntrar();
    let fallarLaDeAntes = () => {};
    critico.mockImplementationOnce(() => new Promise((listo) => { fallarLaDeAntes = () => listo(fallo); }));
    await avanzar(CONSULTA_MS);
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Sistema' }));
    fireEvent.click(screen.getByRole('button', { name: 'Cambiar de usuario' }));
    await avanzar(CONSULTA_MS * 2);
    expect(critico).toHaveBeenCalledTimes(2);

    critico.mockImplementation(() => new Promise(() => undefined));
    await entrar();
    fallarLaDeAntes();
    await avanzar(0);
    expect(recuadro().getByText('…')).toBeInTheDocument();
    expect(recuadro().queryByText(ERROR)).not.toBeInTheDocument();
  });

  it('mientras se espera la primera respuesta no asegura nada', async () => {
    critico.mockImplementation(() => new Promise(() => undefined));
    await abrirYEntrar();
    expect(recuadro().getByText('…')).toBeInTheDocument();
    expect(recuadro().queryByText('Nada por reponer.')).not.toBeInTheDocument();
  });

  // Con la red colgada una consulta puede tardar minutos, y la de los 30 segundos
  // siguientes sale igual.
  it('una consulta vieja que falla tarde no tapa a la que ya contestó', async () => {
    let fallarLaVieja = () => {};
    critico.mockImplementationOnce(() => new Promise((listo) => { fallarLaVieja = () => listo(fallo); }));
    await abrirYEntrar();
    critico.mockResolvedValue(faltan(2));
    await avanzar(CONSULTA_MS);
    expect(recuadro().getByText('2')).toBeInTheDocument();

    fallarLaVieja();
    await avanzar(0);
    expect(recuadro().queryByText(ERROR)).not.toBeInTheDocument();
  });

  it('pero si todavía no contestó ninguna otra, sí avisa', async () => {
    const pendientesDeFallar: (() => void)[] = [];
    critico.mockImplementation(() => new Promise((listo) => { pendientesDeFallar.push(() => listo(fallo)); }));
    await abrirYEntrar();
    await avanzar(CONSULTA_MS);
    expect(critico).toHaveBeenCalledTimes(2);

    pendientesDeFallar[0]();
    await avanzar(0);
    expect(recuadro().getByText(ERROR)).toBeInTheDocument();
  });
});

// La clave de la base se cambia en Configuración, y ahí se llega ingresando. El día
// que la base deja de aceptarla no ingresa nadie: esta es la única salida.
describe('App — la base no acepta la clave de la caja', () => {
  const RECHAZO = 'La base de datos no acepta la clave de conexión de esta caja.';
  const NUEVA = `sb_secret_${'x'.repeat(31)}`;
  const estado = { configurada: true, url: 'https://comercio.supabase.co', serviceRoleKeyPista: '…abc123', anonKeyPista: '', cifrada: true };

  const autenticar = vi.fn<typeof window.api.usuarios.autenticar>();
  const guardarConexion = vi.fn<typeof window.api.config.guardarConexion>();
  const corregir = () => screen.queryByRole('button', { name: 'Corregir la conexión' });

  beforeEach(() => {
    autenticar.mockReset().mockResolvedValue({ ok: false, codigo: CLAVE_RECHAZADA, mensaje: RECHAZO });
    guardarConexion.mockReset().mockResolvedValue({ ok: true, data: estado });
    Object.assign(window.api, sesion, { usuarios: { ...sesion.usuarios, autenticar } });
    Object.assign(window.api.config, { estadoConexion: () => ok(estado), guardarConexion });
  });

  it('el ingreso lo dice y deja cargar otra, sin cambiar a qué base apunta', async () => {
    await abrirYEntrar();
    expect(screen.getByText(RECHAZO)).toBeInTheDocument();
    fireEvent.click(corregir()!);
    await avanzar(0);

    expect(screen.getByLabelText('Dirección del proyecto')).toBeDisabled();
    expect(screen.getByLabelText(/^Clave de servicio/)).toHaveFocus();
    fireEvent.change(screen.getByLabelText(/^Clave de servicio/), { target: { value: NUEVA } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar y continuar' }));
    await avanzar(0);
    expect(guardarConexion).toHaveBeenCalledExactlyOnceWith({ url: estado.url, serviceRoleKey: NUEVA, anonKey: '' });

    autenticar.mockImplementation(sesion.usuarios.autenticar);
    await entrar();
    expect(recuadroDelStock()).toBeInTheDocument();
  });

  it('se puede volver al ingreso sin guardar nada', async () => {
    await abrirYEntrar();
    fireEvent.click(corregir()!);
    fireEvent.click(screen.getByRole('button', { name: 'Volver al ingreso' }));
    expect(screen.getByLabelText('Usuario')).toBeInTheDocument();
    expect(guardarConexion).not.toHaveBeenCalled();
  });

  // Sin internet la conexión está bien: ofrecer cambiarla sería mandar a romperla.
  it.each([
    ['otro error', { ok: false as const, codigo: 'DB', mensaje: 'Error al comunicarse con la base de datos.' }],
    ['una contraseña equivocada', { ok: true as const, data: null }],
  ])('con %s no la ofrece, tampoco si antes la había ofrecido', async (_, respuesta) => {
    await abrirYEntrar();
    autenticar.mockResolvedValue(respuesta);
    await entrar();
    expect(screen.queryByText(RECHAZO)).not.toBeInTheDocument();
    expect(corregir()).not.toBeInTheDocument();
  });
});

// Decía siempre «Retener venta», también con una esperando para volver.
describe('App — la barra de teclas de la caja', () => {
  const copia: CarritoGuardado = {
    carrito: [],
    montoRecibido: 0,
    pagos: [],
    timestamp: 1,
    retenida: {
      carrito: [{ codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', precio_unitario: 18000, cantidad: 1, stock_disponible: 8, iva: 10 }],
      pagos: [],
      intento: null,
    },
  };
  const barra = () => within(document.querySelector<HTMLElement>('.ui-barra-pie')!);
  const F7 = () => barra().getByText('F7').parentElement;

  it('con una venta retenida F7 dice «Recuperar», y al traerla vuelve a decir «Retener venta»', async () => {
    Object.assign(window.api, sesion, {
      carrito: { recuperar: () => ok(copia), guardar: () => ok(null) },
      envases: { listar: () => ok([]) },
      categorias: { listar: () => ok([]) },
      clientes: { listar: () => ok([]) },
      config: { ...window.api.config, listarImpresoras: () => ok({ impresoras: [], actual: null }) },
    });
    await abrirYEntrar();
    fireEvent.keyDown(window, { key: 'F1', ctrlKey: true });
    await avanzar(0);
    expect(F7()).toHaveTextContent('Recuperar');

    fireEvent.keyDown(window, { key: 'F7' });
    await avanzar(0);
    expect(screen.getByText('7790001')).toBeInTheDocument();
    expect(F7()).toHaveTextContent('Retener venta');
  });
});
