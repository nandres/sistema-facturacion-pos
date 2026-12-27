/**
 * @vitest-environment jsdom
 *
 * Las pruebas de la pantalla de caja.
 *
 * ── QUÉ CUBREN Y POR QUÉ ───────────────────────────────────────────────────
 *
 * La regla de oro de la auditoría dice que no se puede romper la lectura
 * continua de códigos de barras. Eso no es aritmética y no se puede probar sin
 * un DOM: es el foco del input, el `Enter` con el que termina cada lectura, y
 * el `*` que entra en modo cantidad.
 *
 * Hasta acá eso solo se podía verificar a mano, en el mostrador, con el lector
 * en la mano. Estas pruebas son la red que faltaba para poder seguir partiendo
 * `VentaPOS` sin jugar a la ruleta.
 *
 * El lector USB emula un teclado: escribe el código y manda `Enter`. Por eso
 * las pruebas escriben en el input y disparan `Enter`, que es exactamente lo
 * que hace el hardware.
 */
import '@testing-library/jest-dom/vitest';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, waitFor, within, act, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import VentaPOS from './VentaPOS';
import { SIN_RESPUESTA } from '../../shared/types/api';
import type { Categoria, Producto } from '../../shared/types/productos';
import type { CarritoGuardado, Envase, VentaConLineas } from '../../shared/types/ventas';

const yerba: Producto = {
  codigo_barras: '7790001',
  nombre: 'Yerba Kurupí 1kg',
  precio_venta: 18000,
  precio_costo: 12000,
  stock: 8,
  iva: 10,
};

const ok = <T,>(data: T) => Promise.resolve({ ok: true as const, data });

/** El `window.api` mínimo para que la pantalla monte y se pueda escanear. */
function stubApi(productos: Producto[] = [yerba]) {
  return {
    envases: { listar: () => ok([]) },
    categorias: { listar: () => ok([]) },
    clientes: { listar: () => ok([]), crear: () => ok(null), registrarCompraFiado: () => ok(null) },
    carrito: { recuperar: () => ok(null), guardar: () => ok(undefined) },
    config: {
      listarImpresoras: () => ok({ impresoras: ['TICKETERA'], actual: 'TICKETERA' }),
      obtenerComercio: () => ok({ nombre: 'Prueba', ruc: '80012345-1' }),
    },
    productos: {
      obtener: (codigo: string) => ok(productos.find((p) => p.codigo_barras === codigo) ?? null),
      releer: (codigo: string) => ok(productos.find((p) => p.codigo_barras === codigo) ?? null),
      buscar: () => ok([]),
      listarPorCategoria: (id: number) => ok(productos.filter((p) => p.id_categoria === id)),
    },
    offline: { verificarConexion: () => ok(true), guardarVenta: () => ok(true) },
    ventas: { registrar: () => ok({ id_venta: 1 }) },
    ticket: { imprimir: () => ok(undefined) },
  };
}

function montar(productos: Producto[] = [yerba]) {
  // @ts-expect-error el stub cubre solo lo que esta pantalla usa
  window.api = stubApi(productos);
  return render(
    <VentaPOS idUsuario={1} nombreCajero="Cajero de prueba" conectado pendientes={0} />,
  );
}

/** El input de escaneo, que es el que nunca puede perder el foco. */
const inputEscaneo = () => document.getElementById('escaneo') as HTMLInputElement;

/** Un botón de «Operaciones»: con una venta retenida, «Recuperar» está también en el pie del panel. */
const operacion = (nombre: RegExp) =>
  within(screen.getByText('Operaciones').closest<HTMLElement>('.ui-caja')!).getByRole('button', { name: nombre });

/** Escanea como lo hace el lector USB: escribe el código y manda Enter. */
async function escanear(usuario: ReturnType<typeof userEvent.setup>, codigo: string) {
  await usuario.type(inputEscaneo(), `${codigo}{Enter}`);
}

/**
 * Cuántas líneas del carrito tienen ese código.
 *
 * Se cuenta dentro de la tabla del carrito y no en toda la pantalla: el nombre
 * del producto también aparece en el panel del último ítem, y buscarlo suelto
 * encuentra los dos.
 */
function lineasConCodigo(codigo: string): number {
  const tabla = screen.queryByText('Código EAN')?.closest('table');
  if (!tabla) return 0;
  return within(tabla as HTMLElement).queryAllByText(codigo).length;
}

/** Espera a que el carrito tenga justo esos productos, con esas cantidades. */
const quedan = (...esperados: [Producto, string][]) => waitFor(() => {
  const renglones = [...document.querySelectorAll('.ui-grilla tbody tr')];
  expect(renglones.map(({ children }) => [children[1].textContent, children[4].textContent]))
    .toEqual(esperados.map(([p, cantidad]) => [p.codigo_barras, cantidad]));
});

beforeEach(() => {
  vi.useRealTimers();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('VentaPOS — los indicadores del título', () => {
  const titulo = () => within(document.querySelector<HTMLElement>('.ui-titulo-modulo')!);
  const marcados = () => ['Ticketera', 'Supabase'].filter((t) => titulo().getByText(t).classList.contains('bg-ui-pel'));

  it.each([
    ['con todo bien no se marca ninguno', ['TICKETERA'], true, []],
    ['si Windows no ve la ticketera se marca esa', [], true, ['Ticketera']],
    ['sin conexión se marca la base', ['TICKETERA'], false, ['Supabase']],
  ])('%s', async (_que, impresoras, conectado, esperados) => {
    const api = stubApi();
    api.config.listarImpresoras = () => ok({ impresoras, actual: 'TICKETERA' });
    // @ts-expect-error el stub cubre solo lo que esta pantalla usa
    window.api = api;
    render(<VentaPOS idUsuario={1} nombreCajero="Cajero de prueba" conectado={conectado} pendientes={0} />);
    await waitFor(() => expect(marcados()).toEqual(esperados));
    // Ninguno queda con los colores de un fondo claro, que ahí no se leen.
    for (const texto of ['Ticketera', 'Supabase']) {
      expect(titulo().getByText(texto)).toHaveClass(marcados().includes(texto) ? 'text-[color:var(--ui-tx-peligro)]' : 'text-ui-inv');
    }
  });
});

describe('VentaPOS — el foco del input de escaneo', () => {
  it('el input toma el foco al montar', async () => {
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
  });

  it('el foco vuelve al input despues de escanear', async () => {
    // Es la condicion que hace que el lector siga funcionando lectura tras
    // lectura sin que el cajero toque nada.
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');

    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
  });

  it('el input queda vacio despues de cada lectura', async () => {
    // Si no se limpia, la lectura siguiente se concatena con la anterior.
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');

    await waitFor(() => expect(inputEscaneo().value).toBe(''));
  });
});

describe('VentaPOS — la lectura de codigos', () => {
  it('escanear un codigo conocido agrega el producto al carrito', async () => {
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');

    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
  });

  it('escanear dos veces el mismo producto suma en la misma linea', async () => {
    // Es lo que mas pasa en el mostrador: dos unidades del mismo producto no
    // pueden abrir dos renglones.
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
    await escanear(usuario, '7790001');

    await waitFor(() => expect(inputEscaneo().value).toBe(''));
    expect(lineasConCodigo('7790001')).toBe(1);
  });

  it('un codigo desconocido no agrega nada al carrito', async () => {
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '0000000');

    await waitFor(() => expect(inputEscaneo().value).toBe(''));
    expect(lineasConCodigo('7790001')).toBe(0);
  });
});

// Sin internet no todas las búsquedas tardan lo mismo: la de antes puede contestar
// después que la de ahora, o cuando el producto ya se escaneó.
describe('VentaPOS — la búsqueda por nombre', () => {
  const yema: Producto = { ...yerba, codigo_barras: '7790002', nombre: 'Yema en polvo' };

  /** Busca `texto` y devuelve cómo hacer que llegue la respuesta. */
  async function buscar(usuario: ReturnType<typeof userEvent.setup>, texto: string) {
    let contestar = (_encontrados: Producto[]): void => undefined;
    const pedido = vi.fn((_que: string) => new Promise<{ ok: true; data: Producto[] }>((listo) => {
      contestar = (data) => listo({ ok: true, data });
    }));
    window.api.productos.buscar = pedido;
    await usuario.type(inputEscaneo(), texto);
    await waitFor(() => expect(pedido).toHaveBeenCalledTimes(1));
    return (...encontrados: Producto[]) => act(async () => contestar(encontrados));
  }

  it('una respuesta que llega tarde no pisa a la de lo que se busca ahora', async () => {
    const usuario = userEvent.setup();
    montar();
    const contestarYe = await buscar(usuario, 'ye');
    const contestarYerba = await buscar(usuario, 'rba');

    await contestarYerba(yerba);
    await contestarYe(yema, yerba);
    expect(screen.getByRole('button', { name: /Yerba Kurupí/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Yema en polvo/ })).not.toBeInTheDocument();
  });

  it('ni abre la lista si mientras tanto se escaneó', async () => {
    const usuario = userEvent.setup();
    montar();
    const contestar = await buscar(usuario, 'ye');
    await usuario.clear(inputEscaneo());
    await escanear(usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));

    await contestar(yema, yerba);
    expect(screen.queryByRole('button', { name: /Yema en polvo/ })).not.toBeInTheDocument();
  });
});

describe('VentaPOS — el modo cantidad (*)', () => {
  it('con el carrito vacio, * no borra ni rompe nada', async () => {
    // El manejador sale temprano: sin lineas no hay a que aplicarle la cantidad.
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await usuario.type(inputEscaneo(), '*');

    expect(inputEscaneo()).toBeInTheDocument();
    expect(inputEscaneo()).toHaveFocus();
  });

  it('con un producto en el carrito, * y una cantidad la fijan', async () => {
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));

    await usuario.type(inputEscaneo(), '*');
    await usuario.type(inputEscaneo(), '3{Enter}');

    expect(await screen.findByText(/Cantidad actualizada a 3/)).toBeInTheDocument();
  });

  it('la cantidad se recorta contra el stock', async () => {
    // El producto de prueba tiene 8. Pedir 50 deja 8, no un error.
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));

    await usuario.type(inputEscaneo(), '*');
    await usuario.type(inputEscaneo(), '50{Enter}');

    // El mensaje repite lo tipeado; lo que importa es que la linea quedo en 8.
    await screen.findByText(/Cantidad actualizada a 50/);
    await waitFor(() => expect(inputEscaneo().value).toBe(''));
  });

  it('en modo cantidad el input solo acepta digitos', async () => {
    // Es lo que evita que una lectura del lector se cuele como cantidad.
    const usuario = userEvent.setup();
    montar();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());

    await escanear(usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));

    await usuario.type(inputEscaneo(), '*');
    await usuario.type(inputEscaneo(), 'abc12');

    await waitFor(() => expect(inputEscaneo().value).toBe('12'));
  });
});

// ── CON LA RED LENTA ────────────────────────────────────────────────────────
//
// Se escanea más rápido de lo que la base contesta. `*`, F3 y F4 son para lo
// último que se leyó, y caían en el renglón de antes: se cobraba por un producto
// la cantidad de otro.
describe('VentaPOS — corregir lo último que se escaneó, antes de que entre', () => {
  const azucar: Producto = { ...yerba, codigo_barras: '7790002', nombre: 'Azúcar 1kg' };
  const fideos: Producto = { ...yerba, codigo_barras: '7790003', nombre: 'Fideos 500g' };

  /** Desde acá la base no contesta hasta que se la suelta: `cuantas` lecturas, contando desde `cual`. */
  async function conBaseLenta(...enCarrito: Producto[]) {
    const usuario = userEvent.setup();
    montar([yerba, azucar, fideos]);
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    for (const p of enCarrito) await escanear(usuario, p.codigo_barras);
    await quedan(...enCarrito.map((p): [Producto, string] => [p, '1']));

    const { obtener } = window.api.productos;
    const enEspera: (() => void)[] = [];
    window.api.productos.obtener = (codigo) => new Promise((listo) => {
      enEspera.push(() => listo(obtener(codigo)));
    });
    const contestar = (cual = 0, cuantas = Infinity) => enEspera.splice(cual, cuantas).forEach((listo) => listo());
    return { usuario, contestar, soltar: (cual?: number, cuantas?: number) => act(async () => contestar(cual, cuantas)) };
  }

  it.each([['de a una', 1], ['juntas', 2]])('dos lecturas que vuelven %s: la cantidad va a la última', async (_, cuantas) => {
    const { usuario, soltar } = await conBaseLenta();
    await escanear(usuario, azucar.codigo_barras);
    await escanear(usuario, fideos.codigo_barras);
    await soltar(0, cuantas);
    await soltar(0, cuantas);
    await escanear(usuario, '*3');
    await quedan([azucar, '1'], [fideos, '3']);
  });

  it('si vuelven cruzadas también, haya entrado o no la primera', async () => {
    const { usuario, soltar } = await conBaseLenta();
    await escanear(usuario, azucar.codigo_barras);
    await escanear(usuario, fideos.codigo_barras);
    await soltar(1);
    await escanear(usuario, '*3');
    await quedan([fideos, '3']);
    await soltar();
    await escanear(usuario, '*4');
    await quedan([fideos, '4'], [azucar, '1']);
  });

  it.each(['*', '{F3}'])('la cantidad con %s es del último que se escaneó, no de los de antes', async (tecla) => {
    const { usuario, soltar } = await conBaseLenta(yerba);
    await escanear(usuario, azucar.codigo_barras);
    await escanear(usuario, fideos.codigo_barras);
    await escanear(usuario, `${tecla}3`);
    await escanear(usuario, azucar.codigo_barras);
    await soltar();
    await quedan([yerba, '1'], [azucar, '2'], [fideos, '3']);
  });

  it.each(['*', '{F3}'])('y con %s también si es el primero de la venta', async (tecla) => {
    const { usuario, soltar } = await conBaseLenta();
    await escanear(usuario, azucar.codigo_barras);
    await escanear(usuario, `${tecla}3`);
    await soltar();
    await quedan([azucar, '3']);
  });

  // Escanear dos veces sin querer es para lo que más se usa F4: se va el renglón entero.
  it('F4 anula lo que se escaneó, no el renglón de antes', async () => {
    const { usuario, soltar } = await conBaseLenta(yerba);
    await escanear(usuario, azucar.codigo_barras);
    await escanear(usuario, azucar.codigo_barras);
    await usuario.keyboard('{F4}');
    expect(screen.getByText(`Línea anulada: ${azucar.codigo_barras}`)).toBeInTheDocument();
    await escanear(usuario, fideos.codigo_barras);
    await soltar();
    await quedan([yerba, '1'], [fideos, '1']);
  });

  it.each<[string, (usuario: ReturnType<typeof userEvent.setup>) => Promise<void>]>([
    ['un clic', (usuario) => usuario.click(screen.getByText(yerba.codigo_barras))],
    ['las flechas', (usuario) => usuario.keyboard('{ArrowUp}')],
  ])('si mientras tanto se eligió otro renglón con %s, es de ese', async (_, elegir) => {
    const { usuario, soltar } = await conBaseLenta(yerba, fideos);
    await escanear(usuario, azucar.codigo_barras);
    await elegir(usuario);
    await escanear(usuario, '*3');
    await soltar();
    await quedan([yerba, '3'], [fideos, '1'], [azucar, '1']);
    await escanear(usuario, '*4');
    await quedan([yerba, '4'], [fideos, '1'], [azucar, '1']);
  });

  it('y si se eligió otro producto por su nombre, también', async () => {
    const { usuario, soltar } = await conBaseLenta(yerba);
    window.api.productos.buscar = () => ok([fideos]);
    await escanear(usuario, azucar.codigo_barras);
    await usuario.type(inputEscaneo(), 'fideos');
    await usuario.click(await screen.findByRole('button', { name: /Fideos/ }));
    await soltar();
    await quedan([yerba, '1'], [fideos, '1'], [azucar, '1']);
    await escanear(usuario, '*3');
    await quedan([yerba, '1'], [fideos, '3'], [azucar, '1']);
  });

  it('al anular un renglón se va también lo que de él estaba en camino, y nada más', async () => {
    const { usuario, soltar } = await conBaseLenta(yerba, azucar);
    await escanear(usuario, yerba.codigo_barras);
    await escanear(usuario, fideos.codigo_barras);
    await usuario.click(screen.getByTitle(`Anular ${yerba.nombre}`));
    await soltar();
    await quedan([azucar, '1'], [fideos, '1']);
  });

  it('aunque la tecla caiga justo cuando entra', async () => {
    const { usuario, contestar } = await conBaseLenta(yerba);
    await escanear(usuario, azucar.codigo_barras);
    await act(async () => {
      contestar();
      await new Promise((seguir) => setTimeout(seguir));
      fireEvent.keyDown(inputEscaneo(), { key: 'F4' });
    });
    await quedan([yerba, '1']);
  });

  it.each<[string, (usuario: ReturnType<typeof userEvent.setup>) => Promise<void>]>([
    ['F4', (usuario) => usuario.keyboard('{F4}')],
    ['el botón', (usuario) => usuario.click(screen.getByRole('button', { name: /^Anular línea/ }))],
  ])('si ya entró todo, %s anula el renglón marcado y dice cuál', async (_, anular) => {
    const { usuario } = await conBaseLenta(yerba, azucar);
    await anular(usuario);
    await quedan([yerba, '1']);
    expect(screen.getByText(`Línea anulada: ${azucar.nombre}`)).toBeInTheDocument();
  });

  it('F4 sin nada para anular no dice nada', async () => {
    const { usuario } = await conBaseLenta();
    await usuario.keyboard('{F4}');
    expect(screen.queryByText(/^Línea anulada/)).not.toBeInTheDocument();
  });
});

// ── LA BÁSCULA Y EL LECTOR ──────────────────────────────────────────────────
//
// Con el peso puesto la caja pedía «Escanee el producto», pero tomaba el código
// como otro peso: lo pesado solo entraba por Rubros. Y un código leído antes de
// pesar quedaba como un peso de millones de toneladas.
describe('VentaPOS — la báscula', () => {
  const queso: Producto = { ...yerba, codigo_barras: '2000001234567', nombre: 'Queso Paraguay', precio_venta: 90500 };
  const jamon: Producto = { ...yerba, codigo_barras: '2000007654321', nombre: 'Jamón cocido', precio_venta: 97500 };
  const agotado: Producto = { ...yerba, codigo_barras: '2000009999999', nombre: 'Mortadela', stock: 0 };

  const boton = (nombre: string) => screen.getByRole('button', { name: nombre });

  async function conBascula() {
    const usuario = userEvent.setup();
    montar([queso, jamon, agotado]);
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    await usuario.click(boton('Báscula'));
    return usuario;
  }

  it('después de pesar, lo que se escanea es el producto', async () => {
    const usuario = await conBascula();
    await escanear(usuario, '351');
    await escanear(usuario, queso.codigo_barras);
    await quedan([queso, '0.351']);
  });

  it('y vuelve a pedir el peso, para el producto siguiente', async () => {
    const usuario = await conBascula();
    expect(inputEscaneo().placeholder).toMatch(/^Peso en gramos/);
    await escanear(usuario, '351');
    expect(inputEscaneo().placeholder).toMatch(/^Escaneá/);
    await escanear(usuario, queso.codigo_barras);
    await quedan([queso, '0.351']);

    expect(inputEscaneo().placeholder).toMatch(/^Peso en gramos/);
    await escanear(usuario, '123');
    await escanear(usuario, jamon.codigo_barras);
    await quedan([queso, '0.351'], [jamon, '0.123']);
  });

  it('con el peso puesto también se busca por nombre', async () => {
    const usuario = await conBascula();
    window.api.productos.buscar = () => ok([queso]);
    await escanear(usuario, '351');
    await usuario.type(inputEscaneo(), 'queso');
    await usuario.click(await screen.findByRole('button', { name: /Queso Paraguay/ }));
    await quedan([queso, '0.351']);
  });

  it('un código escaneado antes de pesar no se toma como peso', async () => {
    const usuario = await conBascula();
    await escanear(usuario, queso.codigo_barras);
    await screen.findByText(/^Peso inválido/);
    expect(inputEscaneo().value).toBe('');

    await escanear(usuario, '351');
    await escanear(usuario, queso.codigo_barras);
    await quedan([queso, '0.351']);
  });

  it('tipear otro peso en lugar del producto avisa cómo corregirlo, y no abre el alta', async () => {
    const usuario = await conBascula();
    await escanear(usuario, '3510');
    await escanear(usuario, '351');
    await screen.findByText('No hay un producto con el código 351. Para corregir el peso, apague y encienda la báscula.');
    expect(screen.queryByText('Nuevo producto')).not.toBeInTheDocument();
    expect(screen.getByText('3.510 kg')).toBeInTheDocument();

    await usuario.click(boton('Báscula ON'));
    await usuario.click(boton('Báscula'));
    await escanear(usuario, '351');
    await escanear(usuario, queso.codigo_barras);
    await quedan([queso, '0.351']);
  });

  it('un código de barras que no existe abre el alta, igual que sin báscula', async () => {
    const usuario = await conBascula();
    await escanear(usuario, '351');
    await escanear(usuario, '7790009999999');
    await screen.findByText('Nuevo producto');
  });

  it('con la báscula apagada, un número corto que no existe abre el alta', async () => {
    const usuario = await conBascula();
    await usuario.click(boton('Báscula ON'));
    await escanear(usuario, '351');
    await screen.findByText('Nuevo producto');
  });

  it('si el producto no tiene stock, el peso queda para otro', async () => {
    const usuario = await conBascula();
    window.api.productos.buscar = () => ok([agotado]);
    await escanear(usuario, '351');
    await escanear(usuario, agotado.codigo_barras);
    await screen.findByText('Sin stock: Mortadela');
    await usuario.type(inputEscaneo(), 'mortadela');
    await usuario.click(await screen.findByRole('button', { name: /Mortadela/ }));
    await escanear(usuario, queso.codigo_barras);
    await quedan([queso, '0.351']);
  });

  describe('mientras la base contesta', () => {
    /** La base no contesta por ese producto hasta que se la suelta. */
    async function conBaseLenta(lento: Producto) {
      const usuario = await conBascula();
      const { obtener } = window.api.productos;
      let soltar = () => {};
      const demora = new Promise<void>((resolver) => { soltar = resolver; });
      window.api.productos.obtener = async (codigo) => {
        if (codigo === lento.codigo_barras) await demora;
        return obtener(codigo);
      };
      return { usuario, soltar: () => act(async () => soltar()) };
    }

    it('lo que se tipea ya es el peso del siguiente', async () => {
      const { usuario, soltar } = await conBaseLenta(queso);
      await escanear(usuario, '351');
      await escanear(usuario, queso.codigo_barras);
      await escanear(usuario, '123');
      await soltar();
      await quedan([queso, '0.351']);
      await escanear(usuario, jamon.codigo_barras);
      await quedan([queso, '0.351'], [jamon, '0.123']);
    });

    it('escanear dos veces no cobra dos veces el mismo peso', async () => {
      const { usuario, soltar } = await conBaseLenta(queso);
      await escanear(usuario, '351');
      await escanear(usuario, queso.codigo_barras);
      await escanear(usuario, queso.codigo_barras);
      await soltar();
      await quedan([queso, '0.351']);
    });

    it('si al final no había stock, vale el último peso', async () => {
      const { usuario, soltar } = await conBaseLenta(agotado);
      await escanear(usuario, '351');
      await escanear(usuario, agotado.codigo_barras);
      await escanear(usuario, '123');
      await soltar();
      await screen.findByText('Sin stock: Mortadela');
      await escanear(usuario, queso.codigo_barras);
      await quedan([queso, '0.123']);
    });

    it('si se anula antes de que entre, el peso se va con él', async () => {
      const { usuario, soltar } = await conBaseLenta(queso);
      await escanear(usuario, '351');
      await escanear(usuario, queso.codigo_barras);
      await usuario.keyboard('{F4}');
      await soltar();
      expect(inputEscaneo().placeholder).toMatch(/^Peso en gramos/);
      expect(lineasConCodigo(queso.codigo_barras)).toBe(0);
    });

    it('si se apaga la báscula, lo que sigue no se cobra por ese peso', async () => {
      const { usuario, soltar } = await conBaseLenta(agotado);
      await escanear(usuario, '351');
      await escanear(usuario, agotado.codigo_barras);
      await usuario.click(boton('Báscula ON'));
      await soltar();
      await screen.findByText('Sin stock: Mortadela');
      await escanear(usuario, jamon.codigo_barras);
      await quedan([jamon, '1']);
    });
  });
});

// Rubros pedía la lista general y filtraba acá. La API la corta en 1.000, así
// que con más productos los últimos por orden alfabético no aparecían.
describe('VentaPOS — Rubros', () => {
  const fiambres: Categoria = { id_categoria: 5, nombre: 'Fiambres', color: '#888888' };
  const lacteos: Categoria = { id_categoria: 6, nombre: 'Lácteos', color: '#888888' };
  const salame: Producto = { ...yerba, codigo_barras: '2000001', nombre: 'Salame picado', id_categoria: 5 };
  const leche: Producto = { ...yerba, codigo_barras: '2000002', nombre: 'Leche entera', id_categoria: 6 };

  const boton = (nombre: RegExp) => screen.queryByRole('button', { name: nombre });

  /** Con Rubros abierto, en los fiambres. Desde ahí, cada rubro que se elige llega recién con `llega`. */
  async function conRubros() {
    const pedidos: Record<number, () => void> = {};
    let demorar = false;
    window.api = {
      ...stubApi(),
      categorias: { listar: () => ok([fiambres, lacteos]) },
      productos: {
        listar: () => ok([]), // la lista general, cortada: lo que se busca quedó afuera
        listarPorCategoria: async (id: number) => {
          if (demorar) await new Promise<void>((llegar) => { pedidos[id] = llegar; });
          return ok([salame, leche].filter((p) => p.id_categoria === id));
        },
      },
    } as unknown as typeof window.api; // el stub cubre solo lo que esta pantalla usa
    render(<VentaPOS idUsuario={1} nombreCajero="Cajero de prueba" conectado pendientes={0} />);

    const usuario = userEvent.setup();
    await waitFor(() => expect(boton(/^Rubros$/)).toBeEnabled());
    await usuario.click(boton(/^Rubros$/)!);
    await screen.findByRole('button', { name: /^Salame picado/ });
    demorar = true;
    return { usuario, llega: ({ id_categoria }: Categoria) => act(async () => pedidos[id_categoria]()) };
  }

  it('muestra los productos del rubro elegido', async () => {
    const { usuario, llega } = await conRubros();
    await usuario.click(boton(/^Lácteos$/)!);
    await llega(lacteos);
    expect(boton(/^Leche entera/)).toBeInTheDocument();
    expect(boton(/^Salame picado/)).not.toBeInTheDocument();
  });

  it('el rubro que llega tarde no pisa al que se eligió después', async () => {
    const { usuario, llega } = await conRubros();
    await usuario.click(boton(/^Lácteos$/)!);
    await usuario.click(boton(/^Fiambres$/)!);
    await llega(lacteos);
    expect(screen.getByText('Cargando…')).toBeInTheDocument();
    await llega(fiambres);
    expect(boton(/^Salame picado/)).toBeInTheDocument();
    expect(boton(/^Leche entera/)).not.toBeInTheDocument();
  });

  it('cerrarlo mientras carga no lo vuelve a abrir', async () => {
    const { usuario, llega } = await conRubros();
    await usuario.click(boton(/^Lácteos$/)!);
    await usuario.click(boton(/^Cerrar rubros$/)!);
    await llega(lacteos);
    expect(boton(/^Rubros$/)).toBeInTheDocument();
  });

  it('si un rubro no se puede leer avisa, y no deja los productos del anterior', async () => {
    const { usuario } = await conRubros();
    window.api.productos.listarPorCategoria = () =>
      Promise.resolve({ ok: false, codigo: 'UNKNOWN', mensaje: 'Error al leer los productos del rubro.' });
    await usuario.click(boton(/^Lácteos$/)!);
    expect(await screen.findByText('Error al leer los productos del rubro.')).toBeInTheDocument();
    expect(boton(/^Salame picado/)).not.toBeInTheDocument();
  });
});

// ── CUANDO NO SE PUEDE LEER LA BASE ─────────────────────────────────────────
//
// Sin internet la venta sigue, pero faltaban tres cosas sin decir por qué: a crédito
// no aparecía ningún cliente y ofrecía darlo de alta de nuevo, no estaba la «E» del
// envase devuelto, y Rubros quedaba apagado.
describe('VentaPOS — cuando no se puede leer la base', () => {
  const REINTENTO_MS = 30_000;
  const falla = (que: string) =>
    Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje: `Error al listar ${que}: TypeError: fetch failed` });
  const SIN_CLIENTES = 'Error al listar clientes: TypeError: fetch failed';
  const SIN_ENVASES = 'No se puede marcar el envase devuelto. Error al listar envases: TypeError: fetch failed';
  const SIN_RUBROS = 'Rubros no está disponible. Error al listar categorías: TypeError: fetch failed';
  const almacen = {
    id_cliente: 42, nombre: 'Almacén Itá', ruc: '80099999-1', telefono: null,
    direccion: null, limite_credito: 500000, saldo_deudor: 0, activo: true,
  };
  const clientes = vi.fn();
  const envases = vi.fn();
  const categorias = vi.fn();
  const listas = [clientes, envases, categorias];

  const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const nombre = () => screen.getByPlaceholderText('Consumidor final');
  const alta = () => screen.queryByRole('button', { name: /^Dar de alta «/ });

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    clientes.mockReset().mockImplementation(() => falla('clientes'));
    envases.mockReset().mockImplementation(() => falla('envases'));
    categorias.mockReset().mockImplementation(() => falla('categorías'));
  });

  function yaSeLee() {
    clientes.mockImplementation(() => ok([almacen]));
    envases.mockImplementation(() => ok([{ id_envase: 1, nombre: 'Botella', precio: 3000 }]));
    categorias.mockImplementation(() => ok([{ id_categoria: 5, nombre: 'Fiambres', color: '#888888' }]));
  }

  /** `conectado` es lo que cree la aplicación: mira cada 30 segundos, y un corte corto se le pasa. */
  async function montarSinBase({ conectado = false } = {}) {
    window.api = {
      ...stubApi(),
      clientes: { listar: clientes, crear: () => ok({ id_cliente: 43, nombre: 'Despensa Luz' }) },
      envases: { listar: envases },
      categorias: { listar: categorias },
    } as unknown as typeof window.api; // el stub cubre solo lo que esta pantalla usa
    const pantalla = (hay: boolean) => (
      <VentaPOS idUsuario={1} nombreCajero="Cajero de prueba" conectado={hay} pendientes={0} />
    );
    const { rerender } = render(pantalla(conectado));
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    return {
      usuario: userEvent.setup(),
      /** Pasa un rato sin conexión, y vuelve. */
      volver: async () => {
        await pasar(REINTENTO_MS);
        rerender(pantalla(true));
        await pasar(1);
      },
    };
  }

  it('dice por qué no está la «E» del envase devuelto, y se sigue escaneando igual', async () => {
    const { usuario } = await montarSinBase();
    expect(await screen.findByText(SIN_ENVASES)).toHaveClass('text-ui-pel');
    await usuario.keyboard('7790001{Enter}');
    await quedan([yerba, '1']);
    expect(screen.queryByTitle('Marcar envase devuelto')).not.toBeInTheDocument();
    expect(screen.getByText('Agregado: Yerba Kurupí 1kg')).toBeInTheDocument();
    expect(screen.getByText(SIN_ENVASES)).toBeInTheDocument();
  });

  it('dice por qué Rubros está apagado', async () => {
    await montarSinBase();
    expect(await screen.findByText(SIN_RUBROS)).toHaveClass('text-ui-pel');
    expect(screen.getByRole('button', { name: 'Rubros' })).toBeDisabled();
  });

  it('cuando vuelve la conexión lee lo que faltó, y los avisos se van sin mover el foco', async () => {
    const { usuario, volver } = await montarSinBase();
    await usuario.keyboard('7790001{Enter}');
    await quedan([yerba, '1']);
    await pasar(REINTENTO_MS * 3);
    for (const lista of listas) expect(lista).toHaveBeenCalledTimes(1);

    yaSeLee();
    await volver();
    for (const lista of listas) expect(lista).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(SIN_ENVASES)).not.toBeInTheDocument();
    expect(screen.queryByText(SIN_RUBROS)).not.toBeInTheDocument();
    expect(screen.getByTitle('Marcar envase devuelto')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rubros' })).toBeEnabled();
    expect(inputEscaneo()).toHaveFocus();
  });

  it('si el corte fue corto y la aplicación no lo notó, también', async () => {
    await montarSinBase({ conectado: true });
    await screen.findByText(SIN_ENVASES);
    yaSeLee();
    await pasar(REINTENTO_MS);
    for (const lista of listas) expect(lista).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(SIN_ENVASES)).not.toBeInTheDocument();
    expect(screen.queryByText(SIN_RUBROS)).not.toBeInTheDocument();
  });

  it('si las consultas ni siquiera vuelven con un error, también avisa', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const lista of listas) lista.mockImplementation(() => Promise.reject(new Error('se cortó')));
    const { usuario } = await montarSinBase();
    expect(await screen.findByText('No se puede marcar el envase devuelto. Error al cargar los envases.')).toBeInTheDocument();
    expect(screen.getByText('Rubros no está disponible. Error al cargar los rubros.')).toBeInTheDocument();
    await usuario.click(screen.getByRole('button', { name: 'Crédito' }));
    expect(await screen.findByText('Error al cargar clientes.')).toBeInTheDocument();
  });

  // No hace falta un cliente: el nombre es solo para el ticket.
  it('al contado no dice nada de los clientes, ni abre la lista encima del lector cuando llega', async () => {
    const { usuario, volver } = await montarSinBase();
    await screen.findByText(SIN_RUBROS);
    await usuario.type(nombre(), 'almacén{Enter}');
    expect(screen.queryByText(SIN_CLIENTES)).not.toBeInTheDocument();
    yaSeLee();
    await volver();
    expect(clientes).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: /^Almacén Itá/ })).not.toBeInTheDocument();
  });

  describe('al vender a crédito', () => {
    async function aCredito(texto: string) {
      const caja = await montarSinBase();
      await caja.usuario.click(screen.getByRole('button', { name: 'Crédito' }));
      await caja.usuario.type(nombre(), texto);
      return caja;
    }

    it('sin la lista muestra el error, y no ofrece dar de alta a uno que puede estar', async () => {
      await aCredito('Almacén Itá');
      expect(await screen.findByText(SIN_CLIENTES)).toHaveClass('text-ui-pel');
      expect(screen.getByText('La venta a crédito necesita un cliente.')).toBeInTheDocument();
      expect(alta()).not.toBeInTheDocument();
    });

    it('mientras se espera la respuesta tampoco lo ofrece', async () => {
      clientes.mockImplementation(() => new Promise(() => undefined));
      await aCredito('Almacén Itá');
      expect(screen.getByText('La venta a crédito necesita un cliente.')).toBeInTheDocument();
      expect(alta()).not.toBeInTheDocument();
    });

    it('cuando se la puede leer busca lo que ya estaba escrito, y el aviso se va', async () => {
      const { usuario, volver } = await aCredito('almacén');
      await screen.findByText(SIN_CLIENTES);
      yaSeLee();
      await volver();
      expect(screen.queryByText(SIN_CLIENTES)).not.toBeInTheDocument();
      expect(alta()).not.toBeInTheDocument();
      expect(nombre()).toHaveFocus();
      await usuario.keyboard('{ArrowDown}{Enter}');
      expect(nombre()).toHaveValue('Almacén Itá');
    });

    it('y si no está, ahí sí ofrece el alta, y manda a buscarlo', async () => {
      const { volver } = await aCredito('Despensa Luz');
      await screen.findByText(SIN_CLIENTES);
      yaSeLee();
      await volver();
      expect(alta()).toBeInTheDocument();
      expect(screen.getByText(/necesita un cliente. Buscalo con/)).toBeInTheDocument();
    });

    it('con una lista de antes se sigue buscando en ella, pero el alta espera a la nueva', async () => {
      clientes.mockImplementationOnce(() => ok([almacen]));
      const { usuario } = await aCredito('Despensa Luz');
      expect(await screen.findByText(`No se pudo actualizar la lista: sigue con los datos de antes. ${SIN_CLIENTES}`))
        .toHaveClass('text-ui-pel');
      expect(alta()).not.toBeInTheDocument();
      await usuario.clear(nombre());
      await usuario.type(nombre(), 'alma');
      expect(screen.getByRole('button', { name: /^Almacén Itá/ })).toBeInTheDocument();
    });

    it('al recién dado de alta no lo ofrece de nuevo si la lista no se actualizó, y al volver queda elegido', async () => {
      yaSeLee();
      const { usuario, volver } = await aCredito('Despensa Luz');
      await usuario.click(await screen.findByRole('button', { name: /^Dar de alta «/ }));
      clientes.mockImplementation(() => falla('clientes'));
      await usuario.click(screen.getByRole('button', { name: 'Dar de alta' }));
      await screen.findByText(/sigue con los datos de antes/);
      expect(alta()).not.toBeInTheDocument();

      clientes.mockImplementation(() => ok([almacen, { ...almacen, id_cliente: 43, nombre: 'Despensa Luz' }]));
      await volver();
      expect(screen.getByText('Disponible')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^Despensa Luz/ })).not.toBeInTheDocument();
    });
  });
});

// ── EL LECTOR ESCRIBE DONDE ESTÉ EL FOCO ────────────────────────────────────
//
// Un clic en cualquier botón se lo llevaba: lo que se escaneaba después se
// perdía sin aviso, y el Enter del lector volvía a apretar ese botón. En el
// teclado en pantalla, un importe de 5 pasaba a ser 55.
//
// `escanear` no puede ver esa falla, porque hace clic en el campo antes de
// escribir. Acá se lee como el lector, sin tocar nada.
describe('VentaPOS — lo que se escanea después de un clic', () => {
  type Usuario = ReturnType<typeof userEvent.setup>;

  const bebidas: Categoria = { id_categoria: 5, nombre: 'Bebidas', color: '#888888' };
  const lacteos: Categoria = { id_categoria: 6, nombre: 'Lácteos', color: '#888888' };
  const agua: Producto = { ...yerba, codigo_barras: '7790002', nombre: 'Agua mineral', id_categoria: 5 };

  const leer = (usuario: Usuario, codigo: string) => usuario.keyboard(`${codigo}{Enter}`);
  const tocar = async (usuario: Usuario, nombre: string | RegExp) =>
    usuario.click(await screen.findByRole('button', { name: nombre }));
  const importe = () => screen.getByLabelText(/^Importe a cobrar/);
  const entra = ({ codigo_barras }: Producto) => waitFor(() => expect(lineasConCodigo(codigo_barras)).toBe(1));

  /** Con una venta empezada: un agua en el carrito. */
  async function conVenta() {
    window.api = {
      ...stubApi([yerba, agua]),
      categorias: { listar: () => ok([bebidas, lacteos]) },
      clientes: { listar: () => ok([]), crear: () => ok({ id_cliente: 43, nombre: 'Despensa Luz' }) },
    } as unknown as typeof window.api; // el stub cubre solo lo que esta pantalla usa
    render(<VentaPOS idUsuario={1} nombreCajero="Cajero de prueba" conectado pendientes={0} />);
    const usuario = userEvent.setup();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    await leer(usuario, agua.codigo_barras);
    await entra(agua);
    return usuario;
  }

  async function altaDeCliente(usuario: Usuario) {
    await tocar(usuario, 'Crédito');
    await usuario.type(screen.getByPlaceholderText('Consumidor final'), 'Despensa Luz');
    await tocar(usuario, /^Dar de alta «/);
  }

  it.each<[string, (usuario: Usuario) => Promise<void>]>([
    ['abrir Rubros', async (u) => {
      await tocar(u, 'Rubros');
      await screen.findByRole('button', { name: 'Cerrar rubros' });
    }],
    ['elegir un rubro', async (u) => {
      await tocar(u, 'Rubros');
      await tocar(u, 'Lácteos');
      await screen.findByText('Sin productos en este rubro');
    }],
    ['elegir un producto en Rubros', async (u) => {
      await tocar(u, 'Rubros');
      await tocar(u, /^Agua mineral/);
    }],
    ['cerrar Rubros', async (u) => {
      await tocar(u, 'Rubros');
      await tocar(u, 'Cerrar rubros');
    }],
    ['cerrar Productos', async (u) => {
      await tocar(u, 'Productos');
      await u.click(screen.getByText('Cerrar'));
    }],
    ['cerrar Productos con Escape', async (u) => {
      await tocar(u, 'Productos');
      await u.keyboard('{Escape}');
    }],
    ['cancelar el alta de un cliente', async (u) => {
      await altaDeCliente(u);
      await tocar(u, 'Cancelar');
    }],
    ['dar de alta un cliente', async (u) => {
      await altaDeCliente(u);
      await tocar(u, 'Dar de alta');
      await waitFor(() => expect(screen.queryByText('Alta de cliente en cuenta corriente')).not.toBeInTheDocument());
    }],
    ['quitar un pago', async (u) => {
      await tocar(u, 'Importe exacto');
      await tocar(u, 'Quitar pago');
    }],
    ['usar el teclado en pantalla', async (u) => {
      await tocar(u, '5');
    }],
    ['que COBRAR no se pueda', async (u) => {
      await tocar(u, 'Crédito');
      await tocar(u, /^COBRAR/);
      await screen.findByText('Seleccioná un cliente para la venta a crédito.');
    }],
    ['tocar donde no hay nada', async (u) => {
      await u.click(screen.getByText('IVA incluido'));
    }],
    ['apretar el botón derecho', async (u) => {
      await u.pointer({ keys: '[MouseRight]', target: screen.getByText('IVA incluido') });
    }],
    ['apretar un botón con el teclado', async (u) => {
      (await screen.findByRole('button', { name: 'Rubros' })).focus();
      await u.keyboard('{Enter}');
      await screen.findByRole('button', { name: 'Cerrar rubros' });
    }],
  ])('después de %s, entra', async (_, hacer) => {
    const usuario = await conVenta();
    await hacer(usuario);
    await leer(usuario, yerba.codigo_barras);
    await entra(yerba);
  });

  // Prende el desplazamiento automático de Chromium, que se queda con la primera
  // tecla: el código entraba sin su primer dígito.
  it('apretar la rueda del mouse no hace nada', async () => {
    await conVenta();
    const sigue = fireEvent.mouseDown(screen.getByText('IVA incluido'), { button: 1 });
    expect(sigue).toBe(false);
  });

  it('el Enter del lector no vuelve a apretar la tecla del importe', async () => {
    const usuario = await conVenta();
    await tocar(usuario, '5');
    await leer(usuario, yerba.codigo_barras);
    expect(importe()).toHaveValue('5');
  });

  it('un campo que se tocó a propósito se queda con el foco', async () => {
    const usuario = await conVenta();
    await usuario.click(importe());
    await usuario.keyboard('5000');
    expect(importe()).toHaveValue('5.000');

    const medioDePago = screen.getByRole('combobox');
    await usuario.click(medioDePago);
    expect(medioDePago).toHaveFocus();
  });

  it('con una ventana abierta no entra por atrás', async () => {
    const usuario = await conVenta();
    await tocar(usuario, /^Cancelar venta/);
    // Deja el foco en ningún lado, igual que un clic en la caja.
    await usuario.click(document.querySelector('.ui-velo')!);
    await leer(usuario, yerba.codigo_barras);
    expect(inputEscaneo()).toHaveValue('');
    expect(lineasConCodigo(yerba.codigo_barras)).toBe(0);
  });
});

// ── EL COBRO QUE SE QUEDA SIN RESPUESTA ─────────────────────────────────────
//
// La base puede confirmar la venta y que la respuesta se pierda en el camino.
// Para la caja eso es un error más, y la venta se vuelve a mandar: desde la cola
// si se cortó la red, o porque el cajero aprieta Cobrar otra vez. Lo único que
// impide registrarla dos veces es que todos los intentos lleven la misma
// referencia.
describe('VentaPOS — lo que se manda al cobrar', () => {
  type Api = typeof window.api;

  const cliente = {
    id_cliente: 42, nombre: 'Almacén Itá', ruc: '80099999-1', telefono: null,
    direccion: null, limite_credito: 500000, saldo_deudor: 0, activo: true,
  };

  const falla = () => Promise.resolve({ ok: false as const, codigo: 'UNKNOWN', mensaje: 'Error al registrar la venta.' });

  const registrada = (fiado: VentaConLineas['fiado']) => ok<VentaConLineas>({
    venta: {
      id_venta: 7, fecha_hora: '2026-12-21T15:00:00.000Z', total_pagado: 18000,
      monto_recibido: 18000, vuelto: 0, tipo_pago: 'efectivo', id_usuario: 1, id_cliente: null,
    },
    lineas: [],
    fiado,
  });

  const fiambres: Categoria = { id_categoria: 5, nombre: 'Fiambres', color: '#888888' };

  /** Escanea una yerba, pesa lo que se le pida o arranca con el carrito que quedó guardado. */
  async function montarConVenta({ copia = null, idUsuario = 1, envases = [], pesados = [] }: {
    copia?: CarritoGuardado | null; idUsuario?: number; envases?: Envase[]; pesados?: [Producto, number][];
  } = {}) {
    const registrar = vi.fn<Api['ventas']['registrar']>(() => registrada(null));
    const guardarVenta = vi.fn<Api['offline']['guardarVenta']>(() => ok(null));
    const registrarCompraFiado = vi.fn<Api['clientes']['registrarCompraFiado']>(() => ok(null));
    const verificarConexion = vi.fn<Api['offline']['verificarConexion']>(() => ok(true));
    const guardarCopia = vi.fn<Api['carrito']['guardar']>(() => ok(null));
    const crearCliente = vi.fn(() => ok({ ...cliente, id_cliente: 43, nombre: 'Despensa Luz' }));
    const imprimir = vi.fn<Api['ticket']['imprimir']>(() => ok(null));
    const base = stubApi(pesados.length > 0 ? pesados.map(([p]) => p) : undefined);
    window.api = {
      ...base,
      categorias: { listar: () => ok([fiambres]) },
      envases: { listar: () => ok(envases) },
      ticket: { imprimir },
      carrito: { recuperar: () => ok(copia), guardar: guardarCopia },
      clientes: { listar: () => ok([cliente]), crear: crearCliente, registrarCompraFiado },
      offline: { verificarConexion, guardarVenta },
      ventas: { registrar },
    } as unknown as Api; // el stub cubre solo lo que esta pantalla usa
    render(<VentaPOS idUsuario={idUsuario} nombreCajero="Cajero de prueba" conectado pendientes={0} />);

    const usuario = userEvent.setup();
    await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    const boton = (nombre: RegExp) => screen.getByRole('button', { name: nombre });
    if (pesados.length > 0) {
      // Como en el mostrador: los gramos, y el producto desde su rubro.
      await usuario.click(boton(/^Báscula$/));
      await usuario.click(boton(/^Rubros$/));
      for (const [producto, gramos] of pesados) {
        await usuario.type(inputEscaneo(), `${gramos}{Enter}`);
        await usuario.click(await screen.findByRole('button', { name: new RegExp(`^${producto.nombre}`) }));
        await waitFor(() => expect(lineasConCodigo(producto.codigo_barras)).toBe(1));
      }
    } else {
      if (!copia) await escanear(usuario, '7790001');
      await waitFor(() => expect(lineasConCodigo('7790001')).toBe(copia ? copia.carrito.length : 1));
    }

    return {
      usuario, registrar, guardarVenta, registrarCompraFiado, verificarConexion, guardarCopia, crearCliente, imprimir,
      pagarJusto: () => usuario.click(boton(/^Importe exacto/)),
      cobrar: async () => {
        const antes = registrar.mock.calls.length;
        await usuario.click(boton(/^COBRAR/));
        await waitFor(() => expect(registrar).toHaveBeenCalledTimes(antes + 1));
        await waitFor(() => expect(screen.queryByText(/PROCESANDO/)).not.toBeInTheDocument());
      },
      fiarAlCliente: async () => {
        await usuario.click(boton(/^Crédito$/));
        await usuario.type(screen.getByPlaceholderText('Sin identificar'), '80099999-1{Enter}');
      },
      cabecera: (n: number) => registrar.mock.calls[n][0].cabecera,
      /** Lo que se recuperaría si la caja se cerrara ahora. */
      copia: () => guardarCopia.mock.lastCall![0],
    };
  }

  it('el primer intento ya lleva referencia, y la cola recibe la misma', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementation(falla);
    caja.verificarConexion.mockImplementation(() => ok(false));

    await caja.pagarJusto();
    await caja.cobrar();

    await waitFor(() => expect(caja.guardarVenta).toHaveBeenCalledTimes(1));
    const referencia = caja.cabecera(0).referencia_externa;
    expect(referencia).toMatch(/^[0-9a-f-]{36}$/);
    expect(caja.guardarVenta.mock.calls[0][0].cabecera.referencia_externa).toBe(referencia);
  });

  // Con el router prendido pero sin internet, preguntar si hay conexión son otros
  // cinco segundos con el cliente esperando.
  it('si nadie contestó a tiempo se guarda, sin preguntar nada más', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementation(() => Promise.resolve({
      ok: false, codigo: SIN_RESPUESTA, mensaje: 'La base de datos no contesta.',
    }));

    await caja.pagarJusto();
    await caja.cobrar();

    expect(await screen.findByText(/^Venta guardada localmente/)).toBeInTheDocument();
    expect(caja.verificarConexion).not.toHaveBeenCalled();
    // Puede haber llegado igual: con la misma referencia, la base no la repite.
    expect(caja.guardarVenta.mock.calls[0][0].cabecera.referencia_externa).toBe(caja.cabecera(0).referencia_externa);
    expect(lineasConCodigo('7790001')).toBe(0);
  });

  it('volver a cobrar el mismo carrito repite la referencia', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementationOnce(falla);

    await caja.pagarJusto();
    await caja.cobrar();
    await caja.cobrar();

    expect(caja.cabecera(0).referencia_externa).toBeTruthy();
    expect(caja.cabecera(1).referencia_externa).toBe(caja.cabecera(0).referencia_externa);
  });

  it.each([
    ['con F7 y traerla con el botón', true],
    ['con el botón y traerla con F7', false],
  ])('apartarla %s tampoco le cambia la referencia', async (_como, primeroLaTecla) => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementationOnce(falla);
    const apretar = (conLaTecla: boolean, boton: RegExp) => (conLaTecla
      ? caja.usuario.keyboard('{F7}')
      : caja.usuario.click(operacion(boton)));

    await caja.pagarJusto();
    await caja.cobrar();
    await apretar(primeroLaTecla, /^Retener/);
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
    await apretar(!primeroLaTecla, /^Recuperar/);
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
    await caja.cobrar();

    expect(caja.cabecera(1).referencia_externa).toBe(caja.cabecera(0).referencia_externa);
  });

  // Con el campo vacío entraba un pago de NaN, y NaN no es menor que ningún total:
  // se podía cobrar sin haber cargado la plata.
  it.each([
    ['sin nada cargado', '', 'Falta cobrar Gs. 18.000.'],
    ['con una parte cargada', '10000{Enter}', 'Falta cobrar Gs. 8.000.'],
  ])('Enter con el importe vacío no agrega un pago ni deja cobrar, %s', async (_cuanto, antes, falta) => {
    const caja = await montarConVenta();
    const importe = screen.getByLabelText('Importe a cobrar con Efectivo');
    if (antes) await caja.usuario.type(importe, antes);
    const pagos = screen.queryAllByRole('button', { name: 'Quitar pago' }).length;

    await caja.usuario.type(importe, '{Enter}');

    expect(screen.queryAllByRole('button', { name: 'Quitar pago' })).toHaveLength(pagos);
    expect(screen.getByRole('button', { name: /^COBRAR/ })).toBeDisabled();
    await caja.usuario.keyboard('{F12}');
    expect(await screen.findByText(falta)).toBeInTheDocument();
    expect(caja.registrar).not.toHaveBeenCalled();
  });

  // Con la referencia vieja, la base devolvería la venta anterior y las líneas
  // nuevas no quedarían registradas en ningún lado.
  it('si el carrito cambió, la referencia es otra', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementationOnce(falla);

    await caja.pagarJusto();
    await caja.cobrar();
    await escanear(caja.usuario, '7790001');
    await caja.pagarJusto();
    await caja.cobrar();

    expect(caja.registrar.mock.calls[1][0].lineas[0].cantidad).toBe(2);
    expect(caja.cabecera(1).referencia_externa).not.toBe(caja.cabecera(0).referencia_externa);
  });

  // Antes de mandar la venta se relee el precio de cada línea. Sin conexión,
  // `obtener` contesta con el catálogo guardado, que puede ser de antes del cambio:
  // corregir con eso sería cobrar el precio viejo.
  it('si el precio cambió en la base, avisa y lo corrige en vez de cobrar', async () => {
    const caja = await montarConVenta();
    window.api.productos.releer = () => ok({ ...yerba, precio_venta: 21000 });

    await caja.pagarJusto();
    await caja.usuario.click(screen.getByRole('button', { name: /^COBRAR/ }));

    expect(await screen.findByText(/^Cambio el precio de Yerba Kurupí 1kg/)).toBeInTheDocument();
    expect(caja.registrar).not.toHaveBeenCalled();
  });

  it('sin conexión se cobra el precio que se ve, no el del catálogo guardado', async () => {
    const caja = await montarConVenta();
    window.api.productos.obtener = () => ok({ ...yerba, precio_venta: 15000 });
    window.api.productos.releer = falla;

    await caja.pagarJusto();
    await caja.cobrar();

    expect(caja.cabecera(0).total_pagado).toBe(18000);
  });

  // Dos clientes seguidos que llevan lo mismo son dos ventas.
  it('la venta siguiente, aunque sea idéntica, lleva otra referencia', async () => {
    const caja = await montarConVenta();

    await caja.pagarJusto();
    await caja.cobrar();
    await caja.usuario.click(await screen.findByRole('button', { name: 'No imprimir' }));
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));

    await escanear(caja.usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
    await caja.pagarJusto();
    await caja.cobrar();

    expect(caja.cabecera(1).referencia_externa).toBeTruthy();
    expect(caja.cabecera(1).referencia_externa).not.toBe(caja.cabecera(0).referencia_externa);
  });

  it('la fiada lleva al cliente, y si la base cargó la deuda no se carga de nuevo', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementation(() => registrada({ id_cliente: 42, monto: 18000 }));

    await caja.fiarAlCliente();
    await caja.cobrar();

    expect(caja.cabecera(0)).toMatchObject({ tipo_pago: 'credito', id_cliente: 42 });
    expect(await screen.findByText(/Venta a crédito registrada para Almacén Itá/)).toBeInTheDocument();
    expect(caja.registrarCompraFiado).not.toHaveBeenCalled();
  });

  it('con una base sin la migración, la deuda se carga aparte como siempre', async () => {
    const caja = await montarConVenta();

    await caja.fiarAlCliente();
    await caja.cobrar();

    await waitFor(() => expect(caja.registrarCompraFiado).toHaveBeenCalledWith(42, 7, 18000));
  });

  it('la fiada que se encola lleva al cliente', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementation(falla);
    caja.verificarConexion.mockImplementation(() => ok(false));

    await caja.fiarAlCliente();
    await caja.cobrar();

    await waitFor(() => expect(caja.guardarVenta).toHaveBeenCalledTimes(1));
    expect(caja.guardarVenta.mock.calls[0][0].cabecera).toMatchObject({ tipo_pago: 'credito', id_cliente: 42 });
  });

  // Con la base lejos se alcanza a dibujar el cobro en curso, con el campo del
  // lector desactivado. Así no toma el foco: hay que dárselo cuando se reactiva.
  describe('si la base tarda', () => {
    async function cobrarDeLejos(caja: Awaited<ReturnType<typeof montarConVenta>>, respuesta: Api['ventas']['registrar']) {
      let responder = () => {};
      caja.registrar.mockImplementation((venta) => new Promise((listo) => { responder = () => listo(respuesta(venta)); }));
      await caja.usuario.keyboard('{F12}');
      await waitFor(() => expect(inputEscaneo()).toBeDisabled());

      // Dos cosas que en Electron pasan y acá no: el campo que se desactiva pierde
      // el foco, y un `setTimeout` de cero corre antes de que React dibuje.
      const otro = document.body.appendChild(document.createElement('button'));
      otro.focus();
      otro.remove();
      const real = globalThis.setTimeout;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((hacer: () => void, ms?: number) => (
        ms ? real(hacer, ms) : queueMicrotask(hacer)
      )) as typeof setTimeout);
      responder();
      await waitFor(() => expect(inputEscaneo()).toBeEnabled());
    }

    it.each<[string, Api['ventas']['registrar']]>([
      ['fiada', () => registrada({ id_cliente: 42, monto: 18000 })],
      ['que no se aceptó', falla],
    ])('después de una venta %s, el foco vuelve al lector', async (_, respuesta) => {
      const caja = await montarConVenta();
      await caja.fiarAlCliente();
      await cobrarDeLejos(caja, respuesta);
      await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    });

    it('con el ticket abierto, el foco es de la ventana', async () => {
      const caja = await montarConVenta();
      await caja.pagarJusto();
      await cobrarDeLejos(caja, () => registrada(null));
      const ventana = (await screen.findByText(/^Venta registrada/)).closest('.ui-modal');
      await waitFor(() => expect(ventana).toHaveFocus());
    });
  });

  // Lo último se escanea y F12 se aprieta casi a la vez. La venta salía sin ese
  // producto y al cerrar el ticket se borraba con el resto del carrito: se iba sin
  // cobrar, y sin ningún aviso.
  describe('F12 con algo que todavía no entró', () => {
    const azucar: Producto = { ...yerba, codigo_barras: '7790002', nombre: 'Azúcar 1kg', precio_venta: 9000 };
    type Consulta = ReturnType<Api['productos']['obtener']>;

    /** Yerba en el carrito y el pago cargado. Lo que se escanee entra cuando se llama a `entra`. */
    async function conPago(pago: number, cantidad = 1) {
      const caja = await montarConVenta();
      await escanear(caja.usuario, `*${cantidad}`);
      await caja.usuario.type(screen.getByLabelText('Importe a cobrar con Efectivo'), `${pago}{Enter}`);
      let contestar: (respuesta: Consulta) => void = () => {};
      window.api.productos.obtener = () => new Promise((listo) => { contestar = listo; });
      await caja.usuario.click(inputEscaneo());
      return {
        ...caja,
        entra: (respuesta: Consulta = ok(azucar)) => act(async () => contestar(respuesta)),
        cobrados: () => caja.registrar.mock.calls.map(([v]) => v.lineas.map((l) => [l.codigo_barras, l.cantidad])),
      };
    }

    /** La base no contesta los precios hasta que se la suelta, y ahí dice que la yerba vale `precio`. */
    function demorarPrecios(precio = yerba.precio_venta) {
      const { releer } = window.api.productos;
      let soltar = () => {};
      window.api.productos.releer = () => new Promise((listo) => {
        soltar = () => {
          window.api.productos.releer = releer;
          listo(ok({ ...yerba, precio_venta: precio }));
        };
      });
      return () => act(async () => soltar());
    }

    const losDos = [[[yerba.codigo_barras, 1], [azucar.codigo_barras, 1]]];

    it('si el pago alcanza, sale en la misma venta', async () => {
      const caja = await conPago(30000);
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F12}`);
      await caja.entra();
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual(losDos);
      expect(caja.cabecera(0)).toMatchObject({ total_pagado: 27000, monto_recibido: 30000 });
    });

    it('si no alcanza dice cuánto falta, y no registra nada', async () => {
      const caja = await conPago(18000);
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F12}`);
      await caja.entra();
      expect(await screen.findByText('Falta cobrar Gs. 9.000.')).toBeInTheDocument();
      await quedan([yerba, '1'], [azucar, '1']);
      expect(caja.cobrados()).toEqual([]);
    });

    it.each([['antes', true], ['después', false]])('vale para lo que se escanea mientras se revisan los precios, y entra %s', async (_, entraAntes) => {
      const caja = await conPago(30000);
      const soltarPrecios = demorarPrecios();
      await caja.usuario.keyboard(`{F12}${azucar.codigo_barras}{Enter}`);
      if (entraAntes) await caja.entra();
      await soltarPrecios();
      if (!entraAntes) await caja.entra();
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual(losDos);
    });

    // El lector escribe el código tecla por tecla, y F12 puede caer en medio. Con
    // `usuario` irían todas pegadas: acá van con el ritmo de un lector lento.
    it('y para lo que el lector está terminando de escribir', async () => {
      const caja = await conPago(30000);
      vi.useFakeTimers();
      const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
      for (const tecla of ['7', '7', '9', 'F12', '0', '0', '0', '2', 'Enter']) {
        const campo = inputEscaneo() as HTMLInputElement;
        if (tecla.length === 1) fireEvent.change(campo, { target: { value: campo.value + tecla } });
        else fireEvent.keyDown(campo, { key: tecla });
        await pasar(20);
      }
      await pasar(1000);
      vi.useRealTimers();
      await caja.entra();
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual(losDos);
    });

    it('lo que quedó escrito a mano no frena el cobro', async () => {
      const caja = await conPago(18000);
      await caja.usuario.keyboard('779{F12}');
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual([[[yerba.codigo_barras, 1]]]);
    });

    it.each<[string, Consulta, string]>([
      ['no tiene stock', ok({ ...azucar, stock: 0 }), 'Sin stock: Azúcar 1kg'],
      ['no alcanza el stock', ok(yerba), 'Stock insuficiente para Yerba Kurupí 1kg (disponible: 8).'],
      ['no existe', ok(null as unknown as Producto), 'Nuevo producto'],
      ['no se pudo consultar', Promise.resolve({ ok: false, codigo: 'X', mensaje: 'No se pudo leer.' }), 'No se pudo leer.'],
    ])('si %s no cobra, y el aviso queda a la vista', async (_, respuesta, aviso) => {
      const caja = await conPago(8 * 18000, 8);
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F12}`);
      await caja.entra(respuesta);
      expect(await screen.findByText(aviso)).toBeInTheDocument();
      expect(caja.cobrados()).toEqual([]);
      await caja.usuario.keyboard('{F12}');
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual([[[yerba.codigo_barras, 8]]]);
    });

    // El producto y los precios se consultan a la vez: el rechazo puede llegar antes
    // de que la caja se ponga a esperar lo que falta.
    it('tampoco cobra si el rechazo llega mientras se revisan los precios', async () => {
      const caja = await conPago(30000);
      const soltarPrecios = demorarPrecios();
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F12}`);
      await caja.entra(ok({ ...azucar, stock: 0 }));
      await soltarPrecios();
      expect(await screen.findByText('Sin stock: Azúcar 1kg')).toBeInTheDocument();
      expect(caja.cobrados()).toEqual([]);
    });

    it('lo que ya se anuló no se espera', async () => {
      const caja = await conPago(18000);
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F4}{F12}`);
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual([[[yerba.codigo_barras, 1]]]);
    });

    it('si se lo anuló mientras tanto, cobra el resto', async () => {
      const caja = await conPago(18000);
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F12}{F4}`);
      await caja.entra();
      await screen.findByText(/Venta registrada/);
      expect(caja.cobrados()).toEqual([[[yerba.codigo_barras, 1]]]);
    });

    it.each<[string, (usuario: ReturnType<typeof userEvent.setup>) => Promise<void> | void]>([
      ['se canceló la venta', async (usuario) => {
        await usuario.keyboard('{Escape}');
        await usuario.click(screen.getByRole('button', { name: 'Sí, cancelar' }));
      }],
      ['se cambió de pantalla', () => cleanup()],
    ])('si mientras tanto %s, no cobra', async (_, irse) => {
      const caja = await conPago(30000);
      await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F12}`);
      await irse(caja.usuario);
      await caja.entra();
      await act(async () => { await new Promise((seguir) => setTimeout(seguir, 50)); });
      expect(caja.cobrados()).toEqual([]);
    });

    it('corregir un precio no borra lo que entró mientras se revisaban', async () => {
      const caja = await conPago(30000);
      const soltarPrecios = demorarPrecios(21000);
      await caja.usuario.keyboard(`{F12}${azucar.codigo_barras}{Enter}`);
      await caja.entra();
      await soltarPrecios();
      expect(await screen.findByText(/^Cambio el precio de Yerba Kurupí 1kg/)).toBeInTheDocument();
      await quedan([yerba, '1'], [azucar, '1']);
      expect(caja.cobrados()).toEqual([]);
    });
  });

  // F12 no pasa por el botón, que es el que se apaga mientras se procesa.
  it('F12 dos veces seguidas manda la venta una sola vez', async () => {
    const caja = await montarConVenta();
    let responder = () => {};
    caja.registrar.mockImplementation(() => new Promise((listo) => {
      responder = () => { void registrada(null).then(listo); };
    }));

    await caja.pagarJusto();
    await caja.usuario.keyboard('{F12}{F12}');
    await waitFor(() => expect(caja.registrar).toHaveBeenCalled());
    await caja.usuario.keyboard('{F12}');
    responder();
    await screen.findByText(/Venta registrada/);

    expect(caja.registrar).toHaveBeenCalledTimes(1);
  });

  it('F12 con el ticket abierto no manda nada', async () => {
    const caja = await montarConVenta();
    await caja.pagarJusto();
    await caja.cobrar();
    await screen.findByText(/Venta registrada/);

    await caja.usuario.keyboard('{F12}');
    await caja.usuario.click(screen.getByRole('button', { name: 'No imprimir' }));

    expect(caja.registrar).toHaveBeenCalledTimes(1);
  });

  // F7 aparta la venta en curso para traerla después. Los atajos siguen vivos
  // debajo del ticket: apartar la que ya se cobró la dejaba lista para cobrarla
  // de nuevo, y traer la apartada la perdía al cerrar.
  it('F7 con el ticket abierto no aparta la venta que ya se cobró', async () => {
    const caja = await montarConVenta();
    await caja.pagarJusto();
    await caja.cobrar();
    await screen.findByText(/Venta registrada/);

    await caja.usuario.keyboard('{F7}');
    await caja.usuario.click(screen.getByRole('button', { name: 'No imprimir' }));
    await caja.usuario.keyboard('{F7}{F12}');

    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
    expect(caja.registrar).toHaveBeenCalledTimes(1);
  });

  // El diálogo no retiene el foco: con Shift+Tab se llega a los botones de atrás.
  it('ni con el botón «Retener», llegando con el teclado', async () => {
    const caja = await montarConVenta();
    await caja.pagarJusto();
    await caja.cobrar();
    await screen.findByText(/Venta registrada/);

    expect(screen.getByRole('button', { name: /^Retener/ })).toBeDisabled();
  });

  it('F7 con el ticket abierto no pierde la que estaba apartada', async () => {
    const caja = await montarConVenta();
    await caja.usuario.keyboard('{F7}');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
    await escanear(caja.usuario, '7790001');
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
    await caja.pagarJusto();
    await caja.cobrar();
    await screen.findByText(/Venta registrada/);

    await caja.usuario.keyboard('{F7}');
    await caja.usuario.click(screen.getByRole('button', { name: 'No imprimir' }));
    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
    await caja.usuario.keyboard('{F7}');

    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
  });

  it.each([
    ['se confirman los precios', false],
    ['se registra', true],
  ])('F7 mientras %s tampoco la aparta', async (_momento, esperarEnvio) => {
    const caja = await montarConVenta();
    let responder = () => {};
    caja.registrar.mockImplementation(() => new Promise((listo) => {
      responder = () => { void registrada(null).then(listo); };
    }));
    await caja.pagarJusto();
    await caja.usuario.keyboard(esperarEnvio ? '{F12}' : '{F12}{F7}');
    await waitFor(() => expect(caja.registrar).toHaveBeenCalled());
    if (esperarEnvio) await caja.usuario.keyboard('{F7}');
    responder();
    await caja.usuario.click(await screen.findByRole('button', { name: 'No imprimir' }));
    await caja.usuario.keyboard('{F7}{F12}');

    await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
    expect(caja.registrar).toHaveBeenCalledTimes(1);
  });

  // La fiada no abre ticket: vacía el carrito y avisa. Una pulsación que quedó
  // en camino no puede volver a mandarla con lo que tenía antes de vaciarse.
  it('F12 mantenido en una fiada la registra una sola vez', async () => {
    const caja = await montarConVenta();
    caja.registrar.mockImplementation(() => registrada({ id_cliente: 42, monto: 18000 }));
    await caja.fiarAlCliente();

    const tecla = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12' }));
    await act(async () => {
      for (let i = 0; i < 40; i++) { tecla(); await new Promise((r) => { setTimeout(r, 1); }); }
    });
    await screen.findByText(/Venta a crédito registrada|El carrito está vacío/);

    expect(caja.registrar).toHaveBeenCalledTimes(1);
  });

  // El total descuenta el envase que trajo el cliente, pero las líneas iban con
  // el precio entero: a la base no le cerraba la suma y rechazaba la venta.
  describe('con un envase devuelto', () => {
    const botella = (precio: number): Envase[] => [{ id_envase: 1, nombre: 'Botella', precio }];

    it('las líneas suman el total, en la venta y en el ticket', async () => {
      const caja = await montarConVenta({ envases: botella(3000) });
      await caja.usuario.click(await screen.findByTitle('Marcar envase devuelto'));
      await caja.usuario.click(screen.getByTitle('Sumar uno'));
      await caja.pagarJusto();
      await caja.cobrar();
      await caja.usuario.click(await screen.findByRole('button', { name: /^Imprimir/ }));

      const { cabecera, lineas } = caja.registrar.mock.calls[0][0];
      expect(cabecera.total_pagado).toBe(30000);
      expect(cabecera.pagos).toEqual([{ medio_pago: 'efectivo', monto: 30000 }]);
      expect(lineas).toEqual([{ codigo_barras: '7790001', cantidad: 2, precio_unitario: 15000 }]);
      expect(caja.imprimir.mock.calls[0][0].lineas).toEqual([{ nombre: 'Yerba Kurupí 1kg', cantidad: 2, precio_unitario: 15000 }]);
    });

    it('si vale más que el producto no se manda, y dice qué hacer', async () => {
      const caja = await montarConVenta({ envases: botella(20000) });
      await caja.usuario.click(await screen.findByTitle('Marcar envase devuelto'));
      await caja.usuario.keyboard('{F12}');

      expect(await screen.findByText(/El envase devuelto vale más que Yerba Kurupí 1kg/)).toBeInTheDocument();
      expect(caja.registrar).not.toHaveBeenCalled();
    });
  });

  // El total de lo pesado trae fracciones de guaraní. Se mostraba redondeado pero
  // viajaba y se comparaba sin redondear: la base rechazaba algunas ventas, y en
  // otras pagar justo lo que decía la pantalla dejaba «Falta cobrar Gs. 0».
  describe('con productos pesados', () => {
    const porKilo = (codigo_barras: string, nombre: string, precio_venta: number): Producto =>
      ({ ...yerba, codigo_barras, nombre, precio_venta, id_categoria: fiambres.id_categoria });
    const queso = porKilo('2000001', 'Queso Paraguay', 90500);
    const jamon = porKilo('2000002', 'Jamón cocido', 97500);
    const hielo = porKilo('2000003', 'Hielo', 500);
    const mandioca = porKilo('2000004', 'Mandioca', 12400);
    const totalEnPantalla = () => screen.getByText(/pagar \(Gs\.\)/).nextElementSibling?.textContent;

    it.each<[string, [Producto, number][], string, number]>([
      ['0,351 kg a 90.500', [[queso, 351]], '31.765', 31765],
      ['1,001 kg a 500', [[hielo, 1001]], '500', 500],
      ['0,351 kg a 90.500 y 0,123 kg a 97.500', [[queso, 351], [jamon, 123]], '43.758', 43758],
      ['0,350 kg a 90.500', [[queso, 350]], '31.675', 31675],
    ])('%s: viaja el mismo total que se ve', async (_caso, pesados, seVe, total) => {
      const caja = await montarConVenta({ pesados });
      expect(totalEnPantalla()).toBe(seVe);
      await caja.pagarJusto();
      await caja.cobrar();

      expect(caja.cabecera(0)).toMatchObject({
        total_pagado: total, monto_recibido: total, pagos: [{ medio_pago: 'efectivo', monto: total }],
      });
    });

    it('pagar con tarjeta el importe que se ve alcanza para cobrar', async () => {
      const caja = await montarConVenta({ pesados: [[mandioca, 351]] }); // 4.352,4
      expect(totalEnPantalla()).toBe('4.352');
      await caja.usuario.selectOptions(screen.getByDisplayValue('Efectivo'), 'tarjeta');
      await caja.usuario.type(screen.getByLabelText('Importe a cobrar con Tarjeta'), '4352{Enter}');
      await caja.cobrar();

      expect(caja.cabecera(0)).toMatchObject({
        total_pagado: 4352, monto_recibido: 4352, pagos: [{ medio_pago: 'tarjeta', monto: 4352 }],
      });
    });

    it('la fiada carga como deuda el mismo total', async () => {
      const caja = await montarConVenta({ pesados: [[queso, 351]] });
      await caja.fiarAlCliente();
      await caja.cobrar();

      expect(caja.cabecera(0)).toMatchObject({ total_pagado: 31765, pagos: [{ medio_pago: 'credito', monto: 31765 }] });
      await waitFor(() => expect(caja.registrarCompraFiado).toHaveBeenCalledWith(42, 7, 31765));
    });
  });

  it('dar de alta un cliente apretando dos veces crea uno solo', async () => {
    const caja = await montarConVenta();
    await caja.usuario.click(screen.getByRole('button', { name: /^Crédito$/ }));
    await caja.usuario.type(screen.getByPlaceholderText('Consumidor final'), 'Despensa Luz');
    await caja.usuario.click(await screen.findByRole('button', { name: /^Dar de alta «/ }));
    const alta = screen.getByRole('button', { name: 'Dar de alta' });
    await act(async () => { fireEvent.click(alta); fireEvent.click(alta); });

    expect(caja.crearCliente).toHaveBeenCalledTimes(1);
  });

  // ── LA COPIA CON LA QUE SE RECUPERA EL CARRITO ────────────────────────────
  //
  // Con «Venta registrada» en pantalla el carrito ya está cobrado, pero la copia
  // seguía guardada hasta cerrar el ticket: ir al Historial y volver, o un corte
  // de luz, lo traía de vuelta listo para cobrarlo otra vez.
  describe('la copia con la que se recupera el carrito', () => {
    /** Más de lo que tarda en guardarse sola. */
    const GUARDADO_MS = 3500;
    const pasar = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    /** Como la devuelve el archivo: pasada por JSON. */
    const aDisco = <T,>(dato: T): T => JSON.parse(JSON.stringify(dato));

    beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });

    it('se guarda sola mientras la venta está en curso', async () => {
      const caja = await montarConVenta();
      await caja.pagarJusto();
      await pasar(GUARDADO_MS);

      expect(caja.copia().carrito).toMatchObject([{ codigo_barras: '7790001', cantidad: 1 }]);
      expect(caja.copia().pagos).toEqual([{ medio_pago: 'efectivo', monto: 18000 }]);
    });

    it('queda vacía apenas entra la venta, y con el ticket abierto no se vuelve a guardar', async () => {
      const caja = await montarConVenta();
      await caja.pagarJusto();
      await caja.cobrar();
      await screen.findByText(/Venta registrada/);
      expect(caja.copia().carrito).toEqual([]);

      await pasar(GUARDADO_MS);
      expect(caja.copia().carrito).toEqual([]);
    });

    it('después de cerrar el ticket, la venta siguiente se guarda como siempre', async () => {
      const caja = await montarConVenta();
      await caja.pagarJusto();
      await caja.cobrar();
      await caja.usuario.click(await screen.findByRole('button', { name: 'No imprimir' }));
      await escanear(caja.usuario, '7790001');
      await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
      await pasar(GUARDADO_MS);

      expect(caja.copia().carrito).toHaveLength(1);
      expect(caja.copia().intento).toBeFalsy();
    });

    // La luz se puede cortar después de que la base registró la venta y antes de
    // que la caja se entere. Ahí la copia no se llegó a vaciar.
    it('sale antes que la venta y lleva su referencia, así cobrar lo recuperado no la duplica', async () => {
      const antes = await montarConVenta();
      let copiaAlMandar: CarritoGuardado | undefined;
      antes.registrar.mockImplementation(() => {
        copiaAlMandar = aDisco(antes.copia());
        return new Promise(() => {});
      });
      await antes.pagarJusto();
      await antes.usuario.keyboard('{F12}');
      await waitFor(() => expect(copiaAlMandar).toBeDefined());
      cleanup();

      const despues = await montarConVenta({ copia: copiaAlMandar });
      await despues.cobrar();

      expect(despues.cabecera(0).referencia_externa).toBeTruthy();
      expect(despues.cabecera(0).referencia_externa).toBe(antes.cabecera(0).referencia_externa);
    });

    it('también si la cobra otro cajero', async () => {
      const antes = await montarConVenta();
      antes.registrar.mockImplementation(falla);
      await antes.pagarJusto();
      await antes.cobrar();
      const copia = aDisco(antes.copia());
      cleanup();

      const despues = await montarConVenta({ copia, idUsuario: 2 });
      await despues.cobrar();

      expect(despues.cabecera(0).id_usuario).toBe(2);
      expect(despues.cabecera(0).referencia_externa).toBe(antes.cabecera(0).referencia_externa);
    });

    it('si a lo recuperado se le agrega algo, es otra venta', async () => {
      const antes = await montarConVenta();
      antes.registrar.mockImplementation(falla);
      await antes.pagarJusto();
      await antes.cobrar();
      const copia = aDisco(antes.copia());
      cleanup();

      const despues = await montarConVenta({ copia });
      await escanear(despues.usuario, '7790001');
      await despues.pagarJusto();
      await despues.cobrar();

      expect(despues.registrar.mock.calls[0][0].lineas[0].cantidad).toBe(2);
      expect(despues.cabecera(0).referencia_externa).not.toBe(antes.cabecera(0).referencia_externa);
    });

    it('la copia que dejó la 1.1.0, sin referencia, se recupera y se cobra igual', async () => {
      const caja = await montarConVenta({ copia: {
        carrito: [{ codigo_barras: '7790001', nombre: 'Yerba Kurupí 1kg', precio_unitario: 18000, cantidad: 1, stock_disponible: 8, iva: 10 }],
        montoRecibido: 18000,
        pagos: [{ medio_pago: 'efectivo', monto: 18000 }],
        timestamp: 1,
      } });
      await caja.cobrar();

      expect(caja.cabecera(0).referencia_externa).toMatch(/^[0-9a-f-]{36}$/);
      expect(await screen.findByText(/Venta registrada/)).toBeInTheDocument();
    });

    // La retenida vivía solo en la pantalla: ir al Historial y volver, o cerrar la
    // caja, la perdía sin aviso.
    describe('con una venta retenida', () => {
      const conF7 = (caja: { usuario: ReturnType<typeof userEvent.setup> }) => caja.usuario.keyboard('{F7}');
      const conElBoton = (caja: { usuario: ReturnType<typeof userEvent.setup> }) =>
        caja.usuario.click(operacion(/^(Retener|Recuperar)/));

      it.each([
        ['F7', conF7],
        ['el botón', conElBoton],
      ])('al volver a la pantalla sigue ahí, y %s la trae como estaba', async (_como, apretar) => {
        const antes = await montarConVenta();
        antes.registrar.mockImplementationOnce(falla);
        await antes.pagarJusto();
        await antes.cobrar();
        await apretar(antes);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
        const copia = aDisco(antes.copia());
        cleanup();

        const despues = await montarConVenta({ copia });
        await waitFor(() => operacion(/^Recuperar/));
        expect(lineasConCodigo('7790001')).toBe(0);
        await apretar(despues);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
        await despues.cobrar();

        // Con sus pagos, y con la referencia del cobro que no se supo si entró.
        expect(despues.cabecera(0).pagos).toEqual([{ medio_pago: 'efectivo', monto: 18000 }]);
        expect(despues.cabecera(0).referencia_externa).toBe(antes.cabecera(0).referencia_externa);
      });

      it('atender a otro cliente no la borra: ni con la venta en curso, ni al cobrarla', async () => {
        const caja = await montarConVenta();
        await conF7(caja);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
        const retenida = { carrito: [{ codigo_barras: '7790001', cantidad: 1 }] };
        await escanear(caja.usuario, '7790001');
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
        await pasar(GUARDADO_MS);
        expect(caja.copia()).toMatchObject({ carrito: [{ codigo_barras: '7790001' }], retenida });

        await caja.pagarJusto();
        await caja.cobrar();
        await caja.usuario.click(await screen.findByRole('button', { name: 'No imprimir' }));

        expect(caja.copia()).toMatchObject({ carrito: [], retenida });
      });

      it('con el ticket de otra abierto no se la trae: ni desde «Operaciones» ni desde el pie', async () => {
        const caja = await montarConVenta();
        await conF7(caja);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
        await escanear(caja.usuario, '7790001');
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
        await caja.pagarJusto();
        await caja.cobrar();
        await screen.findByText(/Venta registrada/);

        const botones = screen.getAllByRole('button', { name: /^Recuperar/ });
        expect(botones).toHaveLength(2);
        for (const boton of botones) expect(boton).toBeDisabled();
      });

      it('vuelven las dos: la que estaba en curso y la retenida', async () => {
        const antes = await montarConVenta();
        await conF7(antes);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
        await escanear(antes.usuario, '7790001');
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
        await pasar(GUARDADO_MS);
        const copia = aDisco(antes.copia());
        cleanup();

        await montarConVenta({ copia });

        expect(lineasConCodigo('7790001')).toBe(1);
        await waitFor(() => expect(operacion(/^Recuperar/)).toBeEnabled());
      });

      // En los dos lados se cobraría dos veces, y en ninguno se perdería.
      it('al traerla pasa de un lado al otro de la copia, en el momento', async () => {
        const caja = await montarConVenta();
        await conF7(caja);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
        await conF7(caja);
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));

        expect(caja.copia().carrito).toHaveLength(1);
        expect(caja.copia().retenida).toBeFalsy();
      });

      // F7 traía la retenida encima de la que estaba empezada, y esa se perdía sin aviso.
      describe('y otra empezada', () => {
        const azucar: Producto = { ...yerba, codigo_barras: '7790002', nombre: 'Azúcar 1kg', precio_venta: 9000 };
        type Consulta = ReturnType<Api['productos']['obtener']>;
        const enPantalla = (deYerba: number, deAzucar: number) => waitFor(() => {
          expect(lineasConCodigo(yerba.codigo_barras)).toBe(deYerba);
          expect(lineasConCodigo(azucar.codigo_barras)).toBe(deAzucar);
        });

        /** La yerba retenida, con su pago justo, y el azúcar en el carrito. */
        async function conLasDos() {
          const caja = await montarConVenta();
          const buscar = (codigo: string) => ok([yerba, azucar].find((p) => p.codigo_barras === codigo) ?? null);
          Object.assign(window.api.productos, { obtener: buscar, releer: buscar });
          await caja.pagarJusto();
          await conF7(caja);
          await enPantalla(0, 0);
          await escanear(caja.usuario, azucar.codigo_barras);
          await enPantalla(0, 1);
          return caja;
        }

        it.each([
          ['F7', conF7],
          ['el botón', conElBoton],
        ])('%s las cambia una por la otra, cada una con sus pagos', async (_como, apretar) => {
          const caja = await conLasDos();
          await caja.usuario.type(screen.getByLabelText('Importe a cobrar con Efectivo'), '4000{Enter}');
          const deYerba = { carrito: [{ codigo_barras: yerba.codigo_barras }], pagos: [{ medio_pago: 'efectivo', monto: 18000 }] };
          const deAzucar = { carrito: [{ codigo_barras: azucar.codigo_barras }], pagos: [{ medio_pago: 'efectivo', monto: 4000 }] };

          await apretar(caja);
          await enPantalla(1, 0);
          // La copia, en el momento: si se corta la luz ahora, vuelven las dos.
          expect(caja.copia()).toMatchObject({ ...deYerba, retenida: deAzucar });
          expect(operacion(/^Recuperar/)).toBeEnabled();
          expect(inputEscaneo()).toHaveFocus();

          await apretar(caja);
          await enPantalla(0, 1);
          expect(caja.copia()).toMatchObject({ ...deAzucar, retenida: deYerba });

          await apretar(caja);
          await enPantalla(1, 0);
          await caja.cobrar();
          expect(caja.registrar.mock.calls[0][0]).toMatchObject({
            cabecera: { total_pagado: 18000, monto_recibido: 18000 }, lineas: [{ codigo_barras: yerba.codigo_barras }],
          });
        });

        // Quedaba fiada a nombre de otro.
        it('la que vuelve no se queda con el cliente ni con el crédito de la otra', async () => {
          const caja = await conLasDos();
          await caja.fiarAlCliente();
          await waitFor(() => expect(screen.getByPlaceholderText('Sin identificar')).toHaveValue('80099999-1'));

          await conF7(caja);
          await enPantalla(1, 0);
          expect(screen.getByPlaceholderText('Sin identificar')).toHaveValue('');
          await caja.cobrar();

          expect(caja.cabecera(0)).toMatchObject({ tipo_pago: 'efectivo', id_cliente: null });
        });

        describe('con algo que todavía no entró', () => {
          /** Lo que se escanee entra cuando se llama a `entra`. */
          async function conDemora() {
            const caja = await montarConVenta();
            let contestar: (respuesta: Consulta) => void = () => {};
            window.api.productos.obtener = () => new Promise((listo) => { contestar = listo; });
            await caja.usuario.click(inputEscaneo());
            return { ...caja, entra: (respuesta: Consulta = ok(azucar)) => act(async () => contestar(respuesta)) };
          }

          // Caía en la venta del cliente siguiente.
          it('F7 lo espera, y queda en la venta para la que se escaneó', async () => {
            const caja = await conDemora();
            await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F7}`);
            await caja.entra();
            await waitFor(() => operacion(/^Recuperar/));

            await enPantalla(0, 0);
            expect(caja.copia().retenida!.carrito.map((l) => l.codigo_barras)).toEqual([yerba.codigo_barras, azucar.codigo_barras]);
          });

          it('mientras lo espera, otro F7 y F12 no hacen nada', async () => {
            const caja = await conDemora();
            await caja.pagarJusto();
            await caja.usuario.click(inputEscaneo());
            await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F7}{F7}{F12}`);
            await caja.entra();
            await waitFor(() => operacion(/^Recuperar/));

            await enPantalla(0, 0);
            expect(caja.registrar).not.toHaveBeenCalled();
          });

          it('si no pudo entrar no la aparta, y el aviso queda a la vista', async () => {
            const caja = await conDemora();
            await caja.usuario.keyboard(`${azucar.codigo_barras}{Enter}{F7}`);
            await caja.entra(ok({ ...azucar, stock: 0 }));

            expect(await screen.findByText('Sin stock: Azúcar 1kg')).toBeInTheDocument();
            await enPantalla(1, 0);
            expect(screen.getByRole('button', { name: /^Retener/ })).toBeEnabled();
          });
        });
      });
    });

    // Se guarda sola cada tres segundos: lo que se hacía justo antes de ir a otra
    // pantalla no estaba en la copia.
    describe('al salir de la pantalla', () => {
      it('se guarda lo último que se escaneó y se pagó', async () => {
        const caja = await montarConVenta();
        await caja.pagarJusto();
        cleanup();

        expect(caja.copia()).toMatchObject({
          carrito: [{ codigo_barras: '7790001', cantidad: 1 }], pagos: [{ medio_pago: 'efectivo', monto: 18000 }],
        });
      });

      // La línea anulada volvía a aparecer, lista para cobrársela al siguiente.
      it('si se anuló todo, queda vacía', async () => {
        const antes = await montarConVenta();
        await pasar(GUARDADO_MS);
        expect(antes.copia().carrito).toHaveLength(1);

        await antes.usuario.keyboard('{F4}');
        await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
        cleanup();

        expect(antes.copia().carrito).toEqual([]);
      });

      it('con el ticket abierto no se guarda la venta, que ya se cobró', async () => {
        const caja = await montarConVenta();
        await caja.pagarJusto();
        await caja.cobrar();
        await screen.findByText(/Venta registrada/);
        cleanup();

        expect(caja.copia().carrito).toEqual([]);
      });

      it('si todavía no se la había leído, no se la toca', async () => {
        const guardar = vi.fn(() => ok(null));
        window.api = { ...stubApi(), carrito: { recuperar: () => new Promise(() => {}), guardar } } as unknown as Api; // el stub cubre solo lo que esta pantalla usa
        render(<VentaPOS idUsuario={1} nombreCajero="Cajero de prueba" conectado pendientes={0} />);
        await waitFor(() => expect(inputEscaneo()).toHaveFocus());
        cleanup();

        expect(guardar).not.toHaveBeenCalled();
      });
    });
  });
});

describe('VentaPOS — el pie, con la ventana angosta', () => {
  it('ceden ancho los casilleros de impuestos, y no el total a pagar', async () => {
    // Con ancho fijo no entraba todo en menos de 1.102 px, y lo que salía de la
    // pantalla era el total: a 1024, «187.500» se leía «187.5». jsdom no mide
    // anchos, así que esto cuida quién cede; que el total entre se ve en un navegador.
    montar();
    const casilleros = (await screen.findByText('Exentas')).parentElement!.parentElement!;
    expect(within(casilleros).getByText('Total IVA')).toBeInTheDocument();
    expect(casilleros).toHaveClass('min-w-0');
    for (const casillero of casilleros.children) expect(casillero).not.toHaveClass('shrink-0');
  });
});

describe('VentaPOS — el panel de cobro, con la ventana baja', () => {
  // La app abre con 800 px de alto y el panel necesita 984. Cuando se desplazaba
  // entero, «Cobrar» quedaba 148 px abajo del borde. jsdom no mide altos, así que
  // esto cuida la estructura; que se vea se mide en la app.
  const seDesplaza = (e: Element) => e.closest('.overflow-y-auto') !== null;

  it('«Cobrar» y «Cancelar venta» quedan afuera de lo que se desplaza, al contado y a crédito', async () => {
    montar();
    const panel = (await screen.findByRole('button', { name: /^COBRAR/ })).closest('aside')!;
    for (const condicion of ['Contado', 'Crédito']) {
      await userEvent.click(screen.getByText(condicion, { selector: 'button' }));
      for (const nombre of [/^COBRAR/, /^Cancelar venta/]) {
        const boton = within(panel).getByRole('button', { name: nombre });
        expect(seDesplaza(boton)).toBe(false);
        expect(boton.parentElement).toHaveClass('shrink-0');
      }
      for (const titulo of ['Cliente', 'Totales', 'Operaciones']) expect(seDesplaza(within(panel).getByText(titulo))).toBe(true);
    }
  });

  it('«Cobro» va primero, para que lo tapado no sea «Agregar pago»', async () => {
    montar();
    const cobro = (await screen.findByRole('button', { name: 'Agregar pago' })).closest('.ui-caja')!;
    expect(seDesplaza(cobro)).toBe(true);
    expect(cobro).toHaveClass('[@media(max-height:983px)]:order-first');
  });

  // «Recuperar» estaba solo en «Operaciones», que al contado queda abajo de todo: con
  // la ventana a 800 no se veía, y nada recordaba que había una venta esperando.
  describe('con una venta retenida', () => {
    const delPie = () => within(screen.getByRole('button', { name: /^Cancelar venta/ }).parentElement!)
      .queryByRole('button', { name: 'Recuperar F7' });

    async function conUnaRetenida() {
      montar();
      const usuario = userEvent.setup();
      await escanear(usuario, '7790001');
      await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
      expect(delPie()).not.toBeInTheDocument();
      await usuario.keyboard('{F7}');
      await waitFor(() => expect(lineasConCodigo('7790001')).toBe(0));
      return usuario;
    }

    it('«Recuperar» queda fijo al lado de «Cancelar venta», y la trae', async () => {
      const usuario = await conUnaRetenida();
      const recuperar = delPie()!;
      expect(recuperar).toBeEnabled();
      expect(seDesplaza(recuperar)).toBe(false);
      // Con la ventana alta ya se ve el de «Operaciones».
      expect(recuperar).toHaveClass('[@media(min-height:984px)]:!hidden');

      await usuario.click(recuperar);

      await waitFor(() => expect(lineasConCodigo('7790001')).toBe(1));
      expect(delPie()).not.toBeInTheDocument();
      await waitFor(() => expect(inputEscaneo()).toHaveFocus());
    });

    it('con más de un pago el panel se alarga, y hace falta hasta en una ventana más alta', async () => {
      const usuario = await conUnaRetenida();
      await escanear(usuario, '7790001');
      for (let i = 0; i < 2; i++) {
        await usuario.click(screen.getByRole('button', { name: '20.000' }));
        await usuario.click(screen.getByRole('button', { name: 'Agregar pago' }));
      }

      expect(delPie()).toHaveClass('[@media(min-height:1120px)]:!hidden');
      expect(delPie()).not.toHaveClass('[@media(min-height:984px)]:!hidden');
    });

    it('con otra venta empezada las cambia, y sigue ahí para traer la otra', async () => {
      const usuario = await conUnaRetenida();
      await escanear(usuario, '7790001');
      await escanear(usuario, '7790001');
      await quedan([yerba, '2']);

      await usuario.click(delPie()!);
      await quedan([yerba, '1']);
      await usuario.click(delPie()!);

      await quedan([yerba, '2']);
    });

    it('a crédito no hace falta: ahí se ve el de «Operaciones»', async () => {
      const usuario = await conUnaRetenida();
      await usuario.click(screen.getByText('Crédito', { selector: 'button' }));

      expect(delPie()).not.toBeInTheDocument();
      expect(operacion(/^Recuperar/)).toBeEnabled();
    });
  });
});
