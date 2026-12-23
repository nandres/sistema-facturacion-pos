import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// El importador limpiaba los números borrando caracteres: en los precios
// dejaba el punto y en el stock no dejaba nada. Un precio escrito como texto
// «15.000» entraba a la base en 15 guaraníes, y un stock de 12,5 kg entraba en
// 125. No daba error: la pantalla decía «Importados 1 de 1».
//
// Por eso se prueba el servicio entero con un .xlsx de verdad en el disco. La
// diferencia entre una celda numérica y un texto que parece número la decide
// exceljs al leer el archivo, y probando solo la conversión no se vería.

let archivo = '';

vi.mock('electron', () => ({
  dialog: {
    showOpenDialog: async () => ({ canceled: false, filePaths: [archivo] }),
  },
}));

vi.mock('./logger', () => ({ log: { info: () => {}, error: () => {} } }));

interface ProductoEnviado {
  codigo_barras: string;
  nombre: string;
  precio_venta: number;
  precio_costo: number;
  stock: number;
  iva: number;
}

let enviados: ProductoEnviado[] = [];

// Los mismos CHECK que tiene `productos` (20260525142906_remote_schema.sql).
// Sin ellos, el doble aceptaría un stock negativo que la base rechaza.
function rechazoDeLaBase(p: ProductoEnviado): { message: string } | null {
  if (p.precio_venta < 0 || p.precio_costo < 0 || p.stock < 0 || p.iva < 0 || p.iva > 100) {
    return { message: 'new row for relation "productos" violates check constraint' };
  }
  return null;
}

vi.mock('./baseService', () => ({
  obtenerClienteSupabase: () => ({
    from: () => ({
      upsert: async (producto: ProductoEnviado) => {
        enviados.push(producto);
        return { error: rechazoDeLaBase(producto) };
      },
    }),
  }),
}));

const { importarExcel } = await import('./importacionService');

let carpeta = '';
beforeAll(async () => {
  carpeta = await mkdtemp(join(tmpdir(), 'importador-'));
});
afterAll(async () => {
  await rm(carpeta, { recursive: true, force: true });
});

interface Celdas {
  precioVenta?: ExcelJS.CellValue;
  precioCosto?: ExcelJS.CellValue;
  stock?: ExcelJS.CellValue;
  iva?: ExcelJS.CellValue;
  formatoIva?: string;
}

/** Escribe una planilla de un producto y la importa. */
async function importar(celdas: Celdas) {
  const libro = new ExcelJS.Workbook();
  const hoja = libro.addWorksheet('Productos');
  hoja.addRow(['Código', 'Nombre', 'Precio venta', 'Precio costo', 'Stock', 'IVA']);
  hoja.addRow([
    '7840001000012',
    'YERBA 1 KG',
    'precioVenta' in celdas ? celdas.precioVenta : 20000,
    'precioCosto' in celdas ? celdas.precioCosto : 15000,
    'stock' in celdas ? celdas.stock : 10,
    'iva' in celdas ? celdas.iva : 10,
  ]);
  if (celdas.formatoIva) hoja.getCell('F2').numFmt = celdas.formatoIva;
  archivo = join(carpeta, 'planilla.xlsx');
  await libro.xlsx.writeFile(archivo);

  enviados = [];
  const resultado = await importarExcel();
  return { resultado, producto: enviados[0] };
}

const precioVenta = async (v: ExcelJS.CellValue) => (await importar({ precioVenta: v })).producto?.precio_venta;
const precioCosto = async (v: ExcelJS.CellValue) => (await importar({ precioCosto: v })).producto?.precio_costo;
const stock = async (v: ExcelJS.CellValue) => (await importar({ stock: v })).producto?.stock;
const iva = async (v: ExcelJS.CellValue) => (await importar({ iva: v })).producto?.iva;

describe('importarExcel — celda numérica', () => {
  it('usa el precio y el stock tal cual están en la planilla', async () => {
    const { resultado, producto } = await importar({ precioVenta: 15000, precioCosto: 9500, stock: 24, iva: 5 });
    expect(resultado).toEqual({ ok: true, insertados: 1, total: 1 });
    expect(producto).toEqual({
      codigo_barras: '7840001000012',
      nombre: 'YERBA 1 KG',
      precio_venta: 15000,
      precio_costo: 9500,
      stock: 24,
      iva: 5,
    });
  });

  it('conserva los decimales del stock, que es por peso', async () => {
    expect(await stock(12.5)).toBe(12.5);
    expect(await stock(0.75)).toBe(0.75);
  });

  it('un stock que sale de una cuenta no se convierte en un número enorme', async () => {
    // 0.1 + 0.2 = 0.30000000000000004: sin el punto quedaba en 30 mil billones.
    expect(await stock(0.1 + 0.2)).toBeCloseTo(0.3, 10);
  });
});

describe('importarExcel — precio escrito como texto', () => {
  it('lee el punto como separador de miles', async () => {
    expect(await precioVenta('15.000')).toBe(15000);
    expect(await precioVenta('1.250.000')).toBe(1250000);
    expect(await precioCosto('9.500')).toBe(9500);
  });

  it('lee la coma como decimal', async () => {
    expect(await precioVenta('15.000,50')).toBe(15000.5);
    expect(await precioCosto('1250,75')).toBe(1250.75);
  });

  it('acepta el símbolo de guaraní y sus abreviaturas', async () => {
    for (const texto of ['₲ 15.000', '₲15.000', 'Gs. 15.000', 'Gs.15.000', 'G$ 15.000', '15.000 Gs', '15.000.-']) {
      expect(await precioVenta(texto), texto).toBe(15000);
    }
  });

  it('acepta el espacio como separador de miles, también el duro que mete Excel', async () => {
    expect(await precioVenta('15 000')).toBe(15000);
    expect(await precioVenta('1\u00a0250\u00a0000')).toBe(1250000);
  });

  it('acepta el apóstrofo como separador de miles', async () => {
    expect(await precioVenta("15'000")).toBe(15000);
  });

  it('un guion en medio del texto no vuelve negativo el precio', async () => {
    expect(await precioVenta('Pre-oferta 15.000')).toBe(15000);
  });

  it('sin separadores, es el número', async () => {
    expect(await precioVenta('15000')).toBe(15000);
    expect(await precioVenta('15000.00')).toBe(15000);
  });

  it('un precio con texto enriquecido se lee igual', async () => {
    expect(await precioVenta({ richText: [{ text: 'Gs. ' }, { text: '15.000' }] })).toBe(15000);
  });
});

describe('importarExcel — stock escrito como texto', () => {
  it('lee la coma como decimal', async () => {
    expect(await stock('12,5')).toBe(12.5);
    expect(await stock('0,750')).toBe(0.75);
    expect(await stock(',5')).toBe(0.5);
    expect(await stock('1.250,5')).toBe(1250.5);
  });

  it('un punto que no puede ser de miles es decimal', async () => {
    // Los miles van de a tres cifras y no empiezan en cero.
    expect(await stock('12.5')).toBe(12.5);
    expect(await stock('0.750')).toBe(0.75);
  });

  it('ignora la unidad de medida', async () => {
    expect(await stock('12,5 kg')).toBe(12.5);
    expect(await stock('24 unidades')).toBe(24);
  });
});

describe('importarExcel — IVA', () => {
  it('lee la tasa con decimales o con el signo', async () => {
    expect(await iva('10%')).toBe(10);
    expect(await iva('5 %')).toBe(5);
    expect(await iva('10,00')).toBe(10);
    expect(await iva('10.00')).toBe(10);
  });

  it('una celda con formato de porcentaje da la tasa, no la fracción', async () => {
    // Al escribir «10%» Excel guarda 0,1 y le pone formato de porcentaje.
    for (const [guardado, tasa] of [[0.1, 10], [0.05, 5], [0, 0]]) {
      const { producto } = await importar({ iva: guardado, formatoIva: '0%' });
      expect(producto?.iva).toBe(tasa);
    }
  });
});

describe('importarExcel — celda vacía', () => {
  it('sin precio de venta, la fila no se importa', async () => {
    const { resultado, producto } = await importar({ precioVenta: null });
    expect(producto).toBeUndefined();
    expect(resultado).toEqual({ ok: true, insertados: 0, total: 1 });
  });

  it('costo, stock e IVA vacíos quedan en cero', async () => {
    const { producto } = await importar({ precioCosto: null, stock: null, iva: null });
    expect(producto).toMatchObject({ precio_costo: 0, stock: 0, iva: 0 });
  });
});

describe('importarExcel — fórmula', () => {
  it('usa el resultado numérico', async () => {
    expect(await precioVenta({ formula: 'D2*1.3', result: 19500 })).toBe(19500);
    expect(await stock({ formula: '25/2', result: 12.5 })).toBe(12.5);
  });

  it('si el resultado es texto, lo lee como texto', async () => {
    expect(await precioVenta({ formula: 'TEXT(15000,"#.##0")', result: '15.000' })).toBe(15000);
  });

  it('una fórmula con error no inventa un precio', async () => {
    const { producto } = await importar({ precioVenta: { formula: 'D2/0', result: { error: '#DIV/0!' } } });
    expect(producto).toBeUndefined();
  });
});

describe('importarExcel — texto que no es un número', () => {
  it('sin precio de venta legible, la fila no se importa', async () => {
    // «2x15.000» entraba en 215 y «1.25.000», mal tipeado, en 1,25.
    for (const texto of ['consultar', '2x15.000', '15.000 / 14.000', '1.25.000']) {
      const { resultado, producto } = await importar({ precioVenta: texto });
      expect(producto, texto).toBeUndefined();
      expect(resultado, texto).toEqual({ ok: true, insertados: 0, total: 1 });
    }
  });

  it('un stock, un costo o un IVA sin ninguna cifra queda en cero', async () => {
    expect(await stock('sin stock')).toBe(0);
    expect(await precioCosto('consultar')).toBe(0);
    expect(await iva('Exento')).toBe(0);
  });

  it('con cifras que no se entienden, la fila no se importa', async () => {
    // «12 x 6» entraba en 126. Tampoco va en cero: pisaría el stock que ya
    // tenía el producto. La fecha aparece sola: Excel en español convierte
    // «12.5» en 12 de mayo.
    const filas: Celdas[] = [
      { stock: '12 x 6' },
      { stock: new Date(Date.UTC(2026, 4, 12)) },
      { precioCosto: '9.000 / 9.500' },
    ];
    for (const celdas of filas) {
      const { resultado, producto } = await importar(celdas);
      expect(producto, JSON.stringify(celdas)).toBeUndefined();
      expect(resultado).toEqual({ ok: true, insertados: 0, total: 1 });
    }
  });
});

// Lo que sigue no tiene una única lectura correcta. Se fija la regla elegida
// para que cambiarla sea una decisión y no un accidente.
describe('importarExcel — valores ambiguos', () => {
  it('en un precio, coma y tres cifras son miles: el guaraní no usa decimales', async () => {
    expect(await precioVenta('15,000')).toBe(15000);
    expect(await precioVenta('1,250,000')).toBe(1250000);
  });

  it('en el stock vale la convención: punto y tres cifras son miles, coma es decimal', async () => {
    expect(await stock('12.500')).toBe(12500);
    expect(await stock('12,500')).toBe(12.5);
  });

  it('un stock negativo no pierde el signo: la base rechaza la fila', async () => {
    for (const valor of [-5, '-5', '- 5']) {
      const { resultado, producto } = await importar({ stock: valor });
      expect(producto?.stock).toBe(-5);
      expect(resultado).toEqual({ ok: true, insertados: 0, total: 1 });
    }
  });
});
