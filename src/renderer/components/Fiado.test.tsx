/**
 * @vitest-environment jsdom
 *
 * El cobro y la baja de un cliente en Cuenta corriente.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * «Eliminar» pide confirmar, y mientras tanto cualquier Enter de la pantalla
 * contaba como confirmación. Si no se confirmaba y se seguía con otra cosa, el
 * Enter con el que se cobraba una deuda daba de baja al primero.
 *
 * Y si la lista no se podía leer, la pantalla decía que nadie debía nada.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Fiado from './Fiado';
import type { ClienteFiado } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

const cliente = (id_cliente: number, nombre: string): ClienteFiado => ({
  id_cliente, nombre, ruc: null, telefono: null, direccion: null,
  limite_credito: 500000, saldo_deudor: 100000, activo: true,
});

const eliminar = vi.fn((_id: number) => ok(null));
const listar = vi.fn<typeof window.api.clientes.listar>();
const cobrar = vi.fn<typeof window.api.clientes.registrarAmortizacion>(() => ok(null));
const crear = vi.fn(() => ok({ id_cliente: 3, nombre: 'Nuevo' }));

beforeEach(async () => {
  vi.clearAllMocks();
  listar.mockImplementation(() => ok([cliente(1, 'Almacén Itá'), cliente(2, 'Despensa Luz')]));
  const api = {
    clientes: {
      listar, eliminar, registrarAmortizacion: cobrar, crear,
    },
  };
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = api;
  render(<Fiado />);
  await screen.findByText('Almacén Itá');
});

afterEach(cleanup);

const enLaFilaDe = (nombre: string, boton: string) =>
  within(screen.getByText(nombre, { selector: 'td' }).closest('tr')!).getByRole('button', { name: boton });

// Después de cobrar se vuelve a pedir la lista, y con la red lenta tarda. En ese
// rato el cajero ya está con el siguiente: ni se le puede ignorar el Enter ni
// devolverlo al cliente anterior, que es a quien le terminaría cobrando.
describe('Cuenta corriente — cobrar a dos seguidos', () => {
  it('el segundo cobro es del segundo cliente, aunque la lista no haya vuelto', async () => {
    const usuario = userEvent.setup();
    const pendientes: (() => void)[] = [];
    listar.mockImplementation(() => new Promise((listo) => {
      pendientes.push(() => listo({ ok: true, data: [{ ...cliente(1, 'Almacén Itá'), saldo_deudor: 95000 }, cliente(2, 'Despensa Luz')] }));
    }));

    await usuario.click(enLaFilaDe('Almacén Itá', 'Cobrar'));
    await usuario.type(screen.getByLabelText('Monto a cobrar (Gs.)'), '5000{Enter}');
    await waitFor(() => expect(cobrar).toHaveBeenCalledTimes(1));
    await usuario.click(enLaFilaDe('Despensa Luz', 'Cobrar'));
    await usuario.type(screen.getByLabelText('Monto a cobrar (Gs.)'), '7000{Enter}');
    await waitFor(() => expect(cobrar).toHaveBeenCalledTimes(2));
    await act(async () => { pendientes.forEach((volver) => volver()); });

    expect(cobrar.mock.calls).toEqual([[1, 5000], [2, 7000]]);
    expect(within(screen.getByRole('complementary')).getByText('Despensa Luz')).toBeInTheDocument();
  });

  it('el que se cobró queda elegido, con la deuda que le queda', async () => {
    const usuario = userEvent.setup();
    await usuario.click(enLaFilaDe('Almacén Itá', 'Cobrar'));
    listar.mockImplementation(() => ok([{ ...cliente(1, 'Almacén Itá'), saldo_deudor: 95000 }, cliente(2, 'Despensa Luz')]));
    await usuario.type(screen.getByLabelText('Monto a cobrar (Gs.)'), '5000{Enter}');

    expect(await within(screen.getByRole('complementary')).findByText('95.000')).toBeInTheDocument();
  });
});

describe('Cuenta corriente — dar de baja a un cliente', () => {
  it('cobrarle a otro con Enter no da de baja al que quedó sin confirmar', async () => {
    const usuario = userEvent.setup();
    await usuario.click(enLaFilaDe('Almacén Itá', 'Eliminar'));
    await usuario.click(enLaFilaDe('Despensa Luz', 'Cobrar'));
    await usuario.type(screen.getByLabelText('Monto a cobrar (Gs.)'), '5000{Enter}');

    await waitFor(() => expect(cobrar).toHaveBeenCalledWith(2, 5000));
    expect(eliminar).not.toHaveBeenCalled();
    expect(await screen.findByText('Pago de 5.000 registrado')).toBeInTheDocument();
    // Y no queda esperando un clic: pasar a cobrar es no haber confirmado.
    expect(enLaFilaDe('Almacén Itá', 'Eliminar')).toBeInTheDocument();
  });

  it('dar de alta a uno con Enter tampoco', async () => {
    const usuario = userEvent.setup();
    await usuario.click(enLaFilaDe('Almacén Itá', 'Eliminar'));
    await usuario.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
    await usuario.type(screen.getByLabelText('Nombre *'), 'Nuevo');
    await usuario.type(screen.getByLabelText('Límite de crédito (Gs.)'), '100000{Enter}');

    await waitFor(() => expect(crear).toHaveBeenCalled());
    expect(eliminar).not.toHaveBeenCalled();
  });

  it('confirmar sigue andando, con el mouse y con el teclado', async () => {
    const usuario = userEvent.setup();
    await usuario.click(enLaFilaDe('Almacén Itá', 'Eliminar'));
    await usuario.click(enLaFilaDe('Almacén Itá', '¿Confirmar?'));
    expect(eliminar.mock.calls).toEqual([[1]]);

    await usuario.click(enLaFilaDe('Despensa Luz', 'Eliminar'));
    await usuario.keyboard('{Enter}');
    expect(eliminar.mock.calls).toEqual([[1], [2]]);
  });

  it('Escape cancela la baja', async () => {
    const usuario = userEvent.setup();
    await usuario.click(enLaFilaDe('Almacén Itá', 'Eliminar'));
    await usuario.keyboard('{Escape}');
    expect(enLaFilaDe('Almacén Itá', 'Eliminar')).toBeInTheDocument();
    expect(eliminar).not.toHaveBeenCalled();
  });

  // La lista puede ser de antes de una venta fiada en otra caja: muestra que no
  // debe nada, y la base dice que sí.
  it('si la base no lo deja porque debe, dice por qué y muestra la deuda de ahora', async () => {
    const usuario = userEvent.setup();
    const dice = 'No se puede eliminar a "Almacén Itá": debe 100.000. Cobrale la deuda primero.';
    cleanup();
    listar.mockImplementationOnce(() => ok([{ ...cliente(1, 'Almacén Itá'), saldo_deudor: 0 }]));
    eliminar.mockImplementationOnce(() => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje: dice }) as never);
    render(<Fiado />);
    await screen.findByText('Almacén Itá');
    expect(within(screen.getByText('Almacén Itá').closest('tr')!).queryByRole('button', { name: 'Cobrar' })).not.toBeInTheDocument();

    await usuario.click(enLaFilaDe('Almacén Itá', 'Eliminar'));
    await usuario.click(enLaFilaDe('Almacén Itá', '¿Confirmar?'));

    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    await waitFor(() => expect(enLaFilaDe('Almacén Itá', 'Cobrar')).toBeInTheDocument());
    expect(screen.queryByText(/eliminado$/)).not.toBeInTheDocument();
  });
});

// Sin internet la lectura tarda siete segundos en fallar, y el aviso de que el
// cobro entró dura tres. Con la deuda vieja en la lista y un error solo al lado,
// parece que no entró: se lo cobran otra vez.
describe('Cuenta corriente — cuando la lista no se puede leer', () => {
  const ERROR = 'Error al listar clientes: TypeError: fetch failed';
  const SIGUE_LA_DE_ANTES = `No se pudo actualizar la lista: sigue con los datos de antes. ${ERROR}`;
  const fallo = { ok: false as const, codigo: 'UNKNOWN', mensaje: ERROR };

  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });
  afterEach(() => { vi.useRealTimers(); });

  const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const alguien = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  type Usuario = ReturnType<typeof alguien>;

  async function cobrarle(usuario: Usuario, nombre: string, monto: string) {
    await usuario.click(enLaFilaDe(nombre, 'Cobrar'));
    await usuario.type(screen.getByLabelText('Monto a cobrar (Gs.)'), `${monto}{Enter}`);
  }

  it.each([
    { que: 'vuelve con un error', responde: () => Promise.resolve(fallo), dice: ERROR },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al cargar clientes.' },
  ])('al entrar, si $que, lo muestra y no dice que nadie debe', async ({ responde, dice }) => {
    cleanup();
    listar.mockImplementation(responde);
    render(<Fiado />);

    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    expect(screen.queryByText('Sin clientes con crédito habilitado.')).not.toBeInTheDocument();
    expect(screen.getByText('Deuda total').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('clientes con crédito habilitado.')).toHaveTextContent('— clientes con crédito habilitado.');
    // Y no se va solo, como los demás avisos: atrás no hay nada leído.
    await pasar(10000);
    expect(screen.getByText(dice)).toBeInTheDocument();
  });

  it.each([
    {
      que: 'cobrar', aviso: 'Pago de 5.000 registrado',
      hacer: (usuario: Usuario) => cobrarle(usuario, 'Almacén Itá', '5000'),
    },
    {
      que: 'dar de alta', aviso: 'Cliente creado',
      hacer: async (usuario: Usuario) => {
        await usuario.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
        await usuario.type(screen.getByLabelText('Nombre *'), 'Nuevo');
        await usuario.click(screen.getByRole('button', { name: 'Guardar cliente' }));
      },
    },
    {
      que: 'dar de baja', aviso: 'Cliente "Almacén Itá" eliminado',
      hacer: async (usuario: Usuario) => {
        await usuario.click(enLaFilaDe('Almacén Itá', 'Eliminar'));
        await usuario.click(enLaFilaDe('Almacén Itá', '¿Confirmar?'));
      },
    },
  ])('después de $que quedan la lista y el aviso de que salió bien', async ({ aviso, hacer }) => {
    let fallar = () => {};
    listar.mockImplementation(() => new Promise((listo) => { fallar = () => listo(fallo); }));
    await hacer(alguien());
    await pasar(5000);
    expect(screen.getByText(aviso)).toHaveClass('text-ui-ok');

    await act(async () => { fallar(); });
    expect(screen.getByText(SIGUE_LA_DE_ANTES)).toHaveClass('text-ui-pel');
    expect(screen.getByText(aviso)).toHaveClass('text-ui-ok');
    expect(screen.getByText('Almacén Itá', { selector: 'td' })).toBeInTheDocument();
    expect(screen.getByText('Despensa Luz', { selector: 'td' })).toBeInTheDocument();
    expect(screen.getByText('Deuda total').nextElementSibling).toHaveTextContent('200.000');
  });

  it('el aviso de un cobro no queda al lado del siguiente, si ese no entró', async () => {
    const usuario = alguien();
    listar.mockImplementation(() => Promise.resolve(fallo));
    await cobrarle(usuario, 'Almacén Itá', '5000');
    expect(await screen.findByText(SIGUE_LA_DE_ANTES)).toBeInTheDocument();

    cobrar.mockImplementationOnce(() => Promise.resolve({ ...fallo, mensaje: 'Error al registrar amortización' }));
    await cobrarle(usuario, 'Despensa Luz', '7000');
    expect(await screen.findByText('Error al registrar amortización')).toHaveClass('text-ui-pel');
    await pasar(5000);
    expect(screen.queryByText('Pago de 5.000 registrado')).not.toBeInTheDocument();
    expect(screen.queryByText('Error al registrar amortización')).not.toBeInTheDocument();
    expect(screen.getByText(SIGUE_LA_DE_ANTES)).toBeInTheDocument();
  });

  it('cuando la lista vuelve, el error se va y el aviso dura lo de siempre', async () => {
    const usuario = alguien();
    listar.mockImplementationOnce(() => Promise.resolve(fallo));
    await cobrarle(usuario, 'Almacén Itá', '5000');
    expect(await screen.findByText(SIGUE_LA_DE_ANTES)).toBeInTheDocument();

    await cobrarle(usuario, 'Despensa Luz', '7000');
    expect(await screen.findByText('Pago de 7.000 registrado')).toBeInTheDocument();
    expect(screen.queryByText(SIGUE_LA_DE_ANTES)).not.toBeInTheDocument();
    await pasar(3000);
    expect(screen.queryByText('Pago de 7.000 registrado')).not.toBeInTheDocument();
  });

  it('una lectura vieja que falla tarde no dice que la lista nueva es la de antes', async () => {
    const usuario = alguien();
    let fallarLaVieja = () => {};
    listar.mockImplementationOnce(() => new Promise((listo) => { fallarLaVieja = () => listo(fallo); }));
    await cobrarle(usuario, 'Almacén Itá', '5000');
    await cobrarle(usuario, 'Despensa Luz', '7000');
    await pasar(5000);

    await act(async () => { fallarLaVieja(); });
    expect(listar).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(SIGUE_LA_DE_ANTES)).not.toBeInTheDocument();
  });
});

// Sin internet son unos siete segundos: alcanza para leer que nadie debe nada.
describe('Cuenta corriente — mientras se espera la lista', () => {
  const NO_HAY = 'Sin clientes con crédito habilitado.';

  /** Deja la lectura en camino y devuelve cómo hacer que conteste. */
  function enCamino() {
    let volver = (_data: ClienteFiado[]): void => undefined;
    listar.mockImplementationOnce(() => new Promise((listo) => { volver = (data) => listo({ ok: true, data }); }));
    return (data: ClienteFiado[]) => act(async () => volver(data));
  }

  it('la primera vez no dice que nadie debe', async () => {
    cleanup();
    const volver = enCamino();
    render(<Fiado />);
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    expect(screen.queryByText(NO_HAY)).not.toBeInTheDocument();
    expect(screen.getByText('Deuda total').nextElementSibling).toHaveTextContent('—');
    expect(screen.getByText('clientes con crédito habilitado.')).toHaveTextContent('— clientes con crédito habilitado.');

    await volver([cliente(1, 'Almacén Itá')]);
    expect(screen.getByText('Deuda total').nextElementSibling).toHaveTextContent('100.000');
    expect(screen.queryByText('Cargando…')).not.toBeInTheDocument();
  });

  it('si de verdad no hay ninguno, lo dice', async () => {
    cleanup();
    listar.mockImplementation(() => ok([]));
    render(<Fiado />);
    expect(await screen.findByText(NO_HAY)).toBeInTheDocument();
    expect(screen.getByText('Deuda total').nextElementSibling).toHaveTextContent('0');
  });

  it('si no había ninguno, deja de asegurarlo mientras se vuelve a leer', async () => {
    cleanup();
    listar.mockImplementationOnce(() => ok([]));
    render(<Fiado />);
    await screen.findByText(NO_HAY);

    const volver = enCamino();
    await userEvent.click(screen.getByRole('button', { name: 'Nuevo cliente' }));
    await userEvent.type(screen.getByLabelText('Nombre *'), 'Nuevo');
    await userEvent.click(screen.getByRole('button', { name: 'Guardar cliente' }));
    expect(await screen.findByText('Cargando…')).toBeInTheDocument();
    expect(screen.queryByText(NO_HAY)).not.toBeInTheDocument();
    await volver([cliente(3, 'Nuevo')]);
    expect(screen.getByText('Nuevo', { selector: 'td' })).toBeInTheDocument();
  });

  it('con una a la vista, la deja mientras se vuelve a leer', async () => {
    const volver = enCamino();
    await userEvent.click(enLaFilaDe('Almacén Itá', 'Cobrar'));
    await userEvent.type(screen.getByLabelText('Monto a cobrar (Gs.)'), '5000{Enter}');
    expect(await screen.findByText('Pago de 5.000 registrado')).toBeInTheDocument();
    expect(screen.getByText('Despensa Luz', { selector: 'td' })).toBeInTheDocument();
    expect(screen.queryByText('Cargando…')).not.toBeInTheDocument();
    await volver([cliente(2, 'Despensa Luz')]);
  });
});
