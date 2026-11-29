import type { ConsecuenciaAbandono } from "@eltruco/cliente/abandono.ts";
import { textoConfirmarAbandono } from "../mesa/abandono.ts";
import { Confirmacion } from "./Confirmacion.tsx";

export function ConfirmarAbandono({ titulo, consecuencia, pendiente, error, alCancelar, alConfirmar }: {
  titulo: string; consecuencia: ConsecuenciaAbandono; pendiente: boolean; error?: string;
  alCancelar: () => void; alConfirmar: () => void;
}) {
  return (
    <Confirmacion visible titulo={titulo} texto={textoConfirmarAbandono(consecuencia)} ocupado={pendiente}
      error={error} confirmar={error ? "Reintentar" : "Abandonar"} alCancelar={alCancelar} alConfirmar={alConfirmar} />
  );
}
