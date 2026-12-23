-- ============================================================================
-- El arqueo reclamaba como faltante el vuelto que se había entregado.
--
-- ---------------------------------------------------------------------------
-- EL PROBLEMA
--
-- La caja manda en `cabecera.pagos` lo que el cliente entregó, y así queda en
-- `pagos_venta`. `cerrar_caja` sumaba esos montos tal cual: por una venta de
-- 10.000 pagada con un billete de 50.000 esperaba 50.000 en el cajón, y al
-- contar los 10.000 que de verdad quedaron marcaba 40.000 de faltante.
--
-- La pantalla del turno hacía la misma cuenta, así que las dos coincidían y el
-- error no se notaba. Existe desde 20260828000001, que empezó a leer
-- `pagos_venta`; antes se sumaba el total de la venta, que no tiene vuelto.
--
-- ---------------------------------------------------------------------------
-- LA CORRECCIÓN
--
-- El vuelto se descuenta al sumar, no al guardar:
--
--     efectivo de la venta = pagos en efectivo − (suma de pagos − total)
--
-- `pagos_venta` sigue diciendo qué entregó el cliente y con qué medio. Y como
-- no hay que tocar ninguna fila, el turno que esté abierto al aplicar esto
-- cierra bien, incluidas las ventas que ya tenía.
--
-- El vuelto se entrega siempre en efectivo, también si pagaron con cheque o
-- transferencia: es lo que la pantalla y el ticket le indican al cajero. Por
-- eso `total_efectivo` puede quedar negativo. Un cheque de 100.000 por una
-- venta de 80.000 saca 20.000 del cajón.
--
-- ---------------------------------------------------------------------------
-- LO QUE NO CAMBIA
--
--   * Los arqueos ya cerrados. Conservan la diferencia que dice su ticket Z
--     impreso; la consulta 2 de la verificación muestra la real. Lo decidió el
--     dueño.
--   * Los casilleros de tarjeta y transferencia.
--   * Las ventas sin desglose, anteriores a 20260828000001.
--
-- ---------------------------------------------------------------------------
-- LAS CAJAS 1.1.0 SIGUEN ANDANDO
--
-- Mandan lo mismo de siempre y su cierre sale bien. Hasta que se actualicen
-- siguen mostrando el esperado viejo ANTES de cerrar, porque esa cuenta la hace
-- la pantalla. Va antes de publicar la versión nueva: al revés, la pantalla
-- diría un número y el cierre guardaría otro.
-- ============================================================================

-- ── 1. cerrar_caja, sin el vuelto ───────────────────────────────────────────
--
-- Mismo cuerpo que en 20260828000001, con el casillero de efectivo cambiado y
-- marcado NUEVO.
--
-- SECURITY DEFINER va escrito a propósito: 20260829000003 lo puso con un ALTER,
-- y un CREATE OR REPLACE que no lo repita lo pierde. Sin eso, un cajero que
-- entró por Supabase Auth no puede cerrar su caja.

CREATE OR REPLACE FUNCTION public.cerrar_caja(p_id_arqueo bigint, p_fondo_declarado numeric(12,0), p_id_usuario bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_arqueo public.arqueos_caja;
    v_efectivo numeric(12,0) := 0;
    v_tarjeta numeric(12,0) := 0;
    v_transferencia numeric(12,0) := 0;
    v_mixto numeric(12,0) := 0;
    v_total numeric(12,0) := 0;
    v_entradas numeric(12,0) := 0;
    v_retiros numeric(12,0) := 0;
    v_esperado numeric(12,0);
    v_diferencia numeric(12,0);
    v_row public.arqueos_caja;
BEGIN
    SELECT * INTO v_arqueo FROM public.arqueos_caja WHERE id_arqueo = p_id_arqueo;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Arqueo no encontrado: %', p_id_arqueo
            USING ERRCODE = 'P0001';
    END IF;
    IF v_arqueo.estado = 'cerrada' THEN
        RAISE EXCEPTION 'La caja % ya está cerrada', p_id_arqueo
            USING ERRCODE = 'P0001';
    END IF;
    IF v_arqueo.id_usuario <> p_id_usuario THEN
        RAISE EXCEPTION 'Esta caja no pertenece al usuario actual'
            USING ERRCODE = 'P0001';
    END IF;

    -- El desglose por medio sale de `pagos_venta`, que es donde esta la
    -- verdad: una fila por medio, asi que una venta mixta aporta a cada
    -- casillero lo que le toca, y una fiada no aporta efectivo.
    --
    -- Las ventas anteriores a 20260828000001 no tienen filas ahi; para esas
    -- se cae al `tipo_pago` de la cabecera, que era el criterio viejo.
    WITH ventas_turno AS (
        SELECT v.id_venta, v.tipo_pago, v.total_pagado,
               EXISTS (SELECT 1 FROM public.pagos_venta p WHERE p.id_venta = v.id_venta) AS tiene_pagos
          FROM public.ventas v
         WHERE v.fecha_hora >= v_arqueo.fecha_apertura
           AND v.estado = 'activa'
           AND (v.id_usuario = p_id_usuario OR v.id_usuario IS NULL)
    )
    SELECT
        -- NUEVO: a lo entregado en efectivo se le resta el vuelto, que es lo
        -- que los pagos suman por encima del total, vengan del medio que
        -- vengan. La misma cuenta está en `efectivoEnCajon`
        -- (src/shared/calculos/pagos.ts), que alimenta la pantalla del turno.
        COALESCE(SUM(CASE
            WHEN t.tiene_pagos THEN (
                SELECT COALESCE(SUM(p.monto) FILTER (WHERE p.medio_pago = 'efectivo'), 0)
                     - GREATEST(0, SUM(p.monto) - t.total_pagado)
                  FROM public.pagos_venta p
                 WHERE p.id_venta = t.id_venta)
            WHEN t.tipo_pago = 'efectivo' THEN t.total_pagado
            ELSE 0 END), 0),
        COALESCE(SUM(CASE
            WHEN t.tiene_pagos THEN (
                SELECT COALESCE(SUM(p.monto), 0) FROM public.pagos_venta p
                 WHERE p.id_venta = t.id_venta AND p.medio_pago = 'tarjeta')
            WHEN t.tipo_pago = 'tarjeta' THEN t.total_pagado
            ELSE 0 END), 0),
        COALESCE(SUM(CASE
            WHEN t.tiene_pagos THEN (
                SELECT COALESCE(SUM(p.monto), 0) FROM public.pagos_venta p
                 WHERE p.id_venta = t.id_venta AND p.medio_pago = 'transferencia')
            WHEN t.tipo_pago = 'transferencia' THEN t.total_pagado
            ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN t.tipo_pago = 'mixto' THEN t.total_pagado ELSE 0 END), 0),
        COALESCE(SUM(t.total_pagado), 0)
    INTO v_efectivo, v_tarjeta, v_transferencia, v_mixto, v_total
    FROM ventas_turno t;

    -- Movimientos manuales del turno: van por id_arqueo, no por fecha.
    SELECT
        COALESCE(SUM(CASE WHEN tipo = 'entrada' THEN monto ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN tipo = 'retirada' THEN monto ELSE 0 END), 0)
    INTO v_entradas, v_retiros
    FROM public.movimientos_caja
    WHERE id_arqueo = p_id_arqueo;

    -- El vuelto ya salió de `v_efectivo`: no se resta otra vez acá. La pantalla
    -- compara este esperado con fondo + total_efectivo + entradas − retiros, y
    -- si no dan lo mismo avisa que falta una migración.
    v_esperado := v_arqueo.fondo_inicial + v_efectivo + v_entradas - v_retiros;
    v_diferencia := p_fondo_declarado - v_esperado;

    UPDATE public.arqueos_caja SET
        fecha_cierre = now(),
        fondo_declarado = p_fondo_declarado,
        total_efectivo = v_efectivo,
        total_tarjeta = v_tarjeta,
        total_transferencia = v_transferencia,
        total_mixto = v_mixto,
        total_ventas = v_total,
        esperado_efectivo = v_esperado,
        diferencia = v_diferencia,
        estado = 'cerrada'
    WHERE id_arqueo = p_id_arqueo
    RETURNING * INTO v_row;

    RETURN row_to_json(v_row)::jsonb;
END;
$$;

-- Los mismos permisos que ya tenía (20260829000003).
REVOKE ALL ON FUNCTION public.cerrar_caja(bigint, numeric, bigint) FROM public;
GRANT EXECUTE ON FUNCTION public.cerrar_caja(bigint, numeric, bigint) TO authenticated, service_role;

COMMENT ON FUNCTION public.cerrar_caja(bigint, numeric, bigint) IS
    'Cierra caja validando pertenencia al usuario. El efectivo esperado sale '
    'del desglose real de pagos_venta menos el vuelto entregado.';

COMMENT ON COLUMN public.arqueos_caja.total_efectivo IS
    'Efectivo que dejaron en el cajón las ventas del turno: lo entregado menos '
    'el vuelto. Una venta mixta aporta solo su parte en efectivo y una fiada '
    'nada. Es negativo si salió más vuelto del que entró en efectivo. En los '
    'cierres hechos entre 20260828000001 y 20261223000001 incluye el vuelto.';

-- ── 2. Verificación ─────────────────────────────────────────────────────────
--
-- La prueba completa es `supabase/tests/arqueo_vuelto.sql`, en una base LOCAL.
-- En la del comercio alcanza con estas dos consultas, que solo leen:
--
-- 1. Tiene que devolver `true` y `true`:
--
--      SELECT prosecdef,
--             has_function_privilege('authenticated', oid, 'EXECUTE')
--        FROM pg_proc WHERE proname = 'cerrar_caja';
--
-- 2. Los cierres que contaron el vuelto como faltante, con la diferencia que
--    guardaron y la real. «revisar a mano»: algo cambió después del cierre,
--    como una venta anulada, y la cuenta ya no se puede reconstruir sola.
--
--      WITH ventas_turno AS (
--          SELECT a.id_arqueo, v.id_venta, v.total_pagado, v.tipo_pago,
--                 SUM(p.monto) AS pagado,
--                 SUM(p.monto) FILTER (WHERE p.medio_pago = 'efectivo') AS efectivo,
--                 COUNT(p.id_pago) > 0 AS tiene_pagos
--            FROM public.arqueos_caja a
--            JOIN public.ventas v
--              ON v.fecha_hora BETWEEN a.fecha_apertura AND a.fecha_cierre
--             AND v.estado = 'activa'
--             AND (v.id_usuario = a.id_usuario OR v.id_usuario IS NULL)
--            LEFT JOIN public.pagos_venta p ON p.id_venta = v.id_venta
--           WHERE a.estado = 'cerrada'
--           GROUP BY a.id_arqueo, v.id_venta
--      ), por_arqueo AS (
--          SELECT id_arqueo,
--                 SUM(CASE WHEN tiene_pagos THEN COALESCE(efectivo, 0)
--                          WHEN tipo_pago = 'efectivo' THEN total_pagado
--                          ELSE 0 END) AS bruto,
--                 SUM(CASE WHEN tiene_pagos THEN GREATEST(0, pagado - total_pagado)
--                          ELSE 0 END) AS vuelto
--            FROM ventas_turno GROUP BY id_arqueo
--      )
--      SELECT a.id_arqueo, a.fecha_cierre, a.diferencia AS diferencia_guardada,
--             t.vuelto AS vuelto_contado_de_mas,
--             a.diferencia + t.vuelto AS diferencia_real,
--             CASE WHEN a.total_efectivo = t.bruto THEN 'afectado'
--                  ELSE 'revisar a mano' END AS lectura
--        FROM public.arqueos_caja a JOIN por_arqueo t USING (id_arqueo)
--       WHERE t.vuelto > 0 AND a.total_efectivo <> t.bruto - t.vuelto
--       ORDER BY a.id_arqueo;
