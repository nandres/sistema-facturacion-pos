import { useEffect, useRef, useState } from 'react';

/**
 * Corre una acción por vez: mientras una no terminó, las demás se ignoran.
 *
 * Las pantallas que guardan aceptaban un segundo Enter o un segundo clic con el
 * primero todavía en camino, y cada uno era un registro nuevo: un cobro de deuda
 * de más, una compra con el stock doble, dos turnos de caja.
 *
 * ── POR QUÉ NO SE SUELTA APENAS TERMINA ────────────────────────────────────
 *
 * El formulario se vacía con un cambio de estado, y React lo dibuja después. En
 * el medio la pantalla sigue llena: soltar en el `finally` dejaba pasar justo la
 * pulsación que caía ahí, con los datos de lo que se acababa de guardar. Por eso
 * se suelta recién con el resultado ya dibujado.
 */
export function useUnaALaVez() {
  const ocupadoRef = useRef(false);
  const [enCurso, setEnCurso] = useState(false);
  const [terminadas, setTerminadas] = useState(0);

  // Cuenta las terminadas en vez de mirar `enCurso`: si la acción termina sin
  // esperar nada, `enCurso` va y vuelve en el mismo dibujo y el efecto no corre.
  useEffect(() => { ocupadoRef.current = false; }, [terminadas]);

  async function unaALaVez(accion: () => Promise<void>): Promise<void> {
    if (ocupadoRef.current) return;
    ocupadoRef.current = true;
    setEnCurso(true);
    try {
      await accion();
    } finally {
      setEnCurso(false);
      setTerminadas((n) => n + 1);
    }
  }

  return { enCurso, unaALaVez };
}
