import { makeOptions, readWorkload } from './common.js';
export const options = makeOptions(1, '30s');
export default function () { readWorkload(); }
