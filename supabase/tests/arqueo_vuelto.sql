-- ============================================================================
-- Prueba de 20261223000001_arqueo_descuenta_vuelto.sql
--
-- SOLO EN UNA BASE LOCAL. Termina en ROLLBACK y no deja nada, pero consume
-- números de venta y de arqueo: en la base del comercio dejaría huecos.
--
-- Con un Postgres de Supabase que ya tenga todas las migraciones aplicadas:
--
--     docker exec -i <contenedor> psql -U postgres -d postgres \
--         -v ON_ERROR_STOP=1 < supabase/tests/arqueo_vuelto.sql
--
-- Muestra una fila por comprobación y termina con error si alguna no da. Los
-- importes son los mismos que prueban `pagos.test.ts` y
-- `ventaHistorialService.test.ts` del lado de la pantalla.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE resultado (
    n serial, caso text, esperado text, obtenido text, ok boolean
) ON COMMIT DROP;

CREATE FUNCTION pg_temp.verificar(p_caso text, p_esperado text, p_obtenido text)
RETURNS void LANGUAGE sql AS $$
    INSERT INTO resultado (caso, esperado, obtenido, ok)
    VALUES (p_caso, p_esperado, p_obtenido, p_esperado IS NOT DISTINCT FROM p_obtenido);
$$;

-- Una venta con el payload de la caja 1.1.0: los pagos van como se entregaron.
CREATE FUNCTION pg_temp.vender(p_usuario bigint, p_cantidad int, p_recibido numeric, p_tipo text, p_pagos jsonb)
RETURNS bigint LANGUAGE sql AS $$
    SELECT (public.registrar_venta_sesion(jsonb_build_object(
        'cabecera', jsonb_build_object(
            'total_pagado', p_cantidad * 10000,
            'monto_recibido', p_recibido,
            'tipo_pago', p_tipo,
            'id_usuario', p_usuario,
            'pagos', p_pagos),
        'lineas', jsonb_build_array(jsonb_build_object(
            'codigo_barras', 'PRUEBA-VUELTO', 'cantidad', p_cantidad, 'precio_unitario', 10000))
    ))->'venta'->>'id_venta')::bigint;
$$;

CREATE FUNCTION pg_temp.cajero(p_nombre text)
RETURNS bigint LANGUAGE sql AS $$
    INSERT INTO public.usuarios (nombre_empleado, contrasena_encriptada, rol)
    VALUES ('Prueba ' || p_nombre, 'x', 'cajero') RETURNING id_usuario;
$$;

INSERT INTO public.productos (codigo_barras, nombre, precio_venta, precio_costo, stock, iva)
VALUES ('PRUEBA-VUELTO', 'Yerba de prueba', 10000, 7000, 1000, 10);

-- ── 1. Un turno por caso ────────────────────────────────────────────────────
--
-- El cajero declara lo que de verdad queda en el cajón, así que la diferencia
-- tiene que ser cero siempre.

DO $casos$
DECLARE
    c   record;
    v_u bigint;
    v_a bigint;
    v_r jsonb;
BEGIN
    FOR c IN SELECT * FROM (VALUES
        ('exacto',                     1,  10000, 'efectivo', '[{"medio_pago":"efectivo","monto":10000}]',                                          10000),
        ('con vuelto',                 1,  50000, 'efectivo', '[{"medio_pago":"efectivo","monto":50000}]',                                          10000),
        ('dos billetes con vuelto',    1,  40000, 'efectivo', '[{"medio_pago":"efectivo","monto":20000},{"medio_pago":"efectivo","monto":20000}]',  10000),
        ('mixta exacta',               3,  30000, 'mixto',    '[{"medio_pago":"tarjeta","monto":20000},{"medio_pago":"efectivo","monto":10000}]',   10000),
        ('mixta con vuelto',           3,  70000, 'mixto',    '[{"medio_pago":"tarjeta","monto":20000},{"medio_pago":"efectivo","monto":50000}]',   10000),
        ('cheque con vuelto',          3, 100000, 'cheque',   '[{"medio_pago":"cheque","monto":100000}]',                                          -70000),
        ('mixta, vuelto > efectivo',   3,  55000, 'mixto',    '[{"medio_pago":"cheque","monto":50000},{"medio_pago":"efectivo","monto":5000}]',    -20000),
        ('tarjeta justa',              3,  30000, 'tarjeta',  '[{"medio_pago":"tarjeta","monto":30000}]',                                               0),
        ('fiada',                      3,  30000, 'credito',  '[{"medio_pago":"credito","monto":30000}]',                                               0),
        ('sin desglose',               1,  50000, 'efectivo', '[]',                                                                                 10000),
        ('pagos que ya vienen netos',  1,  50000, 'efectivo', '[{"medio_pago":"efectivo","monto":10000}]',                                          10000)
    ) AS t(caso, cantidad, recibido, tipo, pagos, queda)
    LOOP
        v_u := pg_temp.cajero(c.caso);
        v_a := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
        PERFORM pg_temp.vender(v_u, c.cantidad, c.recibido, c.tipo, c.pagos::jsonb);
        v_r := public.cerrar_caja(v_a, 100000 + c.queda, v_u);
        PERFORM pg_temp.verificar(c.caso || ': efectivo del turno', c.queda::text, v_r->>'total_efectivo');
        PERFORM pg_temp.verificar(c.caso || ': diferencia', '0', v_r->>'diferencia');
    END LOOP;
END
$casos$;

-- ── 2. Un turno entero, con todo mezclado ───────────────────────────────────

DO $turno$
DECLARE
    v_u  bigint := pg_temp.cajero('turno entero');
    v_a  bigint := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
    v_id bigint;
    v_r  jsonb;
BEGIN
    PERFORM pg_temp.vender(v_u, 1,  50000, 'efectivo', '[{"medio_pago":"efectivo","monto":50000}]');
    PERFORM pg_temp.vender(v_u, 3,  70000, 'mixto',    '[{"medio_pago":"tarjeta","monto":20000},{"medio_pago":"efectivo","monto":50000}]');
    PERFORM pg_temp.vender(v_u, 4, 100000, 'cheque',   '[{"medio_pago":"cheque","monto":100000}]');
    PERFORM pg_temp.vender(v_u, 5,  50000, 'efectivo', '[{"medio_pago":"efectivo","monto":50000}]');
    v_id := pg_temp.vender(v_u, 1, 20000, 'efectivo', '[{"medio_pago":"efectivo","monto":20000}]');
    PERFORM public.anular_venta(v_id);
    INSERT INTO public.movimientos_caja (id_arqueo, tipo, monto, concepto)
    VALUES (v_a, 'entrada', 30000, 'prueba'), (v_a, 'retirada', 25000, 'prueba');

    -- 10.000 + 10.000 − 60.000 + 50.000, y la anulada no cuenta.
    v_r := public.cerrar_caja(v_a, 115000, v_u);
    PERFORM pg_temp.verificar('turno: efectivo', '10000', v_r->>'total_efectivo');
    PERFORM pg_temp.verificar('turno: tarjeta', '20000', v_r->>'total_tarjeta');
    PERFORM pg_temp.verificar('turno: total vendido, sin vueltos', '130000', v_r->>'total_ventas');
    PERFORM pg_temp.verificar('turno: esperado = fondo + efectivo + entradas − retiros', '115000', v_r->>'esperado_efectivo');
    PERFORM pg_temp.verificar('turno: diferencia', '0', v_r->>'diferencia');
    PERFORM pg_temp.verificar('turno: los pagos guardados no se modifican', '50000',
        (SELECT max(p.monto)::text FROM public.pagos_venta p JOIN public.ventas v USING (id_venta)
          WHERE v.id_usuario = v_u AND p.medio_pago = 'efectivo'));
END
$turno$;

-- ── 3. Los permisos ─────────────────────────────────────────────────────────

SELECT pg_temp.verificar('permisos: anon no puede cerrar', 'false',
    has_function_privilege('anon', 'public.cerrar_caja(bigint, numeric, bigint)', 'EXECUTE')::text);
SELECT pg_temp.verificar('permisos: service_role puede', 'true',
    has_function_privilege('service_role', 'public.cerrar_caja(bigint, numeric, bigint)', 'EXECUTE')::text);

-- Con el token de un cajero. Falla si `cerrar_caja` pierde SECURITY DEFINER:
-- `authenticated` no puede escribir en `arqueos_caja`.
DO $token$
DECLARE v_u bigint := pg_temp.cajero('con token');
BEGIN
    PERFORM public.abrir_caja(100000, v_u);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('app_metadata',
        jsonb_build_object('rol', 'cajero', 'id_usuario', v_u))::text, true);
END
$token$;
GRANT ALL ON resultado, resultado_n_seq TO authenticated;
SET LOCAL ROLE authenticated;
SELECT pg_temp.vender(NULL, 1, 50000, 'efectivo', '[{"medio_pago":"efectivo","monto":50000}]') IS NOT NULL AS vendio;
SELECT pg_temp.verificar('permisos: un cajero con token cierra su caja y cuadra', '0',
    public.cerrar_caja(a.id_arqueo, 110000, a.id_usuario)->>'diferencia')
  FROM public.arqueos_caja a
 WHERE a.id_usuario = public.id_usuario_actual() AND a.estado = 'abierta';
RESET ROLE;
SELECT pg_temp.verificar('permisos: y el cierre quedó guardado', 'cerrada',
    (SELECT estado FROM public.arqueos_caja WHERE id_usuario = public.id_usuario_actual()));

SELECT CASE WHEN ok THEN 'bien' ELSE 'MAL' END AS estado, caso, esperado, obtenido
  FROM resultado ORDER BY n;

DO $final$
DECLARE v_mal int; v_total int;
BEGIN
    SELECT count(*) FILTER (WHERE NOT ok), count(*) INTO v_mal, v_total FROM resultado;
    IF v_mal > 0 THEN
        RAISE EXCEPTION '% de % comprobaciones no dieron', v_mal, v_total;
    END IF;
    RAISE NOTICE 'Las % comprobaciones dieron bien', v_total;
END
$final$;

ROLLBACK;
