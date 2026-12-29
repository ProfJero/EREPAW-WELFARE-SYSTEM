import { handle } from '../../server/api.js';
export const onRequest = ({ request, env, waitUntil }) => handle(request, env, waitUntil);
