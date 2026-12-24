-- ============================================================================
-- Prueba de 20261222000001_venta_offline_completa.sql
--
-- SOLO EN UNA BASE LOCAL. Termina en ROLLBACK y no deja nada, pero consume
-- números de venta y de arqueo: en la base del comercio dejaría huecos.
--
-- Con un Postgres de Supabase que ya tenga todas las migraciones aplicadas:
--
--     docker exec -i <contenedor> psql -U postgres -d postgres \
--         -v ON_ERROR_STOP=1 < supabase/tests/venta_offline.sql
--
-- Muestra una fila por comprobación y termina con error si alguna no da.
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

-- El payload como lo arma la caja. `p_extra` pisa o agrega campos de cabecera,
-- que es donde difieren el formato de la 1.1.0 y el nuevo.
CREATE FUNCTION pg_temp.venta(p_cantidad int, p_tipo text, p_usuario bigint, p_extra jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE sql AS $$
    SELECT public.registrar_venta_sesion(jsonb_build_object(
        'cabecera', jsonb_build_object(
            'total_pagado', p_cantidad * 10000,
            'monto_recibido', p_cantidad * 10000,
            'tipo_pago', p_tipo,
            'id_usuario', p_usuario,
            'pagos', jsonb_build_array(jsonb_build_object(
                'medio_pago', p_tipo, 'monto', p_cantidad * 10000))
        ) || p_extra,
        'lineas', jsonb_build_array(jsonb_build_object(
            'codigo_barras', 'PRUEBA-OFFLINE', 'cantidad', p_cantidad, 'precio_unitario', 10000))));
$$;

-- Una venta de productos pesados: `p_lineas` son pares de kilos y precio, y el
-- total va como lo manda la caja. Devuelve el total, lo recibido y lo pagado que
-- quedaron guardados, o el código del rechazo.
CREATE FUNCTION pg_temp.pesada(p_total numeric, p_lineas jsonb, p_extra jsonb DEFAULT '{}')
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
    v_r jsonb;
BEGIN
    v_r := public.registrar_venta_sesion(jsonb_build_object(
        'cabecera', jsonb_build_object(
            'total_pagado', p_total,
            'monto_recibido', p_total,
            'tipo_pago', 'efectivo',
            'pagos', jsonb_build_array(jsonb_build_object('medio_pago', 'efectivo', 'monto', p_total))
        ) || p_extra,
        'lineas', (SELECT jsonb_agg(jsonb_build_object(
            'codigo_barras', 'PRUEBA-OFFLINE', 'cantidad', l->0, 'precio_unitario', l->1))
            FROM jsonb_array_elements(p_lineas) l)));
    RETURN (SELECT concat_ws(' / ', v.total_pagado, v.monto_recibido, sum(p.monto))
              FROM public.ventas v JOIN public.pagos_venta p USING (id_venta)
             WHERE v.id_venta = (v_r->'venta'->>'id_venta')::bigint
             GROUP BY v.id_venta);
EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE;
END;
$$;

DO $prueba$
DECLARE
    v_ana    bigint;
    v_beto   bigint;
    v_cli    bigint;
    v_ayer   timestamptz := now() - interval '20 hours';
    v_viejo  bigint;
    v_hoy    bigint;
    v_antes  jsonb;
    v_r      jsonb;
    v_id     bigint;
    v_stock  numeric;
    v_saldo  numeric;
    v_codigo text;
BEGIN
    INSERT INTO public.usuarios (nombre_empleado, contrasena_encriptada, rol)
    VALUES ('Prueba Ana', 'x', 'cajero') RETURNING id_usuario INTO v_ana;
    INSERT INTO public.usuarios (nombre_empleado, contrasena_encriptada, rol)
    VALUES ('Prueba Beto', 'x', 'cajero') RETURNING id_usuario INTO v_beto;
    INSERT INTO public.productos (codigo_barras, nombre, precio_venta, precio_costo, stock, iva)
    VALUES ('PRUEBA-OFFLINE', 'Yerba de prueba', 10000, 7000, 1000, 10);
    INSERT INTO public.clientes (nombre, limite_credito, saldo_deudor)
    VALUES ('Cliente de prueba', 50000, 0) RETURNING id_cliente INTO v_cli;

    -- Dos turnos de Ana: el de ayer, ya cerrado con el sobrante de la venta que
    -- todavía no había llegado, y el de hoy, abierto hace dos horas.
    v_viejo := (public.abrir_caja(100000, v_ana)->>'id_arqueo')::bigint;
    PERFORM public.cerrar_caja(v_viejo, 110000, v_ana);
    UPDATE public.arqueos_caja
       SET fecha_apertura = now() - interval '26 hours', fecha_cierre = now() - interval '16 hours'
     WHERE id_arqueo = v_viejo;
    v_hoy := (public.abrir_caja(100000, v_ana)->>'id_arqueo')::bigint;
    UPDATE public.arqueos_caja SET fecha_apertura = now() - interval '2 hours' WHERE id_arqueo = v_hoy;
    SELECT to_jsonb(a) INTO v_antes FROM public.arqueos_caja a WHERE id_arqueo = v_viejo;

    -- ── 1. La fecha ─────────────────────────────────────────────────────────

    v_r := pg_temp.venta(1, 'efectivo', v_ana,
        jsonb_build_object('referencia_externa', 'prueba-fecha', 'fecha_hora', v_ayer));
    PERFORM pg_temp.verificar('fecha: la encolada queda con la hora del cobro',
        v_ayer::text, (v_r->'venta'->>'fecha_hora')::timestamptz::text);
    PERFORM pg_temp.verificar('fecha: y guarda cuándo llegó a la base',
        now()::text, (v_r->'venta'->>'registrada_en')::timestamptz::text);

    v_r := pg_temp.venta(1, 'efectivo', v_ana,
        jsonb_build_object('referencia_externa', 'prueba-turno', 'fecha_hora', now() - interval '1 hour'));

    v_r := pg_temp.venta(1, 'efectivo', v_beto);
    PERFORM pg_temp.verificar('fecha: sin fecha (caja 1.1.0) usa la de la base',
        now()::text, (v_r->'venta'->>'fecha_hora')::timestamptz::text);

    v_r := pg_temp.venta(1, 'efectivo', v_beto,
        jsonb_build_object('referencia_externa', 'prueba-futura', 'fecha_hora', now() + interval '3 days'));
    PERFORM pg_temp.verificar('fecha: una futura no se acepta, usa la de la base',
        now()::text, (v_r->'venta'->>'fecha_hora')::timestamptz::text);

    v_r := public.cerrar_caja(v_hoy, 110000, v_ana);
    PERFORM pg_temp.verificar('arqueo: el turno de hoy suma solo la offline de hoy',
        '10000', v_r->>'total_efectivo');
    PERFORM pg_temp.verificar('arqueo: el turno de hoy cuadra', '0', v_r->>'diferencia');
    PERFORM pg_temp.verificar('arqueo: el cierre viejo queda idéntico', 'true',
        (SELECT (to_jsonb(a) = v_antes)::text FROM public.arqueos_caja a WHERE id_arqueo = v_viejo));

    -- La consulta que explica el sobrante de un cierre viejo. Va dinámica para
    -- que, sin la migración, falle esta comprobación y no la prueba entera.
    BEGIN
        EXECUTE 'SELECT sum(v.total_pagado) FROM public.ventas v
                   JOIN public.arqueos_caja a ON a.id_usuario = v.id_usuario
                    AND v.fecha_hora BETWEEN a.fecha_apertura AND a.fecha_cierre
                    AND v.registrada_en > a.fecha_cierre
                  WHERE a.id_arqueo = $1' INTO v_saldo USING v_viejo;
    EXCEPTION WHEN undefined_column THEN
        v_saldo := NULL;
    END;
    PERFORM pg_temp.verificar('arqueo: las que llegaron tarde explican el sobrante',
        '10000', v_saldo::text);

    -- ── 2. El cliente de la fiada ───────────────────────────────────────────

    v_r  := pg_temp.venta(2, 'credito', v_ana, jsonb_build_object(
        'referencia_externa', 'prueba-fiada', 'id_cliente', v_cli, 'fecha_hora', v_ayer));
    v_id := (v_r->'venta'->>'id_venta')::bigint;
    PERFORM pg_temp.verificar('fiada: queda a nombre del cliente',
        v_cli::text, v_r->'venta'->>'id_cliente');
    PERFORM pg_temp.verificar('fiada: la deuda se carga en el saldo', '20000',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));
    PERFORM pg_temp.verificar('fiada: con un movimiento, en la fecha del cobro', v_ayer::text,
        (SELECT string_agg(fecha_hora::text, ' + ') FROM public.pagos_cliente WHERE id_venta = v_id));
    PERFORM pg_temp.verificar('fiada: la respuesta avisa que la deuda ya está cargada',
        '20000', v_r->'fiado'->>'monto');

    v_r := pg_temp.venta(2, 'credito', v_ana, jsonb_build_object(
        'referencia_externa', 'prueba-fiada', 'id_cliente', v_cli, 'fecha_hora', v_ayer));
    PERFORM pg_temp.verificar('fiada: el reintento devuelve la misma venta',
        v_id::text, v_r->'venta'->>'id_venta');
    PERFORM pg_temp.verificar('fiada: el reintento no carga la deuda otra vez', '20000',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));
    PERFORM pg_temp.verificar('fiada: el reintento también avisa que ya está cargada',
        '20000', v_r->'fiado'->>'monto');

    PERFORM public.anular_venta(v_id);
    PERFORM pg_temp.verificar('fiada: anularla devuelve la deuda', '0',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));

    -- El límite es 50.000. En línea, 60.000 no entra y no deja rastro.
    SELECT stock INTO v_stock FROM public.productos WHERE codigo_barras = 'PRUEBA-OFFLINE';
    v_codigo := 'sin error';
    BEGIN
        PERFORM pg_temp.venta(6, 'credito', v_ana, jsonb_build_object(
            'referencia_externa', 'prueba-limite-linea', 'id_cliente', v_cli));
    EXCEPTION WHEN OTHERS THEN
        v_codigo := SQLSTATE;
    END;
    PERFORM pg_temp.verificar('límite: en línea se rechaza', 'P0005', v_codigo);
    PERFORM pg_temp.verificar('límite: y no descuenta stock ni deja la venta', v_stock::text || ' / 0',
        (SELECT stock::text FROM public.productos WHERE codigo_barras = 'PRUEBA-OFFLINE') || ' / ' ||
        (SELECT count(*)::text FROM public.ventas WHERE referencia_externa = 'prueba-limite-linea'));

    -- La misma, desde la cola: la mercadería ya salió, así que se carga igual.
    PERFORM pg_temp.venta(6, 'credito', v_ana, jsonb_build_object(
        'referencia_externa', 'prueba-limite-cola', 'id_cliente', v_cli, 'fecha_hora', v_ayer));
    PERFORM pg_temp.verificar('límite: desde la cola se carga igual', '60000',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));
    UPDATE public.clientes SET saldo_deudor = 0 WHERE id_cliente = v_cli;

    -- El formato de la 1.1.0: la venta entra sin cliente y la caja carga la
    -- deuda en una segunda llamada. Tiene que seguir sumando una sola vez.
    v_r := pg_temp.venta(1, 'credito', v_ana);
    PERFORM pg_temp.verificar('1.1.0: la fiada sin cliente sigue entrando', 'null', (v_r->'fiado')::text);
    PERFORM public.registrar_compra_fiado(v_cli, (v_r->'venta'->>'id_venta')::bigint, 10000);
    PERFORM pg_temp.verificar('1.1.0: su segunda llamada carga la deuda una vez', '10000',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));

    PERFORM pg_temp.venta(1, 'efectivo', v_ana, jsonb_build_object('id_cliente', v_cli));
    PERFORM pg_temp.verificar('contado: con cliente no genera deuda', '10000',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));

    -- ── 3. La referencia ────────────────────────────────────────────────────

    SELECT stock INTO v_stock FROM public.productos WHERE codigo_barras = 'PRUEBA-OFFLINE';
    v_id := (pg_temp.venta(1, 'efectivo', v_ana,
        '{"referencia_externa": "prueba-ref"}')->'venta'->>'id_venta')::bigint;
    v_r  := pg_temp.venta(1, 'efectivo', v_ana,
        jsonb_build_object('referencia_externa', 'prueba-ref', 'fecha_hora', now() - interval '1 minute'));
    PERFORM pg_temp.verificar('referencia: en línea y después desde la cola es una sola venta',
        v_id::text, v_r->'venta'->>'id_venta');
    PERFORM pg_temp.verificar('referencia: y el stock baja una sola vez', (v_stock - 1)::text,
        (SELECT stock::text FROM public.productos WHERE codigo_barras = 'PRUEBA-OFFLINE'));

    -- ── 4. Los permisos ─────────────────────────────────────────────────────

    PERFORM pg_temp.verificar('permisos: el cajero no llega a registrar_venta directo', 'false',
        has_function_privilege('authenticated', 'public.registrar_venta(jsonb)', 'EXECUTE')::text);
    PERFORM pg_temp.verificar('permisos: service_role conserva el suyo', 'true',
        has_function_privilege('service_role', 'public.registrar_venta(jsonb)', 'EXECUTE')::text);
END
$prueba$;

-- Con el token de un cajero, que es como va a entrar la caja cuando ande el
-- ingreso por Supabase Auth.
SELECT set_config('request.jwt.claims', jsonb_build_object('app_metadata',
    jsonb_build_object('rol', 'cajero', 'id_usuario', id_usuario))::text, true) IS NOT NULL AS token
  FROM public.usuarios WHERE nombre_empleado = 'Prueba Ana';
GRANT ALL ON resultado, resultado_n_seq TO authenticated;
SET LOCAL ROLE authenticated;
SELECT pg_temp.verificar('permisos: con token de cajero, la fiada carga la deuda', '30000',
    (pg_temp.venta(3, 'credito', NULL, jsonb_build_object('referencia_externa', 'prueba-token',
        'id_cliente', (SELECT id_cliente FROM public.clientes WHERE nombre = 'Cliente de prueba')))
     ->'fiado'->>'monto'));
RESET ROLE;

-- ── 5. El vendedor, cuando la cola la envía otro ────────────────────────────
--
-- Ana cobró sin conexión y se fue; al volver la red, el que está ingresado es
-- Beto. La venta es de Ana, y Beto queda como quien la envió.

-- Las ventas de los casos anteriores salen de los turnos que se abren acá.
UPDATE public.ventas SET fecha_hora = fecha_hora - interval '2 days'
 WHERE id_usuario IN (SELECT id_usuario FROM public.usuarios
                       WHERE nombre_empleado IN ('Prueba Ana', 'Prueba Beto'));

SELECT set_config('request.jwt.claims', jsonb_build_object('app_metadata',
    jsonb_build_object('rol', 'cajero', 'id_usuario', id_usuario))::text, true) IS NOT NULL AS token
  FROM public.usuarios WHERE nombre_empleado = 'Prueba Beto';
SET LOCAL ROLE authenticated;

DO $vendedor$
DECLARE
    v_ana    bigint := (SELECT id_usuario FROM public.usuarios WHERE nombre_empleado = 'Prueba Ana');
    v_beto   bigint := (SELECT id_usuario FROM public.usuarios WHERE nombre_empleado = 'Prueba Beto');
    v_de_ana  bigint;
    v_de_beto bigint;
    v_r      jsonb;
    v_id     text;
    v_codigo text := 'sin error';
BEGIN
    -- Los dos con la caja abierta, para ver a cuál se le suma la plata. now()
    -- no avanza dentro de la transacción: las ventas caen justo en la apertura.
    v_de_ana  := (public.abrir_caja(0, v_ana)->>'id_arqueo')::bigint;
    v_de_beto := (public.abrir_caja(0, v_beto)->>'id_arqueo')::bigint;

    v_r  := pg_temp.venta(1, 'efectivo', v_ana,
        jsonb_build_object('referencia_externa', 'prueba-vendedor', 'fecha_hora', now()));
    v_id := v_r->'venta'->>'id_venta';
    PERFORM pg_temp.verificar('vendedor: la encolada queda a nombre de quien la cobró',
        v_ana::text, v_r->'venta'->>'id_usuario');
    PERFORM pg_temp.verificar('vendedor: y guarda quién la envió',
        v_beto::text, v_r->'venta'->>'enviada_por');

    v_r := pg_temp.venta(1, 'efectivo', v_ana,
        jsonb_build_object('referencia_externa', 'prueba-vendedor', 'fecha_hora', now()));
    PERFORM pg_temp.verificar('vendedor: el reintento es la misma venta, con el mismo vendedor',
        v_id || ' de ' || v_ana, (v_r->'venta'->>'id_venta') || ' de ' || (v_r->'venta'->>'id_usuario'));

    -- Sin `fecha_hora` no viene de la cola nueva: en línea, o de una caja 1.1.0.
    -- Ahí manda el token, como siempre.
    v_r := pg_temp.venta(2, 'efectivo', v_ana, '{"referencia_externa": "prueba-vendedor-linea"}');
    PERFORM pg_temp.verificar('vendedor: en línea manda el token, no lo que diga la caja',
        v_beto::text, v_r->'venta'->>'id_usuario');

    v_r := pg_temp.venta(3, 'efectivo', NULL,
        jsonb_build_object('referencia_externa', 'prueba-vendedor-nulo', 'fecha_hora', now()));
    PERFORM pg_temp.verificar('vendedor: una encolada sin vendedor queda a nombre de quien la envía',
        v_beto::text, v_r->'venta'->>'id_usuario');

    v_r := pg_temp.venta(4, 'efectivo', v_ana, jsonb_build_object(
        'referencia_externa', 'prueba-vendedor-falso', 'fecha_hora', now(), 'enviada_por', v_ana));
    PERFORM pg_temp.verificar('vendedor: la caja no puede elegir quién figura como que la envió',
        v_beto::text, v_r->'venta'->>'enviada_por');

    BEGIN
        PERFORM pg_temp.venta(1, 'efectivo', 999999999,
            jsonb_build_object('referencia_externa', 'prueba-vendedor-nadie', 'fecha_hora', now()));
    EXCEPTION WHEN OTHERS THEN
        v_codigo := SQLSTATE;
    END;
    PERFORM pg_temp.verificar('vendedor: uno que no existe se rechaza y no deja la venta', 'P0001 / 0',
        v_codigo || ' / ' ||
        (SELECT count(*)::text FROM public.ventas WHERE referencia_externa = 'prueba-vendedor-nadie'));

    -- 10.000 y 40.000 son de Ana; 20.000 y 30.000, de Beto.
    PERFORM pg_temp.verificar('vendedor: a cada caja se le suma lo que cobró su cajero', '50000 / 50000',
        (public.cerrar_caja(v_de_ana, 50000, v_ana)->>'total_efectivo') || ' / ' ||
        (public.cerrar_caja(v_de_beto, 50000, v_beto)->>'total_efectivo'));
END
$vendedor$;
RESET ROLE;

-- Sin token, que es como funciona hoy, se respeta lo que manda la caja y no hay
-- forma de saber quién la envió.
SELECT set_config('request.jwt.claims', '', true) IS NOT NULL AS sin_token;
SELECT pg_temp.verificar('vendedor: sin token queda el de la caja, y nadie como que la envió', 'true / ',
    ((r->'venta'->>'id_usuario')::bigint = u.id_usuario)::text || ' / ' || coalesce(r->'venta'->>'enviada_por', ''))
  FROM public.usuarios u,
       LATERAL pg_temp.venta(1, 'efectivo', u.id_usuario,
           jsonb_build_object('referencia_externa', 'prueba-sin-token', 'fecha_hora', now())) r
 WHERE u.nombre_empleado = 'Prueba Ana';

-- ── 6. Lo que se vende por peso ─────────────────────────────────────────────
--
-- 0,351 kg a 90.500 son 31.765,5: la suma de las líneas trae fracciones y el
-- total no. Se acepta la diferencia de ese redondeo, siempre menor a un guaraní.
-- Los totales con decimales están como los manda la 1.1.0, que no redondea.

SELECT pg_temp.verificar('peso: ' || caso, esperado, pg_temp.pesada(total, lineas))
  FROM (VALUES
    ('0,351 kg a 90.500, desde la 1.1.0',      31765.499999999996, '[[0.351, 90500]]'::jsonb,                  '31765 / 31765 / 31765'),
    ('0,351 kg a 90.500',                      31765,              '[[0.351, 90500]]',                         '31765 / 31765 / 31765'),
    ('1,001 kg a 500, desde la 1.1.0',         500.49999999999994, '[[1.001, 500]]',                           '500 / 500 / 500'),
    ('0,351 kg a 90.500 y 0,123 kg a 97.500',  43758,              '[[0.351, 90500], [0.123, 97500]]',         '43758 / 43758 / 43758'),
    ('cuatro de 0,105 kg a 100',               42,                 '[[0.105, 100], [0.105, 100], [0.105, 100], [0.105, 100]]', '42 / 42 / 42'),
    ('0,350 kg a 90.500, desde la 1.1.0',      31674.999999999996, '[[0.350, 90500]]',                         '31675 / 31675 / 31675'),
    ('un guaraní de menos se rechaza',         43757,              '[[0.351, 90500], [0.123, 97500]]',         'P0002'),
    ('un guaraní de más se rechaza',           43759,              '[[0.351, 90500], [0.123, 97500]]',         'P0002'),
    ('y en unidades enteras, de menos',        29999,              '[[3, 10000]]',                             'P0002'),
    ('y en unidades enteras, de más',          30001,              '[[3, 10000]]',                             'P0002')
  ) AS t(caso, total, lineas, esperado);

DO $peso$
DECLARE
    v_ana bigint := (SELECT id_usuario FROM public.usuarios WHERE nombre_empleado = 'Prueba Ana');
    v_cli bigint := (SELECT id_cliente FROM public.clientes WHERE nombre = 'Cliente de prueba');
    v_dos constant jsonb := '[[0.351, 90500], [0.123, 97500]]';
    v_arqueo bigint;
BEGIN
    UPDATE public.clientes SET saldo_deudor = 0 WHERE id_cliente = v_cli;
    PERFORM pg_temp.pesada(43758, v_dos, jsonb_build_object('tipo_pago', 'credito', 'id_cliente', v_cli,
        'pagos', '[{"medio_pago": "credito", "monto": 43758}]'::jsonb));
    PERFORM pg_temp.verificar('peso: la fiada carga como deuda el total cobrado', '43758',
        (SELECT saldo_deudor::text FROM public.clientes WHERE id_cliente = v_cli));

    -- Las ventas de los casos anteriores salen del turno que se abre acá.
    UPDATE public.ventas SET fecha_hora = fecha_hora - interval '2 days' WHERE fecha_hora = now();
    v_arqueo := (public.abrir_caja(0, v_ana)->>'id_arqueo')::bigint;
    PERFORM pg_temp.pesada(43758, v_dos, jsonb_build_object('id_usuario', v_ana));
    PERFORM pg_temp.pesada(43758, v_dos, jsonb_build_object('id_usuario', v_ana,
        'referencia_externa', 'prueba-peso-cola', 'fecha_hora', now()));
    PERFORM pg_temp.verificar('peso: en línea y desde la cola, el cierre suma esos mismos totales', '87516',
        public.cerrar_caja(v_arqueo, 87516, v_ana)->>'total_efectivo');
END
$peso$;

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
