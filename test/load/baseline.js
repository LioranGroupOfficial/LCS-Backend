import { makeOptions, readWorkload } from './common.js';
export const options = makeOptions(10, '2m');
export default function () { readWorkload(); }
