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
const listar = vi.fn(() => ok([cliente(1, 'Almacén Itá'), cliente(2, 'Despensa Luz')]));
const cobrar = vi.fn((_id: number, _monto: number) => ok(null));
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
});
