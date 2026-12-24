/**
 * @vitest-environment jsdom
 *
 * Apretar dos veces no guarda dos veces.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * El cobro de una deuda, la compra, los movimientos y la apertura de caja, las
 * cuentas y las altas aceptaban un segundo Enter o un segundo clic mientras el
 * primero estaba en camino. Cada uno era un registro nuevo, y no siempre tiene
 * arreglo: con «Abrir caja» quedaban dos turnos, y los dos cierres reclamaban la
 * misma plata.
 *
 * El freno en sí se prueba en `hooks/useUnaALaVez.test.tsx`; acá, que cada
 * pantalla lo use en todas las formas de guardar que tiene.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';
import type { JSX } from 'react';
import Fiado from './Fiado';
import Compras from './Compras';
import Cuentas from './Cuentas';
import CajaControl from './CajaControl';
import type { Arqueo, ClienteFiado } from '../../shared/types/ventas';

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

const cliente: ClienteFiado = {
  id_cliente: 42, nombre: 'Almacén Itá', ruc: '80099999-1', telefono: null,
  direccion: null, limite_credito: 500000, saldo_deudor: 100000, activo: true,
};

const turno: Arqueo = {
  id_arqueo: 7, id_usuario: 1, fecha_apertura: '2026-12-24T12:00:00Z', fecha_cierre: null,
  fondo_inicial: 100000, fondo_declarado: null, total_efectivo: 0, total_tarjeta: 0,
  total_transferencia: 0, total_mixto: 0, total_ventas: 0, esperado_efectivo: null,
  diferencia: null, estado: 'abierta',
} as Arqueo;

/** Lo que se guarda. Es lo único que se cuenta. */
const guardar = {
  cobroDeuda: vi.fn((_id: number, _monto: number) => ok(null)),
  cliente: vi.fn(() => ok({ id_cliente: 43, nombre: 'Nuevo' })),
  proveedor: vi.fn(() => ok({ id_proveedor: 3 })),
  compra: vi.fn(() => ok({ id_compra: 9 })),
  cuenta: vi.fn(() => ok({ id_cuenta: 5 })),
  abrirCaja: vi.fn((fondo: number) => ok({ ...turno, fondo_inicial: fondo })),
  movimiento: vi.fn((_id: number, tipo: string, monto: number) => ok({ id_movimiento: 1, tipo, monto })),
};

let turnoAbierto: Arqueo | null;

beforeEach(() => {
  turnoAbierto = null;
  vi.clearAllMocks();
  const api = {
    clientes: { listar: () => ok([cliente]), crear: guardar.cliente, registrarAmortizacion: guardar.cobroDeuda },
    proveedores: { listar: () => ok([]), crear: guardar.proveedor },
    productos: { obtener: (codigo: string) => ok({ codigo_barras: codigo, nombre: 'Yerba', precio_venta: 18000, precio_costo: 12000, stock: 8, iva: 10 }) },
    compras: { registrar: guardar.compra, listar: () => ok([]) },
    cuentas: { listar: () => ok([]), crear: guardar.cuenta },
    caja: {
      arqueoAbierto: () => ok(turnoAbierto),
      listarMovimientos: () => ok([]),
      resumenTurno: () => ok({ total_efectivo: 0, total_tarjeta: 0, total_transferencia: 0, total_mixto: 0, total_ventas: 0, entradas: 0, retiros: 0 }),
      listarArqueos: () => ok([]),
      abrir: guardar.abrirCaja,
      registrarMovimiento: guardar.movimiento,
    },
  };
  // @ts-expect-error el stub cubre solo lo que estas pantallas usan
  window.api = api;
});

afterEach(cleanup);

const boton = (nombre: string) => screen.getByRole('button', { name: nombre });
const tocar = async (nombre: string) => { await act(async () => { fireEvent.click(boton(nombre)); }); };
const campo = (rotulo: string) => screen.getByLabelText(rotulo);
const escribir = (rotulo: string, valor: string) => fireEvent.change(campo(rotulo), { target: { value: valor } });

/**
 * Muchas pulsaciones más rápidas que la pantalla.
 *
 * Dentro de un mismo `act` React no redibuja, así que todas llegan con el
 * formulario lleno y el botón encendido: es el peor caso, y es el que hay que
 * aguantar.
 */
async function apretarMuchasVeces(apretar: () => void) {
  await act(async () => {
    for (let i = 0; i < 15; i++) {
      apretar();
      await new Promise((r) => { setTimeout(r, 1); });
    }
  });
}

interface Caso {
  que: string;
  pantalla: () => JSX.Element;
  llenar: () => Promise<void>;
  boton: string;
  /** El campo en el que Enter también guarda. */
  enter?: string;
  guardado: () => number;
}

const veces = (f: { mock: { calls: unknown[] } }) => () => f.mock.calls.length;

async function cargarLinea() {
  escribir('Código de barras', '7790001');
  escribir('Costo unitario (Gs.)', '12000');
}

const casos: Caso[] = [
  {
    que: 'el cobro de una deuda',
    pantalla: () => <Fiado />,
    llenar: async () => { await tocar('Cobrar'); escribir('Monto a cobrar (Gs.)', '5000'); },
    boton: 'Registrar cobro', enter: 'Monto a cobrar (Gs.)',
    guardado: veces(guardar.cobroDeuda),
  },
  {
    que: 'el alta de un cliente',
    pantalla: () => <Fiado />,
    llenar: async () => { await tocar('Nuevo cliente'); escribir('Nombre *', 'Despensa Luz'); },
    boton: 'Guardar cliente', enter: 'Límite de crédito (Gs.)',
    guardado: veces(guardar.cliente),
  },
  {
    que: 'el alta de un proveedor',
    pantalla: () => <Compras idUsuario={1} />,
    llenar: async () => { await tocar('Nuevo proveedor'); escribir('Razón social *', 'Distribuidora Sur'); },
    boton: 'Guardar proveedor', enter: 'Razón social *',
    guardado: veces(guardar.proveedor),
  },
  {
    que: 'la línea de una compra',
    pantalla: () => <Compras idUsuario={1} />,
    llenar: async () => { await tocar('Cargar compra'); await cargarLinea(); },
    boton: 'Agregar línea', enter: 'Código de barras',
    guardado: () => screen.queryAllByText('Yerba').length,
  },
  {
    que: 'una compra',
    pantalla: () => <Compras idUsuario={1} />,
    llenar: async () => { await tocar('Cargar compra'); await cargarLinea(); await tocar('Agregar línea'); },
    boton: 'Guardar compra',
    guardado: veces(guardar.compra),
  },
  {
    que: 'una cuenta a pagar',
    pantalla: () => <Cuentas />,
    llenar: async () => { await tocar('Nueva cuenta'); escribir('Proveedor', 'Distribuidora Sur'); escribir('Monto (Gs.)', '50000'); },
    boton: 'Guardar', enter: 'Monto (Gs.)',
    guardado: veces(guardar.cuenta),
  },
  {
    que: 'la apertura de caja',
    pantalla: () => <CajaControl idUsuario={1} />,
    llenar: async () => { await tocar('Abrir caja'); escribir('Fondo inicial (Gs.)', '100000'); },
    boton: 'Confirmar', enter: 'Fondo inicial (Gs.)',
    guardado: veces(guardar.abrirCaja),
  },
  {
    que: 'un retiro de efectivo',
    pantalla: () => { turnoAbierto = turno; return <CajaControl idUsuario={1} />; },
    llenar: async () => { await tocar('Retiro de efectivo'); escribir('Monto (Gs.)', '20000'); },
    boton: 'Confirmar', enter: 'Monto (Gs.)',
    guardado: veces(guardar.movimiento),
  },
];

async function abrir(caso: Caso) {
  await act(async () => { render(caso.pantalla()); });
  await caso.llenar();
}

describe('apretar dos veces no guarda dos veces', () => {
  it.each(casos)('$que, con el botón', async (caso) => {
    await abrir(caso);
    const b = boton(caso.boton);
    await apretarMuchasVeces(() => fireEvent.click(b));
    expect(caso.guardado()).toBe(1);
  });

  it.each(casos.filter((c) => c.enter))('$que, con Enter', async (caso) => {
    await abrir(caso);
    const c = campo(caso.enter!);
    await apretarMuchasVeces(() => fireEvent.keyDown(c, { key: 'Enter' }));
    expect(caso.guardado()).toBe(1);
  });

  it.each(casos)('$que: cargarla de nuevo a propósito sí es otra', async (caso) => {
    await abrir(caso);
    await tocar(caso.boton);
    await caso.llenar();
    await tocar(caso.boton);
    expect(caso.guardado()).toBe(2);
  });
});
