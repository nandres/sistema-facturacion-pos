import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PagoInput } from '../../shared/types/ventas';

// ── POR QUÉ ESTA PRUEBA EXISTE ─────────────────────────────────────────────
//
// `pagos_venta` guarda lo que el cliente entregó, no lo que quedó en el cajón.
// Por una venta de 10.000 pagada con un billete de 50.000, la pantalla del
// turno esperaba 50.000 y el cierre reclamaba 40.000 de faltante: el vuelto.
//
// La pantalla y `cerrar_caja` hacían la misma cuenta equivocada, así que
// coincidían y nada lo delataba. Los números de acá son los mismos que prueba
// `supabase/tests/arqueo_vuelto.sql` contra la base: si se cambia un lado sin
// el otro, una de las dos falla.

interface FilaVenta {
  total_pagado: number;
  tipo_pago: string;
  pagos_venta: PagoInput[] | null;
}

let filas: FilaVenta[] = [];

// El constructor de consultas de Supabase: cada filtro se devuelve a sí mismo y
// la espera entrega las filas.
vi.mock('./baseService', () => ({
  obtenerClienteSupabase: () => {
    const consulta: Record<string, unknown> = {
      then: (resolver: (r: { data: FilaVenta[]; error: null }) => unknown) =>
        resolver({ data: filas, error: null }),
    };
    for (const metodo of ['from', 'select', 'order', 'limit', 'gte', 'lte', 'eq']) {
      consulta[metodo] = () => consulta;
    }
    return consulta;
  },
}));

const { listarVentas } = await import('./ventaHistorialService');

const pago = (medio_pago: PagoInput['medio_pago'], monto: number): PagoInput => ({ medio_pago, monto });

async function efectivoDe(total: number, tipo: string, pagos: PagoInput[] | null): Promise<number> {
  filas = [{ total_pagado: total, tipo_pago: tipo, pagos_venta: pagos }];
  const [venta] = await listarVentas();
  return venta.efectivo;
}

beforeEach(() => {
  filas = [];
});

describe('listarVentas — el efectivo que dejó cada venta', () => {
  it('pago exacto: queda el total', async () => {
    expect(await efectivoDe(10000, 'efectivo', [pago('efectivo', 10000)])).toBe(10000);
  });

  it('con vuelto: queda el total, no el billete entregado', async () => {
    expect(await efectivoDe(10000, 'efectivo', [pago('efectivo', 50000)])).toBe(10000);
  });

  it('mixta con vuelto: queda la parte en efectivo menos el vuelto', async () => {
    expect(await efectivoDe(30000, 'mixto', [pago('tarjeta', 20000), pago('efectivo', 50000)])).toBe(10000);
  });

  it('cheque con vuelto: el vuelto sale del cajón', async () => {
    expect(await efectivoDe(30000, 'cheque', [pago('cheque', 100000)])).toBe(-70000);
  });

  it('fiada: no entra ni sale nada', async () => {
    expect(await efectivoDe(30000, 'credito', [pago('credito', 30000)])).toBe(0);
  });

  it('venta anterior al desglose: vale el tipo de pago de la cabecera', async () => {
    expect(await efectivoDe(10000, 'efectivo', [])).toBe(10000);
    expect(await efectivoDe(10000, 'efectivo', null)).toBe(10000);
    expect(await efectivoDe(10000, 'tarjeta', [])).toBe(0);
  });

  it('no filtra el desglose hacia la pantalla', async () => {
    filas = [{ total_pagado: 10000, tipo_pago: 'efectivo', pagos_venta: [pago('efectivo', 50000)] }];
    expect((await listarVentas())[0]).not.toHaveProperty('pagos_venta');
  });
});
