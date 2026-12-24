-- ============================================================================
-- La plata de las devoluciones salía del cajón y el arqueo no se enteraba.
--
-- ---------------------------------------------------------------------------
-- EL PROBLEMA
--
-- `cerrar_caja` suma ventas y movimientos, y nunca miró `devoluciones`. Con
-- 30.000 vendidos y 10.000 devueltos en efectivo, reclamaba 10.000 de faltante.
-- Lo mismo al devolver o anular una venta de otro turno, y al devolver en
-- efectivo una venta cobrada con tarjeta. La única forma de que cuadrara era
-- que el cajero cargara además un retiro a mano.
--
-- En las mismas funciones había otros dos errores:
--
--   * Devolver una parte y después el resto, o anular, reponía dos veces lo ya
--     devuelto: vender 3, devolver 1 y anular dejaba 1 unidad de más.
--   * Devolver una parte de una venta fiada no bajaba la deuda.
--
-- Y la pantalla del turno sumaba las ventas que le llegaban, que son como mucho
-- 500: en un turno más largo mostraba menos que el cierre.
--
-- ---------------------------------------------------------------------------
-- LA CORRECCIÓN
--
-- La devolución anota sola el movimiento de caja, en el turno abierto de quien
-- devuelve. El cierre, la pantalla y el ticket Z ya cuentan los movimientos, así
-- que las cajas 1.1.0 quedan bien con solo aplicar esto.
--
--   * QUÉ TURNO. El de quien devuelve, porque de ese cajón sale la plata, sea de
--     quien sea la venta. Si no tiene caja abierta, la devolución se registra
--     igual y no entra en ningún arqueo.
--
--   * QUÉ MEDIO. `devoluciones.medio_devolucion`. La caja lo pregunta; la 1.1.0
--     no lo manda y se usa la sugerencia de `medio_devolucion_sugerido`. Solo el
--     efectivo mueve el cajón, y `credito` baja la deuda del cliente.
--
--   * CUÁNTO. Devolver todo, junto o de a uno, da justo lo que se cobró. Lo que
--     se vende por peso trae fracciones de guaraní: se redondea lo devuelto
--     hasta el momento, y no cada devolución por su lado, que terminaba en algún
--     guaraní de más o de menos.
--
--   * LA VENTA ANULADA DEL MISMO TURNO. `cerrar_caja` deja de contarla, o sea
--     que su efectivo ya sale de la suma. Se anota la diferencia entre eso y lo
--     que de verdad salió, que casi siempre es cero.
--
-- `resumen_turno` tiene la cuenta del turno y la usan la pantalla y el cierre:
-- no hay dos sumas que puedan discrepar.
--
-- ---------------------------------------------------------------------------
-- LO QUE NO CAMBIA
--
--   * Los arqueos ya cerrados.
--   * Las devoluciones anteriores: quedan sin medio y sin movimiento, así que
--     los retiros que se cargaron a mano por ellas siguen valiendo.
--   * `total_ventas` sigue siendo lo vendido, sin restarle las devoluciones
--     parciales.
--
-- ---------------------------------------------------------------------------
-- CUÁNDO APLICARLA
--
-- Antes de publicar la versión nueva, que pide `resumen_turno`. Conviene hacerlo
-- con las cajas cerradas y avisar a los cajeros que ya no carguen el retiro.
-- Requiere 20261223000001.
-- ============================================================================

-- ── 0. No seguir si falta lo anterior ───────────────────────────────────────

DO $verificar$
BEGIN
    IF to_regprocedure('public.id_usuario_actual()') IS NULL THEN
        RAISE EXCEPTION 'Falta aplicar 20260829000003_rls_por_rol.sql';
    END IF;
    IF coalesce(obj_description('public.cerrar_caja(bigint, numeric, bigint)'::regprocedure), '')
       NOT LIKE '%menos el vuelto%' THEN
        RAISE EXCEPTION 'Falta aplicar 20261223000001_arqueo_descuenta_vuelto.sql';
    END IF;
END
$verificar$;

-- ── 1. Con qué se devolvió, y de qué venta es cada movimiento ───────────────

ALTER TABLE public.devoluciones ADD COLUMN IF NOT EXISTS medio_devolucion text
    CONSTRAINT devoluciones_medio_check
    CHECK (medio_devolucion IN ('efectivo', 'tarjeta', 'transferencia', 'credito'));

COMMENT ON COLUMN public.devoluciones.medio_devolucion IS
    'Cómo se devolvió la plata. `credito` es que se descontó de la deuda. NULL en '
    'las anteriores a 20261224000001, que no movieron la caja ni la deuda.';

ALTER TABLE public.movimientos_caja ADD COLUMN IF NOT EXISTS id_venta bigint
    REFERENCES public.ventas (id_venta) ON DELETE SET NULL;

COMMENT ON COLUMN public.movimientos_caja.id_venta IS
    'La venta devuelta o anulada que lo generó. NULL en los que carga el cajero.';

CREATE INDEX IF NOT EXISTS idx_movimientos_caja_id_venta
    ON public.movimientos_caja (id_venta) WHERE id_venta IS NOT NULL;

-- ── 2. Las cuentas ──────────────────────────────────────────────────────────

-- La misma regla está en `sugerirMedioDevolucion` (src/shared/calculos/pagos.ts),
-- que deja marcada la opción en la pantalla. Si cambia una, tiene que cambiar la
-- otra.
CREATE OR REPLACE FUNCTION public.medio_devolucion_sugerido(p_tipo_pago text)
RETURNS text LANGUAGE sql IMMUTABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE WHEN p_tipo_pago IN ('tarjeta', 'transferencia', 'credito')
                THEN p_tipo_pago ELSE 'efectivo' END;
$$;

-- Lo que una venta dejó en el cajón: lo entregado en efectivo menos el vuelto,
-- que sale siempre en efectivo. Ver 20261223000001. Las ventas anteriores a
-- 20260828000001 no tienen desglose y valen por el tipo de pago de la cabecera.
CREATE OR REPLACE FUNCTION public.efectivo_de_venta(p_id_venta bigint)
RETURNS numeric LANGUAGE sql STABLE
SET search_path = public, pg_temp
AS $$
    SELECT CASE
        WHEN p.cuantos > 0 THEN p.efectivo - GREATEST(0, p.total - v.total_pagado)
        WHEN v.tipo_pago = 'efectivo' THEN v.total_pagado
        ELSE 0 END
      FROM public.ventas v
     CROSS JOIN LATERAL (
        SELECT count(*) AS cuantos,
               coalesce(sum(pv.monto), 0) AS total,
               coalesce(sum(pv.monto) FILTER (WHERE pv.medio_pago = 'efectivo'), 0) AS efectivo
          FROM public.pagos_venta pv WHERE pv.id_venta = v.id_venta
     ) p
     WHERE v.id_venta = p_id_venta;
$$;

-- La cuenta del turno abierto. Es la única: `cerrar_caja` guarda lo que esto
-- devuelve y la pantalla lo muestra antes de cerrar.
CREATE OR REPLACE FUNCTION public.resumen_turno(p_id_arqueo bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
    v_arqueo        public.arqueos_caja;
    v_efectivo      numeric(12,0);
    v_tarjeta       numeric(12,0);
    v_transferencia numeric(12,0);
    v_mixto         numeric(12,0);
    v_total         numeric(12,0);
    v_entradas      numeric(12,0);
    v_retiros       numeric(12,0);
BEGIN
    SELECT * INTO v_arqueo FROM public.arqueos_caja WHERE id_arqueo = p_id_arqueo;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Arqueo no encontrado: %', p_id_arqueo
            USING ERRCODE = 'P0001';
    END IF;
    -- Las ventas se buscan desde la apertura y sin tope: en una caja ya cerrada
    -- entrarían las de los turnos siguientes.
    IF v_arqueo.estado = 'cerrada' THEN
        RAISE EXCEPTION 'La caja % ya está cerrada', p_id_arqueo
            USING ERRCODE = 'P0001';
    END IF;

    WITH ventas_turno AS (
        SELECT v.id_venta, v.tipo_pago, v.total_pagado,
               EXISTS (SELECT 1 FROM public.pagos_venta p WHERE p.id_venta = v.id_venta) AS tiene_pagos
          FROM public.ventas v
         WHERE v.fecha_hora >= v_arqueo.fecha_apertura
           AND v.estado = 'activa'
           AND (v.id_usuario = v_arqueo.id_usuario OR v.id_usuario IS NULL)
    )
    SELECT
        COALESCE(SUM(public.efectivo_de_venta(t.id_venta)), 0),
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

    -- Los movimientos van por id_arqueo, no por fecha. Acá entran las
    -- devoluciones.
    SELECT
        COALESCE(SUM(CASE WHEN tipo = 'entrada' THEN monto ELSE 0 END), 0),
        COALESCE(SUM(CASE WHEN tipo = 'retirada' THEN monto ELSE 0 END), 0)
    INTO v_entradas, v_retiros
    FROM public.movimientos_caja
    WHERE id_arqueo = p_id_arqueo;

    RETURN jsonb_build_object(
        'id_arqueo', p_id_arqueo,
        'total_efectivo', v_efectivo,
        'total_tarjeta', v_tarjeta,
        'total_transferencia', v_transferencia,
        'total_mixto', v_mixto,
        'total_ventas', v_total,
        'entradas', v_entradas,
        'retiros', v_retiros,
        'esperado_efectivo', v_arqueo.fondo_inicial + v_efectivo + v_entradas - v_retiros
    );
END;
$$;

COMMENT ON FUNCTION public.resumen_turno(bigint) IS
    'Totales del turno abierto y efectivo esperado. Es la cuenta de cerrar_caja, '
    'sin cerrar. P0001 si la caja no existe o ya está cerrada.';

-- ── 3. cerrar_caja, con esa cuenta ──────────────────────────────────────────
--
-- SECURITY DEFINER va escrito a propósito en las tres funciones que siguen:
-- 20260829000003 lo puso con un ALTER, y un CREATE OR REPLACE que no lo repita
-- lo pierde. Sin eso, quien entró por Supabase Auth no puede cerrar ni devolver;
-- a `anular_venta` la cubre `anular_venta_sesion`, y conserva el que tenía.

CREATE OR REPLACE FUNCTION public.cerrar_caja(p_id_arqueo bigint, p_fondo_declarado numeric(12,0), p_id_usuario bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_arqueo   public.arqueos_caja;
    v_resumen  jsonb;
    v_esperado numeric(12,0);
    v_row      public.arqueos_caja;
BEGIN
    -- FOR UPDATE: una devolución simultánea entra antes del cierre y se cuenta,
    -- o encuentra la caja ya cerrada.
    SELECT * INTO v_arqueo FROM public.arqueos_caja WHERE id_arqueo = p_id_arqueo FOR UPDATE;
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

    v_resumen  := public.resumen_turno(p_id_arqueo);
    v_esperado := (v_resumen->>'esperado_efectivo')::numeric;

    UPDATE public.arqueos_caja SET
        fecha_cierre = now(),
        fondo_declarado = p_fondo_declarado,
        total_efectivo = (v_resumen->>'total_efectivo')::numeric,
        total_tarjeta = (v_resumen->>'total_tarjeta')::numeric,
        total_transferencia = (v_resumen->>'total_transferencia')::numeric,
        total_mixto = (v_resumen->>'total_mixto')::numeric,
        total_ventas = (v_resumen->>'total_ventas')::numeric,
        esperado_efectivo = v_esperado,
        diferencia = p_fondo_declarado - v_esperado,
        estado = 'cerrada'
    WHERE id_arqueo = p_id_arqueo
    RETURNING * INTO v_row;

    RETURN row_to_json(v_row)::jsonb;
END;
$$;

COMMENT ON FUNCTION public.cerrar_caja(bigint, numeric, bigint) IS
    'Cierra caja validando pertenencia al usuario, con los totales de '
    'resumen_turno: el efectivo sale del desglose de pagos_venta menos el vuelto '
    'entregado, y las devoluciones entran como movimientos.';

-- ── 4. Anotar en la caja lo que mueve una venta devuelta o anulada ──────────

-- `p_monto` va con signo: negativo si la plata sale del cajón. Devuelve false si
-- ese usuario no tiene una caja abierta, y entonces no anota nada.
CREATE OR REPLACE FUNCTION public.anotar_movimiento_de_venta(
    p_id_usuario bigint, p_id_venta bigint, p_monto numeric, p_concepto text
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_id_arqueo bigint;
BEGIN
    SELECT id_arqueo INTO v_id_arqueo
      FROM public.arqueos_caja
     WHERE estado = 'abierta' AND id_usuario = p_id_usuario
     LIMIT 1
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF p_monto <> 0 THEN
        INSERT INTO public.movimientos_caja (id_arqueo, tipo, monto, concepto, id_venta)
        VALUES (v_id_arqueo,
                CASE WHEN p_monto > 0 THEN 'entrada' ELSE 'retirada' END,
                abs(p_monto), p_concepto, p_id_venta);
    END IF;
    RETURN true;
END;
$$;

-- El cuerpo de `anular_venta`, sabiendo quién anula y cuánto efectivo entrega en
-- este momento. `p_efectivo` NULL es el botón «Anular venta»: se deshace como se
-- cobró. Devuelve lo que anotó en la caja de esa persona.
CREATE OR REPLACE FUNCTION public.anular_venta_en_caja(
    p_id_venta bigint, p_id_usuario bigint, p_efectivo numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
    v_venta       public.ventas;
    v_linea       record;
    v_fiado       record;
    v_turno       record;
    v_dejo        numeric;  -- lo que la venta dejó en el cajón
    v_devuelto    numeric;  -- lo ya devuelto, por cualquier medio
    v_devuelto_ef numeric;  -- y de eso, lo que salió en efectivo
    v_sale        numeric := p_efectivo;
    v_monto       numeric;
    v_movimiento  numeric := 0;
    v_abierta     boolean := false;
BEGIN
    SELECT * INTO v_venta FROM public.ventas WHERE id_venta = p_id_venta FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Venta no encontrada: %', p_id_venta
            USING ERRCODE = 'P0001';
    END IF;
    IF v_venta.estado = 'anulada' THEN
        RAISE EXCEPTION 'La venta % ya está anulada', p_id_venta
            USING ERRCODE = 'P0001';
    END IF;

    v_dejo := public.efectivo_de_venta(p_id_venta);

    -- Stock: vuelve lo vendido menos lo que ya repusieron las devoluciones.
    FOR v_linea IN
        SELECT d.codigo_barras,
               SUM(d.cantidad) - COALESCE((
                   SELECT SUM(dd.cantidad)
                     FROM public.detalle_devoluciones dd
                     JOIN public.devoluciones dv ON dv.id_devolucion = dd.id_devolucion
                    WHERE dv.id_venta = p_id_venta AND dd.codigo_barras = d.codigo_barras), 0) AS cantidad
          FROM public.detalle_ventas d
         WHERE d.id_venta = p_id_venta
         GROUP BY d.codigo_barras
         ORDER BY d.codigo_barras
    LOOP
        UPDATE public.productos
           SET stock          = stock + v_linea.cantidad,
               actualizado_en = now()
         WHERE codigo_barras = v_linea.codigo_barras
           AND v_linea.cantidad > 0;
    END LOOP;

    -- Cuenta corriente: se revierte lo que se fió menos lo ya devuelto, sea que
    -- se haya descontado de la deuda o entregado en plata. Las devoluciones sin
    -- medio son anteriores a esta migración y no habían bajado la deuda.
    FOR v_fiado IN
        SELECT p.id_cliente,
               SUM(p.monto) - COALESCE((
                   SELECT SUM(dv.total_devuelto) FROM public.devoluciones dv
                    WHERE dv.id_venta = p_id_venta AND dv.medio_devolucion IS NOT NULL), 0) AS total
          FROM public.pagos_cliente p
         WHERE p.id_venta = p_id_venta
           AND p.concepto = 'Compra a crédito'
         GROUP BY p.id_cliente
    LOOP
        CONTINUE WHEN v_fiado.total <= 0;

        PERFORM 1 FROM public.clientes WHERE id_cliente = v_fiado.id_cliente FOR UPDATE;
        UPDATE public.clientes
           SET saldo_deudor = GREATEST(0, saldo_deudor - v_fiado.total)
         WHERE id_cliente = v_fiado.id_cliente;

        -- El asiento contrario, para que la cuenta corriente explique el cambio.
        INSERT INTO public.pagos_cliente (id_cliente, id_venta, monto, concepto)
        VALUES (v_fiado.id_cliente, p_id_venta, v_fiado.total, 'Anulación de compra a crédito');
    END LOOP;

    -- Con el botón: vuelve lo que la venta dejó en efectivo, sin pasarse de lo
    -- que falta devolver. Si dejó menos que cero --un cheque con vuelto-- se
    -- deshace igual que se cobró: vuelve el cheque y el cliente trae el vuelto.
    IF v_sale IS NULL THEN
        SELECT COALESCE(SUM(dv.total_devuelto), 0),
               COALESCE(SUM(dv.total_devuelto) FILTER (WHERE COALESCE(
                   dv.medio_devolucion,
                   public.medio_devolucion_sugerido(v_venta.tipo_pago)) = 'efectivo'), 0)
          INTO v_devuelto, v_devuelto_ef
          FROM public.devoluciones dv WHERE dv.id_venta = p_id_venta;

        v_sale := CASE
            WHEN v_dejo < 0 THEN v_dejo - v_devuelto_ef
            ELSE GREATEST(0, LEAST(v_dejo - v_devuelto_ef, v_venta.total_pagado - v_devuelto))
        END;
    END IF;

    UPDATE public.ventas SET estado = 'anulada' WHERE id_venta = p_id_venta;

    -- El turno al que pertenece la venta deja de contarla, así que pierde de la
    -- suma lo que ella dejó: eso se repone. Y del de quien devuelve sale lo que
    -- entrega ahora. Casi siempre son el mismo turno y da cero.
    FOR v_turno IN
        SELECT id_arqueo, id_usuario, fecha_apertura
          FROM public.arqueos_caja
         WHERE estado = 'abierta'
           AND id_usuario IN (p_id_usuario, v_venta.id_usuario)
         ORDER BY id_arqueo
           FOR UPDATE
    LOOP
        v_monto := 0;
        IF v_venta.fecha_hora >= v_turno.fecha_apertura
           AND (v_venta.id_usuario = v_turno.id_usuario OR v_venta.id_usuario IS NULL) THEN
            v_monto := v_dejo;
        END IF;
        IF v_turno.id_usuario = p_id_usuario THEN
            v_monto      := v_monto - v_sale;
            v_movimiento := v_monto;
            v_abierta    := true;
        END IF;

        PERFORM public.anotar_movimiento_de_venta(v_turno.id_usuario, p_id_venta, v_monto,
            CASE WHEN v_monto > 0
                      THEN 'Ajuste por la venta N.º ' || p_id_venta || ', que quedó anulada'
                 WHEN p_efectivo IS NULL
                      THEN 'Anulación de la venta N.º ' || p_id_venta
                 ELSE 'Devolución de la venta N.º ' || p_id_venta END);
    END LOOP;

    RETURN jsonb_build_object('caja_abierta', v_abierta, 'movimiento_caja', v_movimiento);
END;
$$;

COMMENT ON FUNCTION public.anular_venta_en_caja(bigint, bigint, numeric) IS
    'Interna: la usan anular_venta y crear_devolucion.';

-- ── 5. anular_venta ─────────────────────────────────────────────────────────
--
-- Misma firma y misma respuesta. Sin token no se sabe quién anula: se toma al
-- vendedor, que es quien puede hacerlo desde la pantalla, porque el historial
-- muestra solo las ventas propias.

CREATE OR REPLACE FUNCTION public.anular_venta(p_id_venta bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM public.anular_venta_en_caja(
        p_id_venta,
        COALESCE(public.id_usuario_actual(),
                 (SELECT v.id_usuario FROM public.ventas v WHERE v.id_venta = p_id_venta)),
        NULL);
    RETURN (SELECT to_jsonb(v.*) FROM public.ventas v WHERE v.id_venta = p_id_venta);
END;
$$;

COMMENT ON FUNCTION public.anular_venta(bigint) IS
    'Anula una venta activa: repone el stock que falte, revierte la cuenta '
    'corriente si estaba fiada, anota en la caja abierta lo que haga falta para '
    'que el arqueo cuadre, y marca estado = anulada.';

-- ── 6. crear_devolucion ─────────────────────────────────────────────────────
--
-- Mismo cuerpo que en 20260828000004, con lo agregado marcado NUEVO. Ya no hace
-- falta descontar el stock antes de anular: `anular_venta_en_caja` repone solo
-- lo que no se devolvió.

CREATE OR REPLACE FUNCTION public.crear_devolucion(p_devolucion jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_id_venta      bigint;
    v_venta         public.ventas;
    v_id_devolucion bigint;
    v_total         numeric := 0;  -- NUEVO: sin escala, para no redondear en cada suma
    v_acumulado     numeric;       -- NUEVO: todo lo devuelto de la venta, sin redondear
    v_linea         jsonb;
    v_codigo        text;
    v_cantidad      numeric(10,3);
    v_precio        numeric(12,0);
    v_vendido       numeric(10,3);
    v_ya_devuelto   numeric(10,3);
    v_pendiente     numeric(10,3);
    v_todo          boolean;
    v_id_usuario    bigint;   -- NUEVO
    v_medio         text;     -- NUEVO
    v_id_cliente    bigint;   -- NUEVO
    v_efectivo      numeric;  -- NUEVO: lo que sale del cajón por esta devolución
    v_caja          jsonb;    -- NUEVO
BEGIN
    v_id_venta := (p_devolucion->>'id_venta')::bigint;

    -- NUEVO: con token, devuelve quien ingresó. Si valiera lo que dice el pedido,
    -- alguien podría sacarle plata a la caja de otro.
    v_id_usuario := COALESCE(public.id_usuario_actual(),
                             nullif(p_devolucion->>'id_usuario', '')::bigint);

    IF NOT (p_devolucion ? 'lineas')
       OR jsonb_typeof(p_devolucion->'lineas') <> 'array'
       OR jsonb_array_length(p_devolucion->'lineas') = 0 THEN
        RAISE EXCEPTION 'La devolución debe tener al menos una línea'
            USING ERRCODE = 'P0001';
    END IF;

    -- NUEVO: FOR UPDATE. Dos devoluciones simultáneas de la misma venta leían las
    -- dos lo mismo como pendiente, y ahora además sacarían plata dos veces.
    SELECT * INTO v_venta FROM public.ventas WHERE id_venta = v_id_venta FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Venta no encontrada: %', v_id_venta
            USING ERRCODE = 'P0001';
    END IF;
    IF v_venta.estado = 'anulada' THEN
        RAISE EXCEPTION 'La venta % está anulada: no admite devoluciones', v_id_venta
            USING ERRCODE = 'P0001';
    END IF;

    -- NUEVO: con qué se devuelve.
    v_medio := COALESCE(nullif(p_devolucion->>'medio_devolucion', ''),
                        public.medio_devolucion_sugerido(v_venta.tipo_pago));
    IF v_medio NOT IN ('efectivo', 'tarjeta', 'transferencia', 'credito') THEN
        RAISE EXCEPTION 'Medio de devolución desconocido: %', v_medio
            USING ERRCODE = 'P0001';
    END IF;
    IF v_medio = 'credito' THEN
        SELECT p.id_cliente INTO v_id_cliente
          FROM public.pagos_cliente p
         WHERE p.id_venta = v_id_venta AND p.concepto = 'Compra a crédito'
         ORDER BY p.id_pago LIMIT 1;
        -- Una fiada sin deuda cargada --sin cliente-- se devuelve igual: no hay
        -- de dónde descontar. En una que no se fió, es un pedido equivocado.
        IF v_id_cliente IS NULL AND v_venta.tipo_pago <> 'credito' THEN
            RAISE EXCEPTION 'La venta % no fue fiada: no hay deuda de la que descontar', v_id_venta
                USING ERRCODE = 'P0001';
        END IF;
    END IF;

    -- Cabecera. El total se recalcula acá y no se toma del cliente.
    FOR v_linea IN SELECT * FROM jsonb_array_elements(p_devolucion->'lineas')
    LOOP
        v_total := v_total
                 + (v_linea->>'cantidad')::numeric(10,3)
                 * (v_linea->>'precio_unitario')::numeric(12,0);
    END LOOP;

    -- NUEVO: se redondea el acumulado, sin pasar de lo que se cobró, y se devuelve
    -- lo que falta para llegar ahí.
    SELECT v_total + COALESCE(SUM(dd.cantidad * dd.precio_unitario), 0) INTO v_acumulado
      FROM public.detalle_devoluciones dd
      JOIN public.devoluciones dv ON dv.id_devolucion = dd.id_devolucion
     WHERE dv.id_venta = v_id_venta;
    v_total := GREATEST(0, LEAST(round(v_acumulado), v_venta.total_pagado) - COALESCE((
        SELECT SUM(dv.total_devuelto) FROM public.devoluciones dv WHERE dv.id_venta = v_id_venta), 0));

    INSERT INTO public.devoluciones (id_venta, id_usuario, motivo, total_devuelto, medio_devolucion)
    VALUES (
        v_id_venta,
        v_id_usuario,
        nullif(p_devolucion->>'motivo', ''),
        v_total,
        v_medio
    )
    RETURNING id_devolucion INTO v_id_devolucion;

    FOR v_linea IN SELECT * FROM jsonb_array_elements(p_devolucion->'lineas')
    LOOP
        v_codigo   := v_linea->>'codigo_barras';
        v_cantidad := (v_linea->>'cantidad')::numeric(10,3);
        v_precio   := (v_linea->>'precio_unitario')::numeric(12,0);

        IF v_cantidad <= 0 THEN
            RAISE EXCEPTION 'La cantidad devuelta de % debe ser mayor que cero', v_codigo
                USING ERRCODE = 'P0001';
        END IF;

        -- Cuanto se vendio de este producto en esta venta.
        SELECT COALESCE(SUM(d.cantidad), 0) INTO v_vendido
          FROM public.detalle_ventas d
         WHERE d.id_venta = v_id_venta AND d.codigo_barras = v_codigo;

        IF v_vendido = 0 THEN
            RAISE EXCEPTION 'El producto % no está en la venta %', v_codigo, v_id_venta
                USING ERRCODE = 'P0006';
        END IF;

        -- Cuanto ya se devolvio, incluidas las lineas anteriores de esta misma
        -- devolucion (NUEVO: antes se excluian, y la misma linea dos veces en un
        -- pedido pasaba el control).
        SELECT COALESCE(SUM(dd.cantidad), 0) INTO v_ya_devuelto
          FROM public.detalle_devoluciones dd
          JOIN public.devoluciones dv ON dv.id_devolucion = dd.id_devolucion
         WHERE dv.id_venta = v_id_venta
           AND dd.codigo_barras = v_codigo;

        v_pendiente := v_vendido - v_ya_devuelto;

        IF v_cantidad > v_pendiente THEN
            RAISE EXCEPTION 'Se intenta devolver % de %, pero solo quedan % sin devolver',
                            v_cantidad, v_codigo, v_pendiente
                USING ERRCODE = 'P0006',
                      HINT = 'Revisar las devoluciones anteriores de esta venta';
        END IF;

        INSERT INTO public.detalle_devoluciones
            (id_devolucion, codigo_barras, cantidad, precio_unitario)
        VALUES (v_id_devolucion, v_codigo, v_cantidad, v_precio);

        -- Con la fila bloqueada, y sumando por expresión: dos devoluciones del
        -- mismo producto ya no se pisan.
        PERFORM 1 FROM public.productos WHERE codigo_barras = v_codigo FOR UPDATE;

        UPDATE public.productos
           SET stock = stock + v_cantidad,
               actualizado_en = now()
         WHERE codigo_barras = v_codigo;
    END LOOP;

    -- NUEVO: la fiada baja la deuda por lo que se devuelve.
    IF v_id_cliente IS NOT NULL AND v_total > 0 THEN
        PERFORM 1 FROM public.clientes WHERE id_cliente = v_id_cliente FOR UPDATE;
        UPDATE public.clientes
           SET saldo_deudor = GREATEST(0, saldo_deudor - v_total)
         WHERE id_cliente = v_id_cliente;
        INSERT INTO public.pagos_cliente (id_cliente, id_venta, monto, concepto)
        VALUES (v_id_cliente, v_id_venta, v_total, 'Devolución de compra a crédito');
    END IF;

    -- ¿Quedó algo sin devolver en toda la venta?
    SELECT NOT EXISTS (
        SELECT 1
          FROM (
              SELECT d.codigo_barras, SUM(d.cantidad) AS vendido
                FROM public.detalle_ventas d
               WHERE d.id_venta = v_id_venta
               GROUP BY d.codigo_barras
          ) v
          LEFT JOIN (
              SELECT dd.codigo_barras, SUM(dd.cantidad) AS devuelto
                FROM public.detalle_devoluciones dd
                JOIN public.devoluciones dv ON dv.id_devolucion = dd.id_devolucion
               WHERE dv.id_venta = v_id_venta
               GROUP BY dd.codigo_barras
          ) r ON r.codigo_barras = v.codigo_barras
         WHERE COALESCE(r.devuelto, 0) < v.vendido
    ) INTO v_todo;

    -- NUEVO: la caja. Si se devolvió todo, la venta se anula y el movimiento sale
    -- de la misma cuenta; si no, sale lo que se entregó.
    v_efectivo := CASE WHEN v_medio = 'efectivo' THEN v_total ELSE 0 END;
    IF v_todo THEN
        v_caja := public.anular_venta_en_caja(v_id_venta, v_id_usuario, v_efectivo);
    ELSE
        v_caja := jsonb_build_object(
            'caja_abierta', public.anotar_movimiento_de_venta(
                v_id_usuario, v_id_venta, -v_efectivo,
                'Devolución de la venta N.º ' || v_id_venta),
            'movimiento_caja', -v_efectivo);
    END IF;

    RETURN jsonb_build_object(
        'id_devolucion', v_id_devolucion,
        'total_devuelto', v_total,
        'venta_anulada', v_todo,
        'medio_devolucion', v_medio
    ) || v_caja;
END;
$$;

COMMENT ON FUNCTION public.crear_devolucion(jsonb) IS
    'Registra una devolución en una transacción: valida contra lo vendido y lo '
    'ya devuelto, repone stock, baja la deuda si se descuenta de ella, anota en '
    'la caja abierta el efectivo que sale y anula la venta si se devolvió todo. '
    'P0001 payload/venta inválida, P0006 cantidad devuelta inconsistente.';

-- ── 7. Permisos ─────────────────────────────────────────────────────────────
--
-- `anon` y `authenticated` van nombrados: Supabase les da EXECUTE por defecto en
-- cada función nueva, y un REVOKE a `public` no se los saca. Las internas no se
-- las llama nadie desde afuera.

REVOKE ALL ON FUNCTION
    public.anotar_movimiento_de_venta(bigint, bigint, numeric, text),
    public.anular_venta_en_caja(bigint, bigint, numeric)
    FROM public, anon, authenticated;

REVOKE ALL ON FUNCTION
    public.resumen_turno(bigint),
    public.efectivo_de_venta(bigint),
    public.medio_devolucion_sugerido(text)
    FROM public, anon;
GRANT EXECUTE ON FUNCTION
    public.resumen_turno(bigint),
    public.efectivo_de_venta(bigint),
    public.medio_devolucion_sugerido(text)
    TO authenticated, service_role;

-- Los mismos que ya tenían.
REVOKE ALL ON FUNCTION public.cerrar_caja(bigint, numeric, bigint) FROM public;
GRANT EXECUTE ON FUNCTION public.cerrar_caja(bigint, numeric, bigint) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.crear_devolucion(jsonb) FROM public;
GRANT EXECUTE ON FUNCTION public.crear_devolucion(jsonb) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.anular_venta(bigint) FROM public, authenticated;
GRANT EXECUTE ON FUNCTION public.anular_venta(bigint) TO service_role;

-- PostgREST guarda la lista de funciones: sin esto la caja nueva puede no
-- encontrar `resumen_turno` hasta que se refresque sola.
NOTIFY pgrst, 'reload schema';

-- ── 8. Verificación ─────────────────────────────────────────────────────────
--
-- La prueba completa es `supabase/tests/arqueo_devoluciones.sql`, en una base
-- LOCAL. En la del comercio alcanza con estas consultas, que solo leen:
--
-- 1. Tiene que devolver tres filas con `true`:
--
--      SELECT proname, prosecdef FROM pg_proc
--       WHERE pronamespace = 'public'::regnamespace
--         AND proname IN ('cerrar_caja', 'anular_venta', 'crear_devolucion');
--
-- 2. Retiros cargados a mano en un turno donde ya se había anotado solo uno por
--    el mismo monto: el cajero descontó dos veces la misma devolución.
--
--      SELECT m.id_arqueo, m.fecha, m.monto, m.concepto, d.concepto AS ya_anotado
--        FROM public.movimientos_caja m
--        JOIN public.movimientos_caja d
--          ON d.id_arqueo = m.id_arqueo AND d.monto = m.monto
--         AND d.tipo = 'retirada' AND d.id_venta IS NOT NULL
--       WHERE m.tipo = 'retirada' AND m.id_venta IS NULL
--       ORDER BY m.fecha;
--
-- 3. Lo que se devolvió en ventas que ya tenían un cierre, antes de esto. Explica
--    faltantes viejos; no los corrige:
--
--      SELECT a.id_arqueo, a.fecha_cierre, a.diferencia,
--             SUM(dv.total_devuelto) AS devuelto_en_el_turno
--        FROM public.arqueos_caja a
--        JOIN public.devoluciones dv
--          ON dv.id_usuario = a.id_usuario
--         AND dv.fecha_hora BETWEEN a.fecha_apertura AND a.fecha_cierre
--       WHERE a.estado = 'cerrada' AND dv.medio_devolucion IS NULL
--       GROUP BY a.id_arqueo ORDER BY a.id_arqueo;
