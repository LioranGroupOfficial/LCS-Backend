import { makeOptions, readWorkload } from './common.js';
export const options = makeOptions(100, [
  { duration: '30s', target: 10 },
  { duration: '30s', target: 100 },
  { duration: '2m', target: 100 },
  { duration: '1m', target: 10 },
]);
export default function () { readWorkload(); }
