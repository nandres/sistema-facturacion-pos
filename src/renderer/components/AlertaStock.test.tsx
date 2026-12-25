/**
 * @vitest-environment jsdom
 *
 * Qué dice Control de stock, y su ventana de Rubros, cuando no puede leer la base.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * Con quedarse sin internet alcanzaba para que la pantalla asegurara «0 por
 * reponer» y «Todos los productos tienen stock suficiente», y nadie salía a
 * comprar lo que faltaba. «Lista de compras», si le llegaba un error, se lo
 * callaba.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import AlertaStock from './AlertaStock';
import type { ProductoFaltante } from '../../shared/types/productos';
import type { ProductoAlertaStock } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const falla = (mensaje: string) => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje });

const yerba: ProductoAlertaStock = { codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', stock: 2, precio_venta: 18000 };
const pedirYerba: ProductoFaltante = { codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', stock: 2, stock_minimo: 5, cantidad_necesaria: 3 };

const ERROR_STOCK = 'Error al consultar stock crítico: TypeError: fetch failed';
const ERROR_LISTA = 'Error al armar la lista: TypeError: fetch failed';

const critico = vi.fn<typeof window.api.stock.critico>();
const listaCompras = vi.fn<typeof window.api.stock.listaCompras>();

beforeEach(() => {
  critico.mockReset().mockImplementation(() => ok([]));
  listaCompras.mockReset().mockImplementation(() => ok({ productos: [], total: 0 }));
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = { stock: { critico, listaCompras } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const tocar = (nombre: string) => userEvent.click(screen.getByRole('button', { name: nombre }));

/** Está solo en la ventana de la lista de compras. */
const IMPRIMIR = { name: 'Imprimir lista' };

/** Lo que la pantalla solo puede decir si leyó la base. */
function esperarQueNoAsegureNada() {
  expect(screen.queryByText('Todos los productos tienen stock suficiente.')).not.toBeInTheDocument();
  expect(screen.queryByText('0 por reponer')).not.toBeInTheDocument();
}

describe('Control de stock — la lista de lo que falta', () => {
  it('si no se puede leer, muestra el error y no dice que alcanza', async () => {
    critico.mockImplementation(() => falla(ERROR_STOCK));
    render(<AlertaStock />);

    expect(await screen.findByText(ERROR_STOCK)).toHaveClass('text-ui-pel');
    esperarQueNoAsegureNada();
  });

  it('tampoco lo dice si la consulta ni siquiera vuelve con un error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    critico.mockImplementation(() => Promise.reject(new Error('sin respuesta')));
    render(<AlertaStock />);

    expect(await screen.findByText('Error al cargar el stock.')).toHaveClass('text-ui-pel');
    esperarQueNoAsegureNada();
  });

  it('mientras se espera la primera respuesta tampoco dice que no falta nada', async () => {
    let volver = () => {};
    critico.mockImplementation(() => new Promise((listo) => { volver = () => listo({ ok: true, data: [yerba] }); }));
    render(<AlertaStock />);
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    expect(screen.getByText('— por reponer')).toBeInTheDocument();
    esperarQueNoAsegureNada();

    await act(async () => { volver(); });
    expect(screen.getByText('1 por reponer')).toBeInTheDocument();
  });

  it('«Actualizar» sigue sin asegurar nada mientras espera, y si sale bien saca el error', async () => {
    critico.mockImplementationOnce(() => falla(ERROR_STOCK));
    render(<AlertaStock />);
    await screen.findByText(ERROR_STOCK);

    let volver = () => {};
    critico.mockImplementation(() => new Promise((listo) => { volver = () => listo({ ok: true, data: [yerba] }); }));
    await tocar('Actualizar');
    esperarQueNoAsegureNada();

    volver();
    expect(await screen.findByText('Yerba Kurupí 1kg')).toBeInTheDocument();
    expect(screen.getByText('1 por reponer')).toBeInTheDocument();
    expect(screen.queryByText(ERROR_STOCK)).not.toBeInTheDocument();
  });

  it('si falla al actualizar, la lista que ya se veía queda', async () => {
    critico.mockImplementationOnce(() => ok([yerba]));
    render(<AlertaStock />);
    await screen.findByText('Yerba Kurupí 1kg');

    critico.mockImplementation(() => falla(ERROR_STOCK));
    await tocar('Actualizar');
    expect(await screen.findByText(ERROR_STOCK)).toBeInTheDocument();
    expect(screen.getByText('Yerba Kurupí 1kg')).toBeInTheDocument();
    expect(screen.getByText('1 por reponer')).toBeInTheDocument();
  });

  it('si no faltaba nada y falla al actualizar, deja de asegurarlo', async () => {
    render(<AlertaStock />);
    expect(await screen.findByText('Todos los productos tienen stock suficiente.')).toBeInTheDocument();
    expect(screen.getByText('0 por reponer')).toBeInTheDocument();

    critico.mockImplementation(() => falla(ERROR_STOCK));
    await tocar('Actualizar');
    expect(await screen.findByText(ERROR_STOCK)).toBeInTheDocument();
    esperarQueNoAsegureNada();
  });
});

describe('Control de stock — «Lista de compras»', () => {
  it.each([
    { que: 'vuelve con un error', responde: () => falla(ERROR_LISTA), dice: ERROR_LISTA },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al generar la lista de compras.' },
  ])('si $que, lo muestra y no abre la lista', async ({ responde, dice }) => {
    listaCompras.mockImplementation(responde);
    render(<AlertaStock />);
    await tocar('Lista de compras');

    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    expect(screen.queryByRole('button', IMPRIMIR)).not.toBeInTheDocument();
  });

  it('si después sale bien, abre la lista y saca el error', async () => {
    listaCompras.mockImplementationOnce(() => falla(ERROR_LISTA));
    render(<AlertaStock />);
    await tocar('Lista de compras');
    await screen.findByText(ERROR_LISTA);

    listaCompras.mockImplementation(() => ok({ productos: [pedirYerba], total: 1 }));
    await tocar('Lista de compras');
    expect(await screen.findByRole('button', IMPRIMIR)).toBeInTheDocument();
    expect(screen.getByText('Yerba Kurupí 1kg')).toBeInTheDocument();
    expect(screen.queryByText(ERROR_LISTA)).not.toBeInTheDocument();
  });

  it('«Actualizar» también saca el error', async () => {
    listaCompras.mockImplementation(() => falla(ERROR_LISTA));
    render(<AlertaStock />);
    await tocar('Lista de compras');
    await screen.findByText(ERROR_LISTA);

    await tocar('Actualizar');
    expect(await screen.findByText('Todos los productos tienen stock suficiente.')).toBeInTheDocument();
    expect(screen.queryByText(ERROR_LISTA)).not.toBeInTheDocument();
  });

  it('que salga bien no tapa que el stock no se pudo leer', async () => {
    critico.mockImplementation(() => falla(ERROR_STOCK));
    listaCompras.mockImplementation(() => ok({ productos: [pedirYerba], total: 1 }));
    render(<AlertaStock />);
    await screen.findByText(ERROR_STOCK);

    await tocar('Lista de compras');
    await screen.findByRole('button', IMPRIMIR);
    expect(screen.getByText(ERROR_STOCK)).toBeInTheDocument();
    esperarQueNoAsegureNada();
  });
});

// La caja guarda el catálogo para cuando no hay internet, así que esto se ve solo si
// todavía no guardó ninguno. Decía «Sin rubros cargados.», y se los cargaba de nuevo.
describe('Control de stock — los rubros', () => {
  const ERROR = 'Error al listar categorías: TypeError: fetch failed';
  const NO_HAY = 'Sin rubros cargados.';
  const almacen = { id_categoria: 1, nombre: 'Almacén', color: '#336699' };

  const listar = vi.fn<typeof window.api.categorias.listar>();

  beforeEach(() => {
    listar.mockReset().mockImplementation(() => ok([almacen]));
    // @ts-expect-error el stub cubre solo lo que esta pantalla usa
    window.api.categorias = { listar, crear: () => ok(almacen) };
  });

  async function abrir() {
    render(<AlertaStock />);
    await tocar('Rubros');
    return within(screen.getByText('Rubros dados de alta').closest<HTMLElement>('.ui-caja')!);
  }

  it.each([
    { que: 'vuelve con un error', responde: () => falla(ERROR), dice: ERROR },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al cargar los rubros.' },
  ])('si $que, lo muestra y no dice que no hay', async ({ responde, dice }) => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    listar.mockImplementation(responde);
    const rubros = await abrir();
    expect(await rubros.findByText(dice)).toHaveClass('text-ui-pel');
    expect(rubros.queryByText(NO_HAY)).not.toBeInTheDocument();
  });

  it('si falla después de agregar uno, los que ya se veían quedan', async () => {
    const rubros = await abrir();
    await rubros.findByText('Almacén');

    listar.mockImplementation(() => falla(ERROR));
    await userEvent.type(screen.getByLabelText('Nombre del rubro'), 'Bebidas');
    await tocar('Agregar');
    expect(await rubros.findByText(`No se pudo actualizar la lista: sigue con los datos de antes. ${ERROR}`)).toHaveClass('text-ui-pel');
    expect(rubros.getByText('Almacén')).toBeInTheDocument();
  });

  it('al abrirla de nuevo, si se pudo leer, el error se va', async () => {
    listar.mockImplementationOnce(() => falla(ERROR));
    const rubros = await abrir();
    await rubros.findByText(ERROR);
    await userEvent.click(screen.getAllByRole('button', { name: 'Cerrar' })[0]);

    await tocar('Rubros');
    expect(await screen.findByText('Almacén')).toBeInTheDocument();
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
  });

  it('si de verdad no hay ninguno, lo dice', async () => {
    listar.mockImplementation(() => ok([]));
    const rubros = await abrir();
    expect(await rubros.findByText(NO_HAY)).toBeInTheDocument();
  });
});
