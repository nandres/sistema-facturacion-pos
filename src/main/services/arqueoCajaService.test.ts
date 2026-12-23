import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ResumenTurno } from '../../shared/types/ventas';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// La pantalla del turno sumaba las ventas que le llegaban, y `listarVentas`
// trae como mucho 500: en un turno de 501 ventas de 10.000 mostraba 5.000.000 y
// el cierre calculaba 5.010.000. Subir el límite no alcanza, porque la API de
// Supabase entrega hasta 1.000 filas por consulta.
//
// Ahora el total lo da la base. Acá se prueba que se pida así y que no se pida
// ninguna lista; que la cuenta sea la misma que la del cierre lo prueba
// `supabase/tests/arqueo_devoluciones.sql`, con un turno de 1.001 ventas.

type Respuesta = { data: unknown; error: { code?: string; message: string } | null };

const llamadas: { funcion: string; args: unknown }[] = [];
let respuesta: Respuesta;

vi.mock('./baseService', () => ({
  obtenerClienteSupabase: () => ({
    rpc: (funcion: string, args: unknown) => {
      llamadas.push({ funcion, args });
      return Promise.resolve(respuesta);
    },
    from: (tabla: string) => {
      throw new Error(`El resumen no tiene que leer la tabla ${tabla}`);
    },
  }),
}));

const { obtenerResumenTurno } = await import('./arqueoCajaService');

const resumen: ResumenTurno = {
  id_arqueo: 7,
  total_efectivo: 5010000,
  total_tarjeta: 0,
  total_transferencia: 0,
  total_mixto: 0,
  total_ventas: 5010000,
  entradas: 0,
  retiros: 10000,
  esperado_efectivo: 5100000,
};

beforeEach(() => {
  llamadas.length = 0;
  respuesta = { data: resumen, error: null };
});

describe('obtenerResumenTurno — los totales salen de la base', () => {
  it('pide el resumen de ese arqueo y no lista ventas', async () => {
    expect(await obtenerResumenTurno(7)).toEqual(resumen);
    expect(llamadas).toEqual([{ funcion: 'resumen_turno', args: { p_id_arqueo: 7 } }]);
  });

  it('si la base no tiene la función, dice qué migración falta', async () => {
    respuesta = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    await expect(obtenerResumenTurno(7)).rejects.toThrow('20261224000001_devoluciones_en_el_arqueo');
  });

  it('otro error de la base llega tal cual', async () => {
    respuesta = { data: null, error: { code: 'P0001', message: 'La caja 7 ya está cerrada' } };
    await expect(obtenerResumenTurno(7)).rejects.toThrow('Error al calcular el turno: La caja 7 ya está cerrada');
  });

  it('sin datos no inventa un turno en cero', async () => {
    respuesta = { data: null, error: null };
    await expect(obtenerResumenTurno(7)).rejects.toThrow('no devolvió datos');
  });
});
