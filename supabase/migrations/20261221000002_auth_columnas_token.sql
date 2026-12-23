-- ============================================================================
-- El ingreso por Supabase Auth respondía 500 para todos los usuarios de la caja
--
-- ---------------------------------------------------------------------------
-- EL SÍNTOMA
--
--     POST /auth/v1/token?grant_type=password  ->  500
--     "Database error querying schema"
--
--     (registro de Auth) sql: Scan error on column index 3, name
--     "confirmation_token": converting NULL to string is unsupported
--
-- La caja no se enteraba: `iniciarSesion()` devolvía null, `autenticar()` caía
-- al login anterior y todo seguía por `service_role`, que ignora las políticas.
--
-- ---------------------------------------------------------------------------
-- LA CAUSA
--
-- `crear_usuario` y la migración 20260829000002 insertan en `auth.users` sin
-- nombrar las columnas de token. Cuatro de ellas no tienen valor por defecto y
-- quedan en NULL. Supabase Auth las lee como `string` de Go, que no admite
-- NULL, y falla antes de mirar la contraseña.
--
-- Las ocho que Auth declara `string` (internal/models/user.go, v2.197.0):
--
--     sin valor por defecto: confirmation_token, recovery_token,
--                            email_change_token_new, email_change
--     con '' por defecto:    email_change_token_current, phone_change,
--                            phone_change_token, reauthentication_token
--
-- Se escriben las ocho: así el alta no depende de qué valores por defecto tenga
-- cada proyecto. `phone` queda en NULL a propósito: admite NULL y es única, así
-- que con '' el segundo usuario ya no entraría.
--
-- ---------------------------------------------------------------------------
-- ESTA MIGRACIÓN ENCIENDE EL INGRESO NUEVO. APLICAR ANTES LA 20261221000001.
--
-- Desde el próximo ingreso, toda caja con la clave pública cargada opera con el
-- token del cajero y las políticas pasan a contar. Sin los permisos de la
-- 20261221000001, el cajero no puede ver su caja abierta. Por eso el paso 0 la
-- exige.
--
-- PARA VOLVER ATRÁS sin tocar las cajas: dejar otra vez el NULL. El próximo
-- ingreso cae al login anterior, igual que hasta ahora.
--
--     UPDATE auth.users a SET confirmation_token = NULL
--       FROM public.usuarios u WHERE u.auth_user_id = a.id;
-- ============================================================================

-- ── 0. No seguir si falta algo de lo que depende ────────────────────────────

DO $verificar$
DECLARE
    v_faltan text;
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'usuarios'
           AND column_name = 'auth_user_id'
    ) THEN
        RAISE EXCEPTION 'Falta aplicar 20260829000002_auth_migrar_usuarios.sql';
    END IF;

    SELECT string_agg(c, ', ') INTO v_faltan
      FROM unnest(ARRAY[
        'confirmation_token','recovery_token','email_change_token_new','email_change',
        'email_change_token_current','phone_change','phone_change_token',
        'reauthentication_token']) AS c
     WHERE NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = 'auth' AND table_name = 'users' AND column_name = c);

    IF v_faltan IS NOT NULL THEN
        RAISE EXCEPTION 'auth.users no tiene estas columnas: %. El esquema de Supabase Auth cambió', v_faltan
            USING HINT = 'Revisar la migración contra la versión actual antes de seguir';
    END IF;

    IF to_regprocedure('public.obtener_arqueo_abierto(bigint)') IS NULL
       OR NOT has_function_privilege('authenticated', 'public.obtener_arqueo_abierto(bigint)', 'EXECUTE')
    THEN
        RAISE EXCEPTION 'Falta aplicar 20261221000001_permisos_de_sesion.sql'
            USING HINT = 'Sin esos permisos, el cajero entra pero no puede operar su caja';
    END IF;
END
$verificar$;

-- ── 1. crear_usuario: las columnas de token nacen vacías, no en NULL ────────
--
-- Mismo cuerpo que en 20260902000001, con las ocho columnas agregadas. La firma
-- no cambia, así que se conservan los REVOKE y los GRANT.

CREATE OR REPLACE FUNCTION public.crear_usuario(p_nombre TEXT, p_password TEXT, p_rol TEXT DEFAULT 'cajero')
RETURNS TABLE(id_usuario BIGINT, nombre_empleado TEXT, rol TEXT)
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
    v_id    bigint;
    v_hash  text;
    v_uid   uuid := gen_random_uuid();
    v_email text := public.email_de_usuario(p_nombre);
BEGIN
    v_hash := extensions.crypt(p_password, extensions.gen_salt('bf', 12));

    INSERT INTO auth.users (
        instance_id, id, aud, role, email,
        encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change,
        email_change_token_current, phone_change, phone_change_token,
        reauthentication_token
    ) VALUES (
        '00000000-0000-0000-0000-000000000000',
        v_uid, 'authenticated', 'authenticated', v_email,
        v_hash, now(),
        jsonb_build_object('provider','email','providers',jsonb_build_array('email'),'rol',p_rol),
        jsonb_build_object('nombre_empleado', p_nombre),
        now(), now(),
        '', '', '', '',
        '', '', '',
        ''
    );

    INSERT INTO auth.identities (
        provider_id, user_id, identity_data, provider,
        last_sign_in_at, created_at, updated_at
    ) VALUES (
        v_uid::text, v_uid,
        jsonb_build_object('sub', v_uid::text, 'email', v_email, 'email_verified', true),
        'email', now(), now(), now()
    );

    INSERT INTO public.usuarios (nombre_empleado, contrasena_encriptada, rol, auth_user_id)
    VALUES (p_nombre, v_hash, p_rol, v_uid)
    RETURNING usuarios.id_usuario INTO v_id;

    -- El id_usuario recién se conoce después del INSERT de arriba.
    UPDATE auth.users
       SET raw_app_meta_data = raw_app_meta_data || jsonb_build_object('id_usuario', v_id)
     WHERE id = v_uid;

    RETURN QUERY SELECT v_id, p_nombre, p_rol;
END;
$$;

-- ── 2. Reparar las identidades que ya existen ───────────────────────────────
--
-- Solo las vinculadas a un usuario de la caja y solo las que Auth no podía
-- leer. Si hay otras en `auth.users`, no son de este sistema: se informan.
--
-- De paso se copian la contraseña, el rol y el id desde `public.usuarios`. Con
-- el NULL puesto nadie pudo entrar ni cambiar nada por Auth, así que la única
-- versión al día es la de la tabla. Sin esto, si a alguien se le cambió la
-- contraseña por SQL, repararlo volvería a habilitar la vieja.

DO $reparar$
DECLARE
    v_reparadas int;
    v_ajenas    int;
BEGIN
    UPDATE auth.users a
       SET confirmation_token         = coalesce(a.confirmation_token, ''),
           recovery_token             = coalesce(a.recovery_token, ''),
           email_change_token_new     = coalesce(a.email_change_token_new, ''),
           email_change               = coalesce(a.email_change, ''),
           email_change_token_current = coalesce(a.email_change_token_current, ''),
           phone_change               = coalesce(a.phone_change, ''),
           phone_change_token         = coalesce(a.phone_change_token, ''),
           reauthentication_token     = coalesce(a.reauthentication_token, ''),
           encrypted_password         = u.contrasena_encriptada,
           raw_app_meta_data          = coalesce(a.raw_app_meta_data, '{}'::jsonb)
                                        || jsonb_build_object('rol', u.rol, 'id_usuario', u.id_usuario),
           updated_at                 = now()
      FROM public.usuarios u
     WHERE u.auth_user_id = a.id
       AND (a.confirmation_token IS NULL OR a.recovery_token IS NULL
            OR a.email_change_token_new IS NULL OR a.email_change IS NULL
            OR a.email_change_token_current IS NULL OR a.phone_change IS NULL
            OR a.phone_change_token IS NULL OR a.reauthentication_token IS NULL);
    GET DIAGNOSTICS v_reparadas = ROW_COUNT;

    SELECT count(*) INTO v_ajenas
      FROM auth.users a
     WHERE (a.confirmation_token IS NULL OR a.recovery_token IS NULL
            OR a.email_change_token_new IS NULL OR a.email_change IS NULL
            OR a.email_change_token_current IS NULL OR a.phone_change IS NULL
            OR a.phone_change_token IS NULL OR a.reauthentication_token IS NULL);

    RAISE NOTICE 'Identidades reparadas: %. Con el mismo problema y sin usuario de la caja: %',
        v_reparadas, v_ajenas;
END
$reparar$;

-- ── 3. Verificación ─────────────────────────────────────────────────────────
--
-- 1. No debe devolver filas:
--
--      SELECT u.id_usuario, u.nombre_empleado
--        FROM public.usuarios u JOIN auth.users a ON a.id = u.auth_user_id
--       WHERE a.confirmation_token IS NULL OR a.recovery_token IS NULL
--          OR a.email_change_token_new IS NULL OR a.email_change IS NULL;
--
-- 2. En la caja, ingresar y mirar el registro
--    (%APPDATA%\sistema-facturacion\logs\main.log). Tiene que decir
--    «sesión iniciada para … la caja opera con su token».
