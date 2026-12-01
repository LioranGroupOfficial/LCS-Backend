import { makeOptions, readWorkload } from './common.js';
export const options = makeOptions(50, '60m');
export default function () { readWorkload(); }
