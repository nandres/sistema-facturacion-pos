// Los días de las pantallas son los del reloj de la caja. `toISOString()` da el
// día en hora universal, que en Paraguay a partir de las 21:00 ya es mañana.

/** El día de una fecha según el reloj de la caja, como 'AAAA-MM-DD'. */
export function diaLocal(fecha: Date = new Date()): string {
  const dos = (n: number) => String(n).padStart(2, '0');
  return `${String(fecha.getFullYear()).padStart(4, '0')}-${dos(fecha.getMonth() + 1)}-${dos(fecha.getDate())}`;
}

/**
 * Un día guardado sin hora ('AAAA-MM-DD'), como se escribe acá: 31/12/2026.
 *
 * `new Date('2026-12-31')` sería la medianoche en hora universal, que en
 * Paraguay todavía es el 30.
 */
export function formatearDia(dia: string): string {
  return new Date(`${dia}T00:00:00`).toLocaleDateString('es-PY');
}

/**
 * Los instantes que abarca un período de días enteros, los dos incluidos: desde
 * que empieza `desde` hasta antes de que empiece el día siguiente a `hasta`.
 *
 * Con la zona puesta: una fecha sin zona la base la toma en hora universal.
 */
export function limitesDelPeriodo(desde?: string, hasta?: string): { inicio?: string; fin?: string } {
  const comienzo = (dia: string, sumar: number) => {
    const d = new Date(`${dia}T00:00:00`);
    d.setDate(d.getDate() + sumar);
    return d.toISOString();
  };
  return {
    inicio: desde ? comienzo(desde, 0) : undefined,
    fin: hasta ? comienzo(hasta, 1) : undefined,
  };
}

/**
 * Al tipear 2026, el campo de fecha entrega 0002, 0020 y 0202 en el camino.
 * Consultar con eso como «desde» leería el historial entero en cada tecla.
 */
export function anioAMedioEscribir(dia: string): boolean {
  return dia !== '' && dia < '1000';
}
