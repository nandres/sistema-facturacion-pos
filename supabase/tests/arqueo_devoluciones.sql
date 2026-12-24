-- ============================================================================
-- Prueba de 20261224000001_devoluciones_en_el_arqueo.sql
--
-- SOLO EN UNA BASE LOCAL. Termina en ROLLBACK y no deja nada, pero consume
-- números de venta y de arqueo: en la base del comercio dejaría huecos.
--
-- Con un Postgres de Supabase que ya tenga todas las migraciones aplicadas:
--
--     docker exec -i <contenedor> psql -U postgres -d postgres \
--         -v ON_ERROR_STOP=1 < supabase/tests/arqueo_devoluciones.sql
--
-- Muestra una fila por comprobación y termina con error si alguna no da. Sin la
-- migración también llega al final: muestra en MAL cada caso que ella arregla.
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

CREATE FUNCTION pg_temp.usuario(p_nombre text)
RETURNS bigint LANGUAGE sql AS $$
    INSERT INTO public.usuarios (nombre_empleado, contrasena_encriptada, rol)
    VALUES ('Prueba ' || p_nombre, 'x', 'admin') RETURNING id_usuario;
$$;

-- Tres unidades de 10.000. `p_pagos` son los de la caja: lo que se entregó.
CREATE FUNCTION pg_temp.vender(p_usuario bigint, p_tipo text, p_pagos jsonb, p_cliente bigint DEFAULT NULL)
RETURNS bigint LANGUAGE sql AS $$
    SELECT (public.registrar_venta_sesion(jsonb_build_object(
        'cabecera', jsonb_build_object(
            'total_pagado', 30000,
            'monto_recibido', (SELECT sum((p->>'monto')::numeric) FROM jsonb_array_elements(p_pagos) p),
            'tipo_pago', p_tipo,
            'id_usuario', p_usuario,
            'id_cliente', p_cliente,
            'pagos', p_pagos),
        'lineas', '[{"codigo_barras":"PRUEBA-DEV","cantidad":3,"precio_unitario":10000}]'::jsonb
    ))->'venta'->>'id_venta')::bigint;
$$;

-- Sin medio es el pedido de una caja 1.1.0, que no lo manda.
CREATE FUNCTION pg_temp.devolver(p_venta bigint, p_usuario bigint, p_cantidad int, p_medio text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql AS $$
    SELECT public.crear_devolucion(jsonb_strip_nulls(jsonb_build_object(
        'id_venta', p_venta,
        'id_usuario', p_usuario,
        'medio_devolucion', p_medio,
        'lineas', jsonb_build_array(jsonb_build_object(
            'codigo_barras', 'PRUEBA-DEV', 'cantidad', p_cantidad, 'precio_unitario', 10000)))));
$$;

-- Lo que muestra la pantalla del turno. NULL si la base no tiene la función.
CREATE FUNCTION pg_temp.pantalla(p_arqueo bigint)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v jsonb;
BEGIN
    IF to_regprocedure('public.resumen_turno(bigint)') IS NOT NULL THEN
        EXECUTE 'SELECT public.resumen_turno($1)' INTO v USING p_arqueo;
    END IF;
    RETURN v;
END;
$$;

-- Cierra declarando lo que de verdad quedó en el cajón: la diferencia tiene que
-- ser cero, la pantalla tiene que haber dicho lo mismo que el cierre, y tiene
-- que valer la cuenta con la que la 1.1.0 decide si avisa que falta una
-- migración.
CREATE FUNCTION pg_temp.cerrar(p_caso text, p_arqueo bigint, p_usuario bigint, p_cajon numeric)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    v_antes jsonb := pg_temp.pantalla(p_arqueo);
    v_r     jsonb := public.cerrar_caja(p_arqueo, p_cajon, p_usuario);
    v_movs  numeric;
BEGIN
    SELECT coalesce(sum(CASE tipo WHEN 'entrada' THEN monto ELSE -monto END), 0) INTO v_movs
      FROM public.movimientos_caja WHERE id_arqueo = p_arqueo;
    PERFORM pg_temp.verificar(p_caso || ': diferencia', '0', v_r->>'diferencia');
    PERFORM pg_temp.verificar(p_caso || ': la pantalla dice lo mismo que el cierre',
        v_r->>'esperado_efectivo', v_antes->>'esperado_efectivo');
    PERFORM pg_temp.verificar(p_caso || ': la 1.1.0 no avisa de más', v_r->>'esperado_efectivo',
        ((v_r->>'fondo_inicial')::numeric + (v_r->>'total_efectivo')::numeric + v_movs)::text);
END;
$$;

INSERT INTO public.productos (codigo_barras, nombre, precio_venta, precio_costo, stock, iva)
VALUES ('PRUEBA-DEV', 'Yerba de prueba', 10000, 7000, 100000, 10);

-- ── 1. Un turno por caso ────────────────────────────────────────────────────
--
-- Fondo de 100.000 y una venta de 30.000. `ayer` la pasa a un turno anterior.
-- Los pasos se hacen en orden: una cantidad es una devolución, `anular` es el
-- botón. `queda` es lo que hay en el cajón contando los billetes.

DO $casos$
DECLARE
    c      record;
    p      jsonb;
    v_u    bigint;
    v_a    bigint;
    v_v    bigint;
    v_s    numeric;
    v_vuelve numeric;
    EF  constant jsonb := '[{"medio_pago":"efectivo","monto":30000}]';
    BIL constant jsonb := '[{"medio_pago":"efectivo","monto":50000}]';
    TJ  constant jsonb := '[{"medio_pago":"tarjeta","monto":30000}]';
    MX  constant jsonb := '[{"medio_pago":"tarjeta","monto":20000},{"medio_pago":"efectivo","monto":10000}]';
    CH  constant jsonb := '[{"medio_pago":"cheque","monto":100000}]';
BEGIN
    FOR c IN SELECT * FROM (VALUES
        ('efectivo, una parte',                         false, 'efectivo', EF,  '[1]'::jsonb,                          120000),
        ('efectivo, dos partes',                        false, 'efectivo', EF,  '[1,1]',                               110000),
        ('efectivo, todo',                              false, 'efectivo', EF,  '[3]',                                 100000),
        ('efectivo, todo en dos veces',                 false, 'efectivo', EF,  '[1,2]',                               100000),
        ('efectivo, una parte y Anular',                false, 'efectivo', EF,  '[1,"anular"]',                        100000),
        ('efectivo, Anular',                            false, 'efectivo', EF,  '["anular"]',                          100000),
        ('con vuelto, una parte',                       false, 'efectivo', BIL, '[1]',                                 120000),
        ('con vuelto, todo en dos veces',               false, 'efectivo', BIL, '[1,2]',                               100000),
        ('de otro turno, una parte',                    true,  'efectivo', EF,  '[1]',                                  90000),
        ('de otro turno, todo',                         true,  'efectivo', EF,  '[3]',                                  70000),
        ('de otro turno, todo en dos veces',            true,  'efectivo', EF,  '[1,2]',                                70000),
        ('de otro turno, Anular',                       true,  'efectivo', EF,  '["anular"]',                           70000),
        ('de otro turno, una parte y Anular',           true,  'efectivo', EF,  '[1,"anular"]',                         70000),
        ('de otro turno con vuelto, Anular',            true,  'efectivo', BIL, '["anular"]',                           70000),
        ('tarjeta, una parte a la tarjeta',             false, 'tarjeta',  TJ,  '[1]',                                 100000),
        ('tarjeta, una parte en efectivo',              false, 'tarjeta',  TJ,  '[[1,"efectivo"]]',                     90000),
        ('tarjeta, todo en efectivo',                   false, 'tarjeta',  TJ,  '[[3,"efectivo"]]',                     70000),
        ('tarjeta, parte en efectivo y resto a ella',   false, 'tarjeta',  TJ,  '[[1,"efectivo"],[2,"tarjeta"]]',       90000),
        ('tarjeta, parte en efectivo y Anular',         false, 'tarjeta',  TJ,  '[[1,"efectivo"],"anular"]',            90000),
        ('tarjeta de otro turno, todo en efectivo',     true,  'tarjeta',  TJ,  '[[3,"efectivo"]]',                     70000),
        ('tarjeta de otro turno, Anular',               true,  'tarjeta',  TJ,  '["anular"]',                          100000),
        ('efectivo, una parte por transferencia',       false, 'efectivo', EF,  '[[1,"transferencia"]]',               130000),
        ('efectivo, todo por transferencia',            false, 'efectivo', EF,  '[[3,"transferencia"]]',               130000),
        ('efectivo, parte por transferencia y Anular',  true,  'efectivo', EF,  '[[1,"transferencia"],"anular"]',       80000),
        ('mixta, una parte',                            false, 'mixto',    MX,  '[1]',                                 100000),
        ('mixta, una parte y Anular',                   false, 'mixto',    MX,  '[1,"anular"]',                        100000),
        ('mixta de otro turno, Anular',                 true,  'mixto',    MX,  '["anular"]',                           90000),
        ('cheque con vuelto, una parte',                false, 'cheque',   CH,  '[1]',                                  20000),
        ('cheque con vuelto, todo en efectivo',         false, 'cheque',   CH,  '[3]',                                      0),
        ('cheque con vuelto, Anular',                   false, 'cheque',   CH,  '["anular"]',                          100000),
        ('cheque de otro turno, Anular',                true,  'cheque',   CH,  '["anular"]',                          170000)
    ) AS t(caso, ayer, tipo, pagos, pasos, queda)
    LOOP
        v_u := pg_temp.usuario(c.caso);
        v_a := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
        SELECT stock INTO v_s FROM public.productos WHERE codigo_barras = 'PRUEBA-DEV';
        v_v := pg_temp.vender(v_u, c.tipo, c.pagos);
        IF c.ayer THEN
            UPDATE public.ventas SET fecha_hora = now() - interval '1 day' WHERE id_venta = v_v;
        END IF;

        v_vuelve := 0;
        FOR p IN SELECT * FROM jsonb_array_elements(c.pasos)
        LOOP
            IF p = '"anular"'::jsonb THEN
                PERFORM public.anular_venta_sesion(v_v);
                v_vuelve := 3;
            ELSIF jsonb_typeof(p) = 'array' THEN
                PERFORM pg_temp.devolver(v_v, v_u, (p->>0)::int, p->>1);
                v_vuelve := v_vuelve + (p->>0)::int;
            ELSE
                PERFORM pg_temp.devolver(v_v, v_u, p::text::int);
                v_vuelve := v_vuelve + p::text::int;
            END IF;
        END LOOP;

        PERFORM pg_temp.verificar(c.caso || ': stock', (v_s - 3 + v_vuelve)::int::text,
            (SELECT stock::int::text FROM public.productos WHERE codigo_barras = 'PRUEBA-DEV'));
        PERFORM pg_temp.cerrar(c.caso, v_a, v_u, c.queda);
    END LOOP;
END
$casos$;

-- ── 2. Una parte en un turno y el resto en el siguiente ─────────────────────

DO $turnos$
DECLARE
    v_u  bigint := pg_temp.usuario('dos turnos');
    v_a1 bigint := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
    v_a2 bigint;
    v_v  bigint := pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
    v_cerrado jsonb;
BEGIN
    PERFORM pg_temp.devolver(v_v, v_u, 1);
    PERFORM pg_temp.cerrar('dos turnos: el primero', v_a1, v_u, 120000);
    SELECT to_jsonb(a) INTO v_cerrado FROM public.arqueos_caja a WHERE id_arqueo = v_a1;
    UPDATE public.ventas SET fecha_hora = now() - interval '1 day' WHERE id_venta = v_v;

    v_a2 := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
    PERFORM pg_temp.devolver(v_v, v_u, 2);
    PERFORM pg_temp.cerrar('dos turnos: el segundo', v_a2, v_u, 80000);
    PERFORM pg_temp.verificar('dos turnos: el arqueo cerrado no se toca', v_cerrado::text,
        (SELECT to_jsonb(a)::text FROM public.arqueos_caja a WHERE id_arqueo = v_a1));
END
$turnos$;

-- ── 3. La venta de otro cajero ──────────────────────────────────────────────
--
-- La plata sale del cajón de quien devuelve; en el de quien vendió sigue estando
-- lo que cobró.

DO $otro$
DECLARE
    c      record;
    v_ana  bigint;
    v_beto bigint;
    v_aa   bigint;
    v_ab   bigint;
    v_v    bigint;
BEGIN
    FOR c IN SELECT * FROM (VALUES ('una parte', 1, 90000), ('todo', 3, 70000)) AS t(caso, cantidad, queda)
    LOOP
        v_ana  := pg_temp.usuario('Ana ' || c.caso);
        v_beto := pg_temp.usuario('Beto ' || c.caso);
        v_aa := (public.abrir_caja(100000, v_ana)->>'id_arqueo')::bigint;
        v_ab := (public.abrir_caja(100000, v_beto)->>'id_arqueo')::bigint;
        v_v  := pg_temp.vender(v_ana, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
        PERFORM pg_temp.devolver(v_v, v_beto, c.cantidad);
        PERFORM pg_temp.cerrar('vende Ana, devuelve Beto ' || c.caso || ': caja de Ana', v_aa, v_ana, 130000);
        PERFORM pg_temp.cerrar('vende Ana, devuelve Beto ' || c.caso || ': caja de Beto', v_ab, v_beto, c.queda);
    END LOOP;
END
$otro$;

-- ── 4. Sin caja abierta ─────────────────────────────────────────────────────

DO $sin_caja$
DECLARE
    v_u bigint := pg_temp.usuario('sin caja');
    v_v bigint := pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
    v_antes bigint := (SELECT count(*) FROM public.movimientos_caja);
    v_r jsonb;
BEGIN
    v_r := pg_temp.devolver(v_v, v_u, 1);
    PERFORM pg_temp.verificar('sin caja abierta: la devolución se registra', '10000', v_r->>'total_devuelto');
    PERFORM pg_temp.verificar('sin caja abierta: y lo avisa', 'false', v_r->>'caja_abierta');
    PERFORM pg_temp.verificar('sin caja abierta: no entra en ningún arqueo', v_antes::text,
        (SELECT count(*)::text FROM public.movimientos_caja));
END
$sin_caja$;

-- ── 5. La fiada baja la deuda y no toca el cajón ────────────────────────────

DO $fiada$
DECLARE
    c   record;
    p   jsonb;
    v_u bigint;
    v_a bigint;
    v_v bigint;
    v_c bigint;
BEGIN
    FOR c IN SELECT * FROM (VALUES
        ('fiada, una parte',                 '[1]'::jsonb,                 70000, 100000),
        ('fiada, todo',                      '[3]',                        50000, 100000),
        ('fiada, todo en dos veces',         '[1,2]',                      50000, 100000),
        ('fiada, una parte y Anular',        '[1,"anular"]',               50000, 100000),
        ('fiada, una parte en efectivo',     '[[1,"efectivo"]]',           80000,  90000),
        ('fiada, efectivo y Anular',         '[[1,"efectivo"],"anular"]',  60000,  90000),
        ('fiada, efectivo y resto a deuda',  '[[1,"efectivo"],2]',         60000,  90000)
    ) AS t(caso, pasos, deuda, queda)
    LOOP
        v_u := pg_temp.usuario(c.caso);
        v_a := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
        -- Ya debía 50.000 de otra compra, que no se tiene que mover.
        INSERT INTO public.clientes (nombre, limite_credito, saldo_deudor)
        VALUES ('Cliente ' || c.caso, 1000000, 50000) RETURNING id_cliente INTO v_c;
        v_v := pg_temp.vender(v_u, 'credito', '[{"medio_pago":"credito","monto":30000}]', v_c);

        FOR p IN SELECT * FROM jsonb_array_elements(c.pasos)
        LOOP
            IF p = '"anular"'::jsonb THEN
                PERFORM public.anular_venta_sesion(v_v);
            ELSIF jsonb_typeof(p) = 'array' THEN
                PERFORM pg_temp.devolver(v_v, v_u, (p->>0)::int, p->>1);
            ELSE
                PERFORM pg_temp.devolver(v_v, v_u, p::text::int);
            END IF;
        END LOOP;

        PERFORM pg_temp.verificar(c.caso || ': deuda', c.deuda::text,
            (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_c));
        PERFORM pg_temp.verificar(c.caso || ': la cuenta corriente explica el saldo', c.deuda::text,
            (SELECT (50000 + sum(CASE WHEN concepto = 'Compra a crédito' THEN monto ELSE -monto END))::text
               FROM public.pagos_cliente WHERE id_cliente = v_c));
        PERFORM pg_temp.cerrar(c.caso, v_a, v_u, c.queda);
    END LOOP;
END
$fiada$;

-- ── 6. Las devoluciones anteriores a la migración ───────────────────────────
--
-- No tienen medio ni movimiento. Si el cajero cargó el retiro a mano, la caja
-- sigue cuadrando, y anular después lo que quedaba también.

DO $viejas$
DECLARE
    c   record;
    v_u bigint;
    v_a bigint;
    v_v bigint;
    v_d bigint;
    v_s numeric;
BEGIN
    FOR c IN SELECT * FROM (VALUES ('devolución vieja con retiro a mano', false, 120000, 1),
                                   ('devolución vieja con retiro y Anular', true, 100000, 3)) AS t(caso, anula, queda, vuelve)
    LOOP
        v_u := pg_temp.usuario(c.caso);
        v_a := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
        SELECT stock INTO v_s FROM public.productos WHERE codigo_barras = 'PRUEBA-DEV';
        v_v := pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
        INSERT INTO public.devoluciones (id_venta, id_usuario, total_devuelto)
        VALUES (v_v, v_u, 10000) RETURNING id_devolucion INTO v_d;
        INSERT INTO public.detalle_devoluciones (id_devolucion, codigo_barras, cantidad, precio_unitario)
        VALUES (v_d, 'PRUEBA-DEV', 1, 10000);
        UPDATE public.productos SET stock = stock + 1 WHERE codigo_barras = 'PRUEBA-DEV';
        PERFORM public.registrar_movimiento_caja(v_a, 'retirada', 10000, 'devolución');
        IF c.anula THEN PERFORM public.anular_venta_sesion(v_v); END IF;
        PERFORM pg_temp.verificar(c.caso || ': stock', (v_s - 3 + c.vuelve)::int::text,
            (SELECT stock::int::text FROM public.productos WHERE codigo_barras = 'PRUEBA-DEV'));
        PERFORM pg_temp.cerrar(c.caso, v_a, v_u, c.queda);
    END LOOP;
END
$viejas$;

-- ── 7. Un turno de 1.001 ventas ─────────────────────────────────────────────
--
-- Más que las 500 que pedía la pantalla y que las 1.000 filas que entrega
-- PostgREST como máximo.

DO $grande$
DECLARE
    v_u bigint := pg_temp.usuario('turno grande');
    v_a bigint := (public.abrir_caja(0, v_u)->>'id_arqueo')::bigint;
BEGIN
    FOR i IN 1..1001 LOOP
        PERFORM pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
    END LOOP;
    PERFORM pg_temp.verificar('1.001 ventas: la pantalla las suma todas', '30030000',
        pg_temp.pantalla(v_a)->>'total_efectivo');
    PERFORM pg_temp.cerrar('1.001 ventas', v_a, v_u, 30030000);
END
$grande$;

-- ── 8. Lo que ve el cajero y lo que se rechaza ──────────────────────────────

DO $detalle$
DECLARE
    v_u bigint := pg_temp.usuario('detalle');
    v_a bigint := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
    v_v bigint := pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
    v_r jsonb;
    v_e text;
BEGIN
    v_r := pg_temp.devolver(v_v, v_u, 1);
    PERFORM pg_temp.verificar('la respuesta dice cuánto se anotó', '-10000', v_r->>'movimiento_caja');
    PERFORM pg_temp.verificar('el retiro aparece en la lista del turno',
        'retirada 10000 Devolución de la venta N.º ' || v_v,
        (SELECT concat_ws(' ', m->>'tipo', m->>'monto', m->>'concepto')
           FROM jsonb_array_elements(public.listar_movimientos_caja(v_a)) m));

    v_e := 'no se rechazó';
    BEGIN PERFORM pg_temp.devolver(v_v, v_u, 1, 'cheque');
    EXCEPTION WHEN sqlstate 'P0001' THEN v_e := 'rechazado'; END;
    PERFORM pg_temp.verificar('un medio que no existe', 'rechazado', v_e);

    v_e := 'no se rechazó';
    BEGIN PERFORM pg_temp.devolver(v_v, v_u, 1, 'credito');
    EXCEPTION WHEN sqlstate 'P0001' THEN v_e := 'rechazado'; END;
    PERFORM pg_temp.verificar('descontar de la deuda una venta que no fue fiada', 'rechazado', v_e);

    PERFORM pg_temp.cerrar('detalle', v_a, v_u, 120000);
    v_e := 'no se rechazó';
    BEGIN PERFORM pg_temp.pantalla(v_a);
    EXCEPTION WHEN sqlstate 'P0001' THEN v_e := 'rechazado'; END;
    PERFORM pg_temp.verificar('el resumen de una caja cerrada', 'rechazado', v_e);
END
$detalle$;

-- ── 9. Lo que se vendió por peso ────────────────────────────────────────────
--
-- Devolverlo, junto o de a uno, tiene que dar justo lo que se cobró. En una venta
-- los dos productos redondean para arriba (31.765,5 y 11.992,5) y en la otra para
-- abajo (31.730,4 y 11.390,4).

INSERT INTO public.productos (codigo_barras, nombre, precio_venta, precio_costo, stock, iva)
VALUES ('PRUEBA-QUESO', 'Queso de prueba', 90500, 70000, 1000, 10),
       ('PRUEBA-JAMON', 'Jamón de prueba', 97500, 70000, 1000, 10);

DO $peso$
DECLARE
    c       record;
    p       jsonb;
    v_caso  text;
    v_queso jsonb;
    v_jamon jsonb;
    v_u bigint;
    v_a bigint;
    v_c bigint;
    v_v bigint;
BEGIN
    FOR c IN
        SELECT * FROM (VALUES
            ('para arriba', 90500, 0.123, 97500, 43758),
            ('para abajo',  90400, 0.126, 90400, 43121)
        ) AS v(redondea, precio_queso, kilos_jamon, precio_jamon, total),
        (VALUES ('efectivo'), ('credito')) AS m(tipo),
        (VALUES ('todo'), ('de a uno')) AS d(como)
    LOOP
        v_caso  := format('por peso %s, %s, %s', c.redondea, c.tipo, c.como);
        v_queso := jsonb_build_object('codigo_barras', 'PRUEBA-QUESO', 'cantidad', 0.351, 'precio_unitario', c.precio_queso);
        v_jamon := jsonb_build_object('codigo_barras', 'PRUEBA-JAMON', 'cantidad', c.kilos_jamon, 'precio_unitario', c.precio_jamon);
        v_u := pg_temp.usuario(v_caso);
        v_a := (public.abrir_caja(100000, v_u)->>'id_arqueo')::bigint;
        INSERT INTO public.clientes (nombre, limite_credito, saldo_deudor)
        VALUES ('Cliente ' || v_caso, 1000000, 50000) RETURNING id_cliente INTO v_c;
        v_v := (public.registrar_venta_sesion(jsonb_build_object(
            'cabecera', jsonb_build_object(
                'total_pagado', c.total, 'monto_recibido', c.total, 'tipo_pago', c.tipo, 'id_usuario', v_u,
                'id_cliente', CASE c.tipo WHEN 'credito' THEN v_c END,
                'pagos', jsonb_build_array(jsonb_build_object('medio_pago', c.tipo, 'monto', c.total))),
            'lineas', jsonb_build_array(v_queso, v_jamon)
        ))->'venta'->>'id_venta')::bigint;

        FOR p IN SELECT * FROM jsonb_array_elements(CASE c.como
            WHEN 'todo' THEN jsonb_build_array(jsonb_build_array(v_queso, v_jamon))
            ELSE jsonb_build_array(jsonb_build_array(v_queso), jsonb_build_array(v_jamon)) END)
        LOOP
            PERFORM public.crear_devolucion(jsonb_build_object('id_venta', v_v, 'id_usuario', v_u, 'lineas', p));
        END LOOP;

        PERFORM pg_temp.verificar(v_caso || ': se devuelve lo cobrado', c.total::text,
            (SELECT sum(total_devuelto)::text FROM public.devoluciones WHERE id_venta = v_v));
        PERFORM pg_temp.verificar(v_caso || ': la deuda queda como estaba', '50000',
            (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_c));
        PERFORM pg_temp.cerrar(v_caso, v_a, v_u, 100000);
    END LOOP;
END
$peso$;

-- ── 10. Los permisos ────────────────────────────────────────────────────────

SELECT pg_temp.verificar('permisos: ' || f.rol || ' en ' || f.funcion, f.puede::text,
           has_function_privilege(f.rol, to_regprocedure('public.' || f.funcion), 'EXECUTE')::text)
  FROM (VALUES
    ('anon',          'cerrar_caja(bigint, numeric, bigint)',                false),
    ('anon',          'crear_devolucion(jsonb)',                             false),
    ('anon',          'anular_venta(bigint)',                                false),
    ('anon',          'resumen_turno(bigint)',                               false),
    ('anon',          'anular_venta_en_caja(bigint, bigint, numeric)',       false),
    ('anon',          'anotar_movimiento_de_venta(bigint, bigint, numeric, text)', false),
    ('authenticated', 'anular_venta(bigint)',                                false),
    ('authenticated', 'anular_venta_en_caja(bigint, bigint, numeric)',       false),
    ('authenticated', 'anotar_movimiento_de_venta(bigint, bigint, numeric, text)', false),
    ('authenticated', 'crear_devolucion(jsonb)',                             true),
    ('authenticated', 'resumen_turno(bigint)',                               true),
    ('authenticated', 'cerrar_caja(bigint, numeric, bigint)',                true),
    ('service_role',  'crear_devolucion(jsonb)',                             true),
    ('service_role',  'resumen_turno(bigint)',                               true)
  ) AS f(rol, funcion, puede);

-- Con el token de un administrador, que es quien devuelve y anula. Falla si
-- `cerrar_caja` o `crear_devolucion` pierden SECURITY DEFINER: `authenticated` no
-- puede escribir en esas tablas. El pedido dice que devuelve otro: manda el token.
DO $token$
DECLARE
    v_u    bigint := pg_temp.usuario('con token');
    v_otro bigint := pg_temp.usuario('otro');
    v_v    bigint;
BEGIN
    PERFORM public.abrir_caja(100000, v_u);
    PERFORM public.abrir_caja(100000, v_otro);
    v_v := pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]');
    PERFORM set_config('prueba.venta', v_v::text, true);
    PERFORM set_config('prueba.vieja', pg_temp.vender(v_u, 'efectivo', '[{"medio_pago":"efectivo","monto":30000}]')::text, true);
    UPDATE public.ventas SET fecha_hora = now() - interval '1 day'
     WHERE id_venta = current_setting('prueba.vieja')::bigint;
    PERFORM set_config('prueba.otro', v_otro::text, true);
    PERFORM set_config('request.jwt.claims', jsonb_build_object('app_metadata',
        jsonb_build_object('rol', 'admin', 'id_usuario', v_u))::text, true);
END
$token$;
GRANT ALL ON resultado, resultado_n_seq TO authenticated;
SET LOCAL ROLE authenticated;
SELECT pg_temp.devolver(current_setting('prueba.venta')::bigint, current_setting('prueba.otro')::bigint, 1) IS NOT NULL AS devolvio;
SELECT public.anular_venta_sesion(current_setting('prueba.vieja')::bigint) IS NOT NULL AS anulo;
SELECT pg_temp.cerrar('con token', a.id_arqueo, a.id_usuario, 90000)
  FROM public.arqueos_caja a
 WHERE a.id_usuario = public.id_usuario_actual() AND a.estado = 'abierta';
RESET ROLE;
SELECT pg_temp.verificar('con token: la devolución queda a nombre de quien ingresó',
    public.id_usuario_actual()::text,
    (SELECT id_usuario::text FROM public.devoluciones WHERE id_venta = current_setting('prueba.venta')::bigint));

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
