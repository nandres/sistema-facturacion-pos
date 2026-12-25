/**
 * @vitest-environment jsdom
 *
 * La nota de crédito que sale del Historial, y qué dice la pantalla cuando no
 * puede leer la base.
 *
 * El importe de la nota lo pone la base, que es la que lo anota en la caja y lo baja de la
 * deuda. La pantalla lo calculaba aparte, y con productos por peso podía
 * imprimir un guaraní de diferencia.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HistorialVentas from './HistorialVentas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const falla = (mensaje: string) => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje });

const venta = {
  id_venta: 7, fecha_hora: '2026-12-24T15:00:00.000Z', total_pagado: 43758,
  monto_recibido: 43758, vuelto: 0, tipo_pago: 'efectivo', estado: 'activa',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('la nota de crédito sale por lo que registró la base', async () => {
  const notaCredito = vi.fn<typeof window.api.ticket.notaCredito>(() => ok(null));
  window.api = {
    ventas: {
      listar: () => ok([venta]),
      detalle: () => ok({ venta, lineas: [
        { id_detalle: 1, codigo_barras: '2000001', nombre: 'Queso Paraguay', cantidad: 0.351, precio_unitario: 90500 },
        { id_detalle: 2, codigo_barras: '2000002', nombre: 'Jamón cocido', cantidad: 0.123, precio_unitario: 97500 },
      ] }),
    },
    devoluciones: {
      listar: () => ok([]),
      crear: () => ok({ id_devolucion: 3, total_devuelto: 31766, venta_anulada: false }),
    },
    ticket: { notaCredito },
  } as unknown as typeof window.api; // el stub cubre solo lo que esta pantalla usa
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  render(<HistorialVentas idUsuario={1} rol="admin" />);

  const usuario = userEvent.setup();
  await usuario.click(await screen.findByRole('button', { name: 'Detalle' }));
  await usuario.click(await screen.findByRole('button', { name: 'Nota de crédito' }));
  await usuario.click(screen.getAllByRole('checkbox')[1]); // el jamón se lo queda
  await usuario.click(screen.getByRole('button', { name: /^Confirmar/ }));

  await waitFor(() => expect(notaCredito).toHaveBeenCalledTimes(1));
  expect(notaCredito.mock.calls[0][0].lineas).toHaveLength(1);
  expect(notaCredito.mock.calls[0][0].total_pagado).toBe(31766);
});

// Sin internet mostraba el error y abajo aseguraba «No hay ventas registradas.» y
// «0 ventas».
describe('Historial — cuando las ventas no se pueden leer', () => {
  const ERROR = 'Error al listar ventas: TypeError: fetch failed';
  const SIGUE_LA_DE_ANTES = `No se pudo actualizar la lista: sigue con los datos de antes. ${ERROR}`;
  const NO_HAY = 'No hay ventas registradas.';

  const listar = vi.fn<typeof window.api.ventas.listar>();

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    listar.mockReset().mockImplementation(() => ok([venta]));
    window.api = {
      ventas: {
        listar,
        detalle: () => ok({ venta, lineas: [] }),
        anular: () => ok({ ...venta, estado: 'anulada' }),
      },
      devoluciones: { listar: () => ok([]) },
      archivo: { exportarVentas: () => ok({ guardado: false, ventas: 1 }) },
    } as unknown as typeof window.api; // el stub cubre solo lo que esta pantalla usa
  });

  const montar = () => render(<HistorialVentas idUsuario={1} rol="admin" />);
  const tocar = (nombre: string) => userEvent.click(screen.getByRole('button', { name: nombre }));

  /** Lo que solo se puede decir si se leyó. */
  function esperarQueNoAsegureNada() {
    expect(screen.queryByText(NO_HAY)).not.toBeInTheDocument();
    expect(screen.getByText('— ventas')).toBeInTheDocument();
  }

  it.each([
    { que: 'vuelve con un error', responde: () => falla(ERROR), dice: ERROR },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al cargar ventas.' },
  ])('si $que, lo muestra y no dice que no hay', async ({ responde, dice }) => {
    listar.mockImplementation(responde);
    montar();
    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    esperarQueNoAsegureNada();
  });

  it('mientras se espera la respuesta tampoco dice cuántas hay', async () => {
    let volver = () => {};
    listar.mockImplementation(() => new Promise((listo) => { volver = () => listo({ ok: true, data: [venta] }); }));
    montar();
    expect(screen.getByText('Cargando ventas…')).toBeInTheDocument();
    esperarQueNoAsegureNada();

    await act(async () => { volver(); });
    expect(screen.getByText('1 ventas')).toBeInTheDocument();
  });

  it('si falla al actualizar quedan las que ya se veían, y al volver se va el error', async () => {
    montar();
    await screen.findByText('43.758');

    listar.mockImplementation(() => falla(ERROR));
    await tocar('Actualizar');
    expect(await screen.findByText(SIGUE_LA_DE_ANTES)).toHaveClass('text-ui-pel');
    expect(screen.getByText('43.758')).toBeInTheDocument();
    expect(screen.getByText('1 ventas')).toBeInTheDocument();

    listar.mockImplementation(() => ok([venta, { ...venta, id_venta: 8 }]));
    await tocar('Actualizar');
    expect(await screen.findByText('2 ventas')).toBeInTheDocument();
    expect(screen.queryByText(SIGUE_LA_DE_ANTES)).not.toBeInTheDocument();
  });

  it('«Actualizar» saca el error de otra cosa', async () => {
    window.api.archivo.exportarVentas = () => falla('Error al exportar');
    montar();
    await screen.findByText('43.758');
    await tocar('Exportar a Excel');
    await screen.findByText('Error al exportar');

    await tocar('Actualizar');
    expect(screen.queryByText('Error al exportar')).not.toBeInTheDocument();
  });

  it('si no había ninguna y falla al actualizar, deja de asegurarlo', async () => {
    listar.mockImplementationOnce(() => ok([]));
    montar();
    expect(await screen.findByText(NO_HAY)).toBeInTheDocument();
    expect(screen.getByText('0 ventas')).toBeInTheDocument();

    listar.mockImplementation(() => falla(ERROR));
    await tocar('Actualizar');
    expect(await screen.findByText(ERROR)).toBeInTheDocument();
    esperarQueNoAsegureNada();
  });

  it('después de anular una, dice que la lista es la de antes: la muestra activa', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    montar();
    await screen.findByText('43.758');
    await tocar('Detalle');

    listar.mockImplementation(() => falla(ERROR));
    await userEvent.click(await screen.findByRole('button', { name: 'Anular venta' }));
    expect(await screen.findByText(SIGUE_LA_DE_ANTES)).toHaveClass('text-ui-pel');
    expect(screen.getByText(/^Venta #7 anulada\./)).toHaveClass('text-ui-ok');
    expect(screen.getByText('activa')).toBeInTheDocument();
  });

  it.each([
    {
      que: 'abrir una venta y volver',
      hacer: async () => {
        await tocar('Detalle');
        await userEvent.click(await screen.findByRole('button', { name: '← Volver al listado' }));
      },
    },
    { que: 'exportar', hacer: () => tocar('Exportar a Excel') },
  ])('$que no borra que la lista es la de antes', async ({ hacer }) => {
    montar();
    await screen.findByText('43.758');
    listar.mockImplementation(() => falla(ERROR));
    await tocar('Actualizar');
    await screen.findByText(SIGUE_LA_DE_ANTES);

    await hacer();
    expect(screen.getByText(SIGUE_LA_DE_ANTES)).toBeInTheDocument();
  });
});

// Si fallaba solo esa parte, el detalle era el de una venta sin devoluciones: volvía
// a ofrecer lo que ya se había devuelto. La base lo frena, pero recién después de
// que el cajero le contó la plata al cliente.
describe('Historial — cuando no se puede leer lo que ya se devolvió', () => {
  const ERROR = 'Error al listar devoluciones: TypeError: fetch failed';
  const listarDevoluciones = vi.fn<typeof window.api.devoluciones.listar>();
  const yaDevuelto = { total_devuelto: 18000, detalle_devoluciones: [{ codigo_barras: '7790001', cantidad: 1 }] };

  beforeEach(() => {
    listarDevoluciones.mockReset().mockImplementation(() => falla(ERROR));
    window.api = {
      ventas: {
        listar: () => ok([venta]),
        detalle: () => ok({ venta, lineas: [
          { id_detalle: 1, codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', cantidad: 2, precio_unitario: 18000 },
        ] }),
      },
      devoluciones: { listar: listarDevoluciones },
      ticket: { imprimir: () => ok(null) },
    } as unknown as typeof window.api; // el stub cubre solo lo que esta pantalla usa
  });

  async function abrirVenta() {
    await userEvent.click(await screen.findByRole('button', { name: 'Detalle' }));
    await screen.findByText('Yerba Kurupí 1kg');
  }
  const notaDeCredito = () => screen.getByRole('button', { name: 'Nota de crédito' });
  const devuelto = () => screen.queryByText('Devuelto', { selector: '.ui-caja-tit' })?.closest('.ui-caja');

  it('muestra el error, y no ofrece devolver', async () => {
    render(<HistorialVentas idUsuario={1} rol="admin" />);
    await abrirVenta();

    expect(screen.getByText(ERROR)).toHaveClass('text-ui-pel');
    expect(notaDeCredito()).toBeDisabled();
    expect(notaDeCredito()).toHaveAttribute('title', 'No se pudo leer lo que ya se devolvió.');
    expect(devuelto()).toHaveTextContent('—');
  });

  it('el error no tapa que el ticket se reimprimió', async () => {
    render(<HistorialVentas idUsuario={1} rol="admin" />);
    await abrirVenta();

    await userEvent.click(screen.getByRole('button', { name: 'Reimprimir ticket' }));
    expect(await screen.findByText('Reimpresión enviada.')).toBeInTheDocument();
    expect(screen.getByText(ERROR)).toBeInTheDocument();
    expect(notaDeCredito()).toBeDisabled();
  });

  it('al abrirla de nuevo, si se pudo leer, ofrece solo lo que queda', async () => {
    render(<HistorialVentas idUsuario={1} rol="admin" />);
    await abrirVenta();
    await userEvent.click(screen.getByRole('button', { name: '← Volver al listado' }));

    listarDevoluciones.mockImplementation(() => ok([yaDevuelto]));
    await abrirVenta();
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
    expect(devuelto()).toHaveTextContent('−18.000');
    await userEvent.click(notaDeCredito());
    expect(screen.getByRole('button', { name: /^Confirmar/ })).toHaveTextContent('18.000');
  });

  it('en una sin devoluciones, si se pudo leer, no dice nada de lo devuelto', async () => {
    listarDevoluciones.mockImplementation(() => ok([]));
    render(<HistorialVentas idUsuario={1} rol="admin" />);
    await abrirVenta();
    expect(devuelto()).toBeUndefined();
    expect(notaDeCredito()).toBeEnabled();
  });
});
