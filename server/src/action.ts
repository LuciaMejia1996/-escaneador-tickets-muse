// Acciones RPC tipadas: cada una se expone como POST /api/<nombre>, valida
// la entrada con zod y su tipo de respuesta llega tal cual al cliente.
import type { z } from "zod";

export interface Action<Req extends z.ZodType, Res extends z.ZodType> {
  description: string;
  request: Req;
  response: Res;
  handler(args: z.output<Req>): Promise<z.output<Res>>;
}

export function defineAction<Req extends z.ZodType, Res extends z.ZodType>(
  action: Action<Req, Res>,
): Action<Req, Res> {
  return action;
}
