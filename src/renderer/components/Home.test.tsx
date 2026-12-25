/**
 * @vitest-environment jsdom
 *
 * Qué dice el menú principal cuando no puede leer la base.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * Es lo primero que se ve al entrar. Con quedarse sin internet aseguraba
 * «CERRADA» con el turno abierto, «Vendido hoy 0» y «Nada por reponer.», y no
 * había ningún aviso.
 *
 * El stock lo lee `App`; cómo llega hasta acá se prueba en `App.test.tsx`.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Home from './Home';
import type { Arqueo } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const falla = (mensaje: string) => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje });

const turno = { id_arqueo: 7, estado: 'abierta' } as Arqueo;

const ERROR_CAJA = 'Error al consultar arqueo: TypeError: fetch failed';
const ERROR_VENTAS = 'Error al leer las ventas de hoy: TypeError: fetch failed';
const ERROR_STOCK = 'Error al consultar stock crítico: TypeError: fetch failed';
const ABRI_LA_CAJA = 'Abrí la caja antes de la primera venta del turno.';

const arqueoAbierto = vi.fn<typeof window.api.caja.arqueoAbierto>();
const vendidoHoy = vi.fn<typeof window.api.ventas.vendidoHoy>();
const irA = vi.fn();

beforeEach(() => {
  irA.mockReset();
  arqueoAbierto.mockReset().mockImplementation(() => ok(turno));
  vendidoHoy.mockReset().mockImplementation(() => ok(350000));
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = { caja: { arqueoAbierto }, ventas: { vendidoHoy } };
});

afterEach(cleanup);

const montar = (stockCritico: number | null = 0, errorStock: string | null = null) => render(
  <Home onNavigate={irA} idUsuario={1} rol="admin" stockCritico={stockCritico} errorStock={errorStock} />,
);

/** Uno de los tres recuadros de arriba, que dicen cómo está el turno. */
const recuadro = (titulo: string) => within(screen.getByText(titulo).closest<HTMLElement>('.ui-caja')!);

describe('Menú principal — el turno de caja', () => {
  it('si no se puede leer, muestra el error y no dice que está cerrada', async () => {
    arqueoAbierto.mockImplementation(() => falla(ERROR_CAJA));
    montar();

    const caja = recuadro('Turno de caja');
    expect(await caja.findByText(ERROR_CAJA)).toHaveClass('text-ui-pel');
    expect(caja.getByText('—')).toBeInTheDocument();
    expect(caja.queryByText('CERRADA')).not.toBeInTheDocument();
    expect(caja.queryByText(ABRI_LA_CAJA)).not.toBeInTheDocument();
    // Lo que sí se leyó sigue a la vista.
    expect(recuadro('Vendido hoy').getByText('350.000')).toBeInTheDocument();
  });

  it('ni ofrece abrirla: puede estar abierta', async () => {
    arqueoAbierto.mockImplementation(() => falla(ERROR_CAJA));
    montar();

    const caja = recuadro('Turno de caja');
    await caja.findByText(ERROR_CAJA);
    expect(caja.queryByRole('button', { name: 'Abrir caja' })).not.toBeInTheDocument();
    await userEvent.click(caja.getByRole('button', { name: 'Apertura y arqueo' }));
    expect(irA).toHaveBeenCalledWith('cajacontrol');
  });

  it('si de verdad está cerrada, lo dice y ofrece abrirla', async () => {
    arqueoAbierto.mockImplementation(() => ok(null));
    montar();

    const caja = recuadro('Turno de caja');
    expect(await caja.findByText('CERRADA')).toBeInTheDocument();
    expect(caja.getByText(ABRI_LA_CAJA)).toBeInTheDocument();
    expect(caja.getByRole('button', { name: 'Abrir caja' })).toBeInTheDocument();
  });
});

describe('Menú principal — lo vendido hoy', () => {
  it('si no se puede leer, muestra el error y no un cero', async () => {
    vendidoHoy.mockImplementation(() => falla(ERROR_VENTAS));
    montar();

    const ventas = recuadro('Vendido hoy');
    expect(await ventas.findByText(ERROR_VENTAS)).toHaveClass('text-ui-pel');
    expect(ventas.getByText('—')).toBeInTheDocument();
    expect(ventas.queryByText('0')).not.toBeInTheDocument();
    expect(recuadro('Turno de caja').getByText('ABIERTA')).toBeInTheDocument();
  });

  it('si de verdad no se vendió nada, dice cero', async () => {
    vendidoHoy.mockImplementation(() => ok(0));
    montar();
    expect(await recuadro('Vendido hoy').findByText('0')).toBeInTheDocument();
  });
});

it('mientras se espera la respuesta no asegura nada, ni ofrece abrir la caja', () => {
  arqueoAbierto.mockImplementation(() => new Promise(() => undefined));
  montar();

  const caja = recuadro('Turno de caja');
  expect(caja.getByText('…')).toBeInTheDocument();
  expect(caja.queryByText(ABRI_LA_CAJA)).not.toBeInTheDocument();
  expect(caja.queryByRole('button', { name: 'Abrir caja' })).not.toBeInTheDocument();
  expect(recuadro('Vendido hoy').getByText('…')).toBeInTheDocument();
});

it('si las consultas ni siquiera vuelven con un error, tampoco asegura nada', async () => {
  arqueoAbierto.mockImplementation(() => Promise.reject(new Error('sin respuesta')));
  montar();

  const caja = recuadro('Turno de caja');
  expect(await caja.findByText('Error al cargar estado de caja.')).toHaveClass('text-ui-pel');
  expect(caja.queryByText('CERRADA')).not.toBeInTheDocument();
  const ventas = recuadro('Vendido hoy');
  expect(ventas.getByText('Error al cargar las ventas de hoy.')).toHaveClass('text-ui-pel');
  expect(ventas.queryByText('0')).not.toBeInTheDocument();
});

describe('Menú principal — el stock bajo mínimo', () => {
  /** Lo que solo se puede decir si se leyó. */
  function esperarQueNoAsegureNada() {
    const stock = recuadro('Stock bajo mínimo');
    expect(stock.queryByText('0')).not.toBeInTheDocument();
    expect(stock.queryByText('Nada por reponer.')).not.toBeInTheDocument();
    expect(stock.queryByText('Productos que hay que reponer.')).not.toBeInTheDocument();
  }

  it.each([
    { que: 'nunca se pudo leer', antes: null },
    { que: 'antes no faltaba nada', antes: 0 },
  ])('si falla y $que, muestra el error y no dice que alcanza', async ({ antes }) => {
    montar(antes, ERROR_STOCK);

    const stock = recuadro('Stock bajo mínimo');
    expect(await stock.findByText(ERROR_STOCK)).toHaveClass('text-ui-pel');
    expect(stock.getByText('—')).toBeInTheDocument();
    esperarQueNoAsegureNada();
  });

  it('si falla y antes faltaba algo, lo que se sabía queda', async () => {
    montar(3, ERROR_STOCK);

    const stock = recuadro('Stock bajo mínimo');
    expect(await stock.findByText(ERROR_STOCK)).toBeInTheDocument();
    expect(stock.getByText('3')).toBeInTheDocument();
    expect(stock.getByText('Productos que hay que reponer.')).toBeInTheDocument();
    expect(stock.getByRole('button', { name: 'Ver lista' })).toBeInTheDocument();
  });

  it('mientras se espera la respuesta no asegura nada', async () => {
    montar(null);
    await recuadro('Turno de caja').findByText('ABIERTA');

    expect(recuadro('Stock bajo mínimo').getByText('…')).toBeInTheDocument();
    esperarQueNoAsegureNada();
  });

  it('si de verdad no falta nada, lo dice', async () => {
    montar(0);
    await recuadro('Turno de caja').findByText('ABIERTA');

    const stock = recuadro('Stock bajo mínimo');
    expect(stock.getByText('0')).toBeInTheDocument();
    expect(stock.getByText('Nada por reponer.')).toBeInTheDocument();
  });
});
