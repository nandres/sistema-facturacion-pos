import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// Para cada campo, el importador tomaba la primera columna cuyo título
// contuviera un sinónimo. «Precio costo» contiene «precio», así que si estaba
// antes que «Precio venta» se la tomaba como precio de venta: un producto con
// costo 9.000 y venta 20.000 quedaba a la venta a 9.000. No daba error: la
// pantalla decía «Importados 1 de 1».
//
// Cada columna de estas planillas lleva un valor distinto. Así, si una columna
// se usa para el campo equivocado, se ve en el producto que sale para la base.

let archivo = '';

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [archivo] }),
  },
}));

vi.mock('./logger', () => ({ log: { info: () => {}, error: () => {} } }));

let enviados: Record<string, unknown>[] = [];

vi.mock('./baseService', () => ({
  obtenerClienteSupabase: () => ({
    from: () => ({
      upsert: async (producto: Record<string, unknown>) => {
        enviados.push(producto);
        return { error: null };
      },
    }),
  }),
}));

const { importarExcel } = await import('./importacionService');

let carpeta = '';
beforeAll(async () => {
  carpeta = await mkdtemp(join(tmpdir(), 'importador-columnas-'));
});
afterAll(async () => {
  await rm(carpeta, { recursive: true, force: true });
});

/** Escribe una planilla de un producto, con las columnas en ese orden, y la importa. */
async function importar(columnas: [titulo: string, valor: ExcelJS.CellValue][]) {
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Productos');
  hoja.addRow(columnas.map(([titulo]) => titulo));
  hoja.addRow(columnas.map(([, valor]) => valor));
  archivo = join(carpeta, 'planilla.xlsx');
  await libro.xlsx.writeFile(archivo);

  enviados = [];
  const resultado = await importarExcel();
  return { resultado, producto: enviados[0] };
}

const CODIGO: [string, ExcelJS.CellValue] = ['Código', '7840001000012'];
const NOMBRE: [string, ExcelJS.CellValue] = ['Nombre', 'YERBA 1 KG'];
const PRECIO: [string, ExcelJS.CellValue] = ['Precio', 20000];
const COSTO: [string, ExcelJS.CellValue] = ['Costo', 9000];

/** Importa una planilla con esos dos títulos de precio: 9.000 de costo y 20.000 de venta. */
async function precios(costo: string, venta: string, primero: 'costo' | 'venta') {
  const columnas: [string, ExcelJS.CellValue][] = [[costo, 9000], [venta, 20000]];
  if (primero === 'venta') columnas.reverse();
  const { producto } = await importar([CODIGO, NOMBRE, ...columnas]);
  return { costo: producto?.precio_costo, venta: producto?.precio_venta };
}

describe('importarExcel — costo y venta no se confunden', () => {
  it('la planilla completa, con el costo antes que la venta', async () => {
    const { resultado, producto } = await importar([
      CODIGO, NOMBRE, ['Precio costo', 9000], ['Precio venta', 20000], ['Stock', 24], ['IVA', 5],
    ]);
    expect(resultado).toEqual({ ok: true, insertados: 1, total: 1 });
    expect(producto).toEqual({
      codigo_barras: '7840001000012',
      nombre: 'YERBA 1 KG',
      precio_venta: 20000,
      precio_costo: 9000,
      stock: 24,
      iva: 5,
    });
  });

  // Los títulos con «de» no coinciden exacto con ningún sinónimo, y en las
  // planillas exportadas de sistemas viejos vienen pegados y en mayúsculas.
  const titulos = [
    ['Precio costo', 'Precio venta'],
    ['Precio de costo', 'Precio de venta'],
    ['Precio de compra', 'Precio de venta'],
    ['PRECIO COSTO', 'PRECIO VENTA'],
    ['precio_costo', 'precio_venta'],
    ['PrecioCosto', 'PrecioVenta'],
    ['PRECIOCOSTO', 'PRECIOVENTA'],
    ['PRECOSTO', 'PREVENTA'],
    ['P. Costo', 'P. Venta'],
    ['Costo', 'Precio'],
    ['Costo', 'Venta'],
    ['Precio costo', 'Precio'],
    ['Precio de costo unitario', 'Precio de venta unitario'],
    ['Precio de costo', 'Precio unitario'],
    ['Costo', 'PVP'],
  ];
  it.each(titulos)('«%s» y «%s», en cualquier orden', async (costo, venta) => {
    expect(await precios(costo, venta, 'costo')).toEqual({ costo: 9000, venta: 20000 });
    expect(await precios(costo, venta, 'venta')).toEqual({ costo: 9000, venta: 20000 });
  });

  it('una sola columna «Precio» es el precio de venta', async () => {
    const { producto, resultado } = await importar([CODIGO, NOMBRE, PRECIO]);
    expect(producto).toBeUndefined();
    expect(resultado).toEqual({
      ok: false,
      error: 'No se importó nada: falta la columna «Precio de costo». Columnas encontradas: «Código», «Nombre» y «Precio».',
    });
  });

  it('una planilla que solo trae el costo no pone nada a la venta', async () => {
    for (const titulo of ['Precio costo', 'Precio de compra', 'Costo', 'PRECIODECOSTO', 'Precio última compra']) {
      const { resultado, producto } = await importar([CODIGO, NOMBRE, [titulo, 9000]]);
      expect(producto, titulo).toBeUndefined();
      expect(resultado, titulo).toMatchObject({ ok: false, error: expect.stringContaining('«Precio de venta»') });
    }
  });

  it('una columna que menciona la venta no le gana a la del precio', async () => {
    for (const titulo of ['Fecha última venta', 'Ventas del mes', 'Inventario']) {
      for (const precio of ['Precio', 'Precio venta']) {
        const { producto } = await importar([CODIGO, NOMBRE, [titulo, 77], [precio, 20000], COSTO]);
        expect(producto?.precio_venta, `${titulo} | ${precio}`).toBe(20000);
      }
    }
  });
});

describe('importarExcel — tildes, mayúsculas y separadores', () => {
  const titulos = [
    ['Código', 'Descripción'],
    ['Codigo', 'Descripcion'],
    ['CÓDIGO', 'DESCRIPCIÓN'],
    ['CODIGO', 'ARTICULO'],
    ['Código de barras', 'Artículo'],
    ['codigo_barras', 'producto'],
    ['CodigoBarras', 'Producto'],
    ['Cód. de barra', 'Ítem'],
    ['EAN', 'Nombre'],
    ['EAN-13', 'Nombre'],
    ['Barcode', 'Nombre'],
    ['NROCOD', 'NOMPRODUCTO'],
    [' Código: ', ' Nombre: '],
  ];
  it.each(titulos)('«%s» y «%s»', async (codigo, nombre) => {
    const { producto } = await importar([[codigo, '7840001000012'], [nombre, 'YERBA 1 KG'], PRECIO, COSTO]);
    expect(producto).toMatchObject({ codigo_barras: '7840001000012', nombre: 'YERBA 1 KG' });
  });
});

describe('importarExcel — código y nombre', () => {
  it('el nombre no sale de una columna de códigos ni de precios', async () => {
    for (const [codigo, nombre] of [
      ['Código producto', 'Nombre'],
      ['Código producto', 'Descripción producto'],
      ['Código del artículo', 'Artículo'],
      ['Cód. ítem', 'Descripción'],
    ]) {
      const { producto } = await importar([
        [codigo, '7840001000012'], ['Precio producto', 20000], COSTO, [nombre, 'YERBA 1 KG'],
      ]);
      expect(producto, `${codigo} | ${nombre}`).toMatchObject({
        codigo_barras: '7840001000012', nombre: 'YERBA 1 KG', precio_venta: 20000,
      });
    }
  });

  it('una planilla sin nombre no usa el código en su lugar', async () => {
    const { producto, resultado } = await importar([['Código producto', '7840001000012'], PRECIO, COSTO]);
    expect(producto).toBeUndefined();
    expect(resultado).toMatchObject({ ok: false, error: expect.stringContaining('falta la columna «Nombre»') });
  });

  it('el número de ítem no es el nombre si hay una descripción', async () => {
    const { producto } = await importar([['Item', 1], CODIGO, ['Descripción', 'YERBA 1 KG'], PRECIO, COSTO]);
    expect(producto?.nombre).toBe('YERBA 1 KG');
  });

  it('el código de barras le gana a cualquier otro código', async () => {
    for (const otro of ['Código', 'Código interno', 'Cod. proveedor']) {
      for (const barras of ['Código de barras', 'Código de barra', 'Cód. barras', 'EAN']) {
        const { producto } = await importar([[otro, '77'], [barras, '7840001000012'], NOMBRE, PRECIO, COSTO]);
        expect(producto?.codigo_barras, `${otro} | ${barras}`).toBe('7840001000012');
      }
    }
  });
});

describe('importarExcel — stock', () => {
  it('el stock mínimo o máximo no es el stock', async () => {
    for (const limite of ['Stock mínimo', 'Stock máximo', 'Cantidad mínima']) {
      for (const stock of ['Stock', 'Stock actual', 'Existencia']) {
        const { producto } = await importar([CODIGO, NOMBRE, PRECIO, COSTO, [limite, 77], [stock, 24]]);
        expect(producto?.stock, `${limite} | ${stock}`).toBe(24);
      }
      const { producto } = await importar([CODIGO, NOMBRE, PRECIO, COSTO, [limite, 77]]);
      expect(producto, limite).toEqual({
        codigo_barras: '7840001000012', nombre: 'YERBA 1 KG', precio_venta: 20000, precio_costo: 9000,
      });
    }
  });
});

describe('importarExcel — IVA', () => {
  it('una columna de precio que menciona el IVA no es la tasa', async () => {
    const { producto } = await importar([CODIGO, NOMBRE, ['Precio venta IVA incluido', 20000], COSTO, ['IVA', 5]]);
    expect(producto).toMatchObject({ precio_venta: 20000, iva: 5 });

    const sinTasa = await importar([CODIGO, NOMBRE, ['Precio con IVA', 20000], COSTO]);
    expect(sinTasa.producto).toEqual({
      codigo_barras: '7840001000012', nombre: 'YERBA 1 KG', precio_venta: 20000, precio_costo: 9000,
    });
  });

  it('«iva» dentro de otra palabra no es la tasa', async () => {
    for (const titulo of ['Activa', 'Archivado', 'Unidad alternativa']) {
      const { producto } = await importar([CODIGO, NOMBRE, PRECIO, COSTO, [titulo, 'SI']]);
      expect(producto, titulo).toEqual({
        codigo_barras: '7840001000012', nombre: 'YERBA 1 KG', precio_venta: 20000, precio_costo: 9000,
      });
    }
  });

  it('reconoce los títulos de la tasa', async () => {
    for (const titulo of ['IVA', '% IVA', 'IVA %', 'Tasa IVA', 'Tasa de IVA', 'Tipo IVA', 'TIPOIVA', 'PORCIVA', 'Código IVA', 'Impuesto']) {
      const { producto } = await importar([CODIGO, NOMBRE, PRECIO, COSTO, [titulo, 5]]);
      expect(producto?.iva, titulo).toBe(5);
    }
  });
});

// Con títulos dudosos, elegir una columna es adivinar un precio. Se frena toda
// la planilla y se dice qué columna corregir: cambiar un título cuesta menos
// que encontrar después los productos mal cargados.
describe('importarExcel — títulos dudosos o faltantes', () => {
  it('dos columnas posibles y ninguna exacta: no se importa nada', async () => {
    const { resultado, producto } = await importar([
      CODIGO, NOMBRE, ['Precio mayorista', 15000], ['Precio minorista', 20000], COSTO,
    ]);
    expect(producto).toBeUndefined();
    expect(resultado).toEqual({
      ok: false,
      error:
        'No se importó nada: hay títulos dudosos. Para «Precio de venta» sirven «Precio mayorista» y ' +
        '«Precio minorista». Deje ese título solo en la columna que corresponda.',
    });
  });

  it('frena en cualquiera de los campos y en cualquier orden', async () => {
    const base = { codigo: CODIGO, nombre: NOMBRE, precio: PRECIO, costo: COSTO };
    const casos: [keyof typeof base | 'stock' | 'iva', string, string][] = [
      ['codigo', 'Código interno', 'Código proveedor'],
      ['nombre', 'Nombre proveedor', 'Descripción del producto'],
      ['precio', 'Precio 1', 'Precio 2'],
      ['precio', 'Precio sin IVA', 'Precio con IVA'],
      ['precio', 'Fecha última venta', 'Precio unitario'],
      ['costo', 'Costo promedio', 'Último costo'],
      ['stock', 'Stock depósito', 'Stock salón'],
      ['iva', 'IVA compra', 'IVA ventas'],
    ];
    for (const [campo, uno, otro] of casos) {
      const resto = Object.entries(base).filter(([clave]) => clave !== campo).map(([, columna]) => columna);
      for (const [a, b] of [[uno, otro], [otro, uno]]) {
        const { resultado, producto } = await importar([...resto, [a, 11], [b, 22]]);
        expect(producto, `${a} | ${b}`).toBeUndefined();
        expect(resultado).toMatchObject({ ok: false, error: expect.stringContaining(`«${a}» y «${b}»`) });
      }
    }
  });

  it('dos columnas con el mismo título también son dudosas', async () => {
    // Al leer las filas, la segunda pisaba a la primera sin avisar.
    for (const [a, b] of [['Precio', 'Precio'], ['Precio venta', 'Precio de venta']]) {
      const { resultado, producto } = await importar([CODIGO, NOMBRE, COSTO, [a, 15000], [b, 20000]]);
      expect(producto, `${a} | ${b}`).toBeUndefined();
      expect(resultado).toMatchObject({ ok: false, error: expect.stringContaining(`«${a}» y «${b}»`) });
    }
  });

  it('un título repetido que no se usa no molesta', async () => {
    const { resultado } = await importar([CODIGO, NOMBRE, PRECIO, COSTO, ['Obs', 'a'], ['Obs', 'b']]);
    expect(resultado).toEqual({ ok: true, insertados: 1, total: 1 });
  });

  it('nombra todos los campos dudosos de una vez', async () => {
    const { resultado } = await importar([
      CODIGO, NOMBRE, COSTO, ['Precio 1', 1], ['Precio 2', 2], ['Precio 3', 3], ['Stock A', 4], ['Stock B', 5],
    ]);
    expect(resultado).toMatchObject({
      error: expect.stringContaining(
        'Para «Precio de venta» sirven «Precio 1», «Precio 2» y «Precio 3». Para «Stock» sirven «Stock A» y «Stock B».',
      ),
    });
  });

  it('haciendo lo que pide el mensaje, la planilla se importa', async () => {
    const { producto } = await importar([
      ['Código de barras', '7840001000012'], ['Código interno', '77'],
      ['Nombre', 'YERBA 1 KG'], ['Nombre proveedor', 'X'],
      ['Precio mayorista', 15000], ['Precio de venta', 20000],
      ['Costo promedio', 8000], ['Precio de costo', 9000],
      ['Stock salón', 3], ['Stock', 24], ['IVA', 5], ['IVA compra', 10],
    ]);
    expect(producto).toEqual({
      codigo_barras: '7840001000012', nombre: 'YERBA 1 KG', precio_venta: 20000, precio_costo: 9000, stock: 24, iva: 5,
    });
  });

  it('dice qué columnas faltan y cuáles encontró', async () => {
    const { resultado } = await importar([['Lista de precios', 'x'], ['Marca', 'y']]);
    expect(resultado).toEqual({
      ok: false,
      error:
        'No se importó nada: faltan las columnas «Código de barras», «Nombre» y «Precio de costo». ' +
        'Columnas encontradas: «Lista de precios» y «Marca».',
    });
  });

  it('el stock y el IVA no son obligatorios: la base les pone un valor', async () => {
    const { resultado } = await importar([CODIGO, NOMBRE, PRECIO, COSTO]);
    expect(resultado).toEqual({ ok: true, insertados: 1, total: 1 });
  });
});
