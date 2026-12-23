import { dialog } from 'electron';
import { obtenerClienteSupabase } from './baseService';
import { log } from './logger';

interface ColumnaMapeada {
  columna: string;
  campo: string;
}

const CAMPOS = ['codigo_barras', 'nombre', 'precio_venta', 'precio_costo', 'stock', 'iva'] as const;

// Sin estos la base rechaza el producto. El stock y el IVA tienen un valor por
// defecto.
const OBLIGATORIOS = ['codigo_barras', 'nombre', 'precio_venta', 'precio_costo'] as const;

// Lo que se le pide al usuario en los mensajes. Son títulos que el importador
// reconoce: si los copia tal cual en la planilla, funciona.
const TITULOS: Record<(typeof CAMPOS)[number], string> = {
  codigo_barras: 'Código de barras',
  nombre: 'Nombre',
  precio_venta: 'Precio de venta',
  precio_costo: 'Precio de costo',
  stock: 'Stock',
  iva: 'IVA',
};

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

    // Los títulos salen de la primera fila y no de los registros, donde dos
    // columnas con el mismo título ya quedaron en una.
    const columnasArchivo = encabezados.filter(Boolean);
    const mapeo = detectarColumnas(columnasArchivo);

    const faltan = OBLIGATORIOS.filter((campo) => !mapeo.some((m) => m.campo === campo));
    if (faltan.length > 0) {
      const cuales = `${faltan.length === 1 ? 'falta la columna' : 'faltan las columnas'} ${enumerar(faltan.map((campo) => TITULOS[campo]))}`;
      return { ok: false, error: `No se importó nada: ${cuales}. Columnas encontradas: ${enumerar(columnasArchivo)}.` };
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
  // En cada campo, el orden es la preferencia: si dos títulos coinciden exacto,
  // gana el que está antes. Van sin tildes y sin «de», como los deja
  // `normalizarTitulo`.
  const sinonimos: Record<(typeof CAMPOS)[number], string[]> = {
    codigo_barras: ['codigo barras', 'codigo barra', 'cod barras', 'cod barra', 'barcode', 'ean', 'codigo', 'cod'],
    nombre: ['nombre', 'producto', 'descripcion', 'articulo', 'item'],
    precio_venta: ['precio venta', 'p venta', 'pvp', 'precio final', 'precio', 'venta'],
    precio_costo: ['precio costo', 'costo', 'coste', 'precio compra'],
    stock: ['stock', 'cantidad', 'existencia', 'inventario', 'unidades'],
    iva: ['iva', 'impuesto', 'tasa iva', 'tipo iva', 'porc iva', 'codigo iva', 'cod iva'],
  };
  // Un precio de costo nunca es el de venta, aunque no haya otro, y el mínimo
  // para reponer no es lo que hay en el depósito.
  const descartan: Partial<Record<(typeof CAMPOS)[number], RegExp>> = {
    precio_venta: /cost|compra/,
    stock: /minim|maxim/,
  };

  // Primero se decide de qué habla cada columna, y recién después qué columna
  // usa cada campo. Así una misma columna no puede terminar en dos campos.
  const candidatas = columnas.flatMap((columna) => {
    const titulo = normalizarTitulo(columna);
    return CAMPOS.filter((campo) => !descartan[campo]?.test(titulo))
      .flatMap((campo) =>
        sinonimos[campo].map((sinonimo, orden) => ({
          columna,
          campo,
          orden,
          exacta: titulo.replace(/ /g, '') === sinonimo.replace(/ /g, ''),
          // «iva» tiene que empezar palabra: «activa» y «archivado» lo contienen.
          posicion: sinonimo === 'iva' ? titulo.search(/\biva/) : titulo.indexOf(sinonimo),
          largo: sinonimo.length,
        })),
      )
      .filter((c) => c.exacta || c.posicion >= 0)
      // Un título habla de lo que nombra primero: «Código producto» es un código
      // y «Precio venta IVA incluido», un precio. Si empatan, vale el sinónimo
      // más largo: «Precio costo unitario» es «precio costo» y no «precio».
      .sort((a, b) => Number(b.exacta) - Number(a.exacta) || a.posicion - b.posicion || b.largo - a.largo)
      .slice(0, 1);
  });

  const mapeo: ColumnaMapeada[] = [];
  const dudas: string[] = [];
  for (const campo of CAMPOS) {
    const posibles = candidatas.filter((c) => c.campo === campo);
    const exactas = posibles.filter((c) => c.exacta);
    const preferido = Math.min(...exactas.map((c) => c.orden));
    const elegidas = exactas.length > 0 ? exactas.filter((c) => c.orden === preferido) : posibles;
    if (elegidas.length === 1) mapeo.push({ columna: elegidas[0].columna, campo });
    if (elegidas.length > 1) {
      dudas.push(`Para «${TITULOS[campo]}» sirven ${enumerar(elegidas.map((c) => c.columna))}.`);
    }
  }

  // Elegir una igual sería adivinar un precio, y nadie se enteraría.
  if (dudas.length > 0) {
    throw new Error(
      `No se importó nada: hay títulos dudosos. ${dudas.join(' ')} Deje ese título solo en la columna que corresponda.`,
    );
  }

  return mapeo;
}

/** «Precio_Costo», «PrecioCosto» y «PRECIO DE COSTO» quedan en «precio costo». */
function normalizarTitulo(titulo: string): string {
  return titulo
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(de|del) /g, '')
    .trim();
}

/** «Precio 1», «Precio 2» y «Precio 3». */
function enumerar(titulos: string[]): string {
  return new Intl.ListFormat('es').format(titulos.map((t) => `«${t}»`));
}
