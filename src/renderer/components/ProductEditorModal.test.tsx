/**
 * @vitest-environment jsdom
 *
 * Qué se guarda al editar un producto, y qué dice la búsqueda cuando no puede leer
 * la base.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * La ventana mandaba siempre el stock, aunque solo se hubiera tocado el precio.
 * Ese stock es el de cuando se buscó el producto: lo que se vendía mientras la
 * ventana estaba abierta volvía a aparecer como si no se hubiera vendido.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ProductEditorModal from './ProductEditorModal';
import type { ActualizarProductoInput, CrearProductoInput, Producto } from '../../shared/types/productos';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

const yerba: Producto = {
  codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', precio_venta: 18000,
  precio_costo: 12000, stock: 8, iva: 10, id_categoria: null,
};

const actualizar = vi.fn((_codigo: string, _cambios: ActualizarProductoInput) => ok(null));
const crear = vi.fn((_input: CrearProductoInput) => ok(yerba));

beforeEach(() => {
  vi.clearAllMocks();
  const api = {
    categorias: { listar: () => ok([]) },
    productos: { listar: () => ok([yerba]), actualizar, crear },
  };
  // @ts-expect-error el stub cubre solo lo que esta ventana usa
  window.api = api;
});

afterEach(cleanup);

async function cambiar(rotulo: string, valor: string) {
  const usuario = userEvent.setup();
  const campo = screen.getByLabelText(rotulo);
  await usuario.clear(campo);
  await usuario.type(campo, valor);
}

async function editarYerba() {
  const usuario = userEvent.setup();
  render(<ProductEditorModal onCerrar={() => {}} />);
  await usuario.type(screen.getByRole('textbox'), 'yerba');
  await usuario.click(await screen.findByText('Yerba Kurupí 1kg'));
}

async function guardar(boton: string) {
  await userEvent.setup().click(screen.getByRole('button', { name: boton }));
}

describe('ProductEditorModal — el stock al guardar', () => {
  it('cambiar solo el precio no manda el stock', async () => {
    await editarYerba();
    await cambiar('Precio de venta (Gs.)', '19500');
    await guardar('Guardar cambios');

    await waitFor(() => expect(actualizar).toHaveBeenCalledTimes(1));
    const [codigo, cambios] = actualizar.mock.calls[0];
    expect(codigo).toBe('7790001');
    expect(cambios).toMatchObject({ nombre: 'Yerba Kurupí 1kg', precio_venta: 19500, precio_costo: 12000, iva: 10 });
    expect(cambios).not.toHaveProperty('stock');
  });

  it('si lo corrigen a mano, se guarda lo que escribieron', async () => {
    await editarYerba();
    await cambiar('Stock', '20');
    await guardar('Guardar cambios');

    await waitFor(() => expect(actualizar).toHaveBeenCalledTimes(1));
    expect(actualizar.mock.calls[0][1]).toMatchObject({ stock: 20, precio_venta: 18000 });
  });

  it('dejarlo en cero también es corregirlo', async () => {
    await editarYerba();
    await cambiar('Stock', '0');
    await guardar('Guardar cambios');

    await waitFor(() => expect(actualizar).toHaveBeenCalledTimes(1));
    expect(actualizar.mock.calls[0][1]).toHaveProperty('stock', 0);
  });

  it('un producto nuevo lleva su stock inicial, aunque sea cero', async () => {
    render(<ProductEditorModal onCerrar={() => {}} codigoInicial="7790002" />);
    await cambiar('Nombre del producto', 'Azúcar 1kg');
    await guardar('Crear producto');

    await waitFor(() => expect(crear).toHaveBeenCalledTimes(1));
    expect(crear.mock.calls[0][0]).toMatchObject({ codigo_barras: '7790002', stock: 0 });
  });
});

// Sin internet decía «Sin resultados.»: parece que el producto no existe, y se lo
// carga de nuevo.
describe('ProductEditorModal — buscar sin poder leer la base', () => {
  const ERROR = 'Error al listar productos: TypeError: fetch failed';
  const NO_HAY = 'Sin resultados.';
  const azucar: Producto = { ...yerba, codigo_barras: '7790002', nombre: 'Azúcar 1kg' };
  const fallo = { ok: false as const, codigo: 'UNKNOWN', mensaje: ERROR };

  const listar = vi.fn<typeof window.api.productos.listar>();

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    listar.mockReset().mockImplementation(() => ok([yerba]));
    window.api.productos.listar = listar;
    render(<ProductEditorModal onCerrar={() => {}} />);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const escribir = (texto: string) => userEvent.type(screen.getByRole('textbox'), texto);

  /** Busca y espera a que salga el pedido. Devuelve cómo hacer que conteste. */
  async function buscar(texto: string) {
    let contestar = (_r: Awaited<ReturnType<typeof listar>>): void => undefined;
    listar.mockImplementationOnce(() => new Promise((listo) => { contestar = listo; }));
    const antes = listar.mock.calls.length;
    await escribir(texto);
    await waitFor(() => expect(listar).toHaveBeenCalledTimes(antes + 1));
    return (r: Awaited<ReturnType<typeof listar>>) => act(async () => contestar(r));
  }

  it.each([
    { que: 'vuelve con un error', responde: () => Promise.resolve(fallo), dice: ERROR },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al buscar productos.' },
  ])('si $que, lo muestra y no dice que no hay', async ({ responde, dice }) => {
    listar.mockImplementation(responde);
    await escribir('yerba');
    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    expect(screen.queryByText(NO_HAY)).not.toBeInTheDocument();
  });

  it('si después sale bien, muestra lo que encontró y saca el error', async () => {
    listar.mockImplementationOnce(() => Promise.resolve(fallo));
    await escribir('yer');
    await screen.findByText(ERROR);

    await escribir('ba');
    expect(await screen.findByText('Yerba Kurupí 1kg')).toBeInTheDocument();
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
  });

  // No es la misma lista más vieja: es la respuesta a otra búsqueda.
  it('lo que se encontró antes no queda, ni lo abre Enter', async () => {
    await escribir('yerba');
    await screen.findByText('Yerba Kurupí 1kg');

    listar.mockImplementation(() => Promise.resolve(fallo));
    await escribir(' suave');
    expect(await screen.findByText(ERROR)).toBeInTheDocument();
    expect(screen.queryByText('Yerba Kurupí 1kg')).not.toBeInTheDocument();
    await escribir('{Enter}');
    expect(screen.queryByRole('button', { name: 'Guardar cambios' })).not.toBeInTheDocument();
  });

  // Cada búsqueda tarda siete segundos en fallar, así que se enciman.
  it.each([
    { que: 'falla', r: fallo },
    { que: 'vuelve', r: { ok: true as const, data: [yerba] } },
  ])('la de antes que $que tarde no toca la de ahora', async ({ r }) => {
    const laDeAntes = await buscar('ye');
    await userEvent.clear(screen.getByRole('textbox'));
    const laDeAhora = await buscar('azúcar');

    await laDeAntes(r);
    expect(screen.getByText('Buscando…')).toBeInTheDocument();
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();

    await laDeAhora({ ok: true, data: [azucar] });
    expect(screen.getByText('Azúcar 1kg')).toBeInTheDocument();
    expect(screen.queryByText('Yerba Kurupí 1kg')).not.toBeInTheDocument();
  });

  it('borrar lo que se buscaba saca el error, y también lo que estaba en camino', async () => {
    listar.mockImplementationOnce(() => Promise.resolve(fallo));
    await escribir('yer');
    await screen.findByText(ERROR);
    await userEvent.clear(screen.getByRole('textbox'));
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
    expect(screen.getByText('Escribí para buscar un producto.')).toBeInTheDocument();

    const enCamino = await buscar('yer');
    await userEvent.clear(screen.getByRole('textbox'));
    expect(screen.getByText('Escribí para buscar un producto.')).toBeInTheDocument();
    await enCamino(fallo);
    expect(screen.queryByText(ERROR)).not.toBeInTheDocument();
  });

  it('si de verdad no hay ninguno, lo dice', async () => {
    listar.mockImplementation(() => ok([]));
    await escribir('caviar');
    await waitFor(() => expect(listar).toHaveBeenCalled());
    expect(await screen.findByText(NO_HAY)).toBeInTheDocument();
  });
});
