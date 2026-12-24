import { obtenerClienteSupabase } from './baseService';
import { conRespaldo, getCategoriasCache, guardarCategoriasCache } from './offlineService';

export interface Categoria {
  id_categoria: number;
  nombre: string;
  color: string;
}

/** Los rubros. Sin conexión, los de la última vez que se leyeron. */
export async function listarCategorias(): Promise<Categoria[]> {
  return conRespaldo(async (corte) => {
    const supabase = obtenerClienteSupabase();
    const { data, error } = await supabase
      .from('categorias')
      .select('*')
      .order('nombre', { ascending: true })
      .retry(false)
      .abortSignal(corte);
    if (error) throw new Error(`Error al listar categorías: ${error.message}`);
    const categorias = (data ?? []) as Categoria[];
    guardarCategoriasCache(categorias);
    return categorias;
  }, getCategoriasCache);
}

export async function crearCategoria(nombre: string, color?: string): Promise<Categoria> {
  const supabase = obtenerClienteSupabase();
  const { data, error } = await supabase.from('categorias').insert({ nombre, color: color || '#6B7280' }).select().single();
  if (error) throw new Error(`Error al crear categoría: ${error.message}`);
  return data as Categoria;
}

export async function eliminarCategoria(id: number): Promise<void> {
  const supabase = obtenerClienteSupabase();
  const { error } = await supabase.from('categorias').delete().eq('id_categoria', id);
  if (error) throw new Error(`Error al eliminar categoría: ${error.message}`);
}
