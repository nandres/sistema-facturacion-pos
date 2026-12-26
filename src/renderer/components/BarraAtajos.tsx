import { useEffect, useState, type ReactNode, type JSX } from 'react';

export interface Atajo {
  tecla: string;
  accion: string;
  /** Resalta el atajo principal de la pantalla (el de cobrar, tipicamente). */
  destacado?: boolean;
  /** Baja el peso visual: navegacion y otras teclas de segunda linea. */
  tenue?: boolean;
}

interface Props {
  atajos: Atajo[];
  /** Bloques de estado del sistema, alineados a la derecha. */
  estado?: ReactNode;
}

/**
 * Barra de estado al pie de la ventana.
 *
 * Cumple las dos funciones que cumple en cualquier sistema de gestion: a la
 * izquierda el mapa de teclas de la pantalla activa --el cajero trabaja de
 * memoria, pero tenerlo a la vista acorta el entrenamiento y evita que se use
 * el mouse para lo que tiene atajo-- y a la derecha el estado del puesto, que
 * tiene que poder mirarse sin cambiar de pantalla.
 *
 * Si no entra todo, lo que cede es la navegación. El estado y el reloj se ven
 * siempre: con la ventana angosta quedaban afuera, y no se sabía si la caja
 * estaba sin conexión.
 */
export default function BarraAtajos({ atajos, estado }: Props): JSX.Element {
  const reloj = useReloj();
  const navegacion = atajos.filter((a) => a.tenue);

  return (
    <div className="ui-barra-pie flex h-[26px] shrink-0 items-center gap-1.5 overflow-hidden px-2">
      <div className="flex shrink-0 items-center gap-3">
        {atajos.filter((a) => !a.tenue).map((a) => <Item key={a.tecla} atajo={a} />)}
      </div>

      <div className="ml-auto flex min-w-0 items-center">
        {/* Las teclas que no entran pasan a un segundo renglón, y no se ven
            porque el alto es el de una sola. Va al revés para que la primera en
            irse sea la de la caja, que es la pantalla donde se está. */}
        {navegacion.length > 0 && (
          <div className="flex h-[17.5px] flex-row-reverse flex-wrap items-center gap-2.5 overflow-hidden border-l border-ui-bd px-3">
            {navegacion.reverse().map((a) => <Item key={a.tecla} atajo={a} />)}
          </div>
        )}
        {estado && <div className="flex shrink-0 items-center gap-3 border-l border-ui-bd px-3">{estado}</div>}
        <span className="num shrink-0 border-l border-ui-bd pl-3 text-[11px] text-ui-txs">{reloj}</span>
      </div>
    </div>
  );
}

function Item({ atajo }: { atajo: Atajo }): JSX.Element {
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      <kbd className={`ui-tecla ${atajo.destacado ? '!border-ui-ok !bg-ui-ok !text-white' : ''}`}>
        {atajo.tecla}
      </kbd>
      <span className={`text-[11px] leading-none ${
        atajo.destacado ? 'font-bold text-ui-tx' : atajo.tenue ? 'text-ui-txt' : 'text-ui-txs'
      }`}>
        {atajo.accion}
      </span>
    </span>
  );
}

/**
 * Fecha y hora al pie. En una caja se mira mas seguido de lo que parece: para
 * fechar un remito a mano, para saber si ya se paso el cierre del turno.
 */
function useReloj(): string {
  const [ahora, setAhora] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setAhora(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  return ahora.toLocaleString('es-PY', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  });
}
