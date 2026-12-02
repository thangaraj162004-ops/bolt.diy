import { createRequestHandler, RouterContextProvider, type ServerBuild } from 'react-router';
import { runCleanup } from '../app/lib/.server/publish/cleanup';

declare global {
  interface CloudflareEnvironment extends Env {}
}

const requestHandler = createRequestHandler(
  // The virtual module resolves to the generated server build; the cast bridges the
  // ambient declaration in `types/` to the `ServerBuild` shape the handler expects.
  () => import('virtual:react-router/server-build') as unknown as Promise<ServerBuild>,
  import.meta.env.MODE,
);

export default {
  async fetch(request, env, ctx) {
    const context = new RouterContextProvider() as RouterContextProvider & {
      cloudflare: { env: Env; ctx: ExecutionContext };
    };

    context.cloudflare = { env, ctx };

    return requestHandler(request, context);
  },

  /*
   * Once a day (the cron trigger in wrangler.jsonc): sites whose plan ended more
   * than 14 days ago are unpublished, at most 20 per run (Task 10G).
   */
  async scheduled(_controller, env, ctx) {
    ctx.waitUntil(
      runCleanup({ env, trigger: 'cron' }).catch((error: unknown) => {
        console.error(
          JSON.stringify({
            event: 'publish_cleanup_failed',
            step: 'run',
            name: error instanceof Error ? error.name : 'error',
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<CloudflareEnvironment>;
