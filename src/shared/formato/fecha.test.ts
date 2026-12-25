import { describe, it, expect } from 'vitest';
import { anioAMedioEscribir, diaLocal, formatearDia, limitesDelPeriodo } from './fecha';

// Las pruebas corren con la zona de Paraguay, tres horas detrás de la hora
// universal (ver vitest.config.ts).

describe('diaLocal', () => {
  it('a la noche sigue siendo hoy, aunque en hora universal ya sea mañana', () => {
    expect(diaLocal(new Date('2026-12-23T23:59:00Z'))).toBe('2026-12-23'); // 20:59
    expect(diaLocal(new Date('2026-12-24T00:30:00Z'))).toBe('2026-12-23'); // 21:30
    expect(diaLocal(new Date('2026-12-24T02:59:59Z'))).toBe('2026-12-23'); // 23:59
    expect(diaLocal(new Date('2026-12-24T03:00:00Z'))).toBe('2026-12-24'); // 00:00
  });

  it('completa con ceros el mes y el día', () => {
    expect(diaLocal(new Date('2027-01-05T15:00:00Z'))).toBe('2027-01-05');
  });
});

describe('formatearDia', () => {
  it('es el mismo día que se guardó, y no el anterior', () => {
    expect(formatearDia('2026-12-31')).toBe('31/12/2026');
    expect(formatearDia('2027-01-01')).toBe('1/1/2027');
    expect(formatearDia('2028-02-29')).toBe('29/2/2028');
  });
});

describe('limitesDelPeriodo', () => {
  it('va de la medianoche del primer día a la del siguiente al último', () => {
    expect(limitesDelPeriodo('2026-12-01', '2026-12-23')).toEqual({
      inicio: '2026-12-01T03:00:00.000Z',
      fin: '2026-12-24T03:00:00.000Z',
    });
  });

  it('pasa bien de mes, de año y por el 29 de febrero', () => {
    expect(limitesDelPeriodo(undefined, '2026-12-31').fin).toBe('2027-01-01T03:00:00.000Z');
    expect(limitesDelPeriodo(undefined, '2028-02-28').fin).toBe('2028-02-29T03:00:00.000Z');
  });

  it('sin fecha, o con el campo vacío, no limita de ese lado', () => {
    expect(limitesDelPeriodo()).toEqual({ inicio: undefined, fin: undefined });
    expect(limitesDelPeriodo('', '')).toEqual({ inicio: undefined, fin: undefined });
  });
});

describe('anioAMedioEscribir', () => {
  it('reconoce lo que entrega el campo de fecha mientras se tipea 2026', () => {
    expect(['0002-12-23', '0020-12-23', '0202-12-23'].map(anioAMedioEscribir)).toEqual([true, true, true]);
    expect(anioAMedioEscribir('2026-12-23')).toBe(false);
    expect(anioAMedioEscribir('')).toBe(false);
  });
});
