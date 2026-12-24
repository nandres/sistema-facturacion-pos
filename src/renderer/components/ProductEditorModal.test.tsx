/**
 * @vitest-environment jsdom
 *
 * Qué se guarda al editar un producto.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * La ventana mandaba siempre el stock, aunque solo se hubiera tocado el precio.
 * Ese stock es el de cuando se buscó el producto: lo que se vendía mientras la
 * ventana estaba abierta volvía a aparecer como si no se hubiera vendido.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/react';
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
