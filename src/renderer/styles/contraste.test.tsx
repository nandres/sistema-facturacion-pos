/**
 * @vitest-environment jsdom
 *
 * La letra sobre los fondos de color, en los dos modos.
 *
 * ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
 *
 * En el modo oscuro la letra sobre el azul era oscura: 3,5 a 1 de contraste en
 * los títulos, el renglón elegido de las listas, el menú abierto y el total a
 * pagar. Para leer bien hace falta 4,5. Los colores son variables, así que para
 * comprobarlo alcanza con leer la hoja de estilos.
 *
 * Y en el modo claro no se veían los botones del renglón elegido, que en la caja
 * es el último producto escaneado: tomaban la letra blanca de la fila sobre su
 * propio fondo blanco.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { Etiqueta } from '../ui';
// @ts-expect-error la interfaz va sin los tipos de Node, y vitest vacía los .css que se importan
import { readFileSync } from 'node:fs';

const hoja: string = readFileSync('src/renderer/styles/index.css', 'utf8');

afterEach(cleanup);

/** El color de una variable dentro del bloque de un modo. */
function color(bloque: string, variable: string): string {
  const desde = hoja.indexOf(`${bloque} {`);
  const valor = new RegExp(`${variable}: (#[0-9a-f]{6});`).exec(hoja.slice(desde, hoja.indexOf('}', desde)));
  if (desde < 0 || !valor) throw new Error(`No está ${variable} en «${bloque}»`);
  return valor[1];
}

/** Contraste entre dos colores, como lo define WCAG: de 1 a 21. */
function contraste(a: string, b: string): number {
  const luz = (hex: string) => [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    .reduce((suma, v, i) => suma + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [clara, oscura] = [luz(a), luz(b)].sort((x, y) => y - x);
  return (clara + 0.05) / (oscura + 0.05);
}

// `html.tema-claro` es el modo oscuro: el nombre de la clase quedó al revés.
describe.each([['claro', ':root, html'], ['oscuro', 'html.tema-claro']])('en el modo %s se lee la letra', (_modo, bloque) => {
  it.each([
    ['sobre el azul', '--ui-tx-inv', '--ui-sel'],
    ['sobre el rojo de los indicadores', '--ui-tx-peligro', '--ui-peligro'],
  ])('%s', (_donde, letra, fondo) => {
    expect(contraste(color(bloque, letra), color(bloque, fondo))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('en el renglón elegido de una lista', () => {
  /** A quiénes les pone la letra del azul la regla de la fila. */
  const regla = hoja.split(/\{\s*color: var\(--ui-tx-inv\) !important;/)[0].split(/\*\/|\}/).at(-1)!.trim();

  it('la letra pasa a la del azul, menos en lo que tiene fondo propio', () => {
    render(
      <table className="ui-grilla">
        <tbody>
          <tr className="sel">
            <td>
              <span className="text-ui-pel">18.000</span>
              <button type="button">−</button>
              <button type="button" className="ui-boton"><span>Cobrar</span></button>
              <Etiqueta tono="ok">En uso</Etiqueta>
            </td>
          </tr>
        </tbody>
      </table>,
    );
    const alcanza = (texto: string) => screen.getByText(texto).matches(regla);
    expect(alcanza('18.000')).toBe(true);
    for (const texto of ['−', 'Cobrar', 'En uso']) expect(alcanza(texto), texto).toBe(false);
  });
});
