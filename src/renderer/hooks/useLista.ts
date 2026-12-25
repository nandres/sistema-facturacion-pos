import { useEffect, useRef, useState } from 'react';
import type { Resultado } from '../../shared/types/api';

/** Cuánto después de un error se la vuelve a pedir, si hay que insistir. */
const REINTENTO_MS = 30_000;

/**
 * Una lista que se lee de la base, y qué se puede decir de ella si no se pudo.
 *
 * Vacía porque no hay nada y vacía porque no se leyó se veían igual: sin internet
 * las pantallas aseguraban «No hay cuentas a pagar.» o «0 ventas». `sinLeer` es la
 * segunda: ahí el número va con «—» y no se dice ninguna de esas frases. Si ya
 * había una lista a la vista queda, y `aviso` dice que es la de antes.
 *
 * @param siNoVuelve Lo que se muestra si la consulta ni siquiera vuelve con un error.
 * @param insistir Si falla, volver a pedirla sola hasta poder leerla. Es para la venta,
 * donde nadie va a salir y volver a entrar para que se lea de nuevo.
 */
export function useLista<T>(
  leer: () => Promise<Resultado<T[]>>, siNoVuelve: string, { insistir = false } = {},
) {
  const [lista, setLista] = useState<T[]>([]);
  const [cargando, setCargando] = useState(true);
  // Con la hora y no solo el texto: el mismo error dos veces son dos intentos.
  const [error, setError] = useState<{ mensaje: string; cuando: number } | null>(null);

  // Lo que hay que leer ahora, no cuando se armó quien llama a `cargar`: un pago
  // puede terminar después de que se cambió de solapa.
  const leerRef = useRef(leer);
  leerRef.current = leer;

  // Sin internet cada lectura tarda unos siete segundos en fallar, y en ese rato se
  // puede pedir otra. Vale la última que se pidió, contesten en el orden que contesten.
  const lecturas = useRef(0);

  async function cargar(): Promise<void> {
    const esta = ++lecturas.current;
    setCargando(true);
    let r: Resultado<T[]>;
    try {
      r = await leerRef.current();
    } catch (err) {
      console.error('[useLista]', err);
      r = { ok: false, codigo: 'UNKNOWN', mensaje: siNoVuelve };
    }
    if (esta !== lecturas.current) return;
    if (r.ok) setLista(r.data);
    setError(r.ok ? null : { mensaje: r.mensaje, cuando: window.performance.now() });
    setCargando(false);
  }

  // La espera corre desde el error: si en un corte largo se dejó de insistir, al volver
  // se la pide enseguida. Y nunca hay dos en camino: con la red colgada una puede tardar
  // más que la espera, y si salieran otras no llegaría a valer ninguna.
  useEffect(() => {
    if (!insistir || error === null || cargando) return;
    const reloj = setTimeout(cargar, error.cuando + REINTENTO_MS - window.performance.now());
    return () => clearTimeout(reloj);
  }, [insistir, error, cargando]);

  /** Para cuando pasa a ser otra: la de antes no es una versión vieja de esta. */
  function vaciar(): void {
    setLista([]);
    setError(null);
  }

  const sinLeer = lista.length === 0 && (cargando || error !== null);
  const aviso = error !== null && lista.length > 0
    ? `No se pudo actualizar la lista: sigue con los datos de antes. ${error.mensaje}`
    : error?.mensaje ?? null;

  return { lista, cargando, sinLeer, aviso, cargar, vaciar };
}
