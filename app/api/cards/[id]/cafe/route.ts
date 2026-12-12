import {env} from 'cloudflare:workers';
import {guardWrite} from '../../../../../lib/abuse-guard.ts';
import {cafeGrant} from '../../../../../lib/public-card-service.ts';

async function handle(request: Request, context: {params: Promise<{id: string}>}) {
  const {id} = await context.params;
  return (await guardWrite(env, request)) ?? cafeGrant(env.DB, request, id);
}

export {handle as PUT, handle as POST};
