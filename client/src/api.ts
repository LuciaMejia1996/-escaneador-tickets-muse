// Cliente RPC tipado: `api.listTickets({})` hace POST /api/listTickets. Los
// tipos salen de `server/src/actions.ts`; el import es solo de tipos, así
// que el navegador nunca carga código del servidor.
import type { z } from "zod";
import type { Actions } from "../../server/src/actions";

type ActionMap = typeof Actions;
type Api = {
  [Name in keyof ActionMap]: (
    args: z.input<ActionMap[Name]["request"]>,
  ) => Promise<z.output<ActionMap[Name]["response"]>>;
};

export type ApiResponse<Name extends keyof ActionMap> = z.output<
  ActionMap[Name]["response"]
>;

async function call(name: string, args: unknown): Promise<unknown> {
  const response = await fetch(`/api/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (response.status === 401) {
    // Sesión caducada: a la pantalla de entrada, y de vuelta aquí.
    location.assign(
      `/login?next=${encodeURIComponent(location.pathname + location.search)}`,
    );
  }
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
  return response.json();
}

export const api = new Proxy({} as Api, {
  get: (_target, name) => (args: unknown) => call(String(name), args),
});
