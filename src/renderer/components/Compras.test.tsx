/**
 * @vitest-environment jsdom
 *
 * Qué dice Compras y proveedores cuando no puede leer la base.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * El error se iba solo a los tres segundos y quedaba «No hay proveedores dados de
 * alta.» o «No hay compras registradas.». Quien llegaba después leía eso y nada
 * más.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import Compras from './Compras';
import type { CompraDB, Proveedor } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });
const falla = (mensaje: string) => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje });

const proveedor = (id_proveedor: number, razon_social: string): Proveedor => ({
  id_proveedor, razon_social, ruc: null, telefono: null, contacto: null, activo: true,
});
const sur = proveedor(1, 'Distribuidora Sur');
const compra: CompraDB = {
  id_compra: 31, id_proveedor: 1, fecha_hora: '2026-12-24T12:00:00Z', total: 480000, factura_numero: '001-001-0000031',
};

const ERROR_PROVEEDORES = 'Error al listar proveedores: TypeError: fetch failed';
const ERROR_COMPRAS = 'Error al listar compras: TypeError: fetch failed';
const SIGUE_LA_DE_ANTES = 'No se pudo actualizar la lista: sigue con los datos de antes. ';
const NO_HAY_PROVEEDORES = 'No hay proveedores dados de alta.';
const NO_HAY_COMPRAS = 'No hay compras registradas.';

const listarProveedores = vi.fn<typeof window.api.proveedores.listar>();
const crearProveedor = vi.fn<typeof window.api.proveedores.crear>();
const listarCompras = vi.fn<typeof window.api.compras.listar>();

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  listarProveedores.mockReset().mockImplementation(() => ok([sur]));
  crearProveedor.mockReset().mockImplementation(() => ok(proveedor(2, 'Frigorífico Itá')));
  listarCompras.mockReset().mockImplementation(() => ok([compra]));
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = { proveedores: { listar: listarProveedores, crear: crearProveedor }, compras: { listar: listarCompras } };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const alguien = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
type Usuario = ReturnType<typeof alguien>;

/** Las solapas llevan el contador al lado: «Proveedores 3». */
const solapa = (nombre: string) => screen.getByRole('button', { name: new RegExp(`^${nombre}`) });

async function darDeAlta(usuario: Usuario, razonSocial: string) {
  if (!screen.queryByLabelText('Razón social *')) await usuario.click(screen.getByRole('button', { name: 'Nuevo proveedor' }));
  await usuario.type(screen.getByLabelText('Razón social *'), `${razonSocial}{Enter}`);
}

describe('Compras — los proveedores', () => {
  it.each([
    { que: 'vuelve con un error', responde: () => falla(ERROR_PROVEEDORES), dice: ERROR_PROVEEDORES },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al cargar proveedores.' },
  ])('si $que, lo muestra, no se va solo y no dice que no hay', async ({ responde, dice }) => {
    listarProveedores.mockImplementation(responde);
    render(<Compras idUsuario={1} />);

    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    await pasar(10000);
    expect(screen.getByText(dice)).toBeInTheDocument();
    expect(screen.queryByText(NO_HAY_PROVEEDORES)).not.toBeInTheDocument();
    expect(solapa('Proveedores')).toHaveTextContent('Proveedores—');
  });

  it('mientras se espera la respuesta tampoco dice que no hay', async () => {
    let volver = () => {};
    listarProveedores.mockImplementation(() => new Promise((listo) => { volver = () => listo({ ok: true, data: [sur] }); }));
    render(<Compras idUsuario={1} />);
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    expect(screen.queryByText(NO_HAY_PROVEEDORES)).not.toBeInTheDocument();
    expect(solapa('Proveedores')).toHaveTextContent('Proveedores—');

    await act(async () => { volver(); });
    expect(screen.getByText('Distribuidora Sur')).toBeInTheDocument();
    expect(solapa('Proveedores')).toHaveTextContent('Proveedores1');
  });

  it('el error también se ve al cargar una compra, donde no hay a quién elegir', async () => {
    listarProveedores.mockImplementation(() => falla(ERROR_PROVEEDORES));
    render(<Compras idUsuario={1} />);
    await screen.findByText(ERROR_PROVEEDORES);

    await alguien().click(solapa('Cargar compra'));
    expect(screen.getByText(ERROR_PROVEEDORES)).toBeInTheDocument();
  });

  it('si falla después de dar de alta uno, quedan la lista y el aviso de que se creó', async () => {
    const usuario = alguien();
    render(<Compras idUsuario={1} />);
    await screen.findByText('Distribuidora Sur');

    // Sin internet tarda siete segundos en fallar, y el aviso duraba tres.
    let fallar = () => {};
    listarProveedores.mockImplementation(() => new Promise((listo) => {
      fallar = () => listo({ ok: false, codigo: 'UNKNOWN', mensaje: ERROR_PROVEEDORES });
    }));
    await darDeAlta(usuario, 'Frigorífico Itá');
    await pasar(5000);
    expect(screen.getByText('Proveedor creado')).toHaveClass('text-ui-ok');

    await act(async () => { fallar(); });
    expect(screen.getByText(SIGUE_LA_DE_ANTES + ERROR_PROVEEDORES)).toHaveClass('text-ui-pel');
    expect(screen.getByText('Proveedor creado')).toHaveClass('text-ui-ok');
    expect(screen.getByText('Distribuidora Sur')).toBeInTheDocument();

    // Al lado del error de otro parecería que ese también entró.
    crearProveedor.mockImplementation(() => falla('Error al crear proveedor'));
    await darDeAlta(usuario, 'Otro');
    expect(await screen.findByText('Error al crear proveedor')).toHaveClass('text-ui-pel');
    await pasar(5000);
    expect(screen.queryByText('Proveedor creado')).not.toBeInTheDocument();
    expect(screen.getByText(SIGUE_LA_DE_ANTES + ERROR_PROVEEDORES)).toBeInTheDocument();
  });

  it('cuando la lista vuelve, el error se va y el aviso dura lo de siempre', async () => {
    const usuario = alguien();
    listarProveedores.mockImplementationOnce(() => falla(ERROR_PROVEEDORES));
    render(<Compras idUsuario={1} />);
    await screen.findByText(ERROR_PROVEEDORES);

    listarProveedores.mockImplementation(() => ok([sur, proveedor(2, 'Frigorífico Itá')]));
    await darDeAlta(usuario, 'Frigorífico Itá');
    expect(await screen.findByText('Distribuidora Sur')).toBeInTheDocument();
    expect(screen.queryByText(ERROR_PROVEEDORES)).not.toBeInTheDocument();
    expect(screen.getByText('Proveedor creado')).toBeInTheDocument();
    await pasar(3000);
    expect(screen.queryByText('Proveedor creado')).not.toBeInTheDocument();
  });

  it('si de verdad no hay ninguno, lo dice', async () => {
    listarProveedores.mockImplementation(() => ok([]));
    render(<Compras idUsuario={1} />);
    expect(await screen.findByText(NO_HAY_PROVEEDORES)).toBeInTheDocument();
    expect(solapa('Proveedores')).toHaveTextContent('Proveedores0');
  });
});

describe('Compras — el historial', () => {
  it.each([
    { que: 'vuelve con un error', responde: () => falla(ERROR_COMPRAS), dice: ERROR_COMPRAS },
    { que: 'no vuelve', responde: () => Promise.reject(new Error('sin respuesta')), dice: 'Error al cargar compras.' },
  ])('si $que, lo muestra, no se va solo y no dice que no hay', async ({ responde, dice }) => {
    listarCompras.mockImplementation(responde);
    render(<Compras idUsuario={1} />);
    await alguien().click(solapa('Historial'));

    expect(await screen.findByText(dice)).toHaveClass('text-ui-pel');
    await pasar(10000);
    expect(screen.getByText(dice)).toBeInTheDocument();
    expect(screen.queryByText(NO_HAY_COMPRAS)).not.toBeInTheDocument();
    expect(solapa('Historial')).toHaveTextContent('Historial—');

    // Es de esa solapa: en las otras no hay ninguna compra a la vista.
    await alguien().click(solapa('Proveedores'));
    expect(screen.queryByText(dice)).not.toBeInTheDocument();
  });

  it('hasta que se abre no dice cuántas hay, y mientras se espera tampoco', async () => {
    let volver = () => {};
    listarCompras.mockImplementation(() => new Promise((listo) => { volver = () => listo({ ok: true, data: [compra] }); }));
    render(<Compras idUsuario={1} />);
    await screen.findByText('Distribuidora Sur');
    expect(solapa('Historial')).toHaveTextContent('Historial—');

    await alguien().click(solapa('Historial'));
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    expect(screen.queryByText(NO_HAY_COMPRAS)).not.toBeInTheDocument();

    await act(async () => { volver(); });
    expect(screen.getByText('480.000')).toBeInTheDocument();
    expect(solapa('Historial')).toHaveTextContent('Historial1');
  });

  it('si falla al abrirlo de nuevo, las que ya se veían quedan', async () => {
    const usuario = alguien();
    render(<Compras idUsuario={1} />);
    await usuario.click(solapa('Historial'));
    await screen.findByText('480.000');

    listarCompras.mockImplementation(() => falla(ERROR_COMPRAS));
    await usuario.click(solapa('Proveedores'));
    await usuario.click(solapa('Historial'));
    expect(await screen.findByText(SIGUE_LA_DE_ANTES + ERROR_COMPRAS)).toHaveClass('text-ui-pel');
    expect(screen.getByText('480.000')).toBeInTheDocument();
    expect(solapa('Historial')).toHaveTextContent('Historial1');
  });

  it('si de verdad no hay ninguna, lo dice', async () => {
    listarCompras.mockImplementation(() => ok([]));
    render(<Compras idUsuario={1} />);
    await alguien().click(solapa('Historial'));
    expect(await screen.findByText(NO_HAY_COMPRAS)).toBeInTheDocument();
  });
});
