-- ============================================================================
-- La venta que pasaba por la cola offline perdía la fecha, el cliente y, con el
-- ingreso por Supabase Auth, el vendedor.
--
-- ---------------------------------------------------------------------------
-- EL PROBLEMA
--
-- La caja encola las ventas que hace sin conexión y las envía después. En ese
-- camino se perdían datos que solo la base puede guardar:
--
--   * LA FECHA. `ventas.fecha_hora` salía siempre de `now()`, así que la venta
--     quedaba con la hora del envío. `cerrar_caja` suma por fecha: la plata
--     cobrada ayer se le reclamaba al turno que estuviera abierto hoy.
--
--   * EL CLIENTE DE LA FIADA. La deuda se carga con `registrar_compra_fiado`,
--     una segunda llamada que la caja hace solo si la venta entró en línea. Una
--     fiada encolada quedaba como `credito`, sin cliente y sin deuda.
--
--   * EL VENDEDOR. `registrar_venta_sesion` pone el `id_usuario` del token. En
--     línea es quien cobra; desde la cola es quien esté ingresado cuando vuelve
--     la red. Si es otro, la plata que cobró Ana se le reclama a Beto. Hoy no
--     pasa porque todo sale por `service_role`, sin token: empezaría a pasar al
--     aplicar 20261221000002.
--
-- ---------------------------------------------------------------------------
-- LA CORRECCIÓN
--
-- `registrar_venta` acepta dos cosas más en la cabecera, las dos opcionales:
--
--   * `fecha_hora`: cuándo se cobró. La manda solo la cola, así que además
--     significa «esta venta ya pasó». Si es futura --el reloj de la PC está
--     adelantado-- vale la hora de la base.
--
--   * `id_cliente` en una venta `credito`: carga la deuda en la misma
--     transacción. Entran la venta y la deuda, o no entra ninguna.
--
-- El límite de crédito se exige en línea, y ahí rechaza la venta entera. En una
-- venta que ya pasó no se exige: la mercadería salió del local, y rechazarla
-- no la devuelve, solo esconde la deuda.
--
-- En una venta con `fecha_hora`, `registrar_venta_sesion` respeta el
-- `id_usuario` que manda la caja, si existe. Es creerle más que antes: un cajero
-- que arme el pedido a mano podría cargarle una venta a otro. Por eso
-- `ventas.enviada_por` guarda quién la envió, y ese sale siempre del token. En
-- línea no cambia nada: manda el token.
--
-- ---------------------------------------------------------------------------
-- EL TOTAL DE LO QUE SE VENDE POR PESO
--
-- 0,351 kg a 90.500 son 31.765,5. La caja cobra 31.765 y la función calculaba
-- 31.766, porque redondeaba al sumar cada línea: rechazaba la venta con P0002.
-- Ahora suma sin redondear y acepta el total si la diferencia es menor a un
-- guaraní, también el de las 1.1.0, que lo mandan con los decimales.
--
-- ---------------------------------------------------------------------------
-- EL ARQUEO DE UN TURNO YA CERRADO NO SE TOCA
--
-- Una venta que llega después del cierre no entra en ningún arqueo. El cierre
-- viejo conserva el sobrante que mostró ese día, que es lo que dice el ticket Z
-- impreso. `ventas.registrada_en` guarda cuándo llegó, y con eso el sobrante se
-- puede explicar (consulta 2 de la verificación). Lo decidió el dueño.
--
-- ---------------------------------------------------------------------------
-- LAS CAJAS 1.1.0 SIGUEN ANDANDO
--
-- Sin `fecha_hora` ni `id_cliente` las funciones hacen lo mismo que antes, y la
-- segunda llamada a `registrar_compra_fiado` sigue siendo de ellas. Se puede
-- aplicar con las cajas funcionando, y va ANTES de publicar la versión que
-- manda los campos nuevos. No modifica ninguna fila.
-- ============================================================================

-- ── 0. No seguir si falta lo anterior ───────────────────────────────────────

DO $verificar$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'ventas'
           AND column_name = 'referencia_externa'
    ) THEN
        RAISE EXCEPTION 'Falta aplicar 20260901000001_venta_idempotente.sql';
    END IF;
    IF to_regprocedure('public.id_usuario_actual()') IS NULL THEN
        RAISE EXCEPTION 'Falta aplicar 20260829000003_rls_por_rol.sql';
    END IF;
END
$verificar$;

-- ── 1. Cuándo llegó la venta a la base, y quién la envió ────────────────────
--
-- `registrada_en` va en dos pasos a propósito: con el DEFAULT en el mismo ADD
-- COLUMN, todas las ventas anteriores quedarían como registradas hoy. Quedan en
-- NULL.

ALTER TABLE public.ventas ADD COLUMN IF NOT EXISTS registrada_en timestamptz;
ALTER TABLE public.ventas ALTER COLUMN registrada_en SET DEFAULT now();
ALTER TABLE public.ventas ADD COLUMN IF NOT EXISTS enviada_por bigint
    REFERENCES public.usuarios (id_usuario) ON DELETE SET NULL;

COMMENT ON COLUMN public.ventas.fecha_hora IS
    'Cuándo se cobró. En una venta que pasó por la cola offline es la hora de '
    'la caja, no la del envío.';

COMMENT ON COLUMN public.ventas.registrada_en IS
    'Cuándo llegó a la base. Difiere de fecha_hora solo si la venta pasó por la '
    'cola offline. NULL en las anteriores a 20261222000001.';

COMMENT ON COLUMN public.ventas.enviada_por IS
    'Quién estaba ingresado en la caja que la envió, según su token. Difiere de '
    'id_usuario si la cobró uno sin conexión y la envió otro. NULL sin token.';

COMMENT ON COLUMN public.ventas.referencia_externa IS
    'Identificador que pone la caja antes del primer intento, para que un '
    'reintento no duplique la venta. NULL en las ventas en línea de la 1.1.0.';

-- ── 2. registrar_venta, con la fecha y la deuda ─────────────────────────────
--
-- Mismo cuerpo que en 20260901000001, con lo agregado marcado NUEVO.
-- CREATE OR REPLACE con la misma firma: conserva los GRANT.

CREATE OR REPLACE FUNCTION public.registrar_venta(p_venta jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
declare
    v_id_venta            bigint;
    v_total_declarado     numeric(12,0);
    v_total_calculado     numeric := 0;   -- NUEVO: sin escala, para no redondear en cada suma
    v_linea               jsonb;
    v_pago                jsonb;
    v_codigo_barras       text;
    v_cantidad            numeric(10,3);
    v_precio_unitario     numeric(12,0);
    v_stock_actual        numeric(10,3);
    v_lineas_count        int;
    v_resultado           jsonb;
    v_ref                 text;
    v_ya_existia          boolean := false;
    v_fecha_cobro         timestamptz;    -- NUEVO: solo la trae la cola
    v_fecha               timestamptz;    -- NUEVO: la que se guarda
    v_id_cliente          bigint;         -- NUEVO
    v_limite              numeric(12,0);  -- NUEVO
    v_saldo               numeric(12,0);  -- NUEVO
begin
    if not (p_venta ? 'cabecera') then
        raise exception 'El payload debe incluir el objeto "cabecera"'
            using errcode = 'P0001';
    end if;

    if not (p_venta ? 'lineas') or jsonb_typeof(p_venta->'lineas') <> 'array' then
        raise exception 'El payload debe incluir el arreglo "lineas"'
            using errcode = 'P0001';
    end if;

    v_lineas_count := jsonb_array_length(p_venta->'lineas');
    if v_lineas_count = 0 then
        raise exception 'La venta debe tener al menos una línea'
            using errcode = 'P0001';
    end if;

    -- Si esta venta ya se registro, se devuelve la que existe.
    --
    -- Va antes de cualquier escritura y antes de revalidar el total: para un
    -- reintento el total ya se valido cuando la venta entro la primera vez, y
    -- lo que corresponde es devolver lo que hay, no volver a juzgarlo.
    v_ref := nullif(p_venta->'cabecera'->>'referencia_externa', '');

    if v_ref is not null then
        select id_venta into v_id_venta
          from public.ventas
         where referencia_externa = v_ref;
        v_ya_existia := found;
    end if;

    if not v_ya_existia then
        -- Defensa en profundidad: recalcular el total y compararlo con el
        -- declarado por el cliente.
        for v_linea in select * from jsonb_array_elements(p_venta->'lineas')
        loop
            v_cantidad        := (v_linea->>'cantidad')::numeric(10,3);
            v_precio_unitario := (v_linea->>'precio_unitario')::numeric(12,0);
            v_total_calculado := v_total_calculado + (v_cantidad * v_precio_unitario);
        end loop;

        v_total_declarado := (p_venta->'cabecera'->>'total_pagado')::numeric(12,0);

        -- NUEVO: menos de un guaraní es el redondeo de lo que se vende por peso.
        if abs(v_total_calculado - v_total_declarado) >= 1 then
            raise exception 'Total declarado (%) no coincide con suma de líneas (%)',
                            v_total_declarado, v_total_calculado
                using errcode = 'P0002',
                      hint = 'Recalcular el carrito antes de cobrar';
        end if;

        -- NUEVO: `least` descarta una fecha futura, y también resuelve la venta
        -- sin fecha: con un NULL adentro devuelve el otro valor.
        v_fecha_cobro := nullif(p_venta->'cabecera'->>'fecha_hora', '')::timestamptz;
        v_fecha       := least(v_fecha_cobro, now());
        v_id_cliente  := nullif(p_venta->'cabecera'->>'id_cliente', '')::bigint;

        -- El bloque `exception` cubre la carrera de dos reintentos
        -- simultaneos. Es la primera escritura de la funcion, asi que si el
        -- indice rechaza el insert no queda nada a medio hacer: la
        -- subtransaccion revierte solo esta sentencia.
        begin
            insert into public.ventas (
                fecha_hora, total_pagado, monto_recibido, tipo_pago, id_usuario,
                id_cliente, referencia_externa, enviada_por
            ) values (
                v_fecha,
                v_total_declarado,
                (p_venta->'cabecera'->>'monto_recibido')::numeric(12,0),
                p_venta->'cabecera'->>'tipo_pago',
                nullif(p_venta->'cabecera'->>'id_usuario', '')::bigint,
                v_id_cliente,
                v_ref,
                public.id_usuario_actual()  -- NUEVO: del token, no del payload
            )
            returning id_venta into v_id_venta;
        exception when unique_violation then
            select id_venta into v_id_venta
              from public.ventas
             where referencia_externa = v_ref;
            if not found then
                -- No fue la referencia: que suba, porque es otra cosa.
                raise;
            end if;
            v_ya_existia := true;
        end;
    end if;

    if not v_ya_existia then
        -- Lock por producto: serializa ventas concurrentes del mismo articulo.
        for v_linea in select * from jsonb_array_elements(p_venta->'lineas')
        loop
            v_codigo_barras   := v_linea->>'codigo_barras';
            v_cantidad        := (v_linea->>'cantidad')::numeric(10,3);
            v_precio_unitario := (v_linea->>'precio_unitario')::numeric(12,0);

            select stock into v_stock_actual
              from public.productos
             where codigo_barras = v_codigo_barras
               for update;

            if not found then
                raise exception 'Producto no encontrado: %', v_codigo_barras
                    using errcode = 'P0003';
            end if;

            if v_stock_actual < v_cantidad then
                raise exception 'Stock insuficiente para %: disponible %, requerido %',
                                v_codigo_barras, v_stock_actual, v_cantidad
                    using errcode = 'P0004',
                          hint = 'Refrescar stock en pantalla antes de cobrar';
            end if;

            insert into public.detalle_ventas (id_venta, codigo_barras, cantidad, precio_unitario)
            values (v_id_venta, v_codigo_barras, v_cantidad, v_precio_unitario);

            update public.productos
               set stock          = stock - v_cantidad,
                   actualizado_en = now()
             where codigo_barras = v_codigo_barras;
        end loop;

        -- Los pagos van acá, no en una llamada posterior. Si esto falla, la
        -- venta entera hace rollback en vez de quedar sin desglose.
        if p_venta->'cabecera' ? 'pagos'
           and jsonb_typeof(p_venta->'cabecera'->'pagos') = 'array' then
            for v_pago in select * from jsonb_array_elements(p_venta->'cabecera'->'pagos')
            loop
                if (v_pago->>'monto')::numeric(12,0) > 0 then
                    insert into public.pagos_venta (id_venta, medio_pago, monto)
                    values (
                        v_id_venta,
                        v_pago->>'medio_pago',
                        (v_pago->>'monto')::numeric(12,0)
                    );
                end if;
            end loop;
        end if;

        -- NUEVO: la deuda de la fiada, con el mismo asiento y el mismo bloqueo
        -- que `registrar_compra_fiado`. No se la llama porque ella exige el
        -- límite siempre, y acá no corresponde si la venta ya pasó.
        --
        -- Sin cliente no hay a quién cargarle: es una caja 1.1.0, que hace su
        -- propia llamada después. Que el cliente exista lo garantiza la clave
        -- foránea de `ventas.id_cliente`.
        if p_venta->'cabecera'->>'tipo_pago' = 'credito'
           and v_id_cliente is not null
           and v_total_declarado > 0 then
            select limite_credito, saldo_deudor into v_limite, v_saldo
              from public.clientes
             where id_cliente = v_id_cliente
               for update;

            if v_fecha_cobro is null and v_saldo + v_total_declarado > v_limite then
                raise exception 'La compra supera el límite de crédito: disponible %, requerido %',
                                (v_limite - v_saldo), v_total_declarado
                    using errcode = 'P0005',
                          hint = 'Cobrar al contado o ampliar el límite del cliente';
            end if;

            insert into public.pagos_cliente (id_cliente, id_venta, fecha_hora, monto, concepto)
            values (v_id_cliente, v_id_venta, v_fecha, v_total_declarado, 'Compra a crédito');

            update public.clientes
               set saldo_deudor = v_saldo + v_total_declarado
             where id_cliente = v_id_cliente;
        end if;
    end if;

    -- La respuesta es la misma se haya insertado ahora o hace una hora: el
    -- cliente no tiene que distinguir un alta de un reintento.
    --
    -- NUEVO: `fiado` le dice a la caja que la deuda ya está cargada, para que
    -- no la cargue otra vez. Es null si la venta no la generó.
    v_resultado := jsonb_build_object(
        'venta', (
            select to_jsonb(v.*) from public.ventas v where v.id_venta = v_id_venta
        ),
        'lineas', (
            select coalesce(jsonb_agg(to_jsonb(d.*) order by d.id_detalle), '[]'::jsonb)
              from public.detalle_ventas d where d.id_venta = v_id_venta
        ),
        'fiado', (
            select jsonb_build_object('id_cliente', p.id_cliente, 'monto', p.monto)
              from public.pagos_cliente p
             where p.id_venta = v_id_venta and p.concepto = 'Compra a crédito'
             order by p.id_pago
             limit 1
        )
    );

    return v_resultado;
end;
$$;

COMMENT ON FUNCTION public.registrar_venta(jsonb) IS
    'Registra una venta atómicamente: cabecera + líneas + descuento de stock + '
    'pagos + deuda si es fiada con cliente. Idempotente si el payload trae '
    'cabecera.referencia_externa: una segunda llamada devuelve la venta ya '
    'registrada. cabecera.fecha_hora es la hora del cobro de una venta offline. '
    'Errores: P0001 payload inválido, P0002 total inconsistente, P0003 producto '
    'inexistente, P0004 stock insuficiente, P0005 supera el límite de crédito.';

-- ── 3. registrar_venta_sesion, con el vendedor de la cola ───────────────────
--
-- Era la de 20260829000003: con token, pisaba siempre el `id_usuario`. Lo sigue
-- haciendo salvo en una venta de la cola que diga quién la cobró.
--
-- No se exige que esa persona siga activa: si dejó de trabajar entre el cobro y
-- el envío, la venta igual es suya. Una que no existe se rechaza, y la caja la
-- deja en la lista de carga manual.

CREATE OR REPLACE FUNCTION public.registrar_venta_sesion(p_venta jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ingresado bigint := public.id_usuario_actual();
    v_vendedor  bigint;
BEGIN
    IF v_ingresado IS NOT NULL THEN
        IF nullif(p_venta->'cabecera'->>'fecha_hora', '') IS NOT NULL THEN
            v_vendedor := nullif(p_venta->'cabecera'->>'id_usuario', '')::bigint;

            IF v_vendedor IS NOT NULL AND NOT EXISTS (
                SELECT 1 FROM public.usuarios WHERE id_usuario = v_vendedor
            ) THEN
                RAISE EXCEPTION 'El vendedor % de la venta no existe', v_vendedor
                    USING ERRCODE = 'P0001';
            END IF;
        END IF;

        p_venta := jsonb_set(p_venta, '{cabecera,id_usuario}',
                             to_jsonb(coalesce(v_vendedor, v_ingresado)), true);
    END IF;

    RETURN public.registrar_venta(p_venta);
END;
$$;

COMMENT ON FUNCTION public.registrar_venta_sesion(jsonb) IS
    'registrar_venta a nombre del id_usuario del token. En una venta de la cola '
    'offline (trae fecha_hora) respeta el del payload, que es quien la cobró, y '
    'el del token queda en enviada_por. Sin token respeta el del payload.';

-- ── 4. Verificación ─────────────────────────────────────────────────────────
--
-- La prueba completa es `supabase/tests/venta_offline.sql`, en una base LOCAL.
-- En la del comercio alcanza con estas consultas, que solo leen:
--
-- 1. Tiene que devolver dos filas, `registrada_en` con el valor por defecto
--    `now()` y `enviada_por` sin ninguno:
--
--      SELECT column_name, column_default FROM information_schema.columns
--       WHERE table_schema = 'public' AND table_name = 'ventas'
--         AND column_name IN ('registrada_en', 'enviada_por');
--
-- 2. Las ventas que llegaron después de cerrado su turno. Explican el sobrante
--    de ese cierre, en la parte que se cobró en efectivo:
--
--      SELECT a.id_arqueo, a.fecha_cierre, a.diferencia,
--             v.id_venta, v.fecha_hora, v.registrada_en, v.tipo_pago, v.total_pagado
--        FROM public.arqueos_caja a
--        JOIN public.ventas v
--          ON v.id_usuario = a.id_usuario
--         AND v.fecha_hora BETWEEN a.fecha_apertura AND a.fecha_cierre
--         AND v.registrada_en > a.fecha_cierre
--       ORDER BY a.id_arqueo, v.fecha_hora;
--
-- 3. Las que cobró uno y envió otro. Con el ingreso por Supabase Auth andando,
--    lo normal es que coincidan con cortes de conexión:
--
--      SELECT id_venta, fecha_hora, registrada_en, id_usuario, enviada_por, total_pagado
--        FROM public.ventas
--       WHERE enviada_por IS DISTINCT FROM id_usuario AND enviada_por IS NOT NULL
--       ORDER BY registrada_en;
