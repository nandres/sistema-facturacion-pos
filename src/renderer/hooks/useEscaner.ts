// El estado del input de escaneo: lo que se está tipeando, los dos modos que
// cambian cómo se interpreta, y el desplegable de sugerencias.
//
// ── POR QUÉ VIVE ACÁ Y NO EN VentaPOS ──────────────────────────────────────
//
// Es el bloque que la regla de oro protege: el lector USB emula un teclado y
// termina cada lectura con `Enter`, así que **el input no puede perder el
// foco** durante el cobro. `refocarEscaneo()` es lo que lo devuelve, y lo
// llaman veinticinco lugares distintos de la pantalla --cada botón, cada
// modal, cada acción que pudo haberse robado el foco--.
//
// Alcanzaba con que uno se olvidara para dejar la caja sin lector, así que los
// clics, el Escape y el final de un cobro lo devuelven solos, sin que nadie
// tenga que llamarlo.
//
// ── QUÉ SE QUEDA AFUERA, Y POR QUÉ ─────────────────────────────────────────
//
// `manejarEscaneo` **no** está acá. Interpreta la tecla, sí, pero después
// orquesta el carrito, los mensajes, el editor de productos y la línea
// seleccionada: meterlo en el hook obligaría a inyectarle media pantalla como
// parámetros, y eso es mover el enredo de lugar, no deshacerlo.
//
// Lo que sí salió es la lógica pura que ese manejador usaba: `fijarCantidad` y
// `pesoDesdeGramos` viven en `shared/carrito/` y tienen pruebas propias.
//
// La extracción está cubierta por `VentaPOS.test.tsx`, que escribe en el input
// y dispara `Enter` igual que el lector.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Producto } from '../../shared/types/productos';

/** `procesando`: hay un cobro en curso, y mientras dura el campo está desactivado. */
export function useEscaner(procesando: boolean) {
  const [codigoEscaneo, setCodigoEscaneo] = useState('');

  /** `*` entra en modo cantidad: lo tipeado deja de ser un código. */
  const [modoCantidad, setModoCantidad] = useState(false);
  /** En modo báscula se tipea el peso en gramos y después se escanea el producto. */
  const [modoBascula, setModoBascula] = useState(false);
  const [pesoPendiente, setPesoPendiente] = useState<number | null>(null);
  const esperandoPeso = modoBascula && pesoPendiente === null;

  // Búsqueda por nombre: se dispara sola cuando lo tipeado tiene letras.
  const [sugerencias, setSugerencias] = useState<Producto[]>([]);
  const [indiceSeleccionado, setIndiceSeleccionado] = useState(-1);
  const [dropdownAbierto, setDropdownAbierto] = useState(false);

  const inputEscaneoRef = useRef<HTMLInputElement>(null);
  const timeoutBusqueda = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const dropdownRef = useRef<HTMLDivElement>(null);

  const refocarEscaneo = useCallback(() => {
    // setTimeout para correr después del render que pueda haber cambiado
    // el árbol de elementos (botones que aparecen/desaparecen).
    setTimeout(() => inputEscaneoRef.current?.focus(), 0);
  }, []);

  // Después de un clic el foco queda en el botón, o en ningún lado si el botón
  // se va de la pantalla; al cerrar una ventana con Escape pasa lo mismo. Ahí
  // lo que se escanea se pierde, y el Enter del lector vuelve a apretar ese
  // botón. Un campo o una ventana abierta (`.ui-velo` es el fondo de `Modal`),
  // en cambio, lo tomaron a propósito.
  const devolverFoco = useCallback(() => {
    setTimeout(() => {
      const ocupado = document.activeElement?.matches('input, select, textarea') || document.querySelector('.ui-velo');
      if (!ocupado) inputEscaneoRef.current?.focus();
    }, 0);
  }, []);

  useEffect(() => {
    const alTeclear = (e: KeyboardEvent) => { if (e.key === 'Escape') devolverFoco(); };
    // Apretar la rueda prende el desplazamiento automático de Chromium, que se queda
    // con la primera tecla: el código entraría sin su primer dígito.
    const alApretar = (e: MouseEvent) => { if (e.button === 1) e.preventDefault(); };

    // `mouseup` porque el botón derecho no da `click`; `click`, por los botones que se
    // aprietan con el teclado. En captura: algunos frenan el evento antes de que
    // llegue arriba.
    document.addEventListener('mousedown', alApretar, true);
    document.addEventListener('mouseup', devolverFoco, true);
    document.addEventListener('click', devolverFoco, true);
    document.addEventListener('keydown', alTeclear, true);
    return () => {
      document.removeEventListener('mousedown', alApretar, true);
      document.removeEventListener('mouseup', devolverFoco, true);
      document.removeEventListener('click', devolverFoco, true);
      document.removeEventListener('keydown', alTeclear, true);
    };
  }, [devolverFoco]);

  // Desactivado, el campo pierde el foco y no lo vuelve a tomar. Pedírselo apenas
  // terminaba el cobro llegaba antes de que React lo activara: este efecto corre
  // después.
  useEffect(() => { if (!procesando) devolverFoco(); }, [procesando, devolverFoco]);

  return {
    codigoEscaneo, setCodigoEscaneo,
    modoCantidad, setModoCantidad,
    modoBascula, setModoBascula,
    pesoPendiente, setPesoPendiente, esperandoPeso,
    sugerencias, setSugerencias,
    indiceSeleccionado, setIndiceSeleccionado,
    dropdownAbierto, setDropdownAbierto,
    inputEscaneoRef, timeoutBusqueda, dropdownRef,
    refocarEscaneo,
  };
}
