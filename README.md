# Sistema de Facturación y Stock

[![CI](https://github.com/nandres/sistema-facturacion-pos/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/nandres/sistema-facturacion-pos/actions/workflows/ci.yml)

Punto de venta y control de stock para supermercados en Paraguay. Aplicación de
escritorio Windows, pensada para el mostrador: se opera con lector de códigos de
barras y teclado, sin mouse, e imprime en ticketera térmica sin pasar por el
diálogo de impresión de Windows.

Está **en uso en un comercio real**, no es una maqueta.

![Punto de venta](docs/capturas/punto-de-venta.png)

*Pantalla de cobro. Desglose de IVA por tasa (5% y 10%), teclado numérico para
el efectivo, y toda la operación con teclas de función: el cajero no toca el
mouse. Los datos de las capturas son inventados.*

> **Software propietario.** Ver [LICENSE](LICENSE).

## Qué hace

- **Caja.** Escaneo continuo, modo cantidad, modo báscula (peso en gramos),
  venta a crédito, envases retornables, cálculo de vuelto y desglose de IVA.
- **Stock.** Alta y edición de productos, alertas por debajo del mínimo,
  importación desde Excel, impresión de etiquetas EAN-13.
- **Caja diaria.** Apertura, entradas y retiros de efectivo, cierre con arqueo
  y ticket Z.
- **Historial.** Reimpresión de tickets, anulaciones y notas de crédito con
  reposición de stock.
- **Compras, proveedores, cuentas por pagar y cobrar, cuenta corriente de
  clientes.**
- **Informes** de ganancias, envases, productos más vendidos y ventas por hora.
- **Modo offline.** La caja sigue vendiendo sin internet y sincroniza al volver.

### Cómo se ve

| Menú principal | Control de stock |
|---|---|
| ![Menú principal](docs/capturas/menu-principal.png) | ![Control de stock](docs/capturas/control-de-stock.png) |
| Estado del turno, vendido del día y alerta de reposición de un vistazo. | Productos por debajo del mínimo, con generación e impresión de etiquetas EAN-13. |

![Informes de ganancias](docs/capturas/informes.png)

*Ganancia por línea de venta, con precio de costo y de venta. El costo se guarda
por producto, así que el margen sale del dato real y no de un porcentaje fijo.*

## Stack

| Capa | Tecnología |
|---|---|
| Escritorio | Electron 44 |
| Interfaz | React 19 + TypeScript + Tailwind |
| Backend | Node.js (proceso main de Electron) |
| Base de datos | Supabase (PostgreSQL) |
| Empaquetado | electron-vite + electron-builder |
| Pruebas | Vitest + Testing Library |

## Requisitos

- Node.js 22 o superior (lo que piden vite 7 y vitest 5)
- Windows 10/11 (la impresión ESC/POS escribe directo al puerto)
- Un proyecto de Supabase

## Instalación

### En un comercio

**Para actualizar a 1.2.10**, primero hacé una copia de respaldo y verificá
las migraciones del comercio. Desde la versión 1.1.0 se agregaron cinco, que
no van en el orden de su número:

1. Con las cajas todavía en 1.1.0, que pueden seguir vendiendo:
   `20261222000001_venta_offline_completa.sql`,
   `20261223000001_arqueo_descuenta_vuelto.sql` y
   `20261224000001_devoluciones_en_el_arqueo.sql`.
2. Enseguida, la versión nueva. Cerrá el turno y probá la actualización en una
   caja de ensayo antes de pasar a las demás.
3. Con todas las cajas en 1.2.10 y el local cerrado:
   `20261221000001_permisos_de_sesion.sql` y
   `20261221000002_auth_columnas_token.sql`. La segunda enciende el ingreso
   nuevo en las cajas que tengan cargada la clave pública.

Aplicalas de a una desde el SQL Editor de Supabase. `supabase db push` va por
número: encendería el ingreso nuevo antes de instalar.

Las ventas que una caja 1.1.0 tenga «sin sincronizar» no salen con esa versión:
entran solas, con su fecha, al abrir la nueva. Las fiadas no, porque la 1.1.0 no
guardaba a quién se le fió: la caja las muestra aparte para volver a cargarlas.
Antes de actualizar, verificá que nadie haya cargado ninguna a mano, porque
quedaría dos veces.

En la caja de ensayo comprobá el lector, el ticket, el vuelto, la anulación,
una devolución y la sincronización de una venta sin conexión.

El instalador es uno solo y sirve para cualquier cliente: no lleva adentro
ninguna credencial ni ningún dato del negocio.

1. Descargar el `.exe` de la
   [última versión](https://github.com/nandres/sistema-facturacion-pos/releases/latest)
   y ejecutarlo.
2. La primera vez, la aplicación pide la **dirección del proyecto Supabase** y
   la **clave de servicio**. En el panel de Supabase del comercio, la dirección
   está en *Connect* y la clave en *Settings → API Keys*: es la que empieza con
   `sb_secret_`. Queda guardada en esa máquina, cifrada con el almacén de Windows.
3. Cargar el nombre y el RUC del comercio en *Configuración*. Encabezan cada
   ticket.
4. Elegir la impresora en esa misma pantalla.

La conexión se puede cambiar después desde *Configuración*, sin reinstalar. Si la
base deja de aceptar la clave, el ingreso lo avisa y ofrece cargar otra.

> **Al actualizar desde una versión anterior a la 1.1.0**, la caja va a pedir
> la conexión una vez: antes venía adentro del instalador y ahora vive en la
> máquina. Es una sola vez por terminal.

### Para desarrollar

```bash
npm install
cp .env.example .env
```

Completar `.env` con los datos del proyecto de Supabase:

```
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
TICKETERA_NOMBRE=5830 series
```

`SUPABASE_SERVICE_ROLE_KEY` ignora las políticas de la base. Es el respaldo del
ingreso mientras el login por usuario termina de probarse en el mostrador, y el
objetivo es dejar de necesitarla.

El `.env` **sólo sirve para desarrollo**: siembra la configuración la primera
vez que arranca la app en esta máquina, para no tener que cargarla a mano. El
instalador no lo empaqueta.

> **`.env` nunca se versiona.** Está en `.gitignore` y el historial del
> repositorio está verificado y limpio de credenciales.

Aplicar las migraciones de `supabase/migrations/` en orden, desde el SQL Editor
de Supabase o con la CLI.

## Comandos

```bash
npm run dev          # levanta la app en desarrollo
npm run typecheck    # chequea main Y renderer
npm run lint         # ESLint 9 (flat config)
npm test             # vitest: IVA, vuelto, crédito, carrito, ticket y la caja
npm run build        # corre typecheck primero
npm run package      # genera el instalador
```

`npm run typecheck` no es opcional: Vite compila sin verificar tipos, así que
sin esto un error del renderer no aparece hasta ejecutar la aplicación.

## Arquitectura

```
src/
├── main/       proceso principal — services/ (negocio + Supabase), ipc/ (79 canales)
├── preload/    puente contextBridge que expone window.api
├── renderer/   React — components/ (pantallas), hooks/, contexts/
└── shared/     tipos y utilidades que cruzan procesos
```

Dos reglas que conviene saber antes de tocar código:

1. **Agregar un canal IPC toca cuatro archivos:** `shared/ipc/canales.ts`,
   `main/ipc/index.ts`, `preload/index.ts` y `shared/types/api.ts`. Un canal
   que existe de un lado y no del otro no falla al compilar: falla en
   producción.
2. **Todo lo que cruza IPC devuelve `Resultado<T>`** — `{ ok: true, data }` o
   `{ ok: false, codigo, mensaje }`. Hay que estrechar con `if (!r.ok)` antes
   de leer `mensaje`.

El renderer nunca habla con Supabase: todo pasa por IPC al proceso main, que es
el único que tiene la credencial.

## Hardware

- **Lector de códigos de barras.** USB, emula teclado, cierra cada lectura con
  `Enter`. El input de escaneo de la caja **no puede perder el foco** durante el
  cobro.
- **Ticketera térmica.** ESC/POS crudo al puerto, papel de 32 columnas. Los
  constructores `construirTicket()`, `construirNotaCredito()` y
  `construirEtiquetaCodigo()` devuelven bytes fijos, incluido el pulso que abre
  el cajón — **no se modifican**.

## Idioma

Las entidades del dominio, los nombres de tabla y los textos de interfaz van en
**español** (`productos`, `ventas`, `vuelto`, `arqueo`). Los comentarios de
código y los mensajes de commit también.

## Publicar una versión

El instalador se publica en GitHub Releases. Cada caja consulta
`version.json` en la rama principal para saber si se le ofrece una actualización.
Se puede publicar un instalador para ensayos y mantener el aviso en la versión anterior.

1. `git tag vX.Y.Z && git push origin vX.Y.Z` dispara
   `.github/workflows/release.yml`, que prueba el código, construye el
   instalador en Windows y crea un borrador con su `sha256`.
2. Documentá los requisitos de migración, publicá el Release y verificá
   que el archivo descargado de la URL pública coincida con el `sha256`.
3. Antes de ofrecer la actualización, verificá el respaldo, las migraciones
   previas de los comercios que usan el canal y la prueba en una caja de ensayo.
   Para la 1.2.10 seguí el orden de [En un comercio](#en-un-comercio).
   Sin las tres primeras migraciones puede fallar el cierre de turno.
4. Recién entonces actualizá la versión, la URL del `.exe`, el `sha256` y el
   resumen de cambios en `version.json`. Verificá el archivo desde su URL
   pública. Completá las migraciones posteriores en el momento indicado en la guía.

> **El repositorio tiene que ser público para que el canal funcione.** El
> actualizador pide `version.json` a `raw.githubusercontent.com` sin
> autenticarse; contra un repositorio privado eso devuelve 404 siempre —no 403,
> así que ni siquiera se distingue de un archivo que no existe— y ninguna caja
> se entera nunca de una versión nueva. Con el repositorio público la URL
> responde 200 y el canal queda operativo.

## Estado

En uso. Verificaciones en verde: `typecheck`, `lint`, `test` y
`build`, con 0 errores y 0 warnings.

> **Antes de desplegar:** revisar que las migraciones de `supabase/migrations/`
> estén aplicadas contra la base del comercio, en el orden que dice
> [En un comercio](#en-un-comercio). El sistema no las aplica solo, y una función
> que el código llama y la base no tiene falla recién en el mostrador.
