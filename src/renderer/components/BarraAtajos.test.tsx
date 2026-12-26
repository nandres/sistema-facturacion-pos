/**
 * @vitest-environment jsdom
 *
 * Qué queda a la vista en la barra de abajo cuando no entra todo.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * Con la ventana a 1024, el ancho mínimo, quedaban afuera el estado de la
 * conexión, la versión y el reloj: no se sabía si la caja estaba sin conexión.
 * A 1280, el ancho con el que abre, el reloj se cortaba al quedarse sin internet.
 *
 * jsdom no calcula tamaños, así que acá se mira qué bloque cede y cuáles no.
 * Las medidas se tomaron con la aplicación abierta, de 1024 a 1920.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, act, screen } from '@testing-library/react';
import BarraAtajos, { type Atajo } from './BarraAtajos';

const ATAJOS: Atajo[] = [
  { tecla: 'F1', accion: 'Cliente' },
  { tecla: 'F12', accion: 'COBRAR', destacado: true },
  { tecla: 'Ctrl+F1', accion: 'Caja', tenue: true },
  { tecla: 'Ctrl+F2', accion: 'Historial', tenue: true },
  { tecla: 'Ctrl+F3', accion: 'Stock', tenue: true },
  { tecla: 'Ctrl+F4', accion: 'Menú', tenue: true },
];

const montar = (atajos = ATAJOS) =>
  render(<BarraAtajos atajos={atajos} estado={<><span>Sin conexión</span><span>v1.2.10</span></>} />);

/** El bloque que esconde lo que no entra. */
const cede = () => document.querySelector<HTMLElement>('.ui-barra-pie .overflow-hidden');
const teclasQueCeden = () => [...cede()!.querySelectorAll('kbd')].map((k) => k.textContent);
const reloj = () => screen.getByText(/^\d{2}\/\d{2}\/\d{4}/);

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('BarraAtajos — cuando no entra todo', () => {
  it('cede la navegación, y no el estado, la versión, el reloj ni las teclas de la pantalla', () => {
    montar();
    expect(teclasQueCeden()).toHaveLength(4);
    expect(document.querySelectorAll('kbd')).toHaveLength(ATAJOS.length);
    for (const queda of [screen.getByText('Sin conexión'), screen.getByText('v1.2.10'), reloj(), screen.getByText('F1'), screen.getByText('F12')]) {
      expect(cede()).not.toContainElement(queda);
      expect(queda.closest('.shrink-0')).not.toHaveClass('ui-barra-pie');
    }
    // Sin esto el bloque de la derecha no se achica, y se corta por el final.
    expect(cede()!.parentElement).toHaveClass('min-w-0');
  });

  it('la primera en irse es la de la caja, y la última la del menú', () => {
    montar();
    // Se acomodan de derecha a izquierda: la que no entra es la última de la lista.
    expect(cede()).toHaveClass('flex-row-reverse', 'flex-wrap');
    expect(teclasQueCeden()).toEqual(['Ctrl+F4', 'Ctrl+F3', 'Ctrl+F2', 'Ctrl+F1']);
  });

  it('no se dan vuelta cada vez que el reloj avanza', () => {
    montar();
    const antes = reloj().textContent;
    act(() => { vi.advanceTimersByTime(1000); });
    expect(reloj().textContent).not.toBe(antes);
    expect(teclasQueCeden()).toEqual(['Ctrl+F4', 'Ctrl+F3', 'Ctrl+F2', 'Ctrl+F1']);
  });

  it('en las pantallas sin ese bloque, las teclas se ven todas', () => {
    montar(ATAJOS.map(({ tecla, accion }) => ({ tecla, accion })));
    expect(cede()).toBeNull();
    expect(document.querySelectorAll('kbd')).toHaveLength(ATAJOS.length);
  });
});
