# Aplica las migraciones pendientes con psql.
#
# POR QUE NO `supabase db push`:
#
# El CLI de Supabase se distribuye como un binario sin firma de codigo, y
# Smart App Control de Windows 11 lo bloquea antes de que llegue a correr
# ("Una directiva de Control de aplicaciones bloqueo este archivo"). Apagar esa
# proteccion es irreversible sin reinstalar Windows, asi que no es el camino.
#
# psql viene con la instalacion de PostgreSQL, esta firmado, y hace el mismo
# trabajo: aplicar SQL contra la base.
#
# Y aunque el CLI funcione, `db push` va por numero: encenderia el ingreso
# nuevo (20261221000002) antes de instalar la version que lo sabe usar.
#
# OJO, UNA DIFERENCIA QUE IMPORTA:
#
# `supabase db push` ademas anota cada migracion en la tabla
# `supabase_migrations.schema_migrations`. Este script NO lo hace: aplica el
# SQL y nada mas. Si algun dia el CLI llega a funcionar, va a creer que estas
# migraciones nunca se aplicaron. Para ese caso existe:
#
#     supabase migration repair --status applied <version>
#
# Uso:
#     powershell -ExecutionPolicy Bypass -File scripts\aplicar-migraciones.ps1
#
#     -Directa   conecta a db.<ref>.supabase.co en vez del pooler. Sirve si el
#                pooler es el que da problemas; necesita IPv6 o el add-on IPv4.
#
# La contrasena que pide es la del usuario `postgres` de la BASE --no la de la
# cuenta de Supabase ni la del panel--. Si ya la rotaste, es la nueva. Se
# genera en: Settings -> Database -> Reset database password

param([switch]$Directa)

$ErrorActionPreference = 'Stop'

$psql = 'C:\Program Files\PostgreSQL\18\bin\psql.exe'
if (-not (Test-Path $psql)) {
    $encontrado = Get-ChildItem 'C:\Program Files\PostgreSQL' -Recurse -Filter psql.exe -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($encontrado) { $psql = $encontrado.FullName }
    else { Write-Host 'No se encontro psql.exe' -ForegroundColor Red; exit 1 }
}

# La cadena de conexion sale del proyecto ya vinculado, para no tener que
# copiarla a mano ni dejarla escrita en ningun lado.
$poolerFile = Join-Path $PSScriptRoot '..\supabase\.temp\pooler-url'
if (-not (Test-Path $poolerFile)) {
    Write-Host 'No se encontro supabase/.temp/pooler-url' -ForegroundColor Red
    Write-Host 'Sacala de: Project Settings -> Database -> Connection string -> URI'
    exit 1
}
$conn = (Get-Content $poolerFile -Raw).Trim()

if ($Directa) {
    $refFile = Join-Path $PSScriptRoot '..\supabase\.temp\project-ref'
    if (-not (Test-Path $refFile)) { Write-Host 'No se encontro project-ref' -ForegroundColor Red; exit 1 }
    $ref = (Get-Content $refFile -Raw).Trim()
    $conn = "postgresql://postgres@db.$ref.supabase.co:5432/postgres"
}

# Se muestra a donde va a conectar, sin la contrasena, para que no queden dudas
# sobre que usuario se esta usando cuando el servidor rechaza el acceso.
$usuario = ($conn -replace '^postgresql://', '') -replace '@.*$', ''
$destino = $conn -replace '^.*@', ''
Write-Host ''
Write-Host "Usuario : $usuario" -ForegroundColor DarkGray
Write-Host "Destino : $destino" -ForegroundColor DarkGray

# Solo las tres que van ANTES de instalar la version nueva, con las cajas
# todavia en 1.1.0, que pueden seguir vendiendo. Enseguida despues se instala.
#
# Las anteriores son de la 1.1.0 o de antes y ya no estan en esta lista. Si a la
# base le falta una de las que estas necesitan, la migracion corta con "Falta
# aplicar ..." y no cambia nada.
$migraciones = @(
    '20261222000001_venta_offline_completa.sql',
    '20261223000001_arqueo_descuenta_vuelto.sql',
    '20261224000001_devoluciones_en_el_arqueo.sql'
)

# NO SUMAR ACA LAS DOS QUE QUEDAN, aunque su numero sea mas bajo:
#
#     20261221000001_permisos_de_sesion.sql
#     20261221000002_auth_columnas_token.sql
#
# Van al final, con todas las cajas en la version nueva y el local cerrado: la
# segunda enciende el ingreso nuevo. El orden completo esta en el README, en
# "En un comercio".

$dirMigraciones = Join-Path $PSScriptRoot '..\supabase\migrations'

Write-Host ''
Write-Host "Se van a aplicar $($migraciones.Count) migraciones, en orden:" -ForegroundColor Cyan
foreach ($m in $migraciones) { Write-Host "   $m" }
Write-Host ''
Write-Host 'Cada una corre en su propia transaccion: si una falla, esa vuelve atras' -ForegroundColor DarkGray
Write-Host 'entera y el script se detiene ahi, sin tocar las siguientes.' -ForegroundColor DarkGray
Write-Host ''

$sec = Read-Host 'Contrasena de la base (usuario postgres)' -AsSecureString
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $sec).Password

# Los archivos estan en UTF-8, pero en una consola psql supone que vienen en la
# codificacion de Windows y guarda las tildes rotas. No es solo como se ve: las
# fiadas se buscan por su concepto, que lleva tilde, y anular una de antes no
# bajaria la deuda del cliente.
$env:PGCLIENTENCODING = 'UTF8'

# Probar la conexion antes de tocar nada: si la contrasena esta mal, que se
# sepa en dos segundos y no a la mitad de una migracion.
Write-Host ''
Write-Host 'Probando la conexion...' -ForegroundColor DarkGray
$prueba = & $psql $conn -tAc 'SELECT 1' 2>&1
if ($LASTEXITCODE -ne 0) {
    Remove-Item Env:PGPASSWORD, Env:PGCLIENTENCODING -ErrorAction SilentlyContinue
    Write-Host ''
    Write-Host 'No se pudo conectar. No se aplico ninguna migracion.' -ForegroundColor Red
    Write-Host ''
    $prueba | ForEach-Object { Write-Host "  $_" -ForegroundColor DarkGray }
    Write-Host ''
    if ("$prueba" -match 'password authentication failed') {
        Write-Host 'La contrasena no es la correcta:' -ForegroundColor Yellow
        Write-Host '  - Es la del usuario postgres de la BASE, no la de tu cuenta de' -ForegroundColor Yellow
        Write-Host '    Supabase ni la del panel.' -ForegroundColor Yellow
        Write-Host '  - Si ya la rotaste, es la NUEVA.' -ForegroundColor Yellow
        Write-Host '  - Si no la tenes a mano, generala en:' -ForegroundColor Yellow
        Write-Host '    Settings -> Database -> Reset database password' -ForegroundColor Yellow
    } else {
        Write-Host 'Si el pooler es el que no responde, proba con la conexion directa:' -ForegroundColor Yellow
        Write-Host '  powershell -ExecutionPolicy Bypass -File scripts\aplicar-migraciones.ps1 -Directa' -ForegroundColor Yellow
    }
    exit 1
}
Write-Host 'Conexion OK' -ForegroundColor Green
Write-Host ''

$aplicadas = 0
try {
    foreach ($m in $migraciones) {
        $ruta = Join-Path $dirMigraciones $m
        if (-not (Test-Path $ruta)) {
            Write-Host "FALTA el archivo: $m" -ForegroundColor Red
            break
        }

        Write-Host "-> $m" -ForegroundColor Yellow

        # -1            : todo el archivo en una sola transaccion
        # ON_ERROR_STOP : que no siga ejecutando despues de un error
        #
        # Salvo que el archivo ya traiga su propio BEGIN/COMMIT: ahi `-1` se
        # pisa con el, el COMMIT de adentro cierra la transaccion de afuera
        # antes de tiempo y psql avisa "there is no transaction in progress".
        # Esas migraciones ya son atomicas por si mismas, asi que van sin -1.
        $tieneTransaccion = Select-String -Path $ruta -Pattern '^\s*BEGIN\s*;' -Quiet
        if ($tieneTransaccion) {
            & $psql $conn -v ON_ERROR_STOP=1 -f $ruta
        } else {
            & $psql $conn -v ON_ERROR_STOP=1 -1 -f $ruta
        }
        if ($LASTEXITCODE -ne 0) {
            Write-Host ''
            Write-Host "FALLO en $m (codigo $LASTEXITCODE)." -ForegroundColor Red
            Write-Host 'Esa migracion se revirtio entera. Las anteriores quedaron aplicadas.' -ForegroundColor Red
            break
        }

        $aplicadas++
        Write-Host "   ok" -ForegroundColor Green
    }
}
finally {
    Remove-Item Env:PGPASSWORD, Env:PGCLIENTENCODING -ErrorAction SilentlyContinue
}

Write-Host ''
if ($aplicadas -eq $migraciones.Count) {
    Write-Host "Listo: $aplicadas de $($migraciones.Count) aplicadas." -ForegroundColor Green
} else {
    Write-Host "Aplicadas $aplicadas de $($migraciones.Count)." -ForegroundColor Yellow
    Write-Host 'Corregi el error y volve a correr el script: estas tres se pueden' -ForegroundColor Yellow
    Write-Host 'repetir, las que ya pasaron quedan igual.' -ForegroundColor Yellow
}
