// Tipos públicos del módulo de ventas, compartidos entre main y renderer.
// Mantener en sync con ventaService.ts y con la migración SQL de
// registrar_venta (CHECK constraints, columnas).

// Catálogo de medios de pago aceptados.
//
// `credito` es la venta fiada. No lo elige el cajero en el selector --para eso
// está `MedioPagoManual`--: lo pone el sistema cuando la venta va a la cuenta
// corriente del cliente. Existe como medio propio porque el arqueo necesita
// distinguirlo: es una venta registrada por la que NO entró plata al cajón.
export type MedioPago = 'efectivo' | 'tarjeta' | 'transferencia' | 'cheque' | 'credito';

/** Los que el cajero puede elegir a mano en el panel de cobro. */
export type MedioPagoManual = Exclude<MedioPago, 'credito'>;

/**
 * Cómo se le devolvió la plata al cliente. `credito` es que se le descontó de
 * la deuda. Solo `efectivo` sale del cajón.
 */
export type MedioDevolucion = Exclude<MedioPago, 'cheque'>;

export interface PagoInput {
  medio_pago: MedioPago;
  monto: number;
}

export interface PagoVenta {
  id_pago: number;
  id_venta: number;
  medio_pago: MedioPago;
  monto: number;
}

// Medio de pago de la cabecera. `mixto` cuando hubo más de uno; el desglose
// real vive en `pagos_venta`, que es lo que mira el cierre de caja.
export type TipoPago = MedioPago | 'mixto';

export interface LineaVentaInput {
  codigo_barras: string;
  cantidad: number;         // numeric(10,3) en BD — soporta productos por peso
  precio_unitario: number;  // numeric(12,0) en BD — guaraní entero
}

export interface CabeceraVentaInput {
  total_pagado: number;
  monto_recibido: number;
  tipo_pago: TipoPago;
  pagos: PagoInput[];
  /**
   * Quién la cobró. La base lo respeta en las ventas de la cola; en línea, con
   * el ingreso por Supabase Auth, pone el del token.
   */
  id_usuario?: number | null;
  /**
   * A quién se le fía. En una venta `credito`, la base carga la deuda en la
   * misma transacción. Ver `20261222000001_venta_offline_completa.sql`.
   */
  id_cliente?: number | null;
  /**
   * Identificador que pone la caja antes del primer intento, para que un
   * reintento no duplique la venta: si la base la confirmó y se perdió la
   * respuesta, la reconoce por acá. Ver `20260901000001_venta_idempotente.sql`.
   */
  referencia_externa?: string | null;
  /**
   * Cuándo se cobró, en ISO. La manda solo la cola offline: para la base
   * significa que la venta ya pasó. En línea la hora la pone la base.
   */
  fecha_hora?: string | null;
}

export interface VentaInput {
  cabecera: CabeceraVentaInput;
  lineas: LineaVentaInput[];
}

export interface Venta {
  id_venta: number;
  fecha_hora: string;       // ISO 8601 timestamptz
  total_pagado: number;
  monto_recibido: number;
  vuelto: number;           // columna GENERATED en BD
  tipo_pago: TipoPago;
  id_usuario: number | null;
  id_cliente: number | null;
  /** NULL en las ventas en línea de la 1.1.0, que no la mandaban. */
  referencia_externa?: string | null;
  /** Cuándo llegó a la base. Difiere de `fecha_hora` si pasó por la cola. */
  registrada_en?: string | null;
  /** Quién la envió, según su token. NULL si se envió sin token. */
  enviada_por?: number | null;
}

export interface LineaVenta {
  id_detalle: number;
  id_venta: number;
  codigo_barras: string;
  cantidad: number;
  precio_unitario: number;
}

export interface VentaConLineas {
  venta: Venta;
  lineas: LineaVenta[];
  /**
   * La deuda que la base cargó junto con la venta. Si es una fiada y esto
   * falta, la base no tiene la migración 20261222000001 y la deuda no se cargó.
   */
  fiado?: { id_cliente: number; monto: number } | null;
}

export interface LineaTicket {
  nombre: string;
  cantidad: number;
  precio_unitario: number;
}

export interface DatosTicket {
  id_venta: number;
  fecha_hora: string;
  total_pagado: number;
  monto_recibido: number;
  vuelto: number;
  tipo_pago: string;
  lineas: LineaTicket[];
  ivaPorTasa?: Record<number, number>;
}

// Ticket Z (cierre de caja). No comparte forma con DatosTicket: no tiene
// lineas de articulo ni vuelto, y en cambio lleva el desglose por medio de
// pago, los movimientos del turno y el resultado del arqueo.
export interface DatosTicketZ {
  id_arqueo: number;
  cajero?: string;
  fecha_apertura: string;
  fecha_cierre: string | null;
  fondo_inicial: number;
  total_efectivo: number;
  total_tarjeta: number;
  total_transferencia: number;
  total_mixto: number;
  total_ventas: number;
  entradas: number;
  retiros: number;
  esperado: number;
  declarado: number;
  diferencia: number;
}

export interface VentaResumen {
  id_venta: number;
  fecha_hora: string;
  total_pagado: number;
  monto_recibido: number;
  vuelto: number;
  tipo_pago: string;
  estado: string;
}

export interface VentaDetalleLinea {
  id_detalle: number;
  codigo_barras: string;
  nombre: string;
  cantidad: number;
  precio_unitario: number;
}

export interface VentaDetalle {
  venta: VentaResumen;
  lineas: VentaDetalleLinea[];
}

export interface Arqueo {
  id_arqueo: number;
  fecha_apertura: string;
  fondo_inicial: number;
  fecha_cierre: string | null;
  fondo_declarado: number | null;
  total_efectivo: number;
  total_tarjeta: number;
  total_transferencia: number;
  total_mixto: number;
  total_ventas: number;
  esperado_efectivo: number | null;
  diferencia: number | null;
  estado: 'abierta' | 'cerrada';
}

/**
 * Los totales del turno abierto. Los calcula `resumen_turno` en la base, que es
 * la misma cuenta que guarda `cerrar_caja`: la pantalla no suma nada.
 */
export interface ResumenTurno {
  id_arqueo: number;
  /** Lo que dejaron las ventas en el cajón, sin el vuelto. Puede ser negativo. */
  total_efectivo: number;
  total_tarjeta: number;
  total_transferencia: number;
  total_mixto: number;
  total_ventas: number;
  entradas: number;
  /** Incluye las devoluciones en efectivo. */
  retiros: number;
  esperado_efectivo: number;
}

export interface DevolucionCreada {
  id_devolucion: number;
  total_devuelto: number;
  venta_anulada: boolean;
  // Los tres que siguen faltan si la base no tiene la migración 20261224000001.
  medio_devolucion?: MedioDevolucion;
  /** Si quien devolvió tenía una caja abierta donde anotarlo. */
  caja_abierta?: boolean;
  /**
   * Lo que se anotó en esa caja, negativo si salió plata. Es cero o positivo si
   * la venta era del mismo turno y quedó anulada, porque deja de sumar.
   */
  movimiento_caja?: number;
}

export interface ProductoAlertaStock {
  codigo_barras: string;
  nombre: string;
  stock: number;
  precio_venta: number;
}

export interface VentaPendiente {
  idTemp: string;
  payload: VentaInput;
  fecha: string;
  intentos: number;
}

/**
 * Una pendiente que agotó los reintentos, con el motivo del último fallo.
 *
 * No se borra nunca: es una venta que el comercio ya cobró y cuya mercadería
 * ya salió del local. Sale de la cola de sincronización y queda acá para poder
 * cargarla a mano.
 */
export interface VentaFallida extends VentaPendiente {
  ultimoError: string;
  descartadaEn: string;
}

export interface EstadoOffline {
  conectado: boolean;
  pendientes: number;
  /** Las que agotaron reintentos y hay que cargar a mano. */
  fallidas: number;
}

export interface ResultadoSincronizacion {
  sincronizadas: number;
  fallaron: number;
}

export interface MovimientoCaja {
  id_movimiento: number;
  id_arqueo: number;
  tipo: 'entrada' | 'retirada';
  monto: number;
  concepto: string;
  fecha: string;
}

export interface Cuenta {
  id_cuenta: number;
  proveedor?: string;
  cliente?: string;
  monto: number;
  saldo: number;
  concepto: string;
  fecha_vencimiento: string | null;
  fecha: string;
  estado: string;
}

export interface LineaGanancia {
  id_venta: number;
  fecha_hora: string;
  codigo_barras: string;
  nombre: string;
  cantidad: number;
  precio_venta: number;
  precio_costo: number;
  ganancia: number;
}

export interface ResumenEnvase {
  id_envase: number;
  nombre: string;
  cantidad_total: number;
  monto_total: number;
}

export interface UsuarioSesion {
  id_usuario: number;
  nombre_empleado: string;
  rol: string;
}

export interface Envase {
  id_envase: number;
  nombre: string;
  precio: number;
}

export type DatosProducto = import('./productos').Producto;

/**
 * Un cobro que se mandó y del que todavía no se sabe si entró.
 *
 * `contenido` es lo que se mandó a cobrar: si el carrito cambió desde entonces,
 * es otra venta y la referencia ya no sirve.
 */
export interface IntentoDeCobro {
  contenido: string;
  referencia: string;
}

/** La venta que se apartó con F7 para atender a otro cliente. */
export interface VentaRetenida {
  carrito: CarritoGuardado['carrito'];
  pagos: PagoInput[];
  intento: IntentoDeCobro | null;
}

export interface CarritoGuardado {
  carrito: Array<{
    codigo_barras: string;
    nombre: string;
    precio_unitario: number;
    cantidad: number;
    stock_disponible: number;
    iva: number;
  }>;
  montoRecibido: number;
  pagos: PagoInput[];
  timestamp: number;
  /** Falta en las copias que dejó la 1.1.0. */
  intento?: IntentoDeCobro | null;
  /** Falta en las copias que dejó la 1.2.6. */
  retenida?: VentaRetenida | null;
}

export interface Proveedor {
  id_proveedor: number;
  ruc: string | null;
  razon_social: string;
  telefono: string | null;
  contacto: string | null;
  activo: boolean;
}

export interface CompraDB {
  id_compra: number;
  id_proveedor: number | null;
  fecha_hora: string;
  total: number;
  factura_numero: string | null;
}

export interface TopProducto {
  codigo_barras: string;
  nombre: string;
  cantidad_total: number;
  monto_total: number;
}

export interface VentaPorHora {
  hora: number;
  cantidad: number;
  monto: number;
}

export interface ClienteFiado {
  id_cliente: number;
  nombre: string;
  ruc: string | null;
  telefono: string | null;
  direccion: string | null;
  limite_credito: number;
  saldo_deudor: number;
  activo: boolean;
}
