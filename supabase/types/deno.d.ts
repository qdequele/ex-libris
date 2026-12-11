// The part of the Deno API the Edge Functions use, so `tsc` (Node) can typecheck their entry
// points. Deno itself never loads this file: it is not imported by any function.
declare namespace Deno {
  const env: {
    get(name: string): string | undefined;
  };
  function serve(handler: (request: Request) => Response | Promise<Response>): unknown;
}
