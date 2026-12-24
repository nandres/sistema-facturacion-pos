/**
 * @vitest-environment jsdom
 *
 * El período de Informes y del panel.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * Las dos pantallas calculaban «hoy» en hora universal: en Paraguay, después de
 * las 21:00 abrían con la fecha de mañana. Y al leer todas las filas las
 * consultas tardan más, así que aparecen dos casos que antes casi no se veían:
 * la respuesta de un período anterior que llega última, y la consulta que falla
 * y deja en pantalla el número viejo como si fuera el pedido.
 *
 * Qué instantes abarca cada día se prueba en `shared/formato/fecha.test.ts`.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, fireEvent, screen } from '@testing-library/react';
import Informes from './Informes';
import Dashboard from './Dashboard';
import type { LineaGanancia } from '../../shared/types/ventas';

type Respuesta = { ok: true; data: unknown } | { ok: false; codigo: string; mensaje: string };
type Pedido = { canal: string; desde?: string; hasta?: string; responder: (r: Respuesta) => void };

/** Cada consulta queda esperando hasta que la prueba la responde. */
let pedidos: Pedido[];

function canal(nombre: string) {
  return (desde?: string, hasta?: string) =>
    new Promise<Respuesta>((responder) => { pedidos.push({ canal: nombre, desde, hasta, responder }); });
}

const linea = (id: number): LineaGanancia => ({
  id_venta: id, fecha_hora: '2026-12-23T15:00:00Z', codigo_barras: 'Y', nombre: 'Yerba',
  cantidad: 1, precio_venta: 1500, precio_costo: 1000, ganancia: 500,
});

/** Una respuesta creíble para cada consulta, con esa ganancia. */
function datos(nombre: string, ganancia: number): unknown {
  if (nombre === 'gananciaTotal' || nombre === 'gananciaTotalNeta') return ganancia;
  if (nombre === 'ganancias') return [linea(1)];
  return [];
}

async function responder(cuales: Pedido[], ganancia: number) {
  await act(async () => { for (const p of cuales) p.responder({ ok: true, data: datos(p.canal, ganancia) }); });
}

async function fallar(cuales: Pedido[]) {
  await act(async () => { for (const p of cuales) p.responder({ ok: false, codigo: 'X', mensaje: 'Error al leer las ventas' }); });
}

const campos = () => [...document.querySelectorAll<HTMLInputElement>('input[type="date"]')];
const poner = (campo: 0 | 1, valor: string) => fireEvent.change(campos()[campo], { target: { value: valor } });
/** El número de la barra del título. */
const cabecera = () => document.querySelector('.num')?.textContent;

const NOCHE = '2026-12-24T01:30:00Z'; // 22:30 del 23 en Paraguay

beforeEach(() => {
  pedidos = [];
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(NOCHE));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const informes = Object.fromEntries(
    ['ganancias', 'gananciaTotal', 'envases', 'topProductos', 'ventasPorHora', 'gananciaTotalNeta'].map((c) => [c, canal(c)]));
  // @ts-expect-error el stub cubre solo lo que estas pantallas usan
  window.api = { informes };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each([
  ['Informes', Informes],
  ['el panel', Dashboard],
])('%s', (_nombre, Pantalla) => {
  it('a la noche abre con la fecha de hoy, y pide esos mismos días', () => {
    render(<Pantalla idUsuario={1} />);
    expect(campos().map((c) => c.value)).toEqual(['2026-11-23', '2026-12-23']);
    expect(pedidos.length).toBeGreaterThan(0);
    for (const p of pedidos) expect([p.desde, p.hasta]).toEqual(['2026-11-23', '2026-12-23']);
  });

  it('la respuesta de un período anterior no pisa a la del actual', async () => {
    render(<Pantalla idUsuario={1} />);
    const viejos = pedidos;
    pedidos = [];
    poner(0, '2026-12-23');
    const nuevos = pedidos;
    expect(nuevos.length).toBeGreaterThan(0);

    await responder(nuevos, 700);
    expect(cabecera()).toBe('Gs. 700');
    await responder(viejos, 99000);
    expect(cabecera()).toBe('Gs. 700');
    expect(screen.queryByText('Cargando…')).toBeNull();
  });

  it('si la consulta falla lo dice, y no deja el número del período anterior', async () => {
    render(<Pantalla idUsuario={1} />);
    await responder(pedidos, 99000);
    expect(cabecera()).toBe('Gs. 99.000');

    pedidos = [];
    poner(0, '2026-12-23');
    await fallar(pedidos);
    expect(screen.getByText('Error al leer las ventas')).toBeInTheDocument();
    expect(cabecera()).toBe('—');
    expect(document.body.textContent).not.toContain('99.000');
    expect(document.body.textContent).not.toContain('Yerba');

    // Y al volver a andar, el aviso se va.
    pedidos = [];
    poner(0, '2026-12-22');
    await responder(pedidos, 700);
    expect(screen.queryByText('Error al leer las ventas')).toBeNull();
    expect(cabecera()).toBe('Gs. 700');
  });

  it('no consulta con el año a medio escribir', () => {
    render(<Pantalla idUsuario={1} />);
    pedidos = [];
    for (const anio of ['0002', '0020', '0202']) poner(0, `${anio}-12-01`);
    expect(pedidos).toEqual([]);
    poner(0, '2026-12-01');
    expect(pedidos.length).toBeGreaterThan(0);
    for (const p of pedidos) expect(p.desde).toBe('2026-12-01');
  });
});

it('Informes tampoco deja el número viejo si la llamada misma se cae', async () => {
  render(<Informes idUsuario={1} />);
  await responder(pedidos, 99000);
  window.api.informes.ganancias = () => Promise.reject(new Error('sin respuesta'));
  await act(async () => { poner(0, '2026-12-23'); });
  expect(screen.getByText('Error al cargar ganancias.')).toBeInTheDocument();
  expect(cabecera()).toBe('—');
});

describe('la tabla de Informes', () => {
  async function conLineas(n: number) {
    render(<Informes idUsuario={1} />);
    await act(async () => {
      for (const p of pedidos) {
        p.responder({ ok: true, data: p.canal === 'ganancias' ? Array.from({ length: n }, (_, i) => linea(n - i)) : n * 500 });
      }
    });
  }
  const filas = () => document.querySelectorAll('tbody tr');

  it('con muchas líneas muestra las 1.000 más nuevas y avisa cuántas hay', async () => {
    await conLineas(1234);
    expect(filas()).toHaveLength(1000);
    expect(filas()[0].querySelector('td')).toHaveTextContent('1234');
    expect(screen.getByText('Se muestran las 1.000 líneas más nuevas de 1.234. La ganancia del período las suma todas.')).toBeInTheDocument();
    expect(cabecera()).toBe('Gs. 617.000');
  });

  it('si entran todas, no avisa nada', async () => {
    await conLineas(1000);
    expect(filas()).toHaveLength(1000);
    expect(screen.queryByText(/Se muestran/)).toBeNull();
  });
});
