import { useEffect, useState, type JSX } from 'react';
import type { Arqueo, MovimientoCaja, ResumenTurno } from '../../shared/types/ventas';
import { formatearGs } from '../utils/formatoGuarani';
import { Aviso, BarraHerramientas, Caja, Campo, Etiqueta, Fila, Modal, Pestanas, TituloModulo, Vacio } from '../ui';
import { useUnaALaVez } from '../hooks/useUnaALaVez';
import ArqueoCaja, { HistorialArqueos } from './ArqueoCaja';

type Pestana = 'turno' | 'cierre' | 'historial';

interface Props {
  idUsuario: number;
  /** Se imprime en el ticket Z del cierre. */
  nombreCajero?: string;
}

export default function CajaControl({ idUsuario, nombreCajero }: Props): JSX.Element {
  // null si no hay un turno abierto; undefined si no se sabe, porque no se pudo leer.
  const [arqueo, setArqueo] = useState<Arqueo | null | undefined>(undefined);
  const [movimientos, setMovimientos] = useState<MovimientoCaja[]>([]);
  // Si no se pudieron leer va esto en su lugar: ni «sin movimientos» ni los de
  // antes, a los que les faltaría el que se acaba de cargar.
  const [errorMovimientos, setErrorMovimientos] = useState<string | null>(null);
  // Los totales los calcula la base, con la misma función que usa el cierre. Es
  // null si no se pudieron obtener: ahí no se muestra ningún número, porque uno
  // a medias se lee como plata que falta.
  const [resumen, setResumen] = useState<ResumenTurno | null>(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mensaje, setMensaje] = useState<string | null>(null);
  const [pestana, setPestana] = useState<Pestana>('turno');
  const [modal, setModal] = useState<'abrir' | 'entrada' | 'retirada' | null>(null);
  const [montoInput, setMontoInput] = useState('');
  const [conceptoInput, setConceptoInput] = useState('');
  const { enCurso, unaALaVez } = useUnaALaVez();

  // El turno que ya se veía queda, pero sin totales ni movimientos: les faltaría lo
  // que se acaba de cargar. Si no había ninguno deja de saberse: puede ser que se lo
  // acabe de abrir.
  function noSePudoLeer(mensaje: string) {
    setError(mensaje);
    setArqueo((antes) => antes ?? undefined);
    setResumen(null);
    setErrorMovimientos('Error al cargar movimientos.');
  }

  async function cargarEstado() {
    setCargando(true);
    setError(null);
    try {
      const r = await window.api.caja.arqueoAbierto(idUsuario);
      if (!r.ok) { noSePudoLeer(r.mensaje); return; }

      setArqueo(r.data);
      if (!r.data) {
        setMovimientos([]);
        setResumen(null);
        return;
      }

      const [rm, rr] = await Promise.all([
        window.api.caja.listarMovimientos(r.data.id_arqueo),
        window.api.caja.resumenTurno(r.data.id_arqueo),
      ]);
      if (rm.ok) setMovimientos(rm.data);
      setErrorMovimientos(rm.ok ? null : rm.mensaje);
      setResumen(rr.ok ? rr.data : null);
      if (!rr.ok) setError(rr.mensaje);
    } catch { noSePudoLeer('Error al cargar estado de caja.'); }
    finally { setCargando(false); }
  }

  useEffect(() => { cargarEstado(); }, []);

  async function abrirCaja() {
    try {
      const r = await window.api.caja.abrir(parseInt(montoInput) || 0, idUsuario);
      if (!r.ok) { setError(r.mensaje); return; }
      setMensaje(`Caja abierta — fondo inicial: ${formatearGs(r.data.fondo_inicial)}`);
      setModal(null);
      setMontoInput('');
      setPestana('turno');
      cargarEstado();
    } catch { setError('Error al abrir caja.'); }
  }

  async function registrarMov(tipo: 'entrada' | 'retirada') {
    if (!arqueo) return;
    try {
      const r = await window.api.caja.registrarMovimiento(arqueo.id_arqueo, tipo, parseInt(montoInput) || 0, conceptoInput);
      if (!r.ok) { setError(r.mensaje); return; }
      setMensaje(`${tipo === 'entrada' ? 'Entrada' : 'Retirada'} de ${formatearGs(r.data.monto)} registrada.`);
      setModal(null);
      setMontoInput('');
      setConceptoInput('');
      cargarEstado();
    } catch { setError('Error al registrar movimiento.'); }
  }

  if (cargando) return <div className="flex h-full items-center justify-center text-ui-txt">Cargando…</div>;

  const sinLeer = arqueo === undefined;
  const abierta = arqueo?.estado === 'abierta';
  const importe = (monto: number | undefined) => (monto === undefined ? '—' : formatearGs(monto));

  const tituloModal = modal === 'abrir' ? 'Apertura de caja'
    : modal === 'entrada' ? 'Entrada de efectivo'
      : 'Retiro de efectivo';

  const confirmarModal = () => unaALaVez(async () => {
    if (modal === 'abrir') await abrirCaja();
    else if (modal === 'entrada') await registrarMov('entrada');
    else if (modal === 'retirada') await registrarMov('retirada');
  });

  return (
    <div className="flex h-full min-h-0 flex-col bg-ui-fondo text-ui-tx">
      <TituloModulo
        derecha={(
          <Etiqueta tono={abierta ? 'ok' : 'neutro'}>{sinLeer ? '—' : abierta ? 'Caja abierta' : 'Caja cerrada'}</Etiqueta>
        )}
      >
        Apertura y arqueo de caja
      </TituloModulo>

      <Pestanas
        activa={pestana}
        onCambiar={setPestana}
        opciones={[
          { valor: 'turno', etiqueta: 'Turno actual' },
          { valor: 'cierre', etiqueta: 'Cierre y arqueo' },
          { valor: 'historial', etiqueta: 'Historial de arqueos' },
        ]}
      />

      <BarraHerramientas
        acciones={
          pestana === 'historial' || sinLeer ? undefined : abierta ? (
            <>
              <button type="button" onClick={() => { setMontoInput(''); setConceptoInput(''); setModal('entrada'); }} className="ui-boton">
                Entrada de efectivo
              </button>
              <button type="button" onClick={() => { setMontoInput(''); setConceptoInput(''); setModal('retirada'); }} className="ui-boton">
                Retiro de efectivo
              </button>
              {pestana !== 'cierre' && (
                <button type="button" onClick={() => setPestana('cierre')} className="ui-boton pel">
                  Cerrar caja
                </button>
              )}
            </>
          ) : (
            <button type="button" onClick={() => { setMontoInput(''); setModal('abrir'); }} className="ui-boton pri">
              Abrir caja
            </button>
          )
        }
      >
        <span className="text-[11px] text-ui-txs">
          {sinLeer ? 'Volvé a entrar a esta pantalla para reintentar.' : abierta && arqueo
            ? `Turno abierto el ${new Date(arqueo.fecha_apertura).toLocaleString('es-PY')}.`
            : 'Abrí la caja antes de la primera venta del turno.'}
        </span>
      </BarraHerramientas>

      {error && <div className="shrink-0 px-2 pt-2"><Aviso tono="peligro">{error}</Aviso></div>}
      {mensaje && <div className="shrink-0 px-2 pt-2"><Aviso tono="ok">{mensaje}</Aviso></div>}

      {pestana === 'turno' && !sinLeer && (
        !abierta || !arqueo ? (
          <Vacio>No hay ninguna caja abierta en este puesto.</Vacio>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto p-2">
            <div className="grid grid-cols-[320px_1fr] gap-3">
              <Caja titulo="Resumen del turno" cuerpoClassName="p-2">
                <Fila etiqueta="Fondo inicial" valor={formatearGs(arqueo.fondo_inicial)} />
                <Fila etiqueta="Efectivo vendido" valor={importe(resumen?.total_efectivo)} />
                <Fila etiqueta="Entradas" valor={importe(resumen?.entradas)} tono="ok" />
                <Fila etiqueta="Retiros" valor={importe(resumen?.retiros)} tono="peligro" />
                <div className="my-1.5 border-t border-ui-bd" />
                <Fila etiqueta="Esperado en caja" valor={importe(resumen?.esperado_efectivo)} fuerte grande />
              </Caja>

              <Caja titulo="Movimientos del turno" cuerpoClassName="p-0">
                {errorMovimientos ? (
                  <div className="p-2"><Aviso tono="peligro">{errorMovimientos}</Aviso></div>
                ) : movimientos.length === 0 ? (
                  <Vacio>Sin movimientos registrados en este turno.</Vacio>
                ) : (
                  <table className="ui-grilla">
                    <thead>
                      <tr>
                        <th className="w-28">Tipo</th>
                        <th className="w-36 der">Monto (Gs.)</th>
                        <th>Concepto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {movimientos.map((m) => (
                        <tr key={m.id_movimiento}>
                          <td>
                            <Etiqueta tono={m.tipo === 'entrada' ? 'ok' : 'peligro'}>
                              {m.tipo === 'entrada' ? 'Entrada' : 'Retiro'}
                            </Etiqueta>
                          </td>
                          <td className={`num text-right font-bold ${m.tipo === 'entrada' ? 'text-ui-ok' : 'text-ui-pel'}`}>
                            {m.tipo === 'entrada' ? '+' : '−'}{formatearGs(m.monto)}
                          </td>
                          <td className="text-ui-txs">{m.concepto || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Caja>
            </div>
          </div>
        )
      )}

      {pestana === 'cierre' && !sinLeer && (
        !arqueo ? (
          <Vacio>Abrí la caja para poder arquearla al final del turno.</Vacio>
        ) : !resumen ? (
          <Vacio>No se pudieron calcular los totales del turno. Volvé a entrar a esta pantalla para reintentar.</Vacio>
        ) : (
          <ArqueoCaja
            arqueo={arqueo}
            idUsuario={idUsuario}
            efectivoVendido={resumen.total_efectivo}
            entradas={resumen.entradas}
            retiros={resumen.retiros}
            nombreCajero={nombreCajero}
            onCerrado={(cerrado) => {
              setArqueo(cerrado);
              setMensaje(`Caja #${cerrado.id_arqueo} cerrada.`);
            }}
            onVolver={() => { setPestana('turno'); cargarEstado(); }}
          />
        )
      )}

      {pestana === 'historial' && <HistorialArqueos />}

      {modal && (
        <Modal
          titulo={tituloModal}
          ancho="w-[400px]"
          onCerrar={() => setModal(null)}
          pie={
            <>
              <button type="button" onClick={() => setModal(null)} className="ui-boton">Cancelar</button>
              <button type="button" onClick={confirmarModal} disabled={enCurso} className="ui-boton pri">Confirmar</button>
            </>
          }
        >
          <div
            className="space-y-2 p-3"
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirmarModal(); } }}
          >
            <Campo rotulo={modal === 'abrir' ? 'Fondo inicial (Gs.)' : 'Monto (Gs.)'}>
              <input
                type="number"
                value={montoInput}
                onChange={(e) => setMontoInput(e.target.value)}
                className="ui-campo num !h-[30px] text-right !text-[15px] font-bold"
                autoFocus
              />
            </Campo>

            {(modal === 'entrada' || modal === 'retirada') && (
              <Campo rotulo="Concepto (opcional)">
                <input
                  type="text"
                  value={conceptoInput}
                  onChange={(e) => setConceptoInput(e.target.value)}
                  className="ui-campo"
                />
              </Campo>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
