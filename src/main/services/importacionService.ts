import { dialog } from 'electron';
import { obtenerClienteSupabase } from './baseService';
import { log } from './logger';

interface ColumnaMapeada {
  columna: string;
  campo: string;
}

const CAMPOS = ['codigo_barras', 'nombre', 'precio_venta', 'precio_costo', 'stock', 'iva'] as const;

export async function importarExcel(): Promise<{ ok: true; insertados: number; total: number } | { ok: false; error: string }> {
  try {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }],
    });

    if (canceled || filePaths.length === 0) return { ok: true, insertados: 0, total: 0 };

    // Se lee con exceljs, no con xlsx: acá se parsea un archivo que eligió el
    // usuario, en el proceso main y con privilegios de Node. `xlsx` (SheetJS
    // community) arrastra prototype pollution y ReDoS sin versión parchada, y
    // este era el único lugar del sistema donde eso era alcanzable.
    const ExcelJS = (await import('exceljs')).default;
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(filePaths[0]);

    const hoja = wb.worksheets[0];
    if (!hoja || hoja.rowCount < 2) return { ok: false, error: 'El archivo no contiene datos.' };

    // Primera fila = encabezados. Las siguientes, datos.
    const encabezados: string[] = [];
    hoja.getRow(1).eachCell({ includeEmpty: true }, (celda, col) => {
      encabezados[col - 1] = textoDeCelda(celda.value);
    });

    // Se guarda el valor crudo de la celda, no su texto: para leer un número
    // hay que saber si la planilla tenía un número o un texto parecido a uno.
    const filas: Record<string, unknown>[] = [];
    for (let n = 2; n <= hoja.rowCount; n++) {
      const fila = hoja.getRow(n);
      const registro: Record<string, unknown> = {};
      let tieneAlgo = false;
      encabezados.forEach((clave, i) => {
        if (!clave) return;
        const valor = fila.getCell(i + 1).value;
        registro[clave] = valor;
        if (textoDeCelda(valor)) tieneAlgo = true;
      });
      if (tieneAlgo) filas.push(registro);
    }

    if (filas.length === 0) return { ok: false, error: 'El archivo no contiene datos.' };

    const columnasArchivo = Object.keys(filas[0]);
    const mapeo = detectarColumnas(columnasArchivo);

    if (mapeo.length === 0) {
      return { ok: false, error: `No se pudieron detectar columnas. El archivo debe tener al menos: código, nombre, precio venta. Columnas encontradas: ${columnasArchivo.join(', ')}` };
    }

    const supabase = obtenerClienteSupabase();
    let insertados = 0;

    for (const fila of filas) {
      const producto: Record<string, unknown> = {};
      let seEntiende = true;
      for (const m of mapeo) {
        const valor = fila[m.columna];
        if (m.campo === 'codigo_barras' || m.campo === 'nombre') {
          producto[m.campo] = textoDeCelda(valor);
          continue;
        }
        const numero = numeroDeCelda(valor, m.campo === 'precio_venta' || m.campo === 'precio_costo');
        if (numero === null) {
          seEntiende = false;
        } else if (m.campo === 'iva' && numero > 0 && numero < 1) {
          // Excel guarda «10%» como 0,1. No hay tasas de IVA por debajo del
          // 1 %, así que una fracción es siempre un porcentaje.
          producto[m.campo] = numero * 100;
        } else {
          producto[m.campo] = numero;
        }
      }

      // Una cifra que no se entiende deja la fila afuera. Ponerle cero pisaría
      // el stock o el costo de un producto que ya estaba bien cargado.
      if (!seEntiende) continue;
      if (!producto.codigo_barras || !producto.nombre || !producto.precio_venta) continue;

      const { error } = await supabase.from('productos').upsert(producto, { onConflict: 'codigo_barras' });
      if (!error) insertados++;
    }

    log.info(`[importacion] ${insertados}/${filas.length} productos importados desde ${filePaths[0]}`);
    return { ok: true, insertados, total: filas.length };
  } catch (err) {
    log.error('[importacion] Error:', err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * Una celda de exceljs no siempre es un dato plano: puede venir como fórmula,
 * texto enriquecido, hipervínculo o fecha. Esto lo aplana a la cadena que el
 * usuario ve en la planilla, que es lo que hay que mapear a la columna.
 */
function textoDeCelda(valor: unknown): string {
  if (valor === null || valor === undefined) return '';
  if (typeof valor === 'string') return valor.trim();
  if (typeof valor === 'number' || typeof valor === 'boolean') return String(valor);
  if (valor instanceof Date) return valor.toISOString();

  const v = valor as Record<string, unknown>;
  // Fórmula: interesa el resultado calculado, no la expresión.
  if ('result' in v) return textoDeCelda(v.result);
  // Texto enriquecido: se concatenan los tramos.
  if (Array.isArray(v.richText)) {
    return (v.richText as { text?: string }[]).map((t) => t.text ?? '').join('').trim();
  }
  if ('text' in v) return textoDeCelda(v.text);
  if ('hyperlink' in v) return textoDeCelda(v.text ?? v.hyperlink);
  return String(valor).trim();
}

/**
 * El número de una celda. Vacía o sin ninguna cifra («sin stock», «exento») es
 * cero; con cifras que no se entienden, `null`.
 *
 * Una celda numérica ya trae el valor y se usa tal cual: no hay separadores
 * que interpretar. Los decimales no se redondean acá, igual que en el alta
 * manual; lo hace la columna (precios enteros, stock con tres decimales).
 */
function numeroDeCelda(valor: unknown, esPrecio: boolean): number | null {
  if (typeof valor === 'number') return valor;
  if (typeof valor === 'object' && valor !== null && 'result' in valor) {
    return numeroDeCelda(valor.result, esPrecio);
  }

  // «,5» es 0,5: sin el cero, la búsqueda de abajo se quedaría con el 5.
  const texto = textoDeCelda(valor).replace(/^[.,](?=\d)/, '0$&');

  // Se busca un solo número entre lo que haya («Gs. 15.000», «12,5 kg»). Con
  // más de uno, como «2x15.000», no hay forma de saber cuál es: juntar las
  // cifras inventaría un precio.
  const numeros = texto.match(/\d(?:[\d.,\s']*\d)?/g);
  if (!numeros) return 0;
  if (numeros.length > 1) return null;

  const n = interpretarNumero(numeros[0], esPrecio);
  if (n === null) return null;
  // El guion es signo solo pegado al número o a la moneda: «-5», «- Gs. 500».
  const antes = texto.slice(0, texto.indexOf(numeros[0]));
  return /-\s*(₲|gs\.?|g\$)?\s*$/i.test(antes) ? -n : n;
}

/**
 * Lee un número escrito a mano con la convención de Paraguay: punto para los
 * miles y coma para los decimales. Los miles van siempre en grupos de tres y no
 * empiezan en cero, y con eso alcanza para reconocer «12.5» o «0.750» como
 * decimales, y para rechazar un «1.25.000» mal tipeado.
 */
function interpretarNumero(cifras: string, esPrecio: boolean): number | null {
  // 15.000 · 1.250.000 · 15.000,50
  if (/^[1-9]\d{0,2}(\.\d{3})+(,\d+)?$/.test(cifras)) {
    return Number(cifras.replace(/\./g, '').replace(',', '.'));
  }
  // 1,250,000 · 15,000.50: con dos comas, o con un punto detrás, la coma no
  // puede ser decimal. Es una planilla hecha con Excel en inglés.
  if (/^[1-9]\d{0,2}((,\d{3})+\.\d+|(,\d{3}){2,})$/.test(cifras)) {
    return Number(cifras.replace(/,/g, ''));
  }
  // 15,000 sirve para las dos cosas. En un precio son miles: el guaraní no usa
  // decimales. En el stock sigue de largo y es 15 con tres decimales.
  if (esPrecio && /^[1-9]\d{0,2},\d{3}$/.test(cifras)) {
    return Number(cifras.replace(',', ''));
  }
  // 15 000 · 1 250 000,50 · 15'000
  if (/^[1-9]\d{0,2}([\s']\d{3})+([.,]\d{1,2})?$/.test(cifras)) {
    return Number(cifras.replace(/[\s']/g, '').replace(',', '.'));
  }
  // 15000 · 12,5 · 12.5
  if (/^\d+([.,]\d+)?$/.test(cifras)) return Number(cifras.replace(',', '.'));
  return null;
}

function detectarColumnas(columnas: string[]): ColumnaMapeada[] {
  const sinonimos: Record<string, string[]> = {
    codigo_barras: ['código', 'codigo', 'codigo barras', 'código barras', 'codigo de barras', 'código de barras', 'barcode', 'ean', 'cod'],
    nombre: ['nombre', 'producto', 'descripción', 'descripcion', 'item', 'artículo', 'articulo'],
    precio_venta: ['precio venta', 'precio', 'precio_venta', 'venta', 'pvp', 'precio final'],
    precio_costo: ['precio costo', 'costo', 'precio_costo', 'coste', 'precio compra'],
    stock: ['stock', 'cantidad', 'existencia', 'inventario', 'unidades'],
    iva: ['iva', 'impuesto', 'tasa iva', '% iva'],
  };

  const mapeo: ColumnaMapeada[] = [];
  const colsLower = columnas.map((c) => c.toLowerCase().trim());

  for (const campo of CAMPOS) {
    const alt = sinonimos[campo];
    for (let i = 0; i < colsLower.length; i++) {
      if (alt.some((a) => colsLower[i] === a || colsLower[i].includes(a))) {
        mapeo.push({ columna: columnas[i], campo });
        break;
      }
    }
  }

  return mapeo;
}
