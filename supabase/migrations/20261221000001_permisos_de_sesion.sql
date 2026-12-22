-- ============================================================================
-- Los permisos que faltaban para operar con el token de quien ingresa (C-01)
--
-- ---------------------------------------------------------------------------
-- EL PROBLEMA
--
-- 20260829000003 escribió las políticas del ingreso por Supabase Auth, pero ese
-- ingreso nunca llegó a funcionar (ver 20261221000002): todo siguió saliendo
-- por `service_role`, que las ignora. Al probar cada pantalla con un token de
-- verdad aparecieron estos huecos:
--
--   * Cajero y administrador: `obtener_arqueo_abierto`,
--     `registrar_movimiento_caja` y `listar_movimientos_caja` sin EXECUTE. La
--     caja no ve que está abierta ni registra entradas y retiros.
--   * Administrador: `cuentas_pagar` y `cuentas_recibir` solo de lectura. No se
--     puede cargar ni saldar una cuenta.
--   * Cajero: `productos` reservado al administrador. El alta falla, y la
--     edición es peor: no da error y no cambia nada. La importación de Excel
--     termina con cero productos.
--
-- ---------------------------------------------------------------------------
-- EL REPARTO NO SE DECIDE ACÁ
--
-- Es el que definió el dueño y está en `src/shared/roles.ts`: «El cajero vende,
-- cobra, imprime, abre y cierra su propia caja, y además da de alta y edita
-- productos y stock. Todo lo demás es del administrador.» Anular ventas,
-- registrar compras y las cuentas siguen reservadas.
--
-- ---------------------------------------------------------------------------
-- EFECTO HOY: NINGUNO
--
-- `service_role` ignora las políticas y ya tenía todos los permisos. Se puede
-- aplicar con las cajas funcionando. No toca datos. Requiere 20260829000003.
-- ============================================================================

-- ── 0. No seguir si falta lo anterior ───────────────────────────────────────

DO $verificar$
BEGIN
    IF to_regprocedure('public.es_admin()') IS NULL
       OR to_regprocedure('public.id_usuario_actual()') IS NULL THEN
        RAISE EXCEPTION 'Falta aplicar 20260829000003_rls_por_rol.sql';
    END IF;
END
$verificar$;

-- ── 1. Caja: consultar el arqueo abierto y sus movimientos ──────────────────
--
-- Las dos son SECURITY INVOKER y solo leen tablas que ya tienen política de
-- lectura: alcanza con poder ejecutarlas.

GRANT EXECUTE ON FUNCTION public.obtener_arqueo_abierto(bigint)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.listar_movimientos_caja(bigint) TO authenticated;

-- ── 2. Caja: registrar entradas y retiros ───────────────────────────────────
--
-- Escribe en `movimientos_caja`, así que pasa a SECURITY DEFINER como las demás
-- funciones de escritura. Al correr elevada hay que atarla a quien la llama:
-- sin el control de abajo, un cajero podría cargar un retiro en la caja de otro.
-- Sin token (`service_role`) no corta, igual que hasta ahora.

CREATE OR REPLACE FUNCTION public.registrar_movimiento_caja(
    p_id_arqueo bigint, p_tipo text, p_monto numeric(12,0), p_concepto text DEFAULT ''
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_arqueo public.arqueos_caja;
    v_row    public.movimientos_caja;
BEGIN
    SELECT * INTO v_arqueo
      FROM public.arqueos_caja
     WHERE id_arqueo = p_id_arqueo AND estado = 'abierta';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'No hay una caja abierta con ID %', p_id_arqueo
            USING ERRCODE = 'P0001';
    END IF;

    IF public.rol_actual() IS NOT NULL
       AND NOT public.es_admin()
       AND v_arqueo.id_usuario IS DISTINCT FROM public.id_usuario_actual() THEN
        RAISE EXCEPTION 'Esta caja no pertenece al usuario actual'
            USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.movimientos_caja (id_arqueo, tipo, monto, concepto)
    VALUES (p_id_arqueo, p_tipo, p_monto, p_concepto)
    RETURNING * INTO v_row;

    RETURN row_to_json(v_row)::jsonb;
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_movimiento_caja(bigint, text, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.registrar_movimiento_caja(bigint, text, numeric, text)
    TO authenticated, service_role;

COMMENT ON FUNCTION public.registrar_movimiento_caja(bigint, text, numeric, text) IS
    'Entrada o retiro de una caja abierta. Con token de cajero, solo en la propia.';

-- ── 3. Productos: el cajero da de alta y edita ──────────────────────────────
--
-- Se suman a las `admin_*` de 20260829000003 (las políticas permisivas se
-- evalúan con OR). Piden que el token traiga un rol: una identidad creada por
-- fuera de `crear_usuario` no alcanza. El DELETE sigue siendo del
-- administrador; la baja de la pantalla es un UPDATE de `activo`.

DROP POLICY IF EXISTS sesion_alta_productos ON public.productos;
CREATE POLICY sesion_alta_productos ON public.productos
    FOR INSERT TO authenticated
    WITH CHECK (public.rol_actual() IS NOT NULL);

DROP POLICY IF EXISTS sesion_edit_productos ON public.productos;
CREATE POLICY sesion_edit_productos ON public.productos
    FOR UPDATE TO authenticated
    USING (public.rol_actual() IS NOT NULL)
    WITH CHECK (public.rol_actual() IS NOT NULL);

-- ── 4. Cuentas a pagar y a recibir: el administrador ────────────────────────

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['cuentas_pagar','cuentas_recibir']
    LOOP
        EXECUTE format('GRANT INSERT, UPDATE ON public.%I TO authenticated', t);

        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'admin_alta_' || t, t);
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated '
            'WITH CHECK (public.es_admin())', 'admin_alta_' || t, t);

        EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', 'admin_edit_' || t, t);
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated '
            'USING (public.es_admin()) WITH CHECK (public.es_admin())', 'admin_edit_' || t, t);
    END LOOP;
END$$;

-- ── 5. Verificación ─────────────────────────────────────────────────────────
--
-- Tiene que devolver tres filas con `true`:
--
--      SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE')
--        FROM pg_proc p
--       WHERE p.pronamespace = 'public'::regnamespace
--         AND p.proname IN ('obtener_arqueo_abierto','registrar_movimiento_caja',
--                           'listar_movimientos_caja');
