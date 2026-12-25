/**
 * @vitest-environment jsdom
 *
 * Qué dice Cuentas a pagar y cobrar cuando no puede leer la base.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * Sin internet mostraba el error y abajo aseguraba «No hay cuentas a pagar.» y
 * «Pendiente 0». Y si fallaba al pasar a «A cobrar», quedaban ahí las cuentas a
 * pagar, con el botón «Cobrar»: apretarlo marcaba otra cuenta, la que tuviera ese
 * número del otro lado.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Cuentas from './Cuentas';
import type { Cuenta } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const falla = (mensaje: string) => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje });

const cuenta = (id_cuenta: number, quien: Pick<Cuenta, 'proveedor' | 'cliente'>, saldo: number): Cuenta => ({
  id_cuenta, ...quien, monto: saldo, saldo, concepto: '', fecha_vencimiento: null,
  fecha: '2026-12-24T12:00:00Z', estado: 'pendiente',
});
const aDistribuidora = cuenta(1, { proveedor: 'Distribuidora Sur' }, 250000);
const deDespensa = cuenta(1, { cliente: 'Despensa Luz' }, 80000);

const ERROR = 'Error al listar cuentas: TypeError: fetch failed';
const SIGUE_LA_DE_ANTES = `No se pudo actualizar la lista: sigue con los datos de antes. ${ERROR}`;

const listar = vi.fn<typeof window.api.cuentas.listar>();
const crear = vi.fn<typeof window.api.cuentas.crear>();
const actualizarEstado = vi.fn<typeof window.api.cuentas.actualizarEstado>();

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  listar.mockReset().mockImplementation((cuales) => ok(cuales === 'pagar' ? [aDistribuidora] : [deDespensa]));
  crear.mockReset().mockImplementation(() => ok(aDistribuidora));
  actualizarEstado.mockReset().mockImplementation(() => ok(aDistribuidora));
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = { cuentas: { listar, crear, actualizarEstado } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const tocar = (nombre: string) => userEvent.click(screen.getByRole('button', { name: nombre }));
const pendiente = () => screen.getByText('Pendiente').nextElementSibling;

/** Deja una lectura en camino y devuelve cómo hacer que conteste. */
function enCamino() {
  let contestar = (_r: Awaited<ReturnType<typeof falla>> | { ok: true; data: Cuenta[] }): void => undefined;
  listar.mockImplementationOnce(() => new Promise((listo) => { contestar = listo; }));
  return {
    volver: (data: Cuenta[]) => act(async () => contestar({ ok: true, data })),
    fallar: () => act(async () => contestar({ ok: false, codigo: 'UNKNOWN', mensaje: ERROR })),
  };
}

/** Lo que solo se puede decir si se leyó. */
function esperarQueNoAsegureNada() {
  expect(screen.queryByText(/^No hay cuentas/)).not.toBeInTheDocument();
  expect(pendiente()).toHaveTextContent('—');
}

describe('Cuentas — cuando no se pueden leer', () => {
  it.each([
    { que: 'vuelve con un error', responde: () => falla(ERROR), dice: ERROR },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al cargar cuentas.' },
  ])('si $que, lo muestra y no dice que no hay', async ({ responde, dice }) => {
    listar.mockImplementation(responde);
    render(<Cuentas />);

    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    esperarQueNoAsegureNada();
  });

  it('mientras se espera la respuesta tampoco dice cuánto hay pendiente', async () => {
    const { volver } = enCamino();
    render(<Cuentas />);
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    esperarQueNoAsegureNada();

    await volver([aDistribuidora]);
    expect(pendiente()).toHaveTextContent('250.000');
  });

  it('si después de cargar una cuenta falla, quedan la lista y el aviso de que se creó', async () => {
    render(<Cuentas />);
    await screen.findByText('Distribuidora Sur');

    listar.mockImplementation(() => falla(ERROR));
    await tocar('Nueva cuenta');
    await userEvent.type(screen.getByLabelText('Proveedor'), 'Frigorífico Itá');
    await userEvent.type(screen.getByLabelText('Monto (Gs.)'), '90000{Enter}');

    // Sin decir que es la de antes parece que la cuenta no entró, y se la carga de nuevo.
    expect(await screen.findByText(SIGUE_LA_DE_ANTES)).toHaveClass('text-ui-pel');
    expect(screen.getByText('Cuenta creada.')).toHaveClass('text-ui-ok');
    expect(screen.getByText('Distribuidora Sur')).toBeInTheDocument();
    expect(pendiente()).toHaveTextContent('250.000');

    listar.mockImplementation(() => ok([aDistribuidora, cuenta(2, { proveedor: 'Frigorífico Itá' }, 90000)]));
    await tocar('Nueva cuenta');
    await userEvent.type(screen.getByLabelText('Proveedor'), 'Otro');
    await userEvent.type(screen.getByLabelText('Monto (Gs.)'), '1{Enter}');
    expect(await screen.findByText('Frigorífico Itá')).toBeInTheDocument();
    expect(screen.queryByText(SIGUE_LA_DE_ANTES)).not.toBeInTheDocument();
  });

  it('que falle otra cosa no tapa que la lista no se pudo leer', async () => {
    const NO_SE_CREO = 'Error al crear cuenta: TypeError: fetch failed';
    listar.mockImplementation(() => falla(ERROR));
    crear.mockImplementationOnce(() => falla(NO_SE_CREO));
    render(<Cuentas />);
    await screen.findByText(ERROR);

    await tocar('Nueva cuenta');
    await userEvent.type(screen.getByLabelText('Proveedor'), 'Frigorífico Itá');
    await userEvent.type(screen.getByLabelText('Monto (Gs.)'), '90000{Enter}');
    expect(await screen.findByText(NO_SE_CREO)).toHaveClass('text-ui-pel');
    expect(screen.getByText(ERROR)).toBeInTheDocument();
    esperarQueNoAsegureNada();

    // Y al revés: cuando la cuenta entra, ese error se va y el de la lista queda.
    await userEvent.type(screen.getByLabelText('Monto (Gs.)'), '{Enter}');
    expect(await screen.findByText('Cuenta creada.')).toBeInTheDocument();
    expect(screen.queryByText(NO_SE_CREO)).not.toBeInTheDocument();
    expect(screen.getByText(ERROR)).toBeInTheDocument();
  });

  it('si de verdad no hay ninguna, lo dice', async () => {
    listar.mockImplementation(() => ok([]));
    render(<Cuentas />);
    expect(await screen.findByText('No hay cuentas a pagar.')).toBeInTheDocument();
    expect(pendiente()).toHaveTextContent('0');
  });
});

describe('Cuentas — al cambiar de solapa', () => {
  it('si falla, no quedan las de la otra', async () => {
    render(<Cuentas />);
    await screen.findByText('Distribuidora Sur');

    listar.mockImplementation(() => falla(ERROR));
    await tocar('A cobrar');
    expect(await screen.findByText(ERROR)).toHaveClass('text-ui-pel');
    expect(screen.queryByText('Distribuidora Sur')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cobrar' })).not.toBeInTheDocument();
    esperarQueNoAsegureNada();
  });

  it('el error de una no queda en la otra mientras se espera', async () => {
    listar.mockImplementationOnce(() => falla(ERROR));
    render(<Cuentas />);
    await screen.findByText(ERROR);

    const { volver } = enCamino();
    await tocar('A cobrar');
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    await volver([deDespensa]);
    expect(screen.getByText('Despensa Luz')).toBeInTheDocument();
  });

  // Sin internet cada lectura tarda siete segundos en fallar: hay tiempo de sobra
  // para cambiar de solapa y que la primera conteste al final.
  it.each([
    { que: 'falla', contesta: (l: ReturnType<typeof enCamino>) => l.fallar() },
    { que: 'vuelve', contesta: (l: ReturnType<typeof enCamino>) => l.volver([aDistribuidora]) },
  ])('la de antes que $que tarde no toca la de ahora', async ({ contesta }) => {
    const laDeAntes = enCamino();
    render(<Cuentas />);
    await tocar('A cobrar');
    await screen.findByText('Despensa Luz');

    await contesta(laDeAntes);
    expect(screen.getByText('Despensa Luz')).toBeInTheDocument();
    expect(screen.queryByText('Distribuidora Sur')).not.toBeInTheDocument();
    expect(screen.queryByText(new RegExp(ERROR))).not.toBeInTheDocument();
    expect(pendiente()).toHaveTextContent('80.000');
  });

  it('un pago que termina con la otra a la vista no la reemplaza', async () => {
    let terminar = () => {};
    actualizarEstado.mockImplementation(() => new Promise((listo) => {
      terminar = () => listo({ ok: true, data: aDistribuidora });
    }));
    render(<Cuentas />);
    await screen.findByText('Distribuidora Sur');
    await tocar('Pagar');
    await tocar('A cobrar');
    await screen.findByText('Despensa Luz');

    await act(async () => { terminar(); });
    expect(await screen.findByText('Cuenta pagada.')).toBeInTheDocument();
    expect(screen.getByText('Despensa Luz')).toBeInTheDocument();
    expect(screen.queryByText('Distribuidora Sur')).not.toBeInTheDocument();
  });
});

describe('Cuentas — el vencimiento', () => {
  // La base guarda el día sin hora. Leído en hora universal caía a las 21:00 del
  // anterior: se veía un día antes, y desde esa noche ya figuraba vencida.
  const verLaQueVence = async (fecha_vencimiento: string) => {
    listar.mockImplementation(() => ok([{ ...aDistribuidora, fecha_vencimiento }]));
    render(<Cuentas />);
    return within((await screen.findByText('Distribuidora Sur')).closest('tr')!);
  };

  afterEach(() => { vi.useRealTimers(); });

  it('se ve el mismo día que se cargó', async () => {
    const fila = await verLaQueVence('2026-12-31');
    expect(fila.getByText('31/12/2026')).toBeInTheDocument();
  });

  it.each([
    { cuando: 'la noche anterior', ahora: '2026-12-31T01:00:00Z', dice: 'pendiente' }, // 30/12, 22:00
    { cuando: 'el mismo día, hasta el último minuto', ahora: '2027-01-01T02:59:00Z', dice: 'pendiente' }, // 31/12, 23:59
    { cuando: 'desde el día siguiente', ahora: '2027-01-01T03:00:00Z', dice: 'vencida' }, // 1/1, 00:00
  ])('$cuando figura «$dice»', async ({ ahora, dice }) => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(ahora) });
    const fila = await verLaQueVence('2026-12-31');
    expect(fila.getByText(dice)).toBeInTheDocument();
  });
});
