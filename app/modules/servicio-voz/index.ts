// El servicio en primer plano de la voz propia. Solo Android: sin él, Android 14 corta el micrófono cuando la app
// pasa a segundo plano. En iOS y la web no hay módulo y las funciones no hacen nada.
import { requireOptionalNativeModule } from "expo";

interface ModuloServicioVoz {
  iniciar(texto: string): Promise<void>;
  detener(): Promise<void>;
}

const modulo = requireOptionalNativeModule<ModuloServicioVoz>("ServicioVoz");

export const hayServicioVoz = modulo != null;
export const iniciarServicioVoz = (texto: string) => modulo?.iniciar(texto) ?? Promise.resolve();
export const detenerServicioVoz = () => modulo?.detener() ?? Promise.resolve();
