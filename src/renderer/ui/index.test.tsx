/**
 * @vitest-environment jsdom
 *
 * El indicador de estado, en la barra de abajo y en la franja del título.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * En la caja hay dos sobre la franja azul: la ticketera y la conexión. Usaban
 * los colores de un fondo claro y casi no se leían, tampoco en rojo: 1,2 a 1 de
 * contraste, cuando para leer bien hace falta 4,5.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { Semaforo } from '.';

afterEach(cleanup);

const letra = () => screen.getByText('Ticketera');
const punto = () => letra().previousElementSibling;

describe('Semaforo — en la franja del título', () => {
  it.each([['ok', 'bg-ui-ok'], ['espera', 'bg-ui-txt']] as const)('en «%s» lleva la letra del título y un punto con borde', (estado, color) => {
    render(<Semaforo enTitulo estado={estado} texto="Ticketera" detalle="Impresora configurada" />);
    expect(letra()).toHaveClass('text-ui-inv');
    expect(punto()).toHaveClass(color, 'ring-ui-inv');
    expect(screen.getByTitle('Impresora configurada')).toContainElement(letra());
  });

  it('lo que está mal va en un recuadro rojo, con el motivo al pasar el mouse', () => {
    render(<Semaforo enTitulo estado="mal" texto="Ticketera" detalle="Sin impresora configurada" />);
    expect(letra()).toHaveClass('bg-ui-pel', 'text-[color:var(--ui-tx-peligro)]');
    expect(letra()).toHaveAttribute('title', 'Sin impresora configurada');
    expect(punto()).toBeNull();
  });
});

describe('Semaforo — sobre un fondo claro', () => {
  it.each([['ok', 'text-ui-txs', 'bg-ui-ok'], ['mal', 'text-ui-pel', 'bg-ui-pel']] as const)('en «%s» es un punto y la letra, sin recuadro', (estado, tinta, color) => {
    render(<Semaforo estado={estado} texto="Ticketera" />);
    expect(letra()).toHaveClass(tinta);
    expect(letra()).not.toHaveClass('bg-ui-pel');
    expect(punto()).toHaveClass(color);
    expect(punto()).not.toHaveClass('ring-ui-inv');
  });
});
