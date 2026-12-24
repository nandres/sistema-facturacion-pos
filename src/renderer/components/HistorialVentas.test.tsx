/**
 * @vitest-environment jsdom
 *
 * La nota de crédito que sale del Historial.
 *
 * El importe lo pone la base, que es la que lo anota en la caja y lo baja de la
 * deuda. La pantalla lo calculaba aparte, y con productos por peso podía
 * imprimir un guaraní de diferencia.
 */
import '@testing-library/jest-dom/vitest';
import { it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HistorialVentas from './HistorialVentas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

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
