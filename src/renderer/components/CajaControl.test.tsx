/**
 * @vitest-environment jsdom
 *
 * Qué dice Apertura y arqueo cuando no puede leer los movimientos del turno.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * Si fallaba solo esa lectura, la pantalla decía «Sin movimientos registrados en
 * este turno», también a quien acababa de cargar un retiro. Así se lo carga dos
 * veces, y el arqueo no cierra.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CajaControl from './CajaControl';
import type { Arqueo, MovimientoCaja, ResumenTurno } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

const turno: Arqueo = {
  id_arqueo: 7, fecha_apertura: '2026-12-24T12:00:00Z', fecha_cierre: null,
  fondo_inicial: 100000, fondo_declarado: null, total_efectivo: 0, total_tarjeta: 0,
  total_transferencia: 0, total_mixto: 0, total_ventas: 0, esperado_efectivo: null,
  diferencia: null, estado: 'abierta',
};
const resumen: ResumenTurno = {
  id_arqueo: 7, total_efectivo: 0, total_tarjeta: 0, total_transferencia: 0,
  total_mixto: 0, total_ventas: 0, entradas: 50000, retiros: 0, esperado_efectivo: 150000,
};
const entrada: MovimientoCaja = {
  id_movimiento: 1, id_arqueo: 7, tipo: 'entrada', monto: 50000, concepto: 'Cambio', fecha: '2026-12-24T12:30:00Z',
};

const ERROR = 'Error al listar movimientos: TypeError: fetch failed';
const NO_HUBO = 'Sin movimientos registrados en este turno.';

const listarMovimientos = vi.fn<typeof window.api.caja.listarMovimientos>();

beforeEach(() => {
  listarMovimientos.mockReset().mockImplementation(() => ok([]));
  const api = {
    caja: {
      arqueoAbierto: () => ok(turno),
      resumenTurno: () => ok(resumen),
      registrarMovimiento: (_id: number, tipo: string, monto: number) => ok({ id_movimiento: 2, tipo, monto }),
      listarMovimientos,
    },
  };
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = api;
});

afterEach(cleanup);

const falla = () => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje: ERROR });

describe('Apertura y arqueo — los movimientos del turno', () => {
  it('si falla solo esa lectura, muestra el error y no dice que no hubo', async () => {
    listarMovimientos.mockImplementation(falla);
    render(<CajaControl idUsuario={1} />);

    expect(await screen.findByText(ERROR)).toHaveClass('text-ui-pel');
    expect(screen.queryByText(NO_HUBO)).not.toBeInTheDocument();
    // Los totales sí se leyeron: siguen a la vista.
    expect(screen.getByText('150.000')).toBeInTheDocument();
  });

  it('tampoco lo dice si la consulta ni siquiera vuelve con un error', async () => {
    listarMovimientos.mockImplementation(() => Promise.reject(new Error('sin respuesta')));
    render(<CajaControl idUsuario={1} />);

    expect(await screen.findByText('Error al cargar movimientos.')).toHaveClass('text-ui-pel');
    expect(screen.queryByText(NO_HUBO)).not.toBeInTheDocument();
  });

  it('después de cargar un retiro, el error es de la lista y no del retiro', async () => {
    listarMovimientos.mockImplementationOnce(() => ok([entrada]));
    render(<CajaControl idUsuario={1} />);
    expect(await screen.findByText('Cambio')).toBeInTheDocument();

    listarMovimientos.mockImplementation(falla);
    await userEvent.click(screen.getByRole('button', { name: 'Retiro de efectivo' }));
    await userEvent.type(screen.getByLabelText('Monto (Gs.)'), '20000{Enter}');

    expect(await screen.findByText(ERROR)).toHaveClass('text-ui-pel');
    expect(screen.getByText('Retirada de 20.000 registrada.')).toHaveClass('text-ui-ok');
    // La de antes no tiene ese retiro: a la vista, parecería que no entró.
    expect(screen.queryByText('Cambio')).not.toBeInTheDocument();
    expect(screen.queryByText(NO_HUBO)).not.toBeInTheDocument();

    listarMovimientos.mockImplementation(() => ok([entrada]));
    await userEvent.click(screen.getByRole('button', { name: 'Entrada de efectivo' }));
    await userEvent.type(screen.getByLabelText('Monto (Gs.)'), '5000{Enter}');
    expect(await screen.findByText('Cambio')).toBeInTheDocument();
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
  });

  it('si de verdad no hubo ninguno, lo dice', async () => {
    render(<CajaControl idUsuario={1} />);
    expect(await screen.findByText(NO_HUBO)).toBeInTheDocument();
  });
});
